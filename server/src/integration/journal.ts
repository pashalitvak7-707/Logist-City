/**
 * Журнал обмена (ТЗ п. 10: «журнал обмена, повторная отправка, мониторинг
 * ошибок, уведомление ответственных»).
 *
 * Каждая операция с учётной системой фиксируется до её выполнения и
 * дополняется результатом. Отправки в 1С защищены ключом идемпотентности:
 * повторная отправка после сетевого сбоя не создаёт второй документ.
 */

import { db } from '../db/index.ts';
import { config } from '../config.ts';
import type { PushResult } from './onec/types.ts';

export interface JournalEntry {
  id: number;
  created_at: string;
  updated_at: string;
  sync_run_id: number | null;
  direction: 'in' | 'out';
  operation: string;
  entity: string | null;
  entity_id: string | null;
  idempotency_key: string | null;
  status: 'pending' | 'ok' | 'error' | 'retrying' | 'dead';
  attempt: number;
  max_attempts: number;
  next_retry_at: string | null;
  request_body: string | null;
  response_body: string | null;
  http_status: number | null;
  duration_ms: number | null;
  error: string | null;
}

export function openEntry(params: {
  direction: 'in' | 'out';
  operation: string;
  entity?: string;
  entityId?: string | number;
  idempotencyKey?: string;
  requestBody?: unknown;
  syncRunId?: number;
}): number {
  const d = db();

  // Повтор по существующему ключу продолжает ту же запись журнала.
  if (params.idempotencyKey) {
    const existing = d
      .prepare(`SELECT id, status FROM exchange_journal WHERE idempotency_key = ?`)
      .get(params.idempotencyKey) as { id: number; status: string } | undefined;
    if (existing) {
      d.prepare(
        `UPDATE exchange_journal
            SET status = CASE WHEN status = 'ok' THEN 'ok' ELSE 'retrying' END,
                attempt = attempt + 1,
                updated_at = datetime('now')
          WHERE id = ?`,
      ).run(existing.id);
      return existing.id;
    }
  }

  const info = d
    .prepare(
      `INSERT INTO exchange_journal
         (sync_run_id, direction, operation, entity, entity_id, idempotency_key,
          status, attempt, max_attempts, request_body)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?)`,
    )
    .run(
      params.syncRunId ?? null,
      params.direction,
      params.operation,
      params.entity ?? null,
      params.entityId !== undefined ? String(params.entityId) : null,
      params.idempotencyKey ?? null,
      config.retry.maxAttempts,
      params.requestBody ? JSON.stringify(params.requestBody) : null,
    );
  return Number(info.lastInsertRowid);
}

export function closeEntrySuccess(
  id: number,
  result: { response?: unknown; httpStatus?: number; durationMs?: number },
): void {
  db()
    .prepare(
      `UPDATE exchange_journal
          SET status = 'ok', response_body = ?, http_status = ?, duration_ms = ?,
              error = NULL, next_retry_at = NULL, updated_at = datetime('now')
        WHERE id = ?`,
    )
    .run(
      result.response !== undefined ? JSON.stringify(result.response).slice(0, 20_000) : null,
      result.httpStatus ?? null,
      result.durationMs ?? null,
      id,
    );
}

/**
 * Фиксация ошибки. Определяет, будет ли повтор, и когда именно:
 * экспоненциальная задержка 30 с → 1 мин → 2 мин → 4 мин …
 * Исчерпание попыток переводит запись в 'dead' — она попадает в мониторинг
 * и требует решения ответственного.
 */
export function closeEntryError(
  id: number,
  params: { error: string; httpStatus?: number; retryable?: boolean; durationMs?: number },
): { willRetry: boolean; nextRetryAt: string | null } {
  const d = db();
  const row = d
    .prepare(`SELECT attempt, max_attempts FROM exchange_journal WHERE id = ?`)
    .get(id) as { attempt: number; max_attempts: number } | undefined;

  const attempt = row?.attempt ?? 1;
  const maxAttempts = row?.max_attempts ?? config.retry.maxAttempts;
  const retryable = params.retryable !== false;
  const willRetry = retryable && attempt < maxAttempts;

  let nextRetryAt: string | null = null;
  if (willRetry) {
    const delaySec = config.retry.baseDelaySeconds * 2 ** (attempt - 1);
    nextRetryAt = new Date(Date.now() + delaySec * 1000).toISOString().replace('T', ' ').slice(0, 19);
  }

  d.prepare(
    `UPDATE exchange_journal
        SET status = ?, error = ?, http_status = ?, duration_ms = ?,
            next_retry_at = ?, updated_at = datetime('now')
      WHERE id = ?`,
  ).run(
    willRetry ? 'retrying' : 'dead',
    params.error.slice(0, 4000),
    params.httpStatus ?? null,
    params.durationMs ?? null,
    nextRetryAt,
    id,
  );

  return { willRetry, nextRetryAt };
}

/** Обёртка отправки: журналирование, замер времени, разбор результата. */
export async function journaledPush(
  params: {
    operation: string;
    entity: string;
    entityId: string | number;
    idempotencyKey: string;
    requestBody: unknown;
  },
  send: () => Promise<PushResult>,
): Promise<{ journalId: number; result: PushResult; willRetry: boolean }> {
  const journalId = openEntry({ direction: 'out', ...params });
  const startedAt = Date.now();

  let result: PushResult;
  try {
    result = await send();
  } catch (err) {
    result = { ok: false, error: (err as Error).message, retryable: true };
  }
  const durationMs = Date.now() - startedAt;

  if (result.ok) {
    closeEntrySuccess(journalId, {
      response: result.response ?? { docNumber: result.docNumber, docGuid: result.docGuid },
      httpStatus: result.httpStatus,
      durationMs,
    });
    return { journalId, result, willRetry: false };
  }

  const { willRetry } = closeEntryError(journalId, {
    error: result.error ?? 'Неизвестная ошибка обмена',
    httpStatus: result.httpStatus,
    retryable: result.retryable,
    durationMs,
  });
  return { journalId, result, willRetry };
}

/** Записи, готовые к повторной отправке. */
export function dueForRetry(limit = 50): JournalEntry[] {
  return db()
    .prepare(
      `SELECT * FROM exchange_journal
        WHERE status = 'retrying'
          AND (next_retry_at IS NULL OR next_retry_at <= datetime('now'))
        ORDER BY next_retry_at
        LIMIT ?`,
    )
    .all(limit) as JournalEntry[];
}

export function journalStats(): {
  ok: number;
  error: number;
  retrying: number;
  dead: number;
  pending: number;
  last24hErrors: number;
} {
  const d = db();
  const byStatus = d
    .prepare(`SELECT status, COUNT(*) AS n FROM exchange_journal GROUP BY status`)
    .all() as Array<{ status: string; n: number }>;
  const map = Object.fromEntries(byStatus.map((r) => [r.status, r.n]));
  const last24h = d
    .prepare(
      `SELECT COUNT(*) AS n FROM exchange_journal
        WHERE status IN ('dead','error') AND created_at >= datetime('now','-1 day')`,
    )
    .get() as { n: number };

  return {
    ok: map.ok ?? 0,
    error: map.error ?? 0,
    retrying: map.retrying ?? 0,
    dead: map.dead ?? 0,
    pending: map.pending ?? 0,
    last24hErrors: last24h.n,
  };
}
