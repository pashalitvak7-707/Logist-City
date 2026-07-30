/**
 * Синхронизация с учётной системой.
 *
 * ЕДИНСТВЕННЫЙ модуль, которому разрешено писать в stock_balance и
 * stock_incoming. Это техническая гарантия требования ТЗ п. 22.4: ручное
 * ведение второго независимого количественного учёта невозможно, потому что в
 * Платформе нет ни одного другого пути записи количеств.
 *
 * Мастер-данные (наименование, характеристики, документы) обновляются с
 * сохранением локальных полей, которых в 1С нет, — см. UPSERT ниже.
 */

import { db, immediateTransaction } from '../db/index.ts';
import { getAdapter } from './onec/factory.ts';
import { openEntry, closeEntrySuccess, closeEntryError } from './journal.ts';
import type { RawCategory, RawNomenclature } from './onec/types.ts';

export interface SyncResult {
  runId: number;
  status: 'ok' | 'partial' | 'error';
  durationMs: number;
  stats: Record<string, { created: number; updated: number; skipped: number }>;
  errors: string[];
}

export interface SyncOptions {
  scope?: Array<'warehouses' | 'categories' | 'nomenclature' | 'stock' | 'incoming'>;
  mode?: 'full' | 'delta';
  since?: string;
}

export async function runSync(options: SyncOptions = {}): Promise<SyncResult> {
  const adapter = getAdapter();
  const scope = options.scope ?? ['warehouses', 'categories', 'nomenclature', 'stock', 'incoming'];
  const mode = options.mode ?? 'full';
  const startedAt = Date.now();
  const d = db();

  const runInfo = d
    .prepare(
      `INSERT INTO sync_run (adapter, profile, mode, scope, status)
       VALUES (?, ?, ?, ?, 'running')`,
    )
    .run(adapter.id, adapter.profileId, mode, scope.join(','));
  const runId = Number(runInfo.lastInsertRowid);

  const stats: SyncResult['stats'] = {};
  const errors: string[] = [];

  const step = async (
    name: string,
    operation: string,
    fn: () => Promise<{ created: number; updated: number; skipped: number }>,
  ): Promise<void> => {
    if (!scope.includes(name as never)) return;
    const journalId = openEntry({
      direction: 'in',
      operation,
      entity: name,
      syncRunId: runId,
    });
    const t0 = Date.now();
    try {
      const result = await fn();
      stats[name] = result;
      closeEntrySuccess(journalId, { response: result, durationMs: Date.now() - t0 });
    } catch (err) {
      const message = `${name}: ${(err as Error).message}`;
      errors.push(message);
      closeEntryError(journalId, { error: message, durationMs: Date.now() - t0 });
    }
  };

  await step('warehouses', 'fetch_warehouses', async () => syncWarehouses(await adapter.fetchWarehouses()));
  await step('categories', 'fetch_categories', async () => syncCategories(await adapter.fetchCategories()));
  await step('nomenclature', 'fetch_nomenclature', async () =>
    syncNomenclature(await adapter.fetchNomenclature(mode === 'delta' ? options.since : undefined)),
  );
  await step('stock', 'fetch_stock', async () => syncStock(await adapter.fetchStock()));
  await step('incoming', 'fetch_incoming', async () => syncIncoming(await adapter.fetchIncoming()));

  const status: SyncResult['status'] =
    errors.length === 0 ? 'ok' : Object.keys(stats).length > 0 ? 'partial' : 'error';

  d.prepare(
    `UPDATE sync_run
        SET finished_at = datetime('now'), status = ?, stats = ?, error = ?
      WHERE id = ?`,
  ).run(status, JSON.stringify(stats), errors.length ? errors.join('; ') : null, runId);

  return { runId, status, durationMs: Date.now() - startedAt, stats, errors };
}

// --- справочники --------------------------------------------------------------

function syncWarehouses(rows: Awaited<ReturnType<ReturnType<typeof getAdapter>['fetchWarehouses']>>) {
  const d = db();
  const upsert = d.prepare(
    `INSERT INTO warehouse (guid_1c, code_1c, name, address, ownership)
     VALUES (@guid, @code, @name, @address, @ownership)
     ON CONFLICT(guid_1c) DO UPDATE SET
       code_1c = excluded.code_1c,
       name    = excluded.name,
       address = excluded.address`,
  );
  const before = count('warehouse');
  d.transaction(() => {
    for (const w of rows) {
      upsert.run({
        guid: w.guid,
        code: w.code ?? null,
        name: w.name,
        address: w.address ?? null,
        ownership: w.ownership ?? 'own',
      });
    }
  })();
  const after = count('warehouse');
  return { created: after - before, updated: rows.length - (after - before), skipped: 0 };
}

/**
 * Категории приходят плоским списком со ссылками на родителя. Материализованный
 * путь строится после загрузки — это позволяет одним запросом выбирать всё
 * поддерево (ТЗ п. 7: глубина иерархии заранее не ограничена).
 */
function syncCategories(rows: RawCategory[]) {
  const d = db();
  const before = count('category');

  const upsert = d.prepare(
    `INSERT INTO category (guid_1c, code_1c, name, path, depth)
     VALUES (@guid, @code, @name, '/', 0)
     ON CONFLICT(guid_1c) DO UPDATE SET
       code_1c = excluded.code_1c,
       name    = excluded.name`,
  );
  const setParent = d.prepare(
    `UPDATE category SET parent_id = (SELECT id FROM category WHERE guid_1c = ?) WHERE guid_1c = ?`,
  );

  d.transaction(() => {
    for (const c of rows) upsert.run({ guid: c.guid, code: c.code ?? null, name: c.name });
    for (const c of rows) if (c.parentGuid) setParent.run(c.parentGuid, c.guid);
  })();

  rebuildCategoryPaths();
  const after = count('category');
  return { created: after - before, updated: rows.length - (after - before), skipped: 0 };
}

export function rebuildCategoryPaths(): void {
  const d = db();
  const all = d.prepare(`SELECT id, parent_id FROM category`).all() as Array<{
    id: number;
    parent_id: number | null;
  }>;
  const parents = new Map(all.map((r) => [r.id, r.parent_id]));
  const update = d.prepare(`UPDATE category SET path = ?, depth = ? WHERE id = ?`);

  d.transaction(() => {
    for (const row of all) {
      const chain: number[] = [];
      let current: number | null = row.id;
      const guard = new Set<number>();
      while (current !== null && !guard.has(current)) {
        guard.add(current);
        chain.unshift(current);
        current = parents.get(current) ?? null;
      }
      update.run(`/${chain.join('/')}/`, chain.length - 1, row.id);
    }
  })();
}

// --- номенклатура -------------------------------------------------------------

function syncNomenclature(rows: RawNomenclature[]) {
  const d = db();
  let created = 0;
  let updated = 0;
  let skipped = 0;

  const findByGuid = d.prepare(`SELECT id, source_hash FROM nomenclature WHERE guid_1c = ?`);
  const categoryId = d.prepare(`SELECT id FROM category WHERE guid_1c = ?`);

  const insert = d.prepare(
    `INSERT INTO nomenclature
       (guid_1c, code_1c, name, full_name, category_id, manufacturer, brand, article,
        unit, description, weight_kg, dimensions, storage_requirements, lead_time_days,
        min_order_qty, is_orderable, content_status, is_published, source, source_hash, synced_at)
     VALUES (@guid, @code, @name, @fullName, @categoryId, @manufacturer, @brand, @article,
             @unit, @description, @weightKg, @dimensions, @storage, @leadTime,
             @minQty, @orderable, 'approved', 1, '1c', @hash, datetime('now'))`,
  );

  /**
   * Обновление НЕ затирает поля, которых в 1С нет и которые ведутся в
   * Платформе (storage_requirements, lead_time_days, min_order_qty).
   * COALESCE берёт значение из 1С только когда оно там появилось.
   */
  const update = d.prepare(
    `UPDATE nomenclature SET
        code_1c = @code,
        name = @name,
        full_name = @fullName,
        category_id = COALESCE(@categoryId, category_id),
        manufacturer = COALESCE(@manufacturer, manufacturer),
        brand = COALESCE(@brand, brand),
        article = COALESCE(@article, article),
        unit = COALESCE(@unit, unit),
        description = COALESCE(@description, description),
        weight_kg = COALESCE(@weightKg, weight_kg),
        dimensions = COALESCE(@dimensions, dimensions),
        storage_requirements = COALESCE(@storage, storage_requirements),
        lead_time_days = COALESCE(@leadTime, lead_time_days),
        min_order_qty = COALESCE(@minQty, min_order_qty),
        is_orderable = @orderable,
        source_hash = @hash,
        synced_at = datetime('now'),
        updated_at = datetime('now')
      WHERE id = @id`,
  );

  const delAttrs = d.prepare(`DELETE FROM nomenclature_attribute WHERE nomenclature_id = ?`);
  const insAttr = d.prepare(
    `INSERT INTO nomenclature_attribute (nomenclature_id, attr_key, value_text, value_num)
     VALUES (?, ?, ?, ?)`,
  );
  const delImages = d.prepare(`DELETE FROM nomenclature_image WHERE nomenclature_id = ?`);
  const insImage = d.prepare(
    `INSERT INTO nomenclature_image (nomenclature_id, url, is_primary, sort_order) VALUES (?, ?, ?, ?)`,
  );
  const delDocs = d.prepare(`DELETE FROM nomenclature_document WHERE nomenclature_id = ?`);
  const insDoc = d.prepare(
    `INSERT INTO nomenclature_document (nomenclature_id, doc_type, title, url, issued_at, valid_until)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const apply = d.transaction((batch: RawNomenclature[]) => {
    for (const item of batch) {
      const hash = hashItem(item);
      const existing = findByGuid.get(item.guid) as
        | { id: number; source_hash: string | null }
        | undefined;

      if (existing && existing.source_hash === hash) {
        skipped += 1;
        continue;
      }

      const cat = item.categoryGuid
        ? (categoryId.get(item.categoryGuid) as { id: number } | undefined)
        : undefined;

      const params = {
        guid: item.guid,
        code: item.code ?? null,
        name: item.name,
        fullName: item.fullName ?? null,
        categoryId: cat?.id ?? null,
        manufacturer: item.manufacturer ?? null,
        brand: item.brand ?? null,
        article: item.article ?? null,
        unit: item.unit ?? 'шт.',
        description: item.description ?? null,
        weightKg: item.weightKg ?? null,
        dimensions: item.dimensions ?? null,
        storage: item.storageRequirements ?? null,
        leadTime: item.leadTimeDays ?? null,
        minQty: item.minOrderQty ?? null,
        orderable: item.isOrderable === false ? 0 : 1,
        hash,
      };

      let id: number;
      if (existing) {
        update.run({ ...params, id: existing.id });
        id = existing.id;
        updated += 1;
      } else {
        id = Number(insert.run(params).lastInsertRowid);
        created += 1;
      }

      if (item.attributes) {
        delAttrs.run(id);
        for (const [key, value] of Object.entries(item.attributes)) {
          if (value === null || value === undefined) continue;
          insAttr.run(id, key, typeof value === 'number' ? String(value) : value,
            typeof value === 'number' ? value : null);
        }
      }
      if (item.images?.length) {
        delImages.run(id);
        item.images.forEach((url, i) => insImage.run(id, url, i === 0 ? 1 : 0, i));
      }
      if (item.documents?.length) {
        delDocs.run(id);
        for (const doc of item.documents)
          insDoc.run(id, doc.docType, doc.title, doc.url, doc.issuedAt ?? null, doc.validUntil ?? null);
      }
    }
  });

  // Батчами, чтобы не держать одну гигантскую транзакцию на 10 000+ записей.
  const BATCH = 500;
  for (let i = 0; i < rows.length; i += BATCH) apply(rows.slice(i, i + BATCH));

  rebuildSearchIndex();
  return { created, updated, skipped };
}

/** Перестроение полнотекстового индекса (ТЗ FR-09). */
export function rebuildSearchIndex(): void {
  const d = db();
  // Индекс объявлен как contentless (content=''), поэтому обычный DELETE к нему
  // неприменим — очистка выполняется служебной командой FTS5.
  d.exec(`INSERT INTO nomenclature_fts (nomenclature_fts) VALUES ('delete-all')`);
  d.exec(`
    INSERT INTO nomenclature_fts (rowid, name, article, code_1c, manufacturer, brand, category_name, attrs)
    SELECT n.id,
           n.name,
           COALESCE(n.article, ''),
           COALESCE(n.code_1c, ''),
           COALESCE(n.manufacturer, ''),
           COALESCE(n.brand, ''),
           COALESCE(c.name, ''),
           COALESCE((SELECT group_concat(a.value_text, ' ')
                       FROM nomenclature_attribute a
                      WHERE a.nomenclature_id = n.id), '')
      FROM nomenclature n
      LEFT JOIN category c ON c.id = n.category_id
  `);
}

// --- количественные данные ----------------------------------------------------

function syncStock(rows: Awaited<ReturnType<ReturnType<typeof getAdapter>['fetchStock']>>) {
  const d = db();
  const nomByGuid = new Map(
    (d.prepare(`SELECT id, guid_1c FROM nomenclature WHERE guid_1c IS NOT NULL`).all() as Array<{
      id: number;
      guid_1c: string;
    }>).map((r) => [r.guid_1c, r.id]),
  );
  const whByGuid = new Map(
    (d.prepare(`SELECT id, guid_1c FROM warehouse WHERE guid_1c IS NOT NULL`).all() as Array<{
      id: number;
      guid_1c: string;
    }>).map((r) => [r.guid_1c, r.id]),
  );

  const upsert = d.prepare(
    `INSERT INTO stock_balance (nomenclature_id, warehouse_id, qty_total, qty_reserved_1c, cell, synced_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(nomenclature_id, warehouse_id) DO UPDATE SET
       qty_total       = excluded.qty_total,
       qty_reserved_1c = excluded.qty_reserved_1c,
       cell            = COALESCE(excluded.cell, stock_balance.cell),
       synced_at       = excluded.synced_at`,
  );

  let updated = 0;
  let skipped = 0;

  immediateTransaction(() => {
    // Полная перезагрузка остатков: позиции, пропавшие из выгрузки, обнуляются,
    // иначе на витрине останется «фантомный» остаток.
    d.prepare(`UPDATE stock_balance SET qty_total = 0, qty_reserved_1c = 0`).run();

    for (const s of rows) {
      const nomId = nomByGuid.get(s.nomenclatureGuid);
      const whId = whByGuid.get(s.warehouseGuid);
      if (!nomId || !whId) {
        skipped += 1;
        continue;
      }
      upsert.run(nomId, whId, s.qtyTotal, s.qtyReserved ?? 0, s.cell ?? null);
      updated += 1;
    }

    // Строки с нулевым остатком и без резервов не нужны на витрине.
    d.prepare(
      `DELETE FROM stock_balance
        WHERE qty_total = 0 AND qty_reserved_1c = 0
          AND NOT EXISTS (
            SELECT 1 FROM reservation_request r
             WHERE r.nomenclature_id = stock_balance.nomenclature_id
               AND r.warehouse_id    = stock_balance.warehouse_id
               AND r.status IN ('confirmed','issued'))`,
    ).run();
  });

  return { created: 0, updated, skipped };
}

function syncIncoming(rows: Awaited<ReturnType<ReturnType<typeof getAdapter>['fetchIncoming']>>) {
  const d = db();
  const nomByGuid = new Map(
    (d.prepare(`SELECT id, guid_1c FROM nomenclature WHERE guid_1c IS NOT NULL`).all() as Array<{
      id: number;
      guid_1c: string;
    }>).map((r) => [r.guid_1c, r.id]),
  );
  const whByGuid = new Map(
    (d.prepare(`SELECT id, guid_1c FROM warehouse WHERE guid_1c IS NOT NULL`).all() as Array<{
      id: number;
      guid_1c: string;
    }>).map((r) => [r.guid_1c, r.id]),
  );

  const insert = d.prepare(
    `INSERT INTO stock_incoming
       (nomenclature_id, warehouse_id, qty, expected_date, doc_number_1c, supplier_name, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  );

  let created = 0;
  let skipped = 0;

  d.transaction(() => {
    d.prepare(`DELETE FROM stock_incoming`).run();
    for (const i of rows) {
      const nomId = nomByGuid.get(i.nomenclatureGuid);
      const whId = whByGuid.get(i.warehouseGuid);
      if (!nomId || !whId) {
        skipped += 1;
        continue;
      }
      insert.run(nomId, whId, i.qty, i.expectedDate ?? null, i.docNumber ?? null, i.supplierName ?? null);
      created += 1;
    }
  })();

  return { created, updated: 0, skipped };
}

// --- вспомогательное ----------------------------------------------------------

function count(table: string): number {
  return (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

/** Хеш исходной записи: позволяет пропускать неизменившиеся карточки. */
function hashItem(item: RawNomenclature): string {
  const payload = JSON.stringify([
    item.code,
    item.name,
    item.fullName,
    item.categoryGuid,
    item.article,
    item.unit,
    item.manufacturer,
    item.brand,
    item.description,
    item.weightKg,
    item.dimensions,
    item.storageRequirements,
    item.leadTimeDays,
    item.minOrderQty,
    item.isOrderable,
    item.attributes,
    item.images,
    item.documents,
  ]);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
