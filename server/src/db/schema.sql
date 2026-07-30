-- =============================================================================
--  Логист Сити — схема данных Платформы
-- =============================================================================
--  Архитектурный принцип (ТЗ п. 22.4, 22.5):
--
--    * Первичные КОЛИЧЕСТВЕННЫЕ данные (поступление, движение, списание,
--      остатки) формируются в 1С и только загружаются сюда. Таблицы
--      stock_balance и stock_incoming пишутся ИСКЛЮЧИТЕЛЬНО процессом
--      синхронизации (integration/sync.ts). Никакого второго независимого
--      количественного учёта Платформа не ведёт.
--
--    * Свободный остаток НИГДЕ НЕ ХРАНИТСЯ. Он вычисляется как
--          свободный = остаток из 1С − подтверждённые активные резервы
--      (см. представление v_stock_free ниже). Это гарантирует, что расхождение
--      между «свободно» и «зарезервировано» физически невозможно.
--
--    * Платформа является системой-источником только для СВОИХ объектов:
--      заявок на резервирование/выдачу, их статусов, привязки к ОКС и истории.
-- =============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Справочники организации
-- ---------------------------------------------------------------------------

CREATE TABLE app_user (
  id            INTEGER PRIMARY KEY,
  login         TEXT NOT NULL UNIQUE,
  full_name     TEXT NOT NULL,
  position      TEXT,
  email         TEXT,
  -- ТЗ п. 5 + п. 22.6: initiator | buyer | manager | supplier | warehouse |
  -- admin | auditor | rp | gip | gap | rs | dlz
  role          TEXT NOT NULL,
  department    TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Объекты капитального строительства (ОКС) — ТЗ п. 22.3, 22.7
CREATE TABLE oks (
  id            INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  address       TEXT,
  rp_user_id    INTEGER REFERENCES app_user(id),   -- руководитель проекта
  gip_user_id   INTEGER REFERENCES app_user(id),   -- главный инженер проекта
  stage         TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1
);

-- Позиции ВОР / спецификации, к которым привязывается резерв (ТЗ п. 22.3)
CREATE TABLE vor_position (
  id            INTEGER PRIMARY KEY,
  oks_id        INTEGER NOT NULL REFERENCES oks(id),
  code          TEXT NOT NULL,
  name          TEXT NOT NULL,
  unit          TEXT,
  qty_planned   REAL,
  UNIQUE (oks_id, code)
);

-- ---------------------------------------------------------------------------
-- Каталог (ТЗ п. 7, п. 22.3)
-- ---------------------------------------------------------------------------

-- Иерархия категорий с заранее не ограниченной глубиной (ТЗ п. 7).
-- path — материализованный путь вида '/1/14/57/' для быстрой выборки поддерева.
CREATE TABLE category (
  id            INTEGER PRIMARY KEY,
  parent_id     INTEGER REFERENCES category(id),
  code_1c       TEXT UNIQUE,
  guid_1c       TEXT UNIQUE,
  name          TEXT NOT NULL,
  path          TEXT NOT NULL,
  depth         INTEGER NOT NULL DEFAULT 0,
  sort_order    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_category_parent ON category(parent_id);
CREATE INDEX ix_category_path   ON category(path);

-- Набор характеристик, зависящий от категории товара (ТЗ п. 7)
CREATE TABLE category_attribute (
  id            INTEGER PRIMARY KEY,
  category_id   INTEGER NOT NULL REFERENCES category(id) ON DELETE CASCADE,
  attr_key      TEXT NOT NULL,
  attr_name     TEXT NOT NULL,
  data_type     TEXT NOT NULL DEFAULT 'text',  -- text | number | bool | enum
  unit          TEXT,
  is_filterable INTEGER NOT NULL DEFAULT 1,
  is_required   INTEGER NOT NULL DEFAULT 0,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  UNIQUE (category_id, attr_key)
);

CREATE TABLE warehouse (
  id            INTEGER PRIMARY KEY,
  code_1c       TEXT UNIQUE,
  guid_1c       TEXT UNIQUE,
  name          TEXT NOT NULL,
  address       TEXT,
  -- раздельный учёт собственности (ТЗ п. 22.1)
  ownership     TEXT NOT NULL DEFAULT 'own',   -- own | customer | tolling (давальческое)
  is_active     INTEGER NOT NULL DEFAULT 1
);

-- Мастер-карточка номенклатуры (эталонная запись, ТЗ п. 7)
CREATE TABLE nomenclature (
  id                   INTEGER PRIMARY KEY,
  code_1c              TEXT UNIQUE,           -- номенклатурный код
  guid_1c              TEXT UNIQUE,           -- Ref_Key из 1С
  name                 TEXT NOT NULL,
  full_name            TEXT,
  category_id          INTEGER REFERENCES category(id),
  manufacturer         TEXT,
  brand                TEXT,
  article              TEXT,                  -- артикул
  unit                 TEXT NOT NULL DEFAULT 'шт.',
  description          TEXT,

  weight_kg            REAL,
  dimensions           TEXT,

  -- ТЗ п. 22.3
  storage_requirements TEXT,                  -- требования и ограничения по хранению
  lead_time_days       INTEGER,               -- нормативный срок поставки
  min_order_qty        REAL DEFAULT 1,        -- минимальная партия
  is_orderable         INTEGER NOT NULL DEFAULT 1,  -- доступна к заказу

  -- ТЗ п. 7: статусы качества контента и публикации
  content_status       TEXT NOT NULL DEFAULT 'draft',  -- draft | review | approved
  is_published         INTEGER NOT NULL DEFAULT 1,

  -- служебное: происхождение и контроль изменений мастер-данных
  source               TEXT NOT NULL DEFAULT '1c',     -- 1c | manual | import
  source_hash          TEXT,
  synced_at            TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_nom_category ON nomenclature(category_id);
CREATE INDEX ix_nom_article  ON nomenclature(article);
CREATE INDEX ix_nom_pub      ON nomenclature(is_published, category_id);

-- Значения характеристик (EAV: набор зависит от категории)
CREATE TABLE nomenclature_attribute (
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  attr_key        TEXT NOT NULL,
  value_text      TEXT,
  value_num       REAL,
  PRIMARY KEY (nomenclature_id, attr_key)
);
CREATE INDEX ix_nomattr_key ON nomenclature_attribute(attr_key, value_text);
CREATE INDEX ix_nomattr_num ON nomenclature_attribute(attr_key, value_num);

-- Фотографии (ТЗ п. 22.3). В демо-режиме генерируется SVG-плейсхолдер.
CREATE TABLE nomenclature_image (
  id              INTEGER PRIMARY KEY,
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  url             TEXT NOT NULL,
  is_primary      INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_nomimg ON nomenclature_image(nomenclature_id);

-- Ссылки на техническую документацию и сертификаты (ТЗ п. 7, 22.3)
CREATE TABLE nomenclature_document (
  id              INTEGER PRIMARY KEY,
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  doc_type        TEXT NOT NULL,   -- passport | certificate | drawing | instruction | declaration
  title           TEXT NOT NULL,
  url             TEXT NOT NULL,
  issued_at       TEXT,
  valid_until     TEXT,
  -- ссылка на карточку в Directum RX (ТЗ п. 10), если документ живёт там
  directum_id     TEXT
);
CREATE INDEX ix_nomdoc ON nomenclature_document(nomenclature_id);

-- Аналоги, заменители и связанные товары (ТЗ п. 7)
CREATE TABLE nomenclature_link (
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  linked_id       INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  link_type       TEXT NOT NULL,   -- analog | substitute | related | accessory
  PRIMARY KEY (nomenclature_id, linked_id, link_type)
);

-- Привязка одной мастер-карточки к нескольким предложениям
-- и артикулам поставщиков (ТЗ п. 7)
CREATE TABLE supplier (
  id            INTEGER PRIMARY KEY,
  inn           TEXT UNIQUE,
  name          TEXT NOT NULL,
  is_approved   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE supplier_offer (
  id              INTEGER PRIMARY KEY,
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  supplier_id     INTEGER NOT NULL REFERENCES supplier(id),
  supplier_article TEXT,
  supplier_name    TEXT,
  price           REAL,
  currency        TEXT DEFAULT 'RUB',
  lead_time_days  INTEGER,
  min_batch       REAL,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_offer_nom ON supplier_offer(nomenclature_id);

-- Полнотекстовый поиск (ТЗ FR-09).
-- unicode61 корректно приводит кириллицу к нижнему регистру.
CREATE VIRTUAL TABLE nomenclature_fts USING fts5(
  name, article, code_1c, manufacturer, brand, category_name, attrs,
  content = '',
  tokenize = "unicode61 remove_diacritics 2"
);

-- ---------------------------------------------------------------------------
-- Количественные данные из 1С — ТОЛЬКО загрузка, без ручного ввода (п. 22.4)
-- ---------------------------------------------------------------------------

CREATE TABLE stock_balance (
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  warehouse_id    INTEGER NOT NULL REFERENCES warehouse(id),
  qty_total       REAL NOT NULL DEFAULT 0,  -- общий остаток по данным 1С
  cell            TEXT,                     -- место хранения / ячейка
  -- «зарезервировано в 1С» — если учётная система сама ведёт резервы,
  -- эта величина учитывается при расчёте свободного остатка
  qty_reserved_1c REAL NOT NULL DEFAULT 0,
  synced_at       TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (nomenclature_id, warehouse_id)
);
CREATE INDEX ix_stock_wh ON stock_balance(warehouse_id);

-- Количество в пути и ожидаемая дата поступления (ТЗ п. 22.3)
CREATE TABLE stock_incoming (
  id              INTEGER PRIMARY KEY,
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id) ON DELETE CASCADE,
  warehouse_id    INTEGER NOT NULL REFERENCES warehouse(id),
  qty             REAL NOT NULL,
  expected_date   TEXT,
  doc_number_1c   TEXT,
  supplier_name   TEXT,
  synced_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_incoming_nom ON stock_incoming(nomenclature_id);

-- ---------------------------------------------------------------------------
-- Заявки на резервирование / выдачу — Платформа является системой-источником
-- (ТЗ п. 22.7)
-- ---------------------------------------------------------------------------

CREATE TABLE reservation_request (
  id               INTEGER PRIMARY KEY,
  number           TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL,   -- reserve | issue | shipment
  status           TEXT NOT NULL,   -- draft|submitted|confirmed|issued|closed|rejected|cancelled|expired

  nomenclature_id  INTEGER NOT NULL REFERENCES nomenclature(id),
  warehouse_id     INTEGER NOT NULL REFERENCES warehouse(id),
  qty              REAL NOT NULL CHECK (qty > 0),

  -- обязательные реквизиты подтверждённого резерва (ТЗ п. 22.7)
  oks_id           INTEGER REFERENCES oks(id),
  vor_position_id  INTEGER REFERENCES vor_position(id),
  reserve_until    TEXT,
  responsible_id   INTEGER REFERENCES app_user(id),

  required_date    TEXT,
  purpose          TEXT,

  created_by       INTEGER NOT NULL REFERENCES app_user(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  confirmed_at     TEXT,
  confirmed_by     INTEGER REFERENCES app_user(id),
  closed_at        TEXT,
  reject_reason    TEXT,

  -- ТЗ п. 22.7: резерв считается подтверждённым только при указании
  -- ОКС, количества, срока резерва и ответственного лица.
  -- Ограничение делает нарушение этого правила физически невозможным.
  CHECK (
    status NOT IN ('confirmed', 'issued', 'closed')
    OR (oks_id IS NOT NULL AND reserve_until IS NOT NULL AND responsible_id IS NOT NULL)
  )
);
CREATE INDEX ix_req_status ON reservation_request(status);
CREATE INDEX ix_req_nom    ON reservation_request(nomenclature_id, warehouse_id, status);
CREATE INDEX ix_req_oks    ON reservation_request(oks_id);
CREATE INDEX ix_req_author ON reservation_request(created_by);

-- История резервирования, выдачи и изменения статуса (ТЗ п. 22.3).
-- Только добавление: изменение и удаление запрещены триггерами ниже.
CREATE TABLE reservation_event (
  id             INTEGER PRIMARY KEY,
  request_id     INTEGER NOT NULL REFERENCES reservation_request(id) ON DELETE CASCADE,
  at             TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id       INTEGER REFERENCES app_user(id),
  from_status    TEXT,
  to_status      TEXT NOT NULL,
  comment        TEXT,
  payload        TEXT
);
CREATE INDEX ix_revent_req ON reservation_event(request_id, at);

CREATE TRIGGER trg_reservation_event_no_update
BEFORE UPDATE ON reservation_event
BEGIN
  SELECT RAISE(ABORT, 'История заявок неизменяема (ТЗ п. 22.3)');
END;

CREATE TRIGGER trg_reservation_event_no_delete
BEFORE DELETE ON reservation_event
BEGIN
  SELECT RAISE(ABORT, 'История заявок неизменяема (ТЗ п. 22.3)');
END;

-- ---------------------------------------------------------------------------
-- Заказ (потребность), уходящий в 1С — базовый сценарий Заказчика
-- ---------------------------------------------------------------------------

CREATE TABLE purchase_order (
  id             INTEGER PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL,  -- draft|submitted|approved|sent_to_1c|accepted_1c|failed|cancelled
  oks_id         INTEGER REFERENCES oks(id),
  required_date  TEXT,
  comment        TEXT,
  created_by     INTEGER NOT NULL REFERENCES app_user(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at        TEXT,
  -- реквизиты созданного в 1С документа
  doc_number_1c  TEXT,
  doc_guid_1c    TEXT,
  last_error     TEXT
);
CREATE INDEX ix_order_status ON purchase_order(status);

CREATE TABLE purchase_order_line (
  id              INTEGER PRIMARY KEY,
  order_id        INTEGER NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  nomenclature_id INTEGER NOT NULL REFERENCES nomenclature(id),
  warehouse_id    INTEGER REFERENCES warehouse(id),
  qty             REAL NOT NULL CHECK (qty > 0),
  vor_position_id INTEGER REFERENCES vor_position(id),
  comment         TEXT
);
CREATE INDEX ix_orderline ON purchase_order_line(order_id);

-- ---------------------------------------------------------------------------
-- Интеграция: журнал обмена и сеансы синхронизации (ТЗ п. 10)
-- ---------------------------------------------------------------------------

CREATE TABLE sync_run (
  id            INTEGER PRIMARY KEY,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT,
  adapter       TEXT NOT NULL,     -- mock | odata | http
  profile       TEXT,              -- профиль соответствия (ut11 / erp2 / ...)
  mode          TEXT NOT NULL,     -- full | delta
  scope         TEXT,              -- какие сущности синхронизировались
  status        TEXT NOT NULL,     -- running | ok | partial | error
  stats         TEXT,              -- JSON: сколько создано/обновлено/пропущено
  error         TEXT
);

-- Журнал обмена: каждая операция с 1С, с возможностью повторной отправки
-- и мониторингом ошибок (ТЗ п. 10).
CREATE TABLE exchange_journal (
  id             INTEGER PRIMARY KEY,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  sync_run_id    INTEGER REFERENCES sync_run(id),
  direction      TEXT NOT NULL,   -- in (из 1С) | out (в 1С)
  operation      TEXT NOT NULL,   -- fetch_nomenclature | push_order | ...
  entity         TEXT,
  entity_id      TEXT,
  -- ключ идемпотентности: повтор с тем же ключом не создаёт дубль в 1С
  idempotency_key TEXT UNIQUE,
  status         TEXT NOT NULL,   -- pending | ok | error | retrying | dead
  attempt        INTEGER NOT NULL DEFAULT 0,
  max_attempts   INTEGER NOT NULL DEFAULT 5,
  next_retry_at  TEXT,
  request_body   TEXT,
  response_body  TEXT,
  http_status    INTEGER,
  duration_ms    INTEGER,
  error          TEXT
);
CREATE INDEX ix_ex_status ON exchange_journal(status, next_retry_at);
CREATE INDEX ix_ex_entity ON exchange_journal(entity, entity_id);
CREATE INDEX ix_ex_created ON exchange_journal(created_at DESC);

-- Сохранённые результаты обследования 1С (см. integration/onec/discovery.ts)
CREATE TABLE onec_probe (
  id            INTEGER PRIMARY KEY,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  base_url      TEXT,
  detected      TEXT,      -- JSON: найденные наборы сущностей и поля
  best_profile  TEXT,
  confidence    REAL,
  report        TEXT       -- JSON: отчёт о покрытии обязательных полей
);

-- ---------------------------------------------------------------------------
-- Аудит (ТЗ FR-11, п. 14): неизменяемый журнал значимых действий
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id    INTEGER REFERENCES app_user(id),
  actor_login TEXT,
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  ip          TEXT,
  details     TEXT
);
CREATE INDEX ix_audit_at     ON audit_log(at DESC);
CREATE INDEX ix_audit_entity ON audit_log(entity, entity_id);

CREATE TRIGGER trg_audit_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'Журнал аудита неизменяем (ТЗ FR-11)');
END;

CREATE TRIGGER trg_audit_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'Журнал аудита неизменяем (ТЗ FR-11)');
END;

-- ---------------------------------------------------------------------------
-- Представления: свободный остаток вычисляется, а не хранится (п. 22.4/22.5)
-- ---------------------------------------------------------------------------

-- Активные обязательства Платформы по каждой паре (номенклатура, склад).
-- Резерв считается занимающим остаток только в статусах confirmed / issued.
CREATE VIEW v_active_reservations AS
SELECT
  nomenclature_id,
  warehouse_id,
  SUM(qty) AS qty_reserved_portal
FROM reservation_request
WHERE status IN ('confirmed', 'issued')
GROUP BY nomenclature_id, warehouse_id;

CREATE VIEW v_stock_free AS
SELECT
  sb.nomenclature_id,
  sb.warehouse_id,
  sb.qty_total,
  sb.qty_reserved_1c,
  COALESCE(ar.qty_reserved_portal, 0)                        AS qty_reserved_portal,
  sb.qty_reserved_1c + COALESCE(ar.qty_reserved_portal, 0)   AS qty_reserved,
  MAX(0, sb.qty_total - sb.qty_reserved_1c
         - COALESCE(ar.qty_reserved_portal, 0))              AS qty_free,
  sb.cell,
  sb.synced_at
FROM stock_balance sb
LEFT JOIN v_active_reservations ar
  ON ar.nomenclature_id = sb.nomenclature_id
 AND ar.warehouse_id    = sb.warehouse_id;

-- Сводка по номенклатуре: общий / свободный / зарезервированный / в пути
CREATE VIEW v_stock_summary AS
SELECT
  n.id AS nomenclature_id,
  COALESCE(f.qty_total, 0)      AS qty_total,
  COALESCE(f.qty_reserved, 0)   AS qty_reserved,
  COALESCE(f.qty_free, 0)       AS qty_free,
  COALESCE(i.qty_incoming, 0)   AS qty_incoming,
  i.nearest_expected
FROM nomenclature n
LEFT JOIN (
  SELECT nomenclature_id,
         SUM(qty_total)    AS qty_total,
         SUM(qty_reserved) AS qty_reserved,
         SUM(qty_free)     AS qty_free
  FROM v_stock_free GROUP BY nomenclature_id
) f ON f.nomenclature_id = n.id
LEFT JOIN (
  SELECT nomenclature_id,
         SUM(qty)          AS qty_incoming,
         MIN(expected_date) AS nearest_expected
  FROM stock_incoming GROUP BY nomenclature_id
) i ON i.nomenclature_id = n.id;
