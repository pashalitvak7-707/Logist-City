/**
 * Наполнение справочников, которые ведутся на стороне Платформы, а не в 1С:
 * пользователи и роли, объекты капитального строительства, позиции ВОР,
 * поставщики, схемы характеристик категорий.
 *
 * Количественные данные здесь НЕ создаются — они приходят только из
 * синхронизации (ТЗ п. 22.4).
 */

import { db } from './index.ts';
import { changeStatus, confirmReservation, createRequest } from '../domain/reservations.ts';

const USERS: Array<{
  login: string;
  full_name: string;
  position: string;
  role: string;
  department: string;
}> = [
  { login: 'gubarev', full_name: 'Игорь Губарев', position: 'Администратор портала', role: 'admin', department: 'ИТ' },
  { login: 'sokolova', full_name: 'Мария Соколова', position: 'Руководитель проекта', role: 'rp', department: 'Дирекция строительства' },
  { login: 'panov', full_name: 'Алексей Панов', position: 'Главный инженер проекта', role: 'gip', department: 'ПТО' },
  { login: 'levin', full_name: 'Дмитрий Левин', position: 'Главный архитектор проекта', role: 'gap', department: 'Архитектура' },
  { login: 'ilina', full_name: 'Ольга Ильина', position: 'Руководитель строительства', role: 'rs', department: 'СМР' },
  { login: 'karpov', full_name: 'Сергей Карпов', position: 'Начальник склада', role: 'warehouse', department: 'Логистика' },
  { login: 'nikitina', full_name: 'Елена Никитина', position: 'Ведущий специалист по закупкам', role: 'buyer', department: 'Центр закупок' },
  { login: 'orlov', full_name: 'Павел Орлов', position: 'Директор по логистике и закупкам', role: 'dlz', department: 'ДЛиЗ' },
  { login: 'vasilev', full_name: 'Андрей Васильев', position: 'Производитель работ', role: 'initiator', department: 'СМР' },
  { login: 'auditor', full_name: 'Наталья Зимина', position: 'Внутренний аудит', role: 'auditor', department: 'Контроль' },
];

const OKS_LIST: Array<{ code: string; name: string; address: string; stage: string }> = [
  { code: 'ОКС-01', name: 'Корпус А, секция 1', address: 'участок 1, оси 1–12', stage: 'Отделочные работы' },
  { code: 'ОКС-02', name: 'Корпус А, секция 2', address: 'участок 1, оси 12–24', stage: 'Отделочные работы' },
  { code: 'ОКС-03', name: 'Корпус B, МОП', address: 'участок 2', stage: 'Инженерные системы' },
  { code: 'ОКС-04', name: 'Паркинг', address: 'подземный уровень -1/-2', stage: 'Электромонтажные работы' },
  { code: 'ОКС-05', name: 'Благоустройство', address: 'дворовая территория', stage: 'Озеленение' },
  { code: 'ОКС-06', name: 'Корпус C, входные группы', address: 'участок 3', stage: 'Черновая отделка' },
];

const VOR_TEMPLATES = [
  { code: 'ВОР-01.1', name: 'Устройство полов из керамогранита', unit: 'м²', qty: 4200 },
  { code: 'ВОР-01.2', name: 'Установка дверных блоков', unit: 'шт.', qty: 320 },
  { code: 'ВОР-02.1', name: 'Монтаж систем отопления и вентиляции', unit: 'компл.', qty: 48 },
  { code: 'ВОР-03.1', name: 'Прокладка кабельных линий', unit: 'м', qty: 18500 },
  { code: 'ВОР-04.1', name: 'Установка санитарно-технического оборудования', unit: 'компл.', qty: 210 },
  { code: 'ВОР-05.1', name: 'Посадка деревьев и кустарников', unit: 'шт.', qty: 640 },
];

const SUPPLIERS = [
  { inn: '7701234567', name: 'ООО «Стройпоставка»', is_approved: 1 },
  { inn: '7702345678', name: 'АО «ИнжКомплект»', is_approved: 1 },
  { inn: '7703456789', name: 'ООО «Отделка-Трейд»', is_approved: 1 },
  { inn: '7704567890', name: 'ООО «ЭлектроСнаб»', is_approved: 0 },
];

/** Человекочитаемые названия характеристик, которые генерирует адаптер. */
const ATTRIBUTE_NAMES: Record<string, { name: string; unit?: string }> = {
  width: { name: 'Ширина', unit: 'мм' },
  height: { name: 'Высота' },
  size: { name: 'Формат', unit: 'мм' },
  finish: { name: 'Отделка' },
  finishColor: { name: 'Покрытие / цвет' },
  color: { name: 'Цвет' },
  surface: { name: 'Поверхность' },
  series: { name: 'Серия' },
  material: { name: 'Материал' },
  power: { name: 'Мощность' },
  temp: { name: 'Цветовая температура' },
  ip: { name: 'Степень защиты' },
  dn: { name: 'Условный проход' },
  pn: { name: 'Давление' },
  cores: { name: 'Число жил' },
  section: { name: 'Сечение', unit: 'мм²' },
  thickness: { name: 'Толщина', unit: 'мм' },
  modules: { name: 'Число модулей' },
  pipes: { name: 'Исполнение' },
  tone: { name: 'Тон' },
  rootType: { name: 'Корневая система' },
  fireRating: { name: 'Предел огнестойкости' },
  execution: { name: 'Исполнение' },
  ral: { name: 'Цвет по RAL' },
  grade: { name: 'Кондиция' },
};

export function seedReferenceData(): void {
  const d = db();

  d.transaction(() => {
    const insertUser = d.prepare(
      `INSERT INTO app_user (login, full_name, position, role, department, email)
       VALUES (@login, @full_name, @position, @role, @department, @email)
       ON CONFLICT(login) DO NOTHING`,
    );
    for (const u of USERS)
      insertUser.run({ ...u, email: `${u.login}@logist-city.ru` });

    const rp = d.prepare(`SELECT id FROM app_user WHERE login = 'sokolova'`).get() as { id: number };
    const gip = d.prepare(`SELECT id FROM app_user WHERE login = 'panov'`).get() as { id: number };

    const insertOks = d.prepare(
      `INSERT INTO oks (code, name, address, stage, rp_user_id, gip_user_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO NOTHING`,
    );
    for (const o of OKS_LIST) insertOks.run(o.code, o.name, o.address, o.stage, rp.id, gip.id);

    const oksRows = d.prepare(`SELECT id FROM oks`).all() as Array<{ id: number }>;
    const insertVor = d.prepare(
      `INSERT INTO vor_position (oks_id, code, name, unit, qty_planned)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(oks_id, code) DO NOTHING`,
    );
    for (const oks of oksRows)
      for (const v of VOR_TEMPLATES) insertVor.run(oks.id, v.code, v.name, v.unit, v.qty);

    const insertSupplier = d.prepare(
      `INSERT INTO supplier (inn, name, is_approved) VALUES (?, ?, ?)
       ON CONFLICT(inn) DO NOTHING`,
    );
    for (const s of SUPPLIERS) insertSupplier.run(s.inn, s.name, s.is_approved);
  })();
}

/**
 * Схемы характеристик по категориям (ТЗ п. 7: набор характеристик зависит от
 * категории). Выводится из фактически загруженных значений, чтобы схема
 * соответствовала данным, а не наоборот.
 */
export function deriveCategoryAttributes(): number {
  const d = db();
  const pairs = d
    .prepare(
      `SELECT DISTINCT n.category_id, a.attr_key,
              COUNT(*) AS n,
              SUM(CASE WHEN a.value_num IS NOT NULL THEN 1 ELSE 0 END) AS numeric_count
         FROM nomenclature_attribute a
         JOIN nomenclature n ON n.id = a.nomenclature_id
        WHERE n.category_id IS NOT NULL
        GROUP BY n.category_id, a.attr_key`,
    )
    .all() as Array<{ category_id: number; attr_key: string; n: number; numeric_count: number }>;

  const insert = d.prepare(
    `INSERT INTO category_attribute
       (category_id, attr_key, attr_name, data_type, unit, is_filterable, sort_order)
     VALUES (?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(category_id, attr_key) DO UPDATE SET
       attr_name = excluded.attr_name, unit = excluded.unit`,
  );

  const keys = Object.keys(ATTRIBUTE_NAMES);
  d.transaction(() => {
    for (const p of pairs) {
      const meta = ATTRIBUTE_NAMES[p.attr_key] ?? { name: p.attr_key };
      insert.run(
        p.category_id,
        p.attr_key,
        meta.name,
        p.numeric_count === p.n ? 'number' : 'text',
        meta.unit ?? null,
        keys.indexOf(p.attr_key) >= 0 ? keys.indexOf(p.attr_key) : 99,
      );
    }
  })();

  return pairs.length;
}

/**
 * Аналоги и связанные товары (ТЗ п. 7): позиции одной подкатегории с той же
 * базовой моделью считаются взаимозаменяемыми.
 */
export function deriveAnalogs(limitPerItem = 4): number {
  const d = db();
  const insert = d.prepare(
    `INSERT INTO nomenclature_link (nomenclature_id, linked_id, link_type)
     VALUES (?, ?, 'analog') ON CONFLICT DO NOTHING`,
  );

  const rows = d
    .prepare(
      `SELECT id, category_id, name FROM nomenclature
        WHERE category_id IS NOT NULL ORDER BY category_id, name`,
    )
    .all() as Array<{ id: number; category_id: number; name: string }>;

  // Ключ группировки — базовое наименование до первой запятой.
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const base = `${row.category_id}::${row.name.split(',')[0].trim()}`;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base)!.push(row.id);
  }

  let created = 0;
  d.transaction(() => {
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        const others = ids.filter((x) => x !== id).slice(0, limitPerItem);
        for (const other of others) {
          insert.run(id, other);
          created += 1;
        }
      }
    }
  })();

  return created;
}

/** Предложения поставщиков: демонстрируют связь мастер-карточки с артикулами. */
export function deriveSupplierOffers(): number {
  const d = db();
  const suppliers = d.prepare(`SELECT id, name FROM supplier`).all() as Array<{
    id: number;
    name: string;
  }>;
  if (suppliers.length === 0) return 0;

  const items = d
    .prepare(
      `SELECT id, article, lead_time_days, min_order_qty FROM nomenclature
        WHERE id % 3 = 0 LIMIT 4000`,
    )
    .all() as Array<{
    id: number;
    article: string | null;
    lead_time_days: number | null;
    min_order_qty: number | null;
  }>;

  const insert = d.prepare(
    `INSERT INTO supplier_offer
       (nomenclature_id, supplier_id, supplier_article, supplier_name, price, lead_time_days, min_batch)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  let created = 0;
  d.transaction(() => {
    d.prepare(`DELETE FROM supplier_offer`).run();
    items.forEach((item, i) => {
      const count = (i % 3) + 1;
      for (let k = 0; k < count; k += 1) {
        const supplier = suppliers[(i + k) % suppliers.length];
        insert.run(
          item.id,
          supplier.id,
          `${supplier.name.slice(4, 8).toUpperCase()}-${item.article ?? item.id}`,
          supplier.name,
          Math.round((500 + ((i * 37 + k * 911) % 45_000)) * 100) / 100,
          item.lead_time_days ?? 14,
          item.min_order_qty ?? 1,
        );
        created += 1;
      }
    });
  })();

  return created;
}

/**
 * Демонстрационные заявки: витрина должна открываться с непустой историей,
 * иначе разделы «Мои заявки» и «Резервы» невозможно показать.
 */
export function seedDemoRequests(): number {
  const d = db();
  const existing = d.prepare(`SELECT COUNT(*) AS n FROM reservation_request`).get() as { n: number };
  if (existing.n > 0) return 0;

  const candidates = d
    .prepare(
      `SELECT vf.nomenclature_id, vf.warehouse_id, vf.qty_free
         FROM v_stock_free vf
        WHERE vf.qty_free > 50
        ORDER BY vf.nomenclature_id
        LIMIT 40`,
    )
    .all() as Array<{ nomenclature_id: number; warehouse_id: number; qty_free: number }>;
  if (candidates.length === 0) return 0;

  const users = d.prepare(`SELECT id, role FROM app_user`).all() as Array<{
    id: number;
    role: string;
  }>;
  const oksRows = d.prepare(`SELECT id FROM oks`).all() as Array<{ id: number }>;
  const vorRows = d.prepare(`SELECT id, oks_id FROM vor_position`).all() as Array<{
    id: number;
    oks_id: number;
  }>;
  const initiator = users.find((u) => u.role === 'initiator') ?? users[0];
  const manager = users.find((u) => u.role === 'manager' || u.role === 'admin') ?? users[0];
  const responsible = users.find((u) => u.role === 'rp') ?? users[0];

  let created = 0;
  const scenarios: Array<'confirmed' | 'submitted' | 'issued' | 'rejected'> = [
    'confirmed',
    'confirmed',
    'submitted',
    'issued',
    'confirmed',
    'submitted',
    'rejected',
    'confirmed',
  ];

  candidates.slice(0, scenarios.length).forEach((candidate, i) => {
    const scenario = scenarios[i];
    const oks = oksRows[i % oksRows.length];
    const vor = vorRows.find((v) => v.oks_id === oks.id);
    const qty = Math.max(1, Math.floor(candidate.qty_free * 0.15));
    const reserveUntil = new Date(Date.now() + (20 + i * 5) * 86_400_000).toISOString().slice(0, 10);

    try {
      const { id } = createRequest({
        kind: scenario === 'issued' ? 'issue' : 'reserve',
        nomenclatureId: candidate.nomenclature_id,
        warehouseId: candidate.warehouse_id,
        qty,
        oksId: oks.id,
        vorPositionId: vor?.id ?? null,
        reserveUntil,
        responsibleId: responsible.id,
        requiredDate: new Date(Date.now() + (10 + i * 3) * 86_400_000).toISOString().slice(0, 10),
        purpose: 'Демонстрационная заявка, сформирована при инициализации контура',
        createdBy: initiator.id,
      });
      created += 1;

      if (scenario === 'confirmed' || scenario === 'issued') {
        confirmReservation({ requestId: id, actorId: manager.id });
        if (scenario === 'issued')
          changeStatus({ requestId: id, to: 'issued', actorId: manager.id, comment: 'Выдано на объект' });
      } else if (scenario === 'rejected') {
        changeStatus({
          requestId: id,
          to: 'rejected',
          actorId: manager.id,
          rejectReason: 'Потребность закрыта из ранее выданного резерва',
        });
      }
    } catch {
      // Позиция могла оказаться занята предыдущим сценарием — это нормально.
    }
  });

  return created;
}
