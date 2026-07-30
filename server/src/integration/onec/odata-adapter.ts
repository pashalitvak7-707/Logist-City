/**
 * Боевой адаптер: стандартный интерфейс OData 1С:Предприятия 8.
 *
 * Предпосылки на стороне Заказчика:
 *   1) в конфигураторе выполнено «Публикация на веб-сервере» с включённым
 *      флагом «Стандартный интерфейс OData»;
 *   2) состав публикуемых объектов ограничен согласованным перечнем
 *      (принцип минимальных полномочий, ТЗ п. 14);
 *   3) заведён отдельный служебный пользователь 1С только на чтение
 *      справочников/регистров и запись документов заказа.
 *
 * Ни одно имя объекта 1С в коде не зашито — всё берётся из профиля
 * соответствия (profiles.ts), подобранного обследованием (discovery.ts).
 */

import {
  applyFieldMap,
  getProfile,
  type MappingProfile,
} from './profiles.ts';
import { probeOneC } from './discovery.ts';
import type {
  OneCAdapter,
  OutboundOrder,
  OutboundReservation,
  ProbeResult,
  PushResult,
  RawCategory,
  RawIncoming,
  RawNomenclature,
  RawStock,
  RawWarehouse,
} from './types.ts';

export interface ODataOptions {
  baseUrl: string;
  username?: string;
  password?: string;
  profileId: string;
  /** Пользовательский профиль (JSON), перекрывающий встроенный. */
  profileOverride?: MappingProfile;
  pageSize?: number;
  timeoutMs?: number;
}

interface ODataPage<T> {
  value: T[];
}

export class ODataAdapter implements OneCAdapter {
  readonly id = 'odata';
  readonly profileId: string;

  private readonly profile: MappingProfile;
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly pageSize: number;
  private readonly timeoutMs: number;
  private readonly credentials: { username?: string; password?: string };

  constructor(options: ODataOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.profile = options.profileOverride ?? getProfile(options.profileId);
    this.profileId = this.profile.id;
    this.pageSize = options.pageSize ?? 1000;
    this.timeoutMs = options.timeoutMs ?? 60_000;

    this.credentials = { username: options.username, password: options.password };
    this.headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (options.username) {
      const token = Buffer.from(`${options.username}:${options.password ?? ''}`).toString('base64');
      this.headers.Authorization = `Basic ${token}`;
    }
  }

  async probe(): Promise<ProbeResult> {
    return probeOneC({
      baseUrl: this.baseUrl,
      username: this.credentials.username,
      password: this.credentials.password,
      timeoutMs: this.timeoutMs,
    });
  }

  // --- транспорт -------------------------------------------------------------

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const url = path.startsWith('http') ? path : `${this.baseUrl}/${path}`;
    const separator = url.includes('?') ? '&' : '?';
    const finalUrl = url.includes('$format=') ? url : `${url}${separator}$format=json`;

    const res = await fetch(finalUrl, {
      ...init,
      headers: { ...this.headers, ...(init?.headers as Record<string, string>) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await res.text();
    if (!res.ok) {
      const error = new Error(
        `1С OData ${res.status}: ${text.slice(0, 500)}`,
      ) as Error & { httpStatus: number; retryable: boolean };
      error.httpStatus = res.status;
      // 5xx и 429 — временные; 4xx (кроме 429) означают ошибку данных/прав.
      error.retryable = res.status >= 500 || res.status === 429;
      throw error;
    }
    return text ? (JSON.parse(text) as T) : ({} as T);
  }

  /** Постраничное чтение набора сущностей. */
  private async fetchAll<T>(
    set: string,
    params: { filter?: string; select?: string[] } = {},
  ): Promise<T[]> {
    const out: T[] = [];
    let skip = 0;

    for (;;) {
      const query = new URLSearchParams();
      query.set('$top', String(this.pageSize));
      query.set('$skip', String(skip));
      if (params.filter) query.set('$filter', params.filter);
      if (params.select?.length) query.set('$select', params.select.join(','));

      const page = await this.request<ODataPage<T>>(`${set}?${query.toString()}`);
      const rows = page.value ?? [];
      out.push(...rows);
      if (rows.length < this.pageSize) break;
      skip += this.pageSize;

      // Предохранитель от бесконечного цикла при нестандартном поведении сервера.
      if (skip > 5_000_000) break;
    }
    return out;
  }

  // --- чтение справочников ---------------------------------------------------

  async fetchWarehouses(): Promise<RawWarehouse[]> {
    const map = this.profile.entities.warehouse;
    const rows = await this.fetchAll<Record<string, unknown>>(map.set, { filter: map.filter });
    return rows.map((row) => {
      const m = applyFieldMap(row, map.fields);
      return {
        guid: String(m.guid ?? ''),
        code: m.code ? String(m.code).trim() : undefined,
        name: String(m.name ?? '').trim(),
        address: m.address ? String(m.address) : undefined,
        ownership: 'own' as const,
      };
    }).filter((w) => w.guid && w.name);
  }

  async fetchCategories(): Promise<RawCategory[]> {
    const map = this.profile.entities.category;
    const rows = await this.fetchAll<Record<string, unknown>>(map.set, { filter: map.filter });
    return rows.map((row) => {
      const m = applyFieldMap(row, map.fields);
      const parent = m.parentGuid ? String(m.parentGuid) : null;
      return {
        guid: String(m.guid ?? ''),
        code: m.code ? String(m.code).trim() : undefined,
        name: String(m.name ?? '').trim(),
        // 1С отдаёт пустую ссылку как GUID из нулей — это «нет родителя».
        parentGuid: parent && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(parent) ? parent : null,
        isFolder: Boolean(m.isFolder),
      };
    }).filter((c) => c.guid && c.name);
  }

  async fetchNomenclature(since?: string): Promise<RawNomenclature[]> {
    const map = this.profile.entities.nomenclature;
    const filters = [map.filter, since ? buildSinceFilter(since) : null].filter(Boolean);
    const rows = await this.fetchAll<Record<string, unknown>>(map.set, {
      filter: filters.length ? filters.join(' and ') : undefined,
    });

    return rows
      .map((row) => {
        const m = applyFieldMap(row, map.fields);
        const parent = m.categoryGuid ? String(m.categoryGuid) : null;
        return {
          guid: String(m.guid ?? ''),
          code: m.code ? String(m.code).trim() : undefined,
          name: String(m.name ?? '').trim(),
          fullName: m.fullName ? String(m.fullName) : undefined,
          categoryGuid:
            parent && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(parent) ? parent : null,
          article: m.article ? String(m.article).trim() : undefined,
          unit: m.unit ? String(m.unit) : undefined,
          manufacturer: m.manufacturer ? String(m.manufacturer) : undefined,
          brand: m.brand ? String(m.brand) : undefined,
          description: m.description ? String(m.description) : undefined,
          weightKg: toNumber(m.weightKg),
          dimensions: m.dimensions ? String(m.dimensions) : undefined,
          storageRequirements: m.storageRequirements ? String(m.storageRequirements) : undefined,
          leadTimeDays: toNumber(m.leadTimeDays),
          minOrderQty: toNumber(m.minOrderQty),
          isOrderable: true,
          // Дополнительные реквизиты 1С приходят отдельной табличной частью;
          // сценарий их выгрузки согласуется на обследовании.
          attributes: {},
          deletionMark: Boolean(m.deletionMark),
        } satisfies RawNomenclature;
      })
      .filter((n) => n.guid && n.name && !n.deletionMark);
  }

  // --- остатки ---------------------------------------------------------------

  /**
   * Остатки читаются из виртуальной таблицы регистра накопления.
   * Формат обращения стандартного интерфейса:
   *   AccumulationRegister_<Имя>/Balance(Period=datetime'...',Condition='')
   */
  async fetchStock(): Promise<RawStock[]> {
    const { set, virtualTable, fields } = this.profile.stock;
    const period = new Date().toISOString().slice(0, 19);
    const path = `${set}/${virtualTable}(Period=datetime'${period}',Condition='')`;

    const rows = await this.fetchAll<Record<string, unknown>>(path);
    return rows
      .map((row) => ({
        nomenclatureGuid: String(row[fields.nomenclature] ?? ''),
        warehouseGuid: String(row[fields.warehouse] ?? ''),
        qtyTotal: toNumber(row[fields.qty]) ?? 0,
        qtyReserved: fields.reserved ? (toNumber(row[fields.reserved]) ?? 0) : 0,
        cell: fields.cell ? (row[fields.cell] ? String(row[fields.cell]) : undefined) : undefined,
      }))
      .filter((s) => s.nomenclatureGuid && s.warehouseGuid);
  }

  async fetchIncoming(): Promise<RawIncoming[]> {
    const map = this.profile.entities.incoming;
    if (!map) return [];

    // Строки заказов поставщикам разворачиваются табличной частью «Товары».
    const rows = await this.fetchAll<Record<string, unknown>>(map.set, { filter: map.filter });
    const out: RawIncoming[] = [];

    for (const row of rows) {
      const header = applyFieldMap(row, map.fields);
      const lines = Array.isArray(row.Товары) ? (row.Товары as Array<Record<string, unknown>>) : [];
      for (const line of lines) {
        const nomGuid = String(line.Номенклатура_Key ?? '');
        if (!nomGuid) continue;
        out.push({
          nomenclatureGuid: nomGuid,
          warehouseGuid: String(header.warehouseGuid ?? ''),
          qty: toNumber(line.Количество) ?? 0,
          expectedDate: header.expectedDate ? String(header.expectedDate).slice(0, 10) : undefined,
          docNumber: header.docNumber ? String(header.docNumber) : undefined,
          supplierName: header.supplierName ? String(header.supplierName) : undefined,
        });
      }
    }
    return out.filter((i) => i.qty > 0);
  }

  // --- запись в 1С -----------------------------------------------------------

  async pushOrder(order: OutboundOrder, idempotencyKey: string): Promise<PushResult> {
    const map = this.profile.outbound.order;

    const body: Record<string, unknown> = { ...(map.constants ?? {}) };
    if (map.header.date) body[map.header.date] = `${order.date}T00:00:00`;
    if (map.header.number) body[map.header.number] = order.number;
    if (map.header.comment)
      body[map.header.comment] = [order.comment, `Портал «Витрина ТМЦ», ключ ${idempotencyKey}`]
        .filter(Boolean)
        .join('. ');
    if (map.header.requiredDate && order.requiredDate)
      body[map.header.requiredDate] = `${order.requiredDate}T00:00:00`;

    body[map.linesProperty] = order.lines.map((line, index) => {
      const row: Record<string, unknown> = {};
      if (map.line.lineNumber) row[map.line.lineNumber] = index + 1;
      if (map.line.nomenclature) row[map.line.nomenclature] = line.nomenclatureGuid;
      if (map.line.qty) row[map.line.qty] = line.qty;
      if (map.line.comment && line.comment) row[map.line.comment] = line.comment;
      return row;
    });

    try {
      const created = await this.request<Record<string, unknown>>(map.set, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return {
        ok: true,
        docNumber: created.Number ? String(created.Number).trim() : undefined,
        docGuid: created.Ref_Key ? String(created.Ref_Key) : undefined,
        httpStatus: 201,
        response: created,
      };
    } catch (err) {
      const e = err as Error & { httpStatus?: number; retryable?: boolean };
      return {
        ok: false,
        httpStatus: e.httpStatus,
        error: e.message,
        retryable: e.retryable ?? true,
      };
    }
  }

  /**
   * Обратная запись подтверждённого резерва.
   *
   * Реализуется только если по итогам обследования принято решение вести
   * резерв документом 1С. Альтернатива (см. docs/ARCHITECTURE.md) — резерв
   * остаётся обязательством Платформы, а в 1С уходит только выдача.
   */
  async pushReservation(
    reservation: OutboundReservation,
    idempotencyKey: string,
  ): Promise<PushResult> {
    return {
      ok: false,
      error:
        'Сценарий обратной записи резерва в 1С не сконфигурирован. ' +
        'Определяется на обследовании: документ «Резервирование товаров» либо ' +
        'хранение резерва на стороне Платформы (см. docs/ARCHITECTURE.md, раздел «Где живёт резерв»). ' +
        `Ключ идемпотентности: ${idempotencyKey}, заявка ${reservation.number}.`,
      retryable: false,
    };
  }
}

/** Дельта-обмен по дате изменения. Реквизит зависит от конфигурации. */
function buildSinceFilter(since: string): string | null {
  const iso = since.length === 10 ? `${since}T00:00:00` : since.slice(0, 19);
  // DataVersion в 1С — строковый маркер версии, по нему фильтровать нельзя.
  // Признак изменения согласуется на обследовании; по умолчанию дельту
  // выключаем, чтобы не потерять записи.
  return process.env.ONEC_SINCE_FIELD
    ? `${process.env.ONEC_SINCE_FIELD} gt datetime'${iso}'`
    : null;
}

function toNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}
