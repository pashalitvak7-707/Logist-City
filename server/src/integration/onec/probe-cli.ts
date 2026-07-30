/**
 * Утилита обследования 1С.
 *
 *   npm run probe -- --url http://1c.example.ru/base/odata/standard.odata \
 *                    --user portal --password ***
 *   npm run probe -- --file ./metadata.xml
 *   npm run probe -- --file ./metadata.xml --write-profile ./config/profiles/custom.json
 *
 * Печатает: что опубликовано, на какую конфигурацию это похоже, какие
 * обязательные по ТЗ п. 22.3 поля закрыты, и черновик профиля соответствия.
 */

import { writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { probeOneC } from './discovery.ts';

/**
 * npm запускает скрипты рабочей области из каталога пакета, а не из каталога,
 * где введена команда. INIT_CWD хранит исходный каталог, поэтому относительные
 * пути в аргументах разрешаются так, как ожидает пользователь.
 */
function fromUserCwd(path: string): string {
  return isAbsolute(path) ? path : resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

const STATUS_MARK = { ok: '  ОК    ', partial: 'ЧАСТИЧНО', missing: 'НЕТ     ' } as const;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || (!args.url && !args.file)) {
    console.log(`
Обследование учётной системы (1С OData).

  --url <адрес>          Корень стандартного интерфейса OData,
                         например http://1c.example.ru/base/odata/standard.odata
  --user <логин>         Пользователь 1С с правом чтения
  --password <пароль>    Пароль
  --file <path>          Разобрать сохранённый $metadata вместо обращения к серверу
  --write-profile <path> Сохранить черновик профиля соответствия
  --json                 Вывести результат в JSON

Если доступ к контуру закрыт, попросите администратора 1С сохранить ответ
<адрес>/$metadata в файл и передайте его через --file: обследование
проводится полностью офлайн.
`);
    process.exit(args.help ? 0 : 1);
  }

  const result = await probeOneC({
    baseUrl: typeof args.url === 'string' ? args.url : undefined,
    username: typeof args.user === 'string' ? args.user : undefined,
    password: typeof args.password === 'string' ? args.password : undefined,
    metadataFile: typeof args.file === 'string' ? fromUserCwd(args.file) : undefined,
  });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  console.log('\n════ Обследование учётной системы ════\n');

  if (!result.ok) {
    console.log(`  Результат: НЕУДАЧА`);
    console.log(`  ${result.error}\n`);
    process.exit(1);
  }

  console.log(`  Источник:            ${result.baseUrl ?? (args.file as string)}`);
  console.log(`  Наборов сущностей:   ${result.entitySets.length}`);
  console.log(
    `  Похоже на:           ${
      result.bestProfile
        ? `${result.candidates[0].profileName} (совпадение ${result.confidence}%)`
        : 'не определено — вероятна доработанная конфигурация'
    }\n`,
  );

  console.log('  Ранжирование профилей:');
  for (const c of result.candidates) {
    const bar = '█'.repeat(Math.round(c.score / 5)).padEnd(20, '·');
    console.log(`    ${bar} ${String(c.score).padStart(5)}%  ${c.profileName}`);
  }

  console.log('\n  Покрытие требований ТЗ:');
  for (const c of result.coverage) {
    console.log(`    [${STATUS_MARK[c.status]}] ${c.requirement}  (${c.tzRef})`);
    if (c.status !== 'ok') console.log(`               ${c.note}`);
  }

  const missing = result.candidates[0]?.missing ?? [];
  if (missing.length > 0) {
    console.log(`\n  Не найдено (первые 25 из ${missing.length}):`);
    for (const m of missing.slice(0, 25)) console.log(`    · ${m}`);
  }

  console.log('\n  Обнаруженные наборы (первые 40):');
  for (const s of result.entitySets.slice(0, 40))
    console.log(`    · ${s.name}  [${s.properties.length} реквизитов]`);
  if (result.entitySets.length > 40)
    console.log(`    … и ещё ${result.entitySets.length - 40}`);

  if (typeof args['write-profile'] === 'string') {
    const target = fromUserCwd(args['write-profile']);
    writeFileSync(target, JSON.stringify(result.draftProfile, null, 2), 'utf8');
    console.log(`\n  Черновик профиля сохранён: ${target}`);
    console.log(`  Подключение: ONEC_PROFILE_FILE=${args['write-profile']} ONEC_ADAPTER=odata npm run dev`);
  } else {
    console.log('\n  Черновик профиля соответствия:');
    console.log(
      JSON.stringify(result.draftProfile, null, 2)
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n'),
    );
  }

  console.log('\n  Следующий шаг: сверить имена реквизитов с администратором 1С,');
  console.log('  уточнить источники полей со статусом НЕТ и зафиксировать их в профиле.\n');
}

main().catch((err) => {
  console.error('Ошибка обследования:', err);
  process.exit(1);
});
