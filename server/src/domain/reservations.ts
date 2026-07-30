/**
 * Заявки на резервирование и выдачу ТМЦ (ТЗ п. 22.7).
 *
 * Два правила, которые здесь реализованы буквально:
 *
 *   1) «Резерв считается подтверждённым только после присвоения заявке статуса
 *      "Резерв подтверждён" с указанием ОКС, количества, срока резерва и
 *      ответственного лица» — переход в confirmed невозможен без всех четырёх
 *      реквизитов (проверка в коде + CHECK-ограничение в схеме).
 *
 *   2) Свободный остаток не хранится, а вычисляется. Подтверждение резерва
 *      выполняется в транзакции BEGIN IMMEDIATE: между чтением свободного
 *      остатка и записью резерва никто не может подтвердить конкурирующую
 *      заявку. Двойное бронирование одного и того же остатка исключено.
 */

import { db, immediateTransaction } from '../db/index.ts';
import { writeAudit } from './audit.ts';

export type ReservationStatus =
  | 'draft'
  | 'submitted'
  | 'confirmed'
  | 'issued'
  | 'closed'
  | 'rejected'
  | 'cancelled'
  | 'expired';

export const STATUS_LABELS: Record<ReservationStatus, string> = {
  draft: 'Черновик',
  submitted: 'На согласовании',
  confirmed: 'Резерв подтверждён',
  issued: 'Выдано',
  closed: 'Закрыта',
  rejected: 'Отклонена',
  cancelled: 'Отменена',
  expired: 'Срок резерва истёк',
};

/** Статусы, в которых заявка занимает остаток (см. представление v_active_reservations). */
export const HOLDING_STATUSES: ReservationStatus[] = ['confirmed', 'issued'];

const TRANSITIONS: Record<ReservationStatus, ReservationStatus[]> = {
  draft: ['submitted', 'cancelled'],
  submitted: ['confirmed', 'rejected', 'cancelled'],
  confirmed: ['issued', 'cancelled', 'expired'],
  issued: ['closed'],
  closed: [],
  rejected: [],
  cancelled: [],
  expired: ['cancelled'],
};

export class DomainError extends Error {
  code: string;
  details?: unknown;

  constructor(message: string, code: string, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

export interface CreateRequestInput {
  kind: 'reserve' | 'issue' | 'shipment';
  nomenclatureId: number;
  warehouseId: number;
  qty: number;
  oksId?: number | null;
  vorPositionId?: number | null;
  reserveUntil?: string | null;
  responsibleId?: number | null;
  requiredDate?: string | null;
  purpose?: string | null;
  createdBy: number;
  /** true — сразу подать на согласование, минуя черновик. */
  submit?: boolean;
}

export interface FreeStock {
  qtyTotal: number;
  qtyReserved: number;
  qtyReservedPortal: number;
  qtyFree: number;
}

/** Свободный остаток по паре (номенклатура, склад). Всегда вычисляется. */
export function getFreeStock(nomenclatureId: number, warehouseId: number): FreeStock {
  const row = db()
    .prepare(
      `SELECT qty_total, qty_reserved, qty_reserved_portal, qty_free
         FROM v_stock_free
        WHERE nomenclature_id = ? AND warehouse_id = ?`,
    )
    .get(nomenclatureId, warehouseId) as
    | {
        qty_total: number;
        qty_reserved: number;
        qty_reserved_portal: number;
        qty_free: number;
      }
    | undefined;

  if (!row) return { qtyTotal: 0, qtyReserved: 0, qtyReservedPortal: 0, qtyFree: 0 };
  return {
    qtyTotal: row.qty_total,
    qtyReserved: row.qty_reserved,
    qtyReservedPortal: row.qty_reserved_portal,
    qtyFree: row.qty_free,
  };
}

function nextNumber(): string {
  const year = new Date().getFullYear();
  const row = db()
    .prepare(
      `SELECT COUNT(*) AS n FROM reservation_request WHERE number LIKE ?`,
    )
    .get(`ЗР-${year}-%`) as { n: number };
  return `ЗР-${year}-${String(row.n + 1).padStart(4, '0')}`;
}

export function createRequest(input: CreateRequestInput): { id: number; number: string } {
  if (!(input.qty > 0)) throw new DomainError('Количество должно быть больше нуля', 'INVALID_QTY');

  const d = db();
  const nom = d
    .prepare(`SELECT id, name, unit, min_order_qty FROM nomenclature WHERE id = ?`)
    .get(input.nomenclatureId) as
    | { id: number; name: string; unit: string; min_order_qty: number | null }
    | undefined;
  if (!nom) throw new DomainError('Номенклатура не найдена', 'NOM_NOT_FOUND');

  const wh = d.prepare(`SELECT id FROM warehouse WHERE id = ?`).get(input.warehouseId);
  if (!wh) throw new DomainError('Склад не найден', 'WH_NOT_FOUND');

  const status: ReservationStatus = input.submit === false ? 'draft' : 'submitted';
  const number = nextNumber();

  const id = immediateTransaction(() => {
    const info = d
      .prepare(
        `INSERT INTO reservation_request
           (number, kind, status, nomenclature_id, warehouse_id, qty, oks_id, vor_position_id,
            reserve_until, responsible_id, required_date, purpose, created_by)
         VALUES (@number, @kind, @status, @nomenclatureId, @warehouseId, @qty, @oksId, @vorPositionId,
                 @reserveUntil, @responsibleId, @requiredDate, @purpose, @createdBy)`,
      )
      .run({
        number,
        kind: input.kind,
        status,
        nomenclatureId: input.nomenclatureId,
        warehouseId: input.warehouseId,
        qty: input.qty,
        oksId: input.oksId ?? null,
        vorPositionId: input.vorPositionId ?? null,
        reserveUntil: input.reserveUntil ?? null,
        responsibleId: input.responsibleId ?? null,
        requiredDate: input.requiredDate ?? null,
        purpose: input.purpose ?? null,
        createdBy: input.createdBy,
      });

    const newId = Number(info.lastInsertRowid);
    recordEvent(newId, null, status, input.createdBy, 'Заявка создана');
    return newId;
  });

  writeAudit({
    actorId: input.createdBy,
    action: 'reservation.create',
    entity: 'reservation_request',
    entityId: id,
    details: { number, qty: input.qty, nomenclature: nom.name },
  });

  return { id, number };
}

export interface ConfirmInput {
  requestId: number;
  actorId: number;
  /** Реквизиты, обязательные по ТЗ п. 22.7, если не заданы при создании. */
  oksId?: number | null;
  reserveUntil?: string | null;
  responsibleId?: number | null;
  qty?: number;
  comment?: string;
}

/**
 * Подтверждение резерва — центральная операция модуля.
 *
 * Выполняется целиком внутри BEGIN IMMEDIATE: проверка свободного остатка и
 * перевод заявки в confirmed атомарны относительно других подтверждений.
 */
export function confirmReservation(input: ConfirmInput): {
  id: number;
  number: string;
  status: ReservationStatus;
  free: FreeStock;
} {
  const d = db();

  return immediateTransaction(() => {
    const req = d
      .prepare(`SELECT * FROM reservation_request WHERE id = ?`)
      .get(input.requestId) as
      | {
          id: number;
          number: string;
          status: ReservationStatus;
          nomenclature_id: number;
          warehouse_id: number;
          qty: number;
          oks_id: number | null;
          reserve_until: string | null;
          responsible_id: number | null;
        }
      | undefined;

    if (!req) throw new DomainError('Заявка не найдена', 'REQ_NOT_FOUND');
    assertTransition(req.status, 'confirmed');

    const oksId = input.oksId ?? req.oks_id;
    const reserveUntil = input.reserveUntil ?? req.reserve_until;
    const responsibleId = input.responsibleId ?? req.responsible_id;
    const qty = input.qty ?? req.qty;

    // ТЗ п. 22.7 — четыре обязательных реквизита подтверждённого резерва.
    const missing: string[] = [];
    if (!oksId) missing.push('ОКС');
    if (!(qty > 0)) missing.push('количество');
    if (!reserveUntil) missing.push('срок резерва');
    if (!responsibleId) missing.push('ответственное лицо');
    if (missing.length > 0) {
      throw new DomainError(
        `Резерв не может быть подтверждён: не указано — ${missing.join(', ')} (ТЗ п. 22.7)`,
        'MISSING_REQUISITES',
        { missing },
      );
    }

    // Свободный остаток читается ВНУТРИ транзакции.
    const free = getFreeStock(req.nomenclature_id, req.warehouse_id);
    // Собственный резерв заявки не должен учитываться дважды.
    const availableForThis =
      free.qtyFree + (HOLDING_STATUSES.includes(req.status) ? req.qty : 0);

    if (qty > availableForThis) {
      throw new DomainError(
        `Недостаточно свободного остатка: запрошено ${qty}, доступно ${availableForThis}`,
        'INSUFFICIENT_FREE_STOCK',
        { requested: qty, available: availableForThis, ...free },
      );
    }

    d.prepare(
      `UPDATE reservation_request
          SET status = 'confirmed',
              qty = @qty,
              oks_id = @oksId,
              reserve_until = @reserveUntil,
              responsible_id = @responsibleId,
              confirmed_at = datetime('now'),
              confirmed_by = @actorId,
              updated_at = datetime('now')
        WHERE id = @id`,
    ).run({
      id: req.id,
      qty,
      oksId,
      reserveUntil,
      responsibleId,
      actorId: input.actorId,
    });

    recordEvent(req.id, req.status, 'confirmed', input.actorId, input.comment ?? 'Резерв подтверждён', {
      oksId,
      reserveUntil,
      responsibleId,
      qty,
    });

    writeAudit({
      actorId: input.actorId,
      action: 'reservation.confirm',
      entity: 'reservation_request',
      entityId: req.id,
      details: { number: req.number, qty, oksId, reserveUntil },
    });

    return {
      id: req.id,
      number: req.number,
      status: 'confirmed' as const,
      free: getFreeStock(req.nomenclature_id, req.warehouse_id),
    };
  });
}

export function changeStatus(params: {
  requestId: number;
  to: ReservationStatus;
  actorId: number;
  comment?: string;
  rejectReason?: string;
}): { id: number; status: ReservationStatus } {
  const d = db();

  return immediateTransaction(() => {
    const req = d
      .prepare(`SELECT id, number, status FROM reservation_request WHERE id = ?`)
      .get(params.requestId) as
      | { id: number; number: string; status: ReservationStatus }
      | undefined;
    if (!req) throw new DomainError('Заявка не найдена', 'REQ_NOT_FOUND');

    if (params.to === 'confirmed') {
      throw new DomainError(
        'Подтверждение резерва выполняется отдельной операцией с проверкой реквизитов (ТЗ п. 22.7)',
        'USE_CONFIRM_ENDPOINT',
      );
    }
    assertTransition(req.status, params.to);

    d.prepare(
      `UPDATE reservation_request
          SET status = ?,
              reject_reason = COALESCE(?, reject_reason),
              closed_at = CASE WHEN ? IN ('closed','cancelled','rejected','expired')
                               THEN datetime('now') ELSE closed_at END,
              updated_at = datetime('now')
        WHERE id = ?`,
    ).run(params.to, params.rejectReason ?? null, params.to, req.id);

    recordEvent(req.id, req.status, params.to, params.actorId, params.comment ?? null);

    writeAudit({
      actorId: params.actorId,
      action: `reservation.${params.to}`,
      entity: 'reservation_request',
      entityId: req.id,
      details: { number: req.number, from: req.status, to: params.to },
    });

    return { id: req.id, status: params.to };
  });
}

function assertTransition(from: ReservationStatus, to: ReservationStatus): void {
  const allowed = TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new DomainError(
      `Недопустимый переход статуса: «${STATUS_LABELS[from]}» → «${STATUS_LABELS[to]}»`,
      'INVALID_TRANSITION',
      { from, to, allowed },
    );
  }
}

export function recordEvent(
  requestId: number,
  fromStatus: ReservationStatus | null,
  toStatus: ReservationStatus,
  actorId: number | null,
  comment: string | null,
  payload?: unknown,
): void {
  db()
    .prepare(
      `INSERT INTO reservation_event (request_id, actor_id, from_status, to_status, comment, payload)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      requestId,
      actorId,
      fromStatus,
      toStatus,
      comment,
      payload !== undefined ? JSON.stringify(payload) : null,
    );
}

/**
 * Снятие резервов с истёкшим сроком.
 *
 * Без этого «свободный остаток» постепенно вырождается: подтверждённые
 * когда-то резервы держат остаток вечно. Запускается по расписанию.
 */
export function expireOverdueReservations(actorId: number | null = null): number {
  const d = db();
  const overdue = d
    .prepare(
      `SELECT id, number, status FROM reservation_request
        WHERE status = 'confirmed' AND reserve_until IS NOT NULL AND reserve_until < date('now')`,
    )
    .all() as Array<{ id: number; number: string; status: ReservationStatus }>;

  if (overdue.length === 0) return 0;

  immediateTransaction(() => {
    const update = d.prepare(
      `UPDATE reservation_request
          SET status = 'expired', closed_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`,
    );
    for (const row of overdue) {
      update.run(row.id);
      recordEvent(row.id, row.status, 'expired', actorId, 'Истёк срок резерва');
    }
  });

  writeAudit({
    actorId,
    action: 'reservation.expire_batch',
    entity: 'reservation_request',
    details: { count: overdue.length, numbers: overdue.map((r) => r.number) },
  });

  return overdue.length;
}

export function getRequest(id: number): unknown {
  const d = db();
  const req = d
    .prepare(
      `SELECT r.*,
              n.name AS nomenclature_name, n.code_1c AS nomenclature_code,
              n.article, n.unit,
              w.name AS warehouse_name,
              o.code AS oks_code, o.name AS oks_name,
              v.code AS vor_code, v.name AS vor_name,
              au.full_name AS author_name,
              re.full_name AS responsible_name,
              cb.full_name AS confirmed_by_name
         FROM reservation_request r
         JOIN nomenclature n ON n.id = r.nomenclature_id
         JOIN warehouse    w ON w.id = r.warehouse_id
         LEFT JOIN oks          o  ON o.id  = r.oks_id
         LEFT JOIN vor_position v  ON v.id  = r.vor_position_id
         LEFT JOIN app_user     au ON au.id = r.created_by
         LEFT JOIN app_user     re ON re.id = r.responsible_id
         LEFT JOIN app_user     cb ON cb.id = r.confirmed_by
        WHERE r.id = ?`,
    )
    .get(id);
  if (!req) return null;

  const events = d
    .prepare(
      `SELECT e.*, u.full_name AS actor_name
         FROM reservation_event e
         LEFT JOIN app_user u ON u.id = e.actor_id
        WHERE e.request_id = ?
        ORDER BY e.at, e.id`,
    )
    .all(id);

  return { ...(req as object), events };
}
