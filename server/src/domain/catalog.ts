/**
 * Каталог и витрина остатков (ТЗ п. 7, FR-02, FR-09, п. 22.3).
 *
 * Запрос собирается динамически, но все пользовательские значения передаются
 * только через параметры подготовленного выражения — конкатенации данных в SQL
 * нет нигде (ТЗ п. 14).
 */

import { db } from '../db/index.ts';

export interface CatalogQuery {
  q?: string;
  categoryId?: number;
  warehouseId?: number;
  /** in_stock | partial | transit | order — статус доступности. */
  availability?: string[];
  manufacturer?: string[];
  minFree?: number;
  maxFree?: number;
  onlyFree?: boolean;
  onlyOrderable?: boolean;
  /** Фильтры по характеристикам: { color: ['графит'], dn: ['50'] } */
  attributes?: Record<string, string[]>;
  sort?: 'relevance' | 'name' | 'free_desc' | 'total_desc' | 'code';
  page?: number;
  pageSize?: number;
}

export interface CatalogItem {
  id: number;
  code_1c: string | null;
  name: string;
  article: string | null;
  unit: string;
  manufacturer: string | null;
  brand: string | null;
  category_id: number | null;
  category_name: string | null;
  category_path_names: string | null;
  lead_time_days: number | null;
  min_order_qty: number | null;
  is_orderable: number;
  storage_requirements: string | null;
  qty_total: number;
  qty_reserved: number;
  qty_free: number;
  qty_incoming: number;
  nearest_expected: string | null;
  warehouses: string | null;
  image_url: string | null;
  availability: string;
}

/**
 * Экранирование пользовательского запроса для FTS5.
 * Каждое слово оборачивается в кавычки и получает префиксный поиск,
 * поэтому спецсимволы MATCH-синтаксиса не могут изменить смысл запроса.
 */
export function toFtsQuery(raw: string): string | null {
  const terms = raw
    .toLowerCase()
    .split(/[^\p{L}\p{N}._-]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

function availabilityExpression(): string {
  // Классификация витрины: в наличии / частично / в пути / под заказ.
  return `
    CASE
      WHEN COALESCE(s.qty_free, 0) > 0 AND COALESCE(s.qty_free, 0) >= COALESCE(s.qty_total, 0) * 0.25
        THEN 'in_stock'
      WHEN COALESCE(s.qty_free, 0) > 0 THEN 'partial'
      WHEN COALESCE(s.qty_incoming, 0) > 0 THEN 'transit'
      ELSE 'order'
    END`;
}

export function searchCatalog(query: CatalogQuery): {
  items: CatalogItem[];
  total: number;
  page: number;
  pageSize: number;
} {
  const d = db();
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 24));

  const joins: string[] = [];
  const where: string[] = ['n.is_published = 1'];
  const params: Record<string, unknown> = {};

  /**
   * Полнотекстовый отбор подключается по-разному в двух запросах — это не
   * дублирование, а обход поведения планировщика SQLite:
   *
   *   — при подсчёте общего числа результатов соединение с виртуальной
   *     таблицей FTS5 заставляет её материализоваться, и COUNT замедляется
   *     примерно в 35 раз (880 мс против 24 мс на каталоге в 10 000 позиций).
   *     Поэтому здесь используется подзапрос IN (SELECT rowid ...);
   *
   *   — при выборке страницы нужен вес bm25 для сортировки по релевантности,
   *     поэтому подключается соединение с ранжированным подзапросом. Из-за
   *     LIMIT оно обходится дёшево.
   */
  const ftsQuery = query.q ? toFtsQuery(query.q) : null;
  if (ftsQuery) params.fts = ftsQuery;

  const ftsCountCondition = ftsQuery
    ? `n.id IN (SELECT rowid FROM nomenclature_fts WHERE nomenclature_fts MATCH @fts)`
    : null;
  const ftsRankJoin = ftsQuery
    ? `JOIN (SELECT rowid AS rid, rank AS rank_score
               FROM nomenclature_fts WHERE nomenclature_fts MATCH @fts) fr ON fr.rid = n.id`
    : null;

  if (query.categoryId) {
    // Материализованный путь: одна категория выбирает всё своё поддерево.
    where.push(
      `n.category_id IN (SELECT id FROM category
                          WHERE id = @categoryId
                             OR path LIKE (SELECT path FROM category WHERE id = @categoryId) || '%')`,
    );
    params.categoryId = query.categoryId;
  }

  if (query.warehouseId) {
    where.push(
      `EXISTS (SELECT 1 FROM v_stock_free vf
                WHERE vf.nomenclature_id = n.id AND vf.warehouse_id = @warehouseId
                  AND vf.qty_total > 0)`,
    );
    params.warehouseId = query.warehouseId;
  }

  if (query.manufacturer?.length) {
    const keys = query.manufacturer.map((_, i) => `@mf${i}`);
    query.manufacturer.forEach((value, i) => {
      params[`mf${i}`] = value;
    });
    where.push(`n.manufacturer IN (${keys.join(',')})`);
  }

  if (query.onlyOrderable) where.push('n.is_orderable = 1');
  if (query.onlyFree) where.push('COALESCE(s.qty_free, 0) > 0');
  if (query.minFree !== undefined) {
    where.push('COALESCE(s.qty_free, 0) >= @minFree');
    params.minFree = query.minFree;
  }
  if (query.maxFree !== undefined) {
    where.push('COALESCE(s.qty_free, 0) <= @maxFree');
    params.maxFree = query.maxFree;
  }

  if (query.availability?.length) {
    const keys = query.availability.map((_, i) => `@av${i}`);
    query.availability.forEach((value, i) => {
      params[`av${i}`] = value;
    });
    where.push(`${availabilityExpression()} IN (${keys.join(',')})`);
  }

  // Фильтры по характеристикам: каждый ключ — отдельный EXISTS (логика И).
  if (query.attributes) {
    let idx = 0;
    for (const [key, values] of Object.entries(query.attributes)) {
      if (!values?.length) continue;
      const keyParam = `ak${idx}`;
      const valueKeys = values.map((_, i) => `@av${idx}_${i}`);
      params[keyParam] = key;
      values.forEach((value, i) => {
        params[`av${idx}_${i}`] = value;
      });
      where.push(
        `EXISTS (SELECT 1 FROM nomenclature_attribute a
                  WHERE a.nomenclature_id = n.id
                    AND a.attr_key = @${keyParam}
                    AND a.value_text IN (${valueKeys.join(',')}))`,
      );
      idx += 1;
    }
  }

  // Соединение с v_stock_summary требует агрегации по всем остаткам, поэтому
  // для подсчёта количества результатов оно подключается только тогда, когда
  // от него действительно зависит отбор.
  const countNeedsStock =
    query.onlyFree === true ||
    query.minFree !== undefined ||
    query.maxFree !== undefined ||
    Boolean(query.availability?.length);

  const stockJoin = 'LEFT JOIN v_stock_summary s ON s.nomenclature_id = n.id';

  const orderBy =
    query.sort === 'name'
      ? 'n.name COLLATE NOCASE ASC'
      : query.sort === 'free_desc'
        ? 'COALESCE(s.qty_free, 0) DESC, n.name ASC'
        : query.sort === 'total_desc'
          ? 'COALESCE(s.qty_total, 0) DESC, n.name ASC'
          : query.sort === 'code'
            ? 'n.code_1c ASC'
            : ftsQuery
              ? 'rank_score ASC'
              : 'COALESCE(s.qty_free, 0) DESC, n.name ASC';

  const countWhere = ftsCountCondition ? [...where, ftsCountCondition] : where;

  const countBase = `
    FROM nomenclature n
    ${countNeedsStock ? stockJoin : ''}
    ${joins.join('\n')}
    WHERE ${countWhere.join(' AND ')}
  `;

  const base = `
    FROM nomenclature n
    ${stockJoin}
    LEFT JOIN category c ON c.id = n.category_id
    ${ftsRankJoin ?? ''}
    ${joins.join('\n')}
    WHERE ${where.join(' AND ')}
  `;

  const total = (
    d.prepare(`SELECT COUNT(*) AS n ${countBase}`).get(params) as { n: number }
  ).n;

  const items = d
    .prepare(
      `SELECT n.id, n.code_1c, n.name, n.article, n.unit, n.manufacturer, n.brand,
              n.category_id, c.name AS category_name,
              n.lead_time_days, n.min_order_qty, n.is_orderable, n.storage_requirements,
              COALESCE(s.qty_total, 0)     AS qty_total,
              COALESCE(s.qty_reserved, 0)  AS qty_reserved,
              COALESCE(s.qty_free, 0)      AS qty_free,
              COALESCE(s.qty_incoming, 0)  AS qty_incoming,
              s.nearest_expected,
              (SELECT group_concat(w.name, ' · ')
                 FROM v_stock_free vf JOIN warehouse w ON w.id = vf.warehouse_id
                WHERE vf.nomenclature_id = n.id AND vf.qty_total > 0) AS warehouses,
              (SELECT url FROM nomenclature_image i
                WHERE i.nomenclature_id = n.id ORDER BY i.is_primary DESC, i.sort_order LIMIT 1) AS image_url,
              ${availabilityExpression()} AS availability,
              NULL AS category_path_names
         ${base}
        ORDER BY ${orderBy}
        LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as CatalogItem[];

  return { items, total, page, pageSize };
}

/** Карточка позиции со всеми реквизитами ТЗ п. 22.3. */
export function getNomenclature(id: number): unknown {
  const d = db();
  const item = d
    .prepare(
      `SELECT n.*, c.name AS category_name, c.path AS category_path,
              COALESCE(s.qty_total, 0)    AS qty_total,
              COALESCE(s.qty_reserved, 0) AS qty_reserved,
              COALESCE(s.qty_free, 0)     AS qty_free,
              COALESCE(s.qty_incoming, 0) AS qty_incoming,
              s.nearest_expected,
              ${availabilityExpression()} AS availability
         FROM nomenclature n
         LEFT JOIN v_stock_summary s ON s.nomenclature_id = n.id
         LEFT JOIN category c ON c.id = n.category_id
        WHERE n.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!item) return null;

  // Хлебные крошки из материализованного пути.
  const path = String(item.category_path ?? '');
  const ids = path.split('/').filter(Boolean).map(Number);
  const breadcrumbs = ids.length
    ? (d
        .prepare(
          `SELECT id, name FROM category WHERE id IN (${ids.map(() => '?').join(',')})
            ORDER BY depth`,
        )
        .all(...ids) as Array<{ id: number; name: string }>)
    : [];

  // Остатки по каждому складу: общий, свободный, зарезервированный (п. 22.3).
  const stock = d
    .prepare(
      `SELECT w.id AS warehouse_id, w.name AS warehouse_name, w.ownership,
              vf.qty_total, vf.qty_reserved, vf.qty_reserved_portal, vf.qty_free,
              vf.cell, vf.synced_at
         FROM v_stock_free vf
         JOIN warehouse w ON w.id = vf.warehouse_id
        WHERE vf.nomenclature_id = ?
        ORDER BY vf.qty_free DESC`,
    )
    .all(id);

  const incoming = d
    .prepare(
      `SELECT i.qty, i.expected_date, i.doc_number_1c, i.supplier_name, w.name AS warehouse_name
         FROM stock_incoming i JOIN warehouse w ON w.id = i.warehouse_id
        WHERE i.nomenclature_id = ?
        ORDER BY i.expected_date`,
    )
    .all(id);

  const attributes = d
    .prepare(
      `SELECT a.attr_key, a.value_text, a.value_num,
              COALESCE(ca.attr_name, a.attr_key) AS attr_name,
              ca.unit
         FROM nomenclature_attribute a
         LEFT JOIN category_attribute ca
                ON ca.attr_key = a.attr_key
               AND ca.category_id = (SELECT category_id FROM nomenclature WHERE id = a.nomenclature_id)
        WHERE a.nomenclature_id = ?
        ORDER BY COALESCE(ca.sort_order, 99), a.attr_key`,
    )
    .all(id);

  const documents = d
    .prepare(`SELECT * FROM nomenclature_document WHERE nomenclature_id = ? ORDER BY doc_type`)
    .all(id);
  const images = d
    .prepare(
      `SELECT url, is_primary FROM nomenclature_image WHERE nomenclature_id = ?
        ORDER BY is_primary DESC, sort_order`,
    )
    .all(id);

  const analogs = d
    .prepare(
      `SELECT n.id, n.name, n.article, l.link_type,
              COALESCE(s.qty_free, 0) AS qty_free, n.unit
         FROM nomenclature_link l
         JOIN nomenclature n ON n.id = l.linked_id
         LEFT JOIN v_stock_summary s ON s.nomenclature_id = n.id
        WHERE l.nomenclature_id = ?`,
    )
    .all(id);

  const offers = d
    .prepare(
      `SELECT o.*, sup.name AS supplier_name_ref
         FROM supplier_offer o JOIN supplier sup ON sup.id = o.supplier_id
        WHERE o.nomenclature_id = ?
        ORDER BY o.price`,
    )
    .all(id);

  // Статусы заявок и история по позиции (ТЗ п. 22.3).
  const requests = d
    .prepare(
      `SELECT r.id, r.number, r.kind, r.status, r.qty, r.reserve_until, r.created_at,
              w.name AS warehouse_name, o.code AS oks_code, o.name AS oks_name,
              u.full_name AS responsible_name
         FROM reservation_request r
         JOIN warehouse w ON w.id = r.warehouse_id
         LEFT JOIN oks o ON o.id = r.oks_id
         LEFT JOIN app_user u ON u.id = r.responsible_id
        WHERE r.nomenclature_id = ?
        ORDER BY r.created_at DESC
        LIMIT 50`,
    )
    .all(id);

  const history = d
    .prepare(
      `SELECT e.at, e.from_status, e.to_status, e.comment,
              r.number, u.full_name AS actor_name
         FROM reservation_event e
         JOIN reservation_request r ON r.id = e.request_id
         LEFT JOIN app_user u ON u.id = e.actor_id
        WHERE r.nomenclature_id = ?
        ORDER BY e.at DESC, e.id DESC
        LIMIT 100`,
    )
    .all(id);

  return {
    ...item,
    breadcrumbs,
    stock,
    incoming,
    attributes,
    documents,
    images,
    analogs,
    offers,
    requests,
    history,
  };
}

/** Дерево категорий с количеством позиций. */
export function categoryTree(): unknown[] {
  return db()
    .prepare(
      `SELECT c.id, c.parent_id, c.name, c.depth, c.path,
              (SELECT COUNT(*) FROM nomenclature n
                WHERE n.is_published = 1
                  AND n.category_id IN (SELECT id FROM category c2
                                         WHERE c2.id = c.id OR c2.path LIKE c.path || '%')
              ) AS item_count
         FROM category c
        ORDER BY c.path`,
    )
    .all();
}

/** Значения характеристик для фасетных фильтров в пределах текущей выборки. */
export function attributeFacets(categoryId?: number): unknown[] {
  const d = db();
  const params: unknown[] = [];
  let scope = '';
  if (categoryId) {
    scope = `AND n.category_id IN (SELECT id FROM category
                                    WHERE id = ? OR path LIKE (SELECT path FROM category WHERE id = ?) || '%')`;
    params.push(categoryId, categoryId);
  }

  return d
    .prepare(
      `SELECT a.attr_key,
              COALESCE(ca.attr_name, a.attr_key) AS attr_name,
              ca.unit,
              a.value_text AS value,
              COUNT(*) AS n
         FROM nomenclature_attribute a
         JOIN nomenclature n ON n.id = a.nomenclature_id AND n.is_published = 1
         LEFT JOIN category_attribute ca
                ON ca.attr_key = a.attr_key AND ca.category_id = n.category_id
        WHERE a.value_text IS NOT NULL ${scope}
        GROUP BY a.attr_key, a.value_text
       HAVING n > 0
        ORDER BY a.attr_key, n DESC`,
    )
    .all(...params);
}

export function manufacturerFacets(): unknown[] {
  return db()
    .prepare(
      `SELECT manufacturer AS value, COUNT(*) AS n
         FROM nomenclature
        WHERE is_published = 1 AND manufacturer IS NOT NULL
        GROUP BY manufacturer ORDER BY n DESC`,
    )
    .all();
}

/** Сводные показатели витрины (ТЗ п. 13). */
export function stockKpis(warehouseId?: number): Record<string, number | string | null> {
  const d = db();
  const filter = warehouseId ? 'WHERE warehouse_id = ?' : '';
  const args = warehouseId ? [warehouseId] : [];

  const totals = d
    .prepare(
      `SELECT COALESCE(SUM(qty_total), 0)    AS qty_total,
              COALESCE(SUM(qty_reserved), 0) AS qty_reserved,
              COALESCE(SUM(qty_free), 0)     AS qty_free
         FROM v_stock_free ${filter}`,
    )
    .get(...args) as Record<string, number>;

  const incoming = d
    .prepare(
      `SELECT COALESCE(SUM(qty), 0) AS qty_incoming, MIN(expected_date) AS nearest
         FROM stock_incoming ${warehouseId ? 'WHERE warehouse_id = ?' : ''}`,
    )
    .get(...args) as { qty_incoming: number; nearest: string | null };

  const positions = d
    .prepare(`SELECT COUNT(*) AS n FROM nomenclature WHERE is_published = 1`)
    .get() as { n: number };

  const activeReservations = d
    .prepare(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT oks_id) AS oks_count
         FROM reservation_request WHERE status IN ('confirmed','issued')`,
    )
    .get() as { n: number; oks_count: number };

  const lastSync = d
    .prepare(`SELECT finished_at, status FROM sync_run ORDER BY id DESC LIMIT 1`)
    .get() as { finished_at: string | null; status: string } | undefined;

  return {
    ...totals,
    qty_incoming: incoming.qty_incoming,
    nearest_expected: incoming.nearest,
    positions: positions.n,
    active_reservations: activeReservations.n,
    oks_count: activeReservations.oks_count,
    last_sync_at: lastSync?.finished_at ?? null,
    last_sync_status: lastSync?.status ?? null,
  };
}
