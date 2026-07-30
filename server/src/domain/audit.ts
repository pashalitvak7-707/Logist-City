/**
 * Неизменяемый журнал значимых действий (ТЗ FR-11, п. 14).
 * Изменение и удаление записей заблокированы триггерами на уровне СУБД.
 */

import { db } from '../db/index.ts';

export interface AuditInput {
  actorId?: number | null;
  actorLogin?: string | null;
  action: string;
  entity?: string;
  entityId?: string | number;
  ip?: string | null;
  details?: unknown;
}

export function writeAudit(input: AuditInput): void {
  const d = db();
  let login = input.actorLogin ?? null;
  if (!login && input.actorId) {
    const row = d.prepare(`SELECT login FROM app_user WHERE id = ?`).get(input.actorId) as
      | { login: string }
      | undefined;
    login = row?.login ?? null;
  }

  d.prepare(
    `INSERT INTO audit_log (actor_id, actor_login, action, entity, entity_id, ip, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.actorId ?? null,
    login,
    input.action,
    input.entity ?? null,
    input.entityId !== undefined ? String(input.entityId) : null,
    input.ip ?? null,
    input.details !== undefined ? JSON.stringify(input.details) : null,
  );
}

export function listAudit(params: { limit?: number; offset?: number; entity?: string } = {}) {
  const where = params.entity ? `WHERE entity = ?` : '';
  const args: unknown[] = params.entity ? [params.entity] : [];
  args.push(params.limit ?? 100, params.offset ?? 0);

  return db()
    .prepare(
      `SELECT a.*, u.full_name AS actor_name
         FROM audit_log a
         LEFT JOIN app_user u ON u.id = a.actor_id
         ${where}
        ORDER BY a.at DESC, a.id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...args);
}
