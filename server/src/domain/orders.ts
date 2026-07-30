/**
 * Заказы: формирование потребности на Платформе и передача её в 1С.
 *
 * Базовый сценарий Заказчика: «сформировавшийся заказ падает в 1С».
 * Реализовано так, чтобы выдержать эксплуатацию, а не только демонстрацию:
 *
 *   — отправка идемпотентна: ключ строится из номера заказа и его состава,
 *     поэтому повтор после обрыва связи не создаёт в 1С второй документ;
 *   — каждая попытка попадает в журнал обмена с телом запроса и ответом;
 *   — временные ошибки (5xx, сеть) переводят заказ в очередь повторной
 *     отправки; ошибки данных (4xx) требуют вмешательства и не повторяются.
 */

import { db, immediateTransaction } from '../db/index.ts';
import { getAdapter } from '../integration/onec/factory.ts';
import { journaledPush } from '../integration/journal.ts';
import { writeAudit } from './audit.ts';
import { DomainError } from './reservations.ts';
import type { OutboundOrder } from '../integration/onec/types.ts';

export type OrderStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'sent_to_1c'
  | 'accepted_1c'
  | 'failed'
  | 'cancelled';

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Черновик',
  submitted: 'Подан',
  approved: 'Согласован',
  sent_to_1c: 'Отправляется в 1С',
  accepted_1c: 'Принят в 1С',
  failed: 'Ошибка передачи',
  cancelled: 'Отменён',
};

export interface OrderLineInput {
  nomenclatureId: number;
  warehouseId?: number | null;
  qty: number;
  vorPositionId?: number | null;
  comment?: string | null;
}

export interface CreateOrderInput {
  oksId?: number | null;
  requiredDate?: string | null;
  comment?: string | null;
  createdBy: number;
  lines: OrderLineInput[];
}

function nextOrderNumber(): string {
  const year = new Date().getFullYear();
  const row = db()
    .prepare(`SELECT COUNT(*) AS n FROM purchase_order WHERE number LIKE ?`)
    .get(`ЗК-${year}-%`) as { n: number };
  return `ЗК-${year}-${String(row.n + 1).padStart(4, '0')}`;
}

export function createOrder(input: CreateOrderInput): { id: number; number: string } {
  if (!input.lines?.length) throw new DomainError('Заказ не содержит позиций', 'EMPTY_ORDER');

  const d = db();
  const number = nextOrderNumber();

  const id = immediateTransaction(() => {
    const info = d
      .prepare(
        `INSERT INTO purchase_order (number, status, oks_id, required_date, comment, created_by)
         VALUES (?, 'submitted', ?, ?, ?, ?)`,
      )
      .run(number, input.oksId ?? null, input.requiredDate ?? null, input.comment ?? null, input.createdBy);
    const orderId = Number(info.lastInsertRowid);

    const insertLine = d.prepare(
      `INSERT INTO purchase_order_line
         (order_id, nomenclature_id, warehouse_id, qty, vor_position_id, comment)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    for (const line of input.lines) {
      if (!(line.qty > 0))
        throw new DomainError('Количество в строке заказа должно быть больше нуля', 'INVALID_QTY');

      const nom = d
        .prepare(`SELECT id, min_order_qty, is_orderable, name FROM nomenclature WHERE id = ?`)
        .get(line.nomenclatureId) as
        | { id: number; min_order_qty: number | null; is_orderable: number; name: string }
        | undefined;
      if (!nom) throw new DomainError(`Номенклатура ${line.nomenclatureId} не найдена`, 'NOM_NOT_FOUND');
      if (!nom.is_orderable)
        throw new DomainError(`Позиция «${nom.name}» недоступна к заказу`, 'NOT_ORDERABLE');

      // Минимальная партия (ТЗ п. 22.3).
      if (nom.min_order_qty && line.qty < nom.min_order_qty) {
        throw new DomainError(
          `Позиция «${nom.name}»: минимальная партия ${nom.min_order_qty}, запрошено ${line.qty}`,
          'BELOW_MIN_BATCH',
          { min: nom.min_order_qty, requested: line.qty },
        );
      }

      insertLine.run(
        orderId,
        line.nomenclatureId,
        line.warehouseId ?? null,
        line.qty,
        line.vorPositionId ?? null,
        line.comment ?? null,
      );
    }
    return orderId;
  });

  writeAudit({
    actorId: input.createdBy,
    action: 'order.create',
    entity: 'purchase_order',
    entityId: id,
    details: { number, lines: input.lines.length },
  });

  return { id, number };
}

/** Ключ идемпотентности: одинаковый заказ с одинаковым составом = один документ в 1С. */
function idempotencyKey(orderId: number, number: string, lines: unknown): string {
  const payload = JSON.stringify([orderId, number, lines]);
  let h = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `order:${number}:${(h >>> 0).toString(36)}`;
}

export async function sendOrderTo1C(
  orderId: number,
  actorId: number,
): Promise<{
  ok: boolean;
  status: OrderStatus;
  docNumber?: string;
  docGuid?: string;
  error?: string;
  willRetry?: boolean;
  journalId: number;
}> {
  const d = db();

  const order = d.prepare(`SELECT * FROM purchase_order WHERE id = ?`).get(orderId) as
    | {
        id: number;
        number: string;
        status: OrderStatus;
        oks_id: number | null;
        required_date: string | null;
        comment: string | null;
        created_at: string;
        created_by: number;
      }
    | undefined;
  if (!order) throw new DomainError('Заказ не найден', 'ORDER_NOT_FOUND');
  if (order.status === 'accepted_1c')
    throw new DomainError('Заказ уже принят в 1С', 'ALREADY_ACCEPTED');
  if (order.status === 'cancelled') throw new DomainError('Заказ отменён', 'ORDER_CANCELLED');

  const lines = d
    .prepare(
      `SELECT l.qty, l.comment,
              n.guid_1c, n.code_1c, n.name, n.unit,
              w.guid_1c AS warehouse_guid,
              v.code AS vor_code
         FROM purchase_order_line l
         JOIN nomenclature n ON n.id = l.nomenclature_id
         LEFT JOIN warehouse w ON w.id = l.warehouse_id
         LEFT JOIN vor_position v ON v.id = l.vor_position_id
        WHERE l.order_id = ?
        ORDER BY l.id`,
    )
    .all(orderId) as Array<{
    qty: number;
    comment: string | null;
    guid_1c: string | null;
    code_1c: string | null;
    name: string;
    unit: string;
    warehouse_guid: string | null;
    vor_code: string | null;
  }>;

  if (lines.length === 0) throw new DomainError('Заказ не содержит позиций', 'EMPTY_ORDER');

  const oks = order.oks_id
    ? (d.prepare(`SELECT code, name FROM oks WHERE id = ?`).get(order.oks_id) as
        | { code: string; name: string }
        | undefined)
    : undefined;
  const author = d.prepare(`SELECT full_name FROM app_user WHERE id = ?`).get(order.created_by) as
    | { full_name: string }
    | undefined;

  const payload: OutboundOrder = {
    number: order.number,
    date: order.created_at.slice(0, 10),
    oksCode: oks?.code,
    oksName: oks?.name,
    requiredDate: order.required_date ?? undefined,
    comment: order.comment ?? undefined,
    author: author?.full_name ?? 'Портал',
    lines: lines.map((l) => ({
      nomenclatureGuid: l.guid_1c ?? '',
      nomenclatureCode: l.code_1c ?? undefined,
      nomenclatureName: l.name,
      warehouseGuid: l.warehouse_guid ?? undefined,
      qty: l.qty,
      unit: l.unit,
      vorCode: l.vor_code ?? undefined,
      comment: l.comment ?? undefined,
    })),
  };

  const missingGuid = payload.lines.filter((l) => !l.nomenclatureGuid);
  if (missingGuid.length > 0) {
    throw new DomainError(
      `Позиции не сопоставлены с номенклатурой 1С: ${missingGuid.map((l) => l.nomenclatureName).join(', ')}`,
      'UNMAPPED_NOMENCLATURE',
      { count: missingGuid.length },
    );
  }

  d.prepare(`UPDATE purchase_order SET status = 'sent_to_1c', sent_at = datetime('now') WHERE id = ?`).run(
    orderId,
  );

  const key = idempotencyKey(order.id, order.number, payload.lines);
  const adapter = getAdapter();

  const { journalId, result, willRetry } = await journaledPush(
    {
      operation: 'push_order',
      entity: 'purchase_order',
      entityId: orderId,
      idempotencyKey: key,
      requestBody: payload,
    },
    () => adapter.pushOrder(payload, key),
  );

  if (result.ok) {
    d.prepare(
      `UPDATE purchase_order
          SET status = 'accepted_1c', doc_number_1c = ?, doc_guid_1c = ?,
              last_error = NULL, updated_at = datetime('now')
        WHERE id = ?`,
    ).run(result.docNumber ?? null, result.docGuid ?? null, orderId);

    writeAudit({
      actorId,
      action: 'order.sent_to_1c',
      entity: 'purchase_order',
      entityId: orderId,
      details: { number: order.number, docNumber: result.docNumber },
    });

    return {
      ok: true,
      status: 'accepted_1c',
      docNumber: result.docNumber,
      docGuid: result.docGuid,
      journalId,
    };
  }

  d.prepare(
    `UPDATE purchase_order
        SET status = ?, last_error = ?, updated_at = datetime('now')
      WHERE id = ?`,
  ).run(willRetry ? 'sent_to_1c' : 'failed', result.error ?? null, orderId);

  writeAudit({
    actorId,
    action: 'order.send_failed',
    entity: 'purchase_order',
    entityId: orderId,
    details: { number: order.number, error: result.error, willRetry },
  });

  return {
    ok: false,
    status: willRetry ? 'sent_to_1c' : 'failed',
    error: result.error,
    willRetry,
    journalId,
  };
}

/**
 * Повторная отправка заказов, зависших в очереди (ТЗ п. 10).
 * Вызывается планировщиком и вручную из раздела «Интеграция».
 */
export async function retryPendingOrders(actorId: number | null = null): Promise<{
  attempted: number;
  succeeded: number;
  failed: number;
}> {
  const d = db();
  const pending = d
    .prepare(
      `SELECT DISTINCT j.entity_id
         FROM exchange_journal j
        WHERE j.operation = 'push_order'
          AND j.status = 'retrying'
          AND (j.next_retry_at IS NULL OR j.next_retry_at <= datetime('now'))
        LIMIT 25`,
    )
    .all() as Array<{ entity_id: string }>;

  let succeeded = 0;
  let failed = 0;

  for (const row of pending) {
    const orderId = Number(row.entity_id);
    if (!Number.isFinite(orderId)) continue;
    try {
      const result = await sendOrderTo1C(orderId, actorId ?? 0);
      if (result.ok) succeeded += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }

  return { attempted: pending.length, succeeded, failed };
}

export function getOrder(id: number): unknown {
  const d = db();
  const order = d
    .prepare(
      `SELECT o.*, oks.code AS oks_code, oks.name AS oks_name, u.full_name AS author_name
         FROM purchase_order o
         LEFT JOIN oks ON oks.id = o.oks_id
         LEFT JOIN app_user u ON u.id = o.created_by
        WHERE o.id = ?`,
    )
    .get(id);
  if (!order) return null;

  const lines = d
    .prepare(
      `SELECT l.*, n.name, n.code_1c, n.article, n.unit, w.name AS warehouse_name,
              v.code AS vor_code
         FROM purchase_order_line l
         JOIN nomenclature n ON n.id = l.nomenclature_id
         LEFT JOIN warehouse w ON w.id = l.warehouse_id
         LEFT JOIN vor_position v ON v.id = l.vor_position_id
        WHERE l.order_id = ?
        ORDER BY l.id`,
    )
    .all(id);

  const exchanges = d
    .prepare(
      `SELECT id, created_at, updated_at, status, attempt, http_status, error, next_retry_at
         FROM exchange_journal
        WHERE entity = 'purchase_order' AND entity_id = ?
        ORDER BY id DESC`,
    )
    .all(String(id));

  return { ...(order as object), lines, exchanges };
}
