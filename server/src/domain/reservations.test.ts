/**
 * Проверки правил, которые ТЗ формулирует как обязательные.
 * Эти же сценарии выносятся в ПМИ (ТЗ п. 18).
 *
 * Запуск: npm test
 */

import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'lc-test-')), 'test.db');

const { db, applySchema } = await import('../db/index.ts');
const {
  createRequest,
  confirmReservation,
  changeStatus,
  getFreeStock,
  expireOverdueReservations,
  DomainError,
} = await import('./reservations.ts');

let NOM = 0;
let WH = 0;
let OKS = 0;
let USER = 0;

before(() => {
  const d = db();
  applySchema(d);

  USER = Number(
    d.prepare(`INSERT INTO app_user (login, full_name, role) VALUES ('t','Тестовый','admin')`).run()
      .lastInsertRowid,
  );
  OKS = Number(
    d.prepare(`INSERT INTO oks (code, name) VALUES ('ОКС-Т','Тестовый объект')`).run().lastInsertRowid,
  );
  WH = Number(d.prepare(`INSERT INTO warehouse (name) VALUES ('Тестовый склад')`).run().lastInsertRowid);
  NOM = Number(
    d.prepare(`INSERT INTO nomenclature (name, unit) VALUES ('Тестовая позиция','шт.')`).run()
      .lastInsertRowid,
  );

  // Количественные данные имитируют результат синхронизации (ТЗ п. 22.4).
  d.prepare(
    `INSERT INTO stock_balance (nomenclature_id, warehouse_id, qty_total, qty_reserved_1c)
     VALUES (?, ?, 100, 0)`,
  ).run(NOM, WH);
});

const future = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe('Свободный остаток (ТЗ п. 22.4, 22.5)', () => {
  test('вычисляется как остаток 1С минус подтверждённые резервы', () => {
    const before = getFreeStock(NOM, WH);
    assert.equal(before.qtyTotal, 100);
    assert.equal(before.qtyFree, 100);

    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: 30,
      oksId: OKS,
      reserveUntil: future(30),
      responsibleId: USER,
      createdBy: USER,
    });

    // Заявка «на согласовании» ещё не занимает остаток.
    assert.equal(getFreeStock(NOM, WH).qtyFree, 100);

    confirmReservation({ requestId: id, actorId: USER });

    // После подтверждения — занимает.
    const after = getFreeStock(NOM, WH);
    assert.equal(after.qtyFree, 70);
    assert.equal(after.qtyReserved, 30);
    assert.equal(after.qtyTotal, 100, 'остаток 1С не изменяется Платформой');
  });

  test('отмена резерва возвращает остаток', () => {
    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: 20,
      oksId: OKS,
      reserveUntil: future(30),
      responsibleId: USER,
      createdBy: USER,
    });
    confirmReservation({ requestId: id, actorId: USER });
    assert.equal(getFreeStock(NOM, WH).qtyFree, 50);

    changeStatus({ requestId: id, to: 'cancelled', actorId: USER });
    assert.equal(getFreeStock(NOM, WH).qtyFree, 70);
  });
});

describe('Подтверждение резерва (ТЗ п. 22.7)', () => {
  test('невозможно без ОКС, срока резерва и ответственного', () => {
    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: 5,
      createdBy: USER,
    });

    assert.throws(
      () => confirmReservation({ requestId: id, actorId: USER }),
      (err: unknown) => {
        assert.ok(err instanceof DomainError);
        assert.equal(err.code, 'MISSING_REQUISITES');
        const missing = (err.details as { missing: string[] }).missing;
        assert.deepEqual(missing.sort(), ['ОКС', 'ответственное лицо', 'срок резерва'].sort());
        return true;
      },
    );

    // Со всеми реквизитами — проходит.
    const result = confirmReservation({
      requestId: id,
      actorId: USER,
      oksId: OKS,
      reserveUntil: future(15),
      responsibleId: USER,
    });
    assert.equal(result.status, 'confirmed');
  });

  test('нельзя подтвердить больше свободного остатка', () => {
    const free = getFreeStock(NOM, WH).qtyFree;
    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: free + 1,
      oksId: OKS,
      reserveUntil: future(10),
      responsibleId: USER,
      createdBy: USER,
    });

    assert.throws(
      () => confirmReservation({ requestId: id, actorId: USER }),
      (err: unknown) => {
        assert.ok(err instanceof DomainError);
        assert.equal(err.code, 'INSUFFICIENT_FREE_STOCK');
        return true;
      },
    );
    assert.equal(getFreeStock(NOM, WH).qtyFree, free, 'неудачное подтверждение не меняет остаток');
  });

  test('двойное бронирование одного остатка невозможно', () => {
    const free = getFreeStock(NOM, WH).qtyFree;

    const a = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: free,
      oksId: OKS,
      reserveUntil: future(10),
      responsibleId: USER,
      createdBy: USER,
    });
    const b = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: free,
      oksId: OKS,
      reserveUntil: future(10),
      responsibleId: USER,
      createdBy: USER,
    });

    confirmReservation({ requestId: a.id, actorId: USER });
    assert.throws(
      () => confirmReservation({ requestId: b.id, actorId: USER }),
      (err: unknown) => (err as InstanceType<typeof DomainError>).code === 'INSUFFICIENT_FREE_STOCK',
    );

    assert.equal(getFreeStock(NOM, WH).qtyFree, 0);
    changeStatus({ requestId: a.id, to: 'cancelled', actorId: USER });
  });

  test('CHECK-ограничение схемы не даёт обойти правило напрямую в SQL', () => {
    const d = db();
    const id = Number(
      d
        .prepare(
          `INSERT INTO reservation_request (number, kind, status, nomenclature_id, warehouse_id, qty, created_by)
           VALUES ('ЗР-CHECK', 'reserve', 'submitted', ?, ?, 1, ?)`,
        )
        .run(NOM, WH, USER).lastInsertRowid,
    );

    assert.throws(
      () => d.prepare(`UPDATE reservation_request SET status = 'confirmed' WHERE id = ?`).run(id),
      /CHECK constraint failed/,
      'подтверждение без обязательных реквизитов должно отклоняться на уровне СУБД',
    );
  });
});

describe('Жизненный цикл заявки', () => {
  test('недопустимые переходы статусов отклоняются', () => {
    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: 1,
      oksId: OKS,
      reserveUntil: future(5),
      responsibleId: USER,
      createdBy: USER,
    });

    assert.throws(
      () => changeStatus({ requestId: id, to: 'closed', actorId: USER }),
      (err: unknown) => (err as InstanceType<typeof DomainError>).code === 'INVALID_TRANSITION',
    );
  });

  test('история заявки неизменяема (ТЗ п. 22.3)', () => {
    const d = db();
    const event = d.prepare(`SELECT id FROM reservation_event LIMIT 1`).get() as { id: number };
    assert.throws(
      () => d.prepare(`UPDATE reservation_event SET comment = 'подделка' WHERE id = ?`).run(event.id),
      /неизменяема/,
    );
    assert.throws(
      () => d.prepare(`DELETE FROM reservation_event WHERE id = ?`).run(event.id),
      /неизменяема/,
    );
  });

  test('резервы с истёкшим сроком снимаются и освобождают остаток', () => {
    const d = db();
    const { id } = createRequest({
      kind: 'reserve',
      nomenclatureId: NOM,
      warehouseId: WH,
      qty: 10,
      oksId: OKS,
      reserveUntil: future(5),
      responsibleId: USER,
      createdBy: USER,
    });
    confirmReservation({ requestId: id, actorId: USER });
    const held = getFreeStock(NOM, WH).qtyFree;

    // Сдвигаем срок в прошлое, минуя доменный слой.
    d.prepare(`UPDATE reservation_request SET reserve_until = date('now','-1 day') WHERE id = ?`).run(id);

    assert.ok(expireOverdueReservations(USER) >= 1);
    assert.equal(getFreeStock(NOM, WH).qtyFree, held + 10);
  });
});

describe('Аудит (ТЗ FR-11)', () => {
  test('журнал аудита неизменяем', () => {
    const d = db();
    const row = d.prepare(`SELECT id FROM audit_log LIMIT 1`).get() as { id: number } | undefined;
    assert.ok(row, 'действия должны попадать в журнал аудита');
    assert.throws(
      () => d.prepare(`DELETE FROM audit_log WHERE id = ?`).run(row.id),
      /неизменяем/,
    );
  });
});
