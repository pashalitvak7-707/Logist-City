/**
 * Полная инициализация контура: схема → справочники → синхронизация с
 * учётной системой → производные данные → демонстрационные заявки.
 *
 * Запуск:  npm run db:reset
 * Боевой:  ONEC_ADAPTER=odata ONEC_BASE_URL=... npm run db:reset
 */

import { existsSync, rmSync } from 'node:fs';
import { db, DB_PATH, applySchema } from './index.ts';
import {
  seedReferenceData,
  deriveCategoryAttributes,
  deriveAnalogs,
  deriveSupplierOffers,
  seedDemoRequests,
} from './seed.ts';
import { runSync } from '../integration/sync.ts';
import { config } from '../config.ts';

function drop(): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const path = `${DB_PATH}${suffix}`;
    if (existsSync(path)) rmSync(path);
  }
}

function step(label: string): (extra?: string) => void {
  const started = Date.now();
  process.stdout.write(`  ${label} … `);
  return (extra = '') => {
    process.stdout.write(`готово за ${((Date.now() - started) / 1000).toFixed(1)} с ${extra}\n`);
  };
}

async function main(): Promise<void> {
  console.log('\nИнициализация контура «Витрина ТМЦ»');
  console.log(`  база данных: ${DB_PATH}`);
  console.log(`  источник:    ${config.onec.adapter === 'mock' ? 'демонстрационный адаптер' : `1С OData (${config.onec.baseUrl}, профиль ${config.onec.profileId})`}\n`);

  let done = step('Пересоздание схемы');
  drop();
  applySchema(db());
  done();

  done = step('Справочники организации (роли, ОКС, ВОР, поставщики)');
  seedReferenceData();
  done();

  done = step('Синхронизация с учётной системой');
  const sync = await runSync();
  done(
    `— ${Object.entries(sync.stats)
      .map(([k, v]) => `${k}: +${v.created}/~${v.updated}`)
      .join(', ')}`,
  );
  if (sync.errors.length) {
    console.log('\n  ОШИБКИ СИНХРОНИЗАЦИИ:');
    for (const e of sync.errors) console.log(`    · ${e}`);
  }

  done = step('Схемы характеристик по категориям');
  const attrs = deriveCategoryAttributes();
  done(`— ${attrs} связок`);

  done = step('Аналоги и заменители');
  const analogs = deriveAnalogs();
  done(`— ${analogs} связей`);

  done = step('Предложения поставщиков');
  const offers = deriveSupplierOffers();
  done(`— ${offers} предложений`);

  done = step('Демонстрационные заявки');
  const requests = seedDemoRequests();
  done(`— ${requests} заявок`);

  const d = db();
  const counts = {
    Номенклатура: (d.prepare(`SELECT COUNT(*) AS n FROM nomenclature`).get() as { n: number }).n,
    Категории: (d.prepare(`SELECT COUNT(*) AS n FROM category`).get() as { n: number }).n,
    Склады: (d.prepare(`SELECT COUNT(*) AS n FROM warehouse`).get() as { n: number }).n,
    'Строк остатков': (d.prepare(`SELECT COUNT(*) AS n FROM stock_balance`).get() as { n: number }).n,
    'Позиций в пути': (d.prepare(`SELECT COUNT(*) AS n FROM stock_incoming`).get() as { n: number }).n,
    Заявки: (d.prepare(`SELECT COUNT(*) AS n FROM reservation_request`).get() as { n: number }).n,
  };

  console.log('\nИтог:');
  for (const [label, value] of Object.entries(counts))
    console.log(`  ${label.padEnd(18)} ${value.toLocaleString('ru-RU')}`);

  const totals = d
    .prepare(
      `SELECT COALESCE(SUM(qty_total),0) AS total,
              COALESCE(SUM(qty_reserved),0) AS reserved,
              COALESCE(SUM(qty_free),0) AS free
         FROM v_stock_free`,
    )
    .get() as { total: number; reserved: number; free: number };
  console.log(
    `\n  Остаток ${Math.round(totals.total).toLocaleString('ru-RU')} ед. · ` +
      `в резерве ${Math.round(totals.reserved).toLocaleString('ru-RU')} ед. · ` +
      `свободно ${Math.round(totals.free).toLocaleString('ru-RU')} ед.`,
  );
  console.log('\nГотово. Запуск: npm run dev\n');
}

main().catch((err) => {
  console.error('\nОшибка инициализации:', err);
  process.exit(1);
});
