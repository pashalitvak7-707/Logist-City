/**
 * Обследование учётной системы («что у вас за 1С?»).
 *
 * Разбирает $metadata стандартного интерфейса OData 1С:Предприятия 8, находит
 * опубликованные наборы сущностей и их реквизиты, сопоставляет с известными
 * профилями конфигураций и печатает:
 *
 *   — какая конфигурация похожа больше всего и насколько уверенно;
 *   — какие обязательные по ТЗ п. 22.3 поля есть, а каких не хватает;
 *   — черновик профиля соответствия, готовый к правке.
 *
 * Работает и без доступа к базе: --file <сохранённый $metadata.xml>.
 * Это позволяет провести обследование по выгрузке, которую пришлёт
 * администратор 1С, не открывая контур наружу.
 */

import { readFileSync } from 'node:fs';
import {
  PROFILES,
  REQUIRED_NOMENCLATURE_FIELDS,
  KNOWN_GAPS,
  type MappingProfile,
} from './profiles.ts';
import type { ProbeEntitySet, ProbeResult } from './types.ts';

/**
 * Минимальный разбор EDMX. Полноценный XML-парсер здесь избыточен: структура
 * $metadata плоская и стабильная, а отсутствие зависимости упрощает аудит
 * безопасности (ТЗ п. 14 — проверка зависимостей).
 */
export function parseMetadata(xml: string): ProbeEntitySet[] {
  const types = new Map<string, string[]>();

  const entityTypeRe = /<EntityType\s[^>]*Name="([^"]+)"[^>]*>([\s\S]*?)<\/EntityType>/g;
  for (let m = entityTypeRe.exec(xml); m; m = entityTypeRe.exec(xml)) {
    const [, name, body] = m;
    const props: string[] = [];
    const propRe = /<(?:Property|NavigationProperty)\s[^>]*Name="([^"]+)"/g;
    for (let p = propRe.exec(body); p; p = propRe.exec(body)) props.push(p[1]);
    types.set(name, props);
  }

  // Самозакрывающиеся EntityType без реквизитов тоже фиксируем.
  const selfClosingRe = /<EntityType\s[^>]*Name="([^"]+)"[^>]*\/>/g;
  for (let m = selfClosingRe.exec(xml); m; m = selfClosingRe.exec(xml)) {
    if (!types.has(m[1])) types.set(m[1], []);
  }

  const sets: ProbeEntitySet[] = [];
  const seen = new Set<string>();
  const entitySetRe = /<EntitySet\s[^>]*Name="([^"]+)"[^>]*EntityType="([^"]+)"/g;
  for (let m = entitySetRe.exec(xml); m; m = entitySetRe.exec(xml)) {
    const [, setName, typeRef] = m;
    if (seen.has(setName)) continue;
    seen.add(setName);
    const shortType = typeRef.includes('.') ? typeRef.slice(typeRef.lastIndexOf('.') + 1) : typeRef;
    sets.push({ name: setName, properties: types.get(shortType) ?? [] });
  }

  // Если EntityContainer не опубликован, опираемся на сами типы.
  if (sets.length === 0) {
    for (const [name, properties] of types) sets.push({ name, properties });
  }

  return sets;
}

interface ProfileScore {
  profileId: string;
  profileName: string;
  score: number;
  matched: string[];
  missing: string[];
}

function scoreProfile(profile: MappingProfile, sets: ProbeEntitySet[]): ProfileScore {
  const byName = new Map(sets.map((s) => [s.name.toLowerCase(), s]));
  const matched: string[] = [];
  const missing: string[] = [];
  let score = 0;
  let max = 0;

  const checkSet = (setName: string, weight: number): ProbeEntitySet | undefined => {
    max += weight;
    const found = byName.get(setName.toLowerCase());
    if (found) {
      score += weight;
      matched.push(`набор ${setName}`);
      return found;
    }
    missing.push(`набор ${setName}`);
    return undefined;
  };

  const checkFields = (
    set: ProbeEntitySet | undefined,
    setName: string,
    fields: Record<string, string | null>,
    weightPerField: number,
  ): void => {
    for (const [canonical, source] of Object.entries(fields)) {
      if (!source) continue;
      max += weightPerField;
      if (!set) {
        missing.push(`${setName}.${source}`);
        continue;
      }
      if (set.properties.some((p) => p.toLowerCase() === source.toLowerCase())) {
        score += weightPerField;
        matched.push(`${setName}.${source} → ${canonical}`);
      } else {
        missing.push(`${setName}.${source} (${canonical})`);
      }
    }
  };

  const nomSet = checkSet(profile.entities.nomenclature.set, 10);
  checkFields(nomSet, profile.entities.nomenclature.set, profile.entities.nomenclature.fields, 2);

  const whSet = checkSet(profile.entities.warehouse.set, 6);
  checkFields(whSet, profile.entities.warehouse.set, profile.entities.warehouse.fields, 1);

  const catSet = checkSet(profile.entities.category.set, 4);
  checkFields(catSet, profile.entities.category.set, profile.entities.category.fields, 1);

  const stockSet = checkSet(profile.stock.set, 10);

  /**
   * Имя ресурса регистра остатков — сильнейший различающий признак: имя самого
   * регистра часто совпадает у разных конфигураций (ТоварыНаСкладах есть и в
   * УТ, и в БП), а ресурс отличается — «ВНаличии» против «Количество».
   *
   * В виртуальной таблице Balance ресурсы возвращаются с суффиксом Balance,
   * поэтому в $metadata ищется базовое имя без него.
   */
  max += 8;
  const resourceName = profile.stock.fields.qty.replace(/Balance$/, '');
  if (stockSet?.properties.some((p) => p.toLowerCase() === resourceName.toLowerCase())) {
    score += 8;
    matched.push(`ресурс ${profile.stock.set}.${resourceName}`);
  } else {
    missing.push(`ресурс ${profile.stock.set}.${resourceName}`);
  }

  checkSet(profile.outbound.order.set, 6);

  for (const hint of profile.hints) {
    max += 2;
    if (sets.some((s) => s.name.toLowerCase().includes(hint.toLowerCase()))) {
      score += 2;
      matched.push(`признак ${hint}`);
    }
  }

  return {
    profileId: profile.id,
    profileName: profile.name,
    score: max > 0 ? Math.round((score / max) * 1000) / 10 : 0,
    matched,
    missing,
  };
}

/** Отчёт о покрытии требований ТЗ п. 22.3 обнаруженными данными. */
function buildCoverage(
  best: MappingProfile | undefined,
  sets: ProbeEntitySet[],
): ProbeResult['coverage'] {
  const coverage: ProbeResult['coverage'] = [];
  const byName = new Map(sets.map((s) => [s.name.toLowerCase(), s]));
  const nomSet = best ? byName.get(best.entities.nomenclature.set.toLowerCase()) : undefined;

  const has = (source: string | null | undefined): boolean =>
    Boolean(source && nomSet?.properties.some((p) => p.toLowerCase() === source.toLowerCase()));

  for (const field of REQUIRED_NOMENCLATURE_FIELDS) {
    const source = best?.entities.nomenclature.fields[field] ?? null;
    coverage.push({
      requirement: `Карточка: ${field}`,
      tzRef: 'п. 22.3',
      status: has(source) ? 'ok' : 'missing',
      note: source
        ? has(source)
          ? `реквизит ${source}`
          : `реквизит ${source} не найден — уточнить на обследовании`
        : 'соответствие не задано в профиле',
    });
  }

  const stockFound = best ? byName.has(best.stock.set.toLowerCase()) : false;
  coverage.push({
    requirement: 'Остатки по каждому складу (общий)',
    tzRef: 'п. 22.3, 22.4',
    status: stockFound ? 'ok' : 'missing',
    note: stockFound
      ? `регистр ${best!.stock.set}, виртуальная таблица ${best!.stock.virtualTable}`
      : 'регистр остатков не найден — вероятна доработанная конфигурация',
  });

  coverage.push({
    requirement: 'Свободный и зарезервированный остаток',
    tzRef: 'п. 22.3',
    status: 'partial',
    note:
      'Свободный остаток вычисляется Платформой как «остаток 1С − подтверждённые резервы». ' +
      'Если 1С ведёт собственные резервы, их ресурс указывается в stock.fields.reserved.',
  });

  const incomingSet = best?.entities.incoming?.set;
  coverage.push({
    requirement: 'Количество в пути и ожидаемая дата поступления',
    tzRef: 'п. 22.3',
    status: incomingSet && byName.has(incomingSet.toLowerCase()) ? 'ok' : 'missing',
    note: incomingSet
      ? `документ ${incomingSet}`
      : 'источник не определён: обычно заказы поставщикам либо регистр «Товары в пути»',
  });

  coverage.push({
    requirement: 'Привязка резерва к ОКС и позиции ВОР',
    tzRef: 'п. 22.3, 22.7',
    status: 'ok',
    note: 'Ведётся Платформой (reservation_request.oks_id / vor_position_id). В 1С обычно отсутствует.',
  });

  for (const gap of KNOWN_GAPS) {
    const source = best?.entities.nomenclature.fields[gap.field as string] ?? null;
    coverage.push({
      requirement: gap.label,
      tzRef: gap.tzRef,
      status: has(source) ? 'ok' : 'missing',
      note: has(source) ? `реквизит ${source}` : gap.note,
    });
  }

  return coverage;
}

/** Черновик профиля: имена берём из реально найденных наборов. */
function buildDraftProfile(best: MappingProfile | undefined, sets: ProbeEntitySet[]): unknown {
  const guess = (patterns: string[]): string | null => {
    for (const pattern of patterns) {
      const hit = sets.find((s) => s.name.toLowerCase().includes(pattern.toLowerCase()));
      if (hit) return hit.name;
    }
    return null;
  };

  return {
    id: 'custom',
    name: 'Профиль Заказчика (черновик по результатам обследования)',
    description:
      'Сформирован автоматически. Проверить имена реквизитов вместе с администратором 1С ' +
      'и уточнить источники полей, отмеченных в отчёте как missing.',
    basedOn: best?.id ?? null,
    entities: {
      nomenclature: {
        set: guess(['Catalog_Номенклатура', 'Catalog_Nomenclature', 'Номенклатур']),
        filter: 'IsFolder eq false',
        fields: best?.entities.nomenclature.fields ?? {},
      },
      warehouse: {
        set: guess(['Catalog_Склады', 'Склад', 'СтруктурныеЕдиницы']),
        fields: best?.entities.warehouse.fields ?? {},
      },
      category: {
        set: guess(['ВидыНоменклатуры', 'НоменклатурныеГруппы', 'Catalog_Номенклатура']),
        fields: best?.entities.category.fields ?? {},
      },
      incoming: {
        set: guess(['ЗаказПоставщику', 'ПоступлениеТоваров', 'ТоварыВПути']),
        fields: best?.entities.incoming?.fields ?? {},
      },
    },
    stock: {
      set: guess(['ТоварыНаСкладах', 'ЗапасыНаСкладах', 'AccumulationRegister_']),
      virtualTable: 'Balance',
      fields: best?.stock.fields ?? {},
    },
    outbound: {
      order: {
        set: guess(['ЗаказПоставщику', 'ЗаказПокупателя', 'Document_']),
        linesProperty: 'Товары',
        header: best?.outbound.order.header ?? {},
        line: best?.outbound.order.line ?? {},
      },
    },
  };
}

export interface ProbeOptions {
  baseUrl?: string;
  username?: string;
  password?: string;
  /** Локальный файл $metadata — обследование без доступа к контуру. */
  metadataFile?: string;
  timeoutMs?: number;
}

export async function probeOneC(options: ProbeOptions): Promise<ProbeResult> {
  let xml: string;

  if (options.metadataFile) {
    try {
      xml = readFileSync(options.metadataFile, 'utf8');
    } catch (err) {
      return {
        ok: false,
        reachable: false,
        entitySets: [],
        candidates: [],
        confidence: 0,
        coverage: [],
        error: `Не удалось прочитать ${options.metadataFile}: ${(err as Error).message}`,
      };
    }
  } else if (options.baseUrl) {
    const url = `${options.baseUrl.replace(/\/+$/, '')}/$metadata`;
    const headers: Record<string, string> = { Accept: 'application/xml' };
    if (options.username) {
      const token = Buffer.from(`${options.username}:${options.password ?? ''}`).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }
    try {
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          baseUrl: options.baseUrl,
          reachable: true,
          entitySets: [],
          candidates: [],
          confidence: 0,
          coverage: [],
          error:
            `HTTP ${res.status} при запросе $metadata. ` +
            (res.status === 401
              ? 'Проверьте учётные данные и что пользователю 1С разрешён доступ к веб-сервисам.'
              : res.status === 404
                ? 'Проверьте, опубликован ли стандартный интерфейс OData для этой базы.'
                : ''),
        };
      }
      xml = await res.text();
    } catch (err) {
      return {
        ok: false,
        baseUrl: options.baseUrl,
        reachable: false,
        entitySets: [],
        candidates: [],
        confidence: 0,
        coverage: [],
        error: `Нет связи с 1С: ${(err as Error).message}`,
      };
    }
  } else {
    return {
      ok: false,
      reachable: false,
      entitySets: [],
      candidates: [],
      confidence: 0,
      coverage: [],
      error: 'Не указан ни --url, ни --file.',
    };
  }

  const entitySets = parseMetadata(xml);
  if (entitySets.length === 0) {
    return {
      ok: false,
      baseUrl: options.baseUrl,
      reachable: true,
      entitySets: [],
      candidates: [],
      confidence: 0,
      coverage: [],
      error: 'В $metadata не найдено ни одного набора сущностей — проверьте состав публикации.',
    };
  }

  const candidates = PROFILES.map((p) => scoreProfile(p, entitySets)).sort(
    (a, b) => b.score - a.score,
  );
  const best = candidates[0];
  const bestProfile = best && best.score >= 25 ? PROFILES.find((p) => p.id === best.profileId) : undefined;

  return {
    ok: true,
    baseUrl: options.baseUrl,
    reachable: true,
    entitySets,
    candidates,
    bestProfile: bestProfile?.id,
    confidence: best?.score ?? 0,
    coverage: buildCoverage(bestProfile, entitySets),
    draftProfile: buildDraftProfile(bestProfile, entitySets),
  };
}
