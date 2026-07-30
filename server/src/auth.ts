/**
 * Роли и разграничение доступа (ТЗ п. 5, п. 14, п. 22.6).
 *
 * В демонстрационном контуре текущий пользователь передаётся заголовком
 * X-User-Id — это позволяет показывать ролевую модель без развёртывания
 * каталога учётных записей.
 *
 * В промышленном контуре этот модуль заменяется проверкой токена
 * корпоративной аутентификации (OIDC/SAML, ТЗ п. 10). Точка замены одна —
 * функция resolveUser; вся проверка полномочий (can / requirePermission)
 * остаётся без изменений.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from './db/index.ts';

export type Role =
  | 'initiator'
  | 'buyer'
  | 'manager'
  | 'supplier'
  | 'warehouse'
  | 'admin'
  | 'auditor'
  | 'rp'
  | 'gip'
  | 'gap'
  | 'rs'
  | 'dlz';

export const ROLE_LABELS: Record<Role, string> = {
  initiator: 'Инициатор',
  buyer: 'Закупщик',
  manager: 'Руководитель',
  supplier: 'Поставщик',
  warehouse: 'Логистика / склад',
  admin: 'Администратор',
  auditor: 'Аудитор / наблюдатель',
  rp: 'Руководитель проекта (РП)',
  gip: 'Главный инженер проекта (ГИП)',
  gap: 'Главный архитектор проекта (ГАП)',
  rs: 'Руководитель строительства (РС)',
  dlz: 'Дирекция по логистике и закупкам (ДЛиЗ)',
};

export type Permission =
  | 'catalog.view'
  | 'stock.view'
  | 'reservation.create'
  | 'reservation.confirm'
  | 'reservation.issue'
  | 'reservation.cancel'
  | 'order.create'
  | 'order.send'
  | 'integration.view'
  | 'integration.run'
  | 'audit.view'
  | 'admin';

/** Принцип минимальных полномочий: право выдаётся явно, а не по умолчанию. */
const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  initiator: ['catalog.view', 'stock.view', 'reservation.create', 'order.create'],
  buyer: [
    'catalog.view',
    'stock.view',
    'reservation.create',
    'reservation.cancel',
    'order.create',
    'order.send',
    'integration.view',
  ],
  manager: [
    'catalog.view',
    'stock.view',
    'reservation.create',
    'reservation.confirm',
    'reservation.cancel',
    'order.create',
    'order.send',
    'integration.view',
    'audit.view',
  ],
  supplier: ['catalog.view'],
  warehouse: [
    'catalog.view',
    'stock.view',
    'reservation.confirm',
    'reservation.issue',
    'reservation.cancel',
    'integration.view',
  ],
  admin: [
    'catalog.view',
    'stock.view',
    'reservation.create',
    'reservation.confirm',
    'reservation.issue',
    'reservation.cancel',
    'order.create',
    'order.send',
    'integration.view',
    'integration.run',
    'audit.view',
    'admin',
  ],
  auditor: ['catalog.view', 'stock.view', 'integration.view', 'audit.view'],
  // Роли планирования ОКС (ТЗ п. 22.6): просмотр витрины и создание заявок.
  rp: ['catalog.view', 'stock.view', 'reservation.create', 'reservation.confirm', 'order.create'],
  gip: ['catalog.view', 'stock.view', 'reservation.create', 'order.create'],
  gap: ['catalog.view', 'stock.view', 'reservation.create'],
  rs: ['catalog.view', 'stock.view', 'reservation.create', 'reservation.issue'],
  dlz: [
    'catalog.view',
    'stock.view',
    'reservation.create',
    'reservation.confirm',
    'order.create',
    'order.send',
    'integration.view',
  ],
};

export interface CurrentUser {
  id: number;
  login: string;
  fullName: string;
  role: Role;
  position: string | null;
  permissions: Permission[];
}

export function can(user: CurrentUser | null, permission: Permission): boolean {
  if (!user) return false;
  return user.permissions.includes(permission);
}

export function resolveUser(request: FastifyRequest): CurrentUser | null {
  const header = request.headers['x-user-id'];
  const id = Number(Array.isArray(header) ? header[0] : header);

  const row = (
    Number.isFinite(id) && id > 0
      ? db().prepare(`SELECT * FROM app_user WHERE id = ? AND is_active = 1`).get(id)
      : db().prepare(`SELECT * FROM app_user WHERE is_active = 1 ORDER BY id LIMIT 1`).get()
  ) as
    | { id: number; login: string; full_name: string; role: string; position: string | null }
    | undefined;

  if (!row) return null;
  const role = row.role as Role;
  return {
    id: row.id,
    login: row.login,
    fullName: row.full_name,
    role,
    position: row.position,
    permissions: ROLE_PERMISSIONS[role] ?? [],
  };
}

export function requirePermission(permission: Permission) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const user = resolveUser(request);
    if (!user) {
      await reply.code(401).send({ error: 'Пользователь не определён' });
      return;
    }
    if (!can(user, permission)) {
      await reply.code(403).send({
        error: `Недостаточно прав: требуется «${permission}» (роль «${ROLE_LABELS[user.role]}»)`,
      });
      return;
    }
    (request as FastifyRequest & { user: CurrentUser }).user = user;
  };
}

export function listUsers(): unknown[] {
  return db()
    .prepare(
      `SELECT id, login, full_name, position, role, department
         FROM app_user WHERE is_active = 1 ORDER BY id`,
    )
    .all()
    .map((row) => {
      const u = row as { role: string };
      return {
        ...(row as object),
        role_label: ROLE_LABELS[u.role as Role] ?? u.role,
        permissions: ROLE_PERMISSIONS[u.role as Role] ?? [],
      };
    });
}
