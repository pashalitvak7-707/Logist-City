/**
 * Проверки интеграционного слоя (ТЗ п. 10, п. 18).
 * Сценарии соответствуют критериям приёмки: «обмен выполняется автоматически,
 * ошибки фиксируются и повторно обрабатываются».
 */

import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'lc-itest-')), 'test.db');
process.env.ONEC_ADAPTER = 'mock';
process.env.ONEC_MOCK_ITEMS = '400';

const { db, applySchema } = await import('../db/index.ts');
const { runSync } = await import('./sync.ts');
const { parseMetadata, probeOneC } = await import('./onec/discovery.ts');
const { MockAdapter } = await import('./onec/mock-adapter.ts');
const { journalStats } = await import('./journal.ts');
const { createOrder, sendOrderTo1C } = await import('../domain/orders.ts');

let USER = 0;

before(async () => {
  const d = db();
  applySchema(d);
  USER = Number(
    d.prepare(`INSERT INTO app_user (login, full_name, role) VALUES ('t','Тестовый','admin')`).run()
      .lastInsertRowid,
  );
  await runSync();
});

describe('Синхронизация (ТЗ п. 22.4)', () => {
  test('загружает справочники и количественные данные', () => {
    const d = db();
    const nom = d.prepare(`SELECT COUNT(*) AS n FROM nomenclature`).get() as { n: number };
    const stock = d.prepare(`SELECT COUNT(*) AS n FROM stock_balance`).get() as { n: number };
    assert.ok(nom.n > 0, 'номенклатура должна загрузиться');
    assert.ok(stock.n > 0, 'остатки должны загрузиться');
  });

  test('повторная синхронизация не создаёт дублей', async () => {
    const d = db();
    const before = (d.prepare(`SELECT COUNT(*) AS n FROM nomenclature`).get() as { n: number }).n;
    const result = await runSync();
    const after = (d.prepare(`SELECT COUNT(*) AS n FROM nomenclature`).get() as { n: number }).n;

    assert.equal(after, before, 'количество карточек не должно измениться');
    assert.equal(result.stats.nomenclature.created, 0);
    assert.ok(
      result.stats.nomenclature.skipped > 0,
      'неизменившиеся карточки должны пропускаться по хешу',
    );
  });

  test('каждая операция обмена попадает в журнал (ТЗ п. 10)', () => {
    const rows = db()
      .prepare(`SELECT operation, status FROM exchange_journal WHERE direction = 'in'`)
      .all() as Array<{ operation: string; status: string }>;
    assert.ok(rows.length >= 5);
    assert.ok(rows.every((r) => r.status === 'ok'));
  });
});

describe('Передача заказа в 1С', () => {
  test('успешная отправка фиксирует номер документа', async () => {
    const d = db();
    const item = d
      .prepare(`SELECT id FROM nomenclature WHERE is_orderable = 1 AND min_order_qty <= 1 LIMIT 1`)
      .get() as { id: number };

    const order = createOrder({
      createdBy: USER,
      lines: [{ nomenclatureId: item.id, qty: 1 }],
    });

    const result = await sendOrderTo1C(order.id, USER);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'accepted_1c');
    assert.ok(result.docNumber, 'должен вернуться номер документа 1С');

    const saved = d.prepare(`SELECT status, doc_number_1c FROM purchase_order WHERE id = ?`).get(
      order.id,
    ) as { status: string; doc_number_1c: string };
    assert.equal(saved.status, 'accepted_1c');
    assert.equal(saved.doc_number_1c, result.docNumber);
  });

  test('повторная отправка не создаёт второй документ (идемпотентность)', async () => {
    const d = db();
    const item = d
      .prepare(`SELECT id FROM nomenclature WHERE is_orderable = 1 AND min_order_qty <= 1 LIMIT 1`)
      .get() as { id: number };

    const order = createOrder({ createdBy: USER, lines: [{ nomenclatureId: item.id, qty: 2 }] });
    const first = await sendOrderTo1C(order.id, USER);

    // Возвращаем заказ в состояние «отправляется» и шлём ещё раз —
    // так ведёт себя повтор после обрыва связи.
    d.prepare(`UPDATE purchase_order SET status = 'sent_to_1c' WHERE id = ?`).run(order.id);
    const second = await sendOrderTo1C(order.id, USER);

    assert.equal(second.ok, true);
    assert.equal(second.docGuid, first.docGuid, 'должен вернуться тот же документ 1С');

    const journalRows = d
      .prepare(
        `SELECT COUNT(*) AS n FROM exchange_journal
          WHERE operation = 'push_order' AND entity_id = ?`,
      )
      .get(String(order.id)) as { n: number };
    assert.equal(journalRows.n, 1, 'повтор продолжает ту же запись журнала, а не создаёт новую');
  });

  test('заказ ниже минимальной партии отклоняется (ТЗ п. 22.3)', () => {
    const d = db();
    const item = d
      .prepare(
        `SELECT id, min_order_qty FROM nomenclature
          WHERE min_order_qty >= 10 AND is_orderable = 1 LIMIT 1`,
      )
      .get() as { id: number; min_order_qty: number } | undefined;
    if (!item) return;

    assert.throws(
      () => createOrder({ createdBy: USER, lines: [{ nomenclatureId: item.id, qty: 1 }] }),
      /минимальная партия/,
    );
  });

  test('временная ошибка обмена ставит заказ в очередь повтора', async () => {
    const { resetAdapter } = await import('./onec/factory.ts');
    const d = db();

    process.env.ONEC_MOCK_FAILURE_RATE = '1';
    resetAdapter();
    // config читается один раз при импорте, поэтому подменяем адаптер напрямую.
    const failing = new MockAdapter({ targetItems: 10, failureRate: 1 });

    const item = d
      .prepare(`SELECT id FROM nomenclature WHERE is_orderable = 1 AND min_order_qty <= 1 LIMIT 1`)
      .get() as { id: number };
    const order = createOrder({ createdBy: USER, lines: [{ nomenclatureId: item.id, qty: 3 }] });

    const { journaledPush } = await import('./journal.ts');
    const { result, willRetry } = await journaledPush(
      {
        operation: 'push_order',
        entity: 'purchase_order',
        entityId: order.id,
        idempotencyKey: `order:${order.number}:test`,
        requestBody: { number: order.number },
      },
      () => failing.pushOrder({ number: order.number, date: '2026-07-30', author: 'test', lines: [] }, 'k1'),
    );

    assert.equal(result.ok, false);
    assert.equal(willRetry, true, 'ошибка 503 должна планировать повтор');

    const entry = d
      .prepare(`SELECT status, next_retry_at FROM exchange_journal WHERE idempotency_key = ?`)
      .get(`order:${order.number}:test`) as { status: string; next_retry_at: string | null };
    assert.equal(entry.status, 'retrying');
    assert.ok(entry.next_retry_at, 'должно быть назначено время повтора');

    delete process.env.ONEC_MOCK_FAILURE_RATE;
    resetAdapter();
  });

  test('статистика журнала отражает состояние обмена', () => {
    const stats = journalStats();
    assert.ok(stats.ok > 0);
    assert.ok(stats.retrying >= 1);
  });
});

describe('Обследование 1С (неизвестная конфигурация)', () => {
  const SAMPLE_METADATA = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" Version="1.0">
  <edmx:DataServices>
    <Schema Namespace="StandardODATA" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Catalog_Номенклатура">
        <Key><PropertyRef Name="Ref_Key"/></Key>
        <Property Name="Ref_Key" Type="Edm.Guid"/>
        <Property Name="Code" Type="Edm.String"/>
        <Property Name="Description" Type="Edm.String"/>
        <Property Name="Артикул" Type="Edm.String"/>
        <Property Name="ВидНоменклатуры_Key" Type="Edm.Guid"/>
        <Property Name="ЕдиницаИзмерения" Type="Edm.String"/>
        <Property Name="DeletionMark" Type="Edm.Boolean"/>
      </EntityType>
      <EntityType Name="Catalog_Склады">
        <Property Name="Ref_Key" Type="Edm.Guid"/>
        <Property Name="Code" Type="Edm.String"/>
        <Property Name="Description" Type="Edm.String"/>
      </EntityType>
      <EntityType Name="Catalog_ВидыНоменклатуры">
        <Property Name="Ref_Key" Type="Edm.Guid"/>
        <Property Name="Description" Type="Edm.String"/>
        <Property Name="Parent_Key" Type="Edm.Guid"/>
        <Property Name="IsFolder" Type="Edm.Boolean"/>
      </EntityType>
      <EntityType Name="AccumulationRegister_ТоварыНаСкладах"/>
      <EntityType Name="Document_ЗаказПоставщику"/>
      <EntityContainer Name="StandardODATA">
        <EntitySet Name="Catalog_Номенклатура" EntityType="StandardODATA.Catalog_Номенклатура"/>
        <EntitySet Name="Catalog_Склады" EntityType="StandardODATA.Catalog_Склады"/>
        <EntitySet Name="Catalog_ВидыНоменклатуры" EntityType="StandardODATA.Catalog_ВидыНоменклатуры"/>
        <EntitySet Name="AccumulationRegister_ТоварыНаСкладах" EntityType="StandardODATA.AccumulationRegister_ТоварыНаСкладах"/>
        <EntitySet Name="Document_ЗаказПоставщику" EntityType="StandardODATA.Document_ЗаказПоставщику"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

  test('разбирает $metadata и находит наборы сущностей с реквизитами', () => {
    const sets = parseMetadata(SAMPLE_METADATA);
    assert.equal(sets.length, 5);

    const nom = sets.find((s) => s.name === 'Catalog_Номенклатура');
    assert.ok(nom);
    assert.ok(nom.properties.includes('Артикул'));
    assert.ok(nom.properties.includes('Ref_Key'));
  });

  test('определяет конфигурацию и отчитывается о покрытии ТЗ п. 22.3', async () => {
    const { writeFileSync } = await import('node:fs');
    const path = join(mkdtempSync(join(tmpdir(), 'lc-meta-')), 'metadata.xml');
    writeFileSync(path, SAMPLE_METADATA, 'utf8');

    const result = await probeOneC({ metadataFile: path });

    assert.equal(result.ok, true);
    assert.ok(result.bestProfile, 'должен определиться профиль-кандидат');
    assert.ok(result.confidence > 25);
    assert.ok(result.candidates.length >= 4, 'все профили должны быть ранжированы');

    // Обязательные поля, которые действительно есть, отмечены как закрытые.
    const article = result.coverage.find((c) => c.requirement.includes('article'));
    assert.equal(article?.status, 'ok');

    // Поля, которых нет в типовой конфигурации, честно помечены как missing.
    const storage = result.coverage.find((c) => c.requirement.includes('хранению'));
    assert.equal(storage?.status, 'missing');

    assert.ok(result.draftProfile, 'должен формироваться черновик профиля');
  });

  test('сообщает понятную ошибку при недоступном источнике', async () => {
    const result = await probeOneC({ metadataFile: '/nonexistent/metadata.xml' });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /Не удалось прочитать/);
  });
});
