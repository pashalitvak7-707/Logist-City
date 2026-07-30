/**
 * HTTP API Платформы.
 *
 * Общие принципы:
 *   — все операции, меняющие состояние, требуют явного права (ТЗ п. 14);
 *   — доменные ошибки возвращаются с понятным текстом и кодом, чтобы
 *     интерфейс показывал причину, а не «что-то пошло не так» (ТЗ п. 12);
 *   — значимые действия попадают в неизменяемый журнал (ТЗ FR-11).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db/index.ts';
import { config } from '../config.ts';
import {
  attributeFacets,
  categoryTree,
  getNomenclature,
  manufacturerFacets,
  searchCatalog,
  stockKpis,
} from '../domain/catalog.ts';
import {
  DomainError,
  STATUS_LABELS,
  changeStatus,
  confirmReservation,
  createRequest,
  expireOverdueReservations,
  getFreeStock,
  getRequest,
  type ReservationStatus,
} from '../domain/reservations.ts';
import {
  ORDER_STATUS_LABELS,
  createOrder,
  getOrder,
  retryPendingOrders,
  sendOrderTo1C,
} from '../domain/orders.ts';
import { listAudit } from '../domain/audit.ts';
import { runSync } from '../integration/sync.ts';
import { journalStats } from '../integration/journal.ts';
import { getAdapter } from '../integration/onec/factory.ts';
import { probeOneC } from '../integration/onec/discovery.ts';
import { PROFILES } from '../integration/onec/profiles.ts';
import { ROLE_LABELS, listUsers, requirePermission, resolveUser, type CurrentUser } from '../auth.ts';
import { renderPlaceholder } from './placeholder-image.ts';

type AuthedRequest = FastifyRequest & { user: CurrentUser };

function handleDomainError(err: unknown, reply: FastifyReply): boolean {
  if (err instanceof DomainError) {
    reply.code(422).send({ error: err.message, code: err.code, details: err.details });
    return true;
  }
  return false;
}

function toArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) return value.map(String);
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // --- текущий пользователь и справочники ------------------------------------

  app.get('/api/me', async (request) => {
    const user = resolveUser(request);
    if (!user) return { user: null, roleLabel: null };
    // Форма ответа совпадает с /api/users, чтобы интерфейс работал с одним
    // представлением пользователя независимо от источника.
    return {
      user: {
        ...user,
        full_name: user.fullName,
        role_label: ROLE_LABELS[user.role],
      },
      roleLabel: ROLE_LABELS[user.role],
    };
  });

  app.get('/api/users', async () => ({ users: listUsers() }));

  app.get('/api/reference', async () => {
    const d = db();
    return {
      warehouses: d
        .prepare(`SELECT id, name, code_1c, ownership FROM warehouse WHERE is_active = 1 ORDER BY name`)
        .all(),
      oks: d.prepare(`SELECT id, code, name, stage FROM oks WHERE is_active = 1 ORDER BY code`).all(),
      vor: d
        .prepare(`SELECT id, oks_id, code, name, unit, qty_planned FROM vor_position ORDER BY oks_id, code`)
        .all(),
      statuses: Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
      orderStatuses: Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => ({ value, label })),
    };
  });

  // --- каталог и витрина -----------------------------------------------------

  app.get('/api/catalog', { preHandler: requirePermission('catalog.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;

    // Фильтры по характеристикам приходят как attr.<ключ>=значение1,значение2
    const attributes: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(q)) {
      if (!key.startsWith('attr.')) continue;
      const values = toArray(value);
      if (values?.length) attributes[key.slice(5)] = values;
    }

    return searchCatalog({
      q: q.q ? String(q.q) : undefined,
      categoryId: q.categoryId ? Number(q.categoryId) : undefined,
      warehouseId: q.warehouseId ? Number(q.warehouseId) : undefined,
      availability: toArray(q.availability),
      manufacturer: toArray(q.manufacturer),
      minFree: q.minFree !== undefined && q.minFree !== '' ? Number(q.minFree) : undefined,
      maxFree: q.maxFree !== undefined && q.maxFree !== '' ? Number(q.maxFree) : undefined,
      onlyFree: q.onlyFree === 'true' || q.onlyFree === '1',
      onlyOrderable: q.onlyOrderable === 'true' || q.onlyOrderable === '1',
      attributes: Object.keys(attributes).length ? attributes : undefined,
      sort: q.sort as never,
      page: q.page ? Number(q.page) : 1,
      pageSize: q.pageSize ? Number(q.pageSize) : 24,
    });
  });

  app.get('/api/catalog/kpis', { preHandler: requirePermission('stock.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;
    return stockKpis(q.warehouseId ? Number(q.warehouseId) : undefined);
  });

  app.get('/api/categories', { preHandler: requirePermission('catalog.view') }, async () => ({
    categories: categoryTree(),
  }));

  app.get('/api/facets', { preHandler: requirePermission('catalog.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;
    return {
      attributes: attributeFacets(q.categoryId ? Number(q.categoryId) : undefined),
      manufacturers: manufacturerFacets(),
    };
  });

  app.get('/api/catalog/:id', { preHandler: requirePermission('catalog.view') }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const item = getNomenclature(id);
    if (!item) return reply.code(404).send({ error: 'Позиция не найдена' });
    return item;
  });

  // Изображение-заглушка по позиции (см. placeholder-image.ts).
  app.get('/api/catalog/:id/image.svg', async (request, reply) => {
    const raw = (request.params as { id: string }).id;
    const id = Number(raw);
    const row = Number.isFinite(id)
      ? (db().prepare(`SELECT name, id FROM nomenclature WHERE id = ?`).get(id) as
          | { name: string; id: number }
          | undefined)
      : (db().prepare(`SELECT name, id FROM nomenclature WHERE guid_1c = ?`).get(raw) as
          | { name: string; id: number }
          | undefined);

    reply.header('Content-Type', 'image/svg+xml; charset=utf-8');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(renderPlaceholder(row?.name ?? 'ТМЦ', row?.id ?? 0));
  });

  app.get('/api/stock/free', { preHandler: requirePermission('stock.view') }, async (request) => {
    const q = request.query as Record<string, string>;
    return getFreeStock(Number(q.nomenclatureId), Number(q.warehouseId));
  });

  // --- заявки на резервирование и выдачу -------------------------------------

  app.get('/api/requests', { preHandler: requirePermission('stock.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;
    const where: string[] = [];
    const params: unknown[] = [];

    const statuses = toArray(q.status);
    if (statuses?.length) {
      where.push(`r.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
    if (q.oksId) {
      where.push('r.oks_id = ?');
      params.push(Number(q.oksId));
    }
    if (q.mine === 'true') {
      const user = resolveUser(request);
      where.push('(r.created_by = ? OR r.responsible_id = ?)');
      params.push(user?.id ?? 0, user?.id ?? 0);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db()
      .prepare(
        `SELECT r.id, r.number, r.kind, r.status, r.qty, r.required_date, r.reserve_until,
                r.created_at, r.confirmed_at,
                n.name AS nomenclature_name, n.code_1c AS nomenclature_code, n.unit,
                w.name AS warehouse_name,
                o.code AS oks_code, o.name AS oks_name,
                v.code AS vor_code,
                au.full_name AS author_name,
                re.full_name AS responsible_name
           FROM reservation_request r
           JOIN nomenclature n ON n.id = r.nomenclature_id
           JOIN warehouse w    ON w.id = r.warehouse_id
           LEFT JOIN oks o          ON o.id  = r.oks_id
           LEFT JOIN vor_position v ON v.id  = r.vor_position_id
           LEFT JOIN app_user au    ON au.id = r.created_by
           LEFT JOIN app_user re    ON re.id = r.responsible_id
           ${clause}
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT ?`,
      )
      .all(...params, Number(q.limit ?? 200));

    const summary = db()
      .prepare(`SELECT status, COUNT(*) AS n FROM reservation_request GROUP BY status`)
      .all();

    return { requests: rows, summary, statusLabels: STATUS_LABELS };
  });

  app.get('/api/requests/:id', { preHandler: requirePermission('stock.view') }, async (request, reply) => {
    const item = getRequest(Number((request.params as { id: string }).id));
    if (!item) return reply.code(404).send({ error: 'Заявка не найдена' });
    return item;
  });

  app.post('/api/requests', { preHandler: requirePermission('reservation.create') }, async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    const user = (request as AuthedRequest).user;
    try {
      const result = createRequest({
        kind: (body.kind as never) ?? 'reserve',
        nomenclatureId: Number(body.nomenclatureId),
        warehouseId: Number(body.warehouseId),
        qty: Number(body.qty),
        oksId: body.oksId ? Number(body.oksId) : null,
        vorPositionId: body.vorPositionId ? Number(body.vorPositionId) : null,
        reserveUntil: (body.reserveUntil as string) ?? null,
        responsibleId: body.responsibleId ? Number(body.responsibleId) : null,
        requiredDate: (body.requiredDate as string) ?? null,
        purpose: (body.purpose as string) ?? null,
        createdBy: user.id,
      });
      return reply.code(201).send(result);
    } catch (err) {
      if (handleDomainError(err, reply)) return;
      throw err;
    }
  });

  /**
   * Подтверждение резерва (ТЗ п. 22.7) — отдельная операция, а не смена
   * статуса: только здесь проверяются обязательные реквизиты и свободный
   * остаток.
   */
  app.post(
    '/api/requests/:id/confirm',
    { preHandler: requirePermission('reservation.confirm') },
    async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const user = (request as AuthedRequest).user;
      try {
        return confirmReservation({
          requestId: Number((request.params as { id: string }).id),
          actorId: user.id,
          oksId: body.oksId ? Number(body.oksId) : undefined,
          reserveUntil: (body.reserveUntil as string) ?? undefined,
          responsibleId: body.responsibleId ? Number(body.responsibleId) : undefined,
          qty: body.qty !== undefined ? Number(body.qty) : undefined,
          comment: body.comment as string | undefined,
        });
      } catch (err) {
        if (handleDomainError(err, reply)) return;
        throw err;
      }
    },
  );

  app.post('/api/requests/:id/status', { preHandler: requirePermission('stock.view') }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const to = body.status as ReservationStatus;
    const user = resolveUser(request);
    if (!user) return reply.code(401).send({ error: 'Пользователь не определён' });

    // Выдача и отмена требуют разных прав.
    const required = to === 'issued' ? 'reservation.issue' : 'reservation.cancel';
    if (!user.permissions.includes(required)) {
      return reply.code(403).send({
        error: `Недостаточно прав: требуется «${required}» (роль «${ROLE_LABELS[user.role]}»)`,
      });
    }

    try {
      return changeStatus({
        requestId: Number((request.params as { id: string }).id),
        to,
        actorId: user.id,
        comment: body.comment as string | undefined,
        rejectReason: body.rejectReason as string | undefined,
      });
    } catch (err) {
      if (handleDomainError(err, reply)) return;
      throw err;
    }
  });

  app.post(
    '/api/requests/expire-overdue',
    { preHandler: requirePermission('admin') },
    async (request) => {
      const user = (request as AuthedRequest).user;
      return { expired: expireOverdueReservations(user.id) };
    },
  );

  // --- заказы ----------------------------------------------------------------

  app.get('/api/orders', { preHandler: requirePermission('catalog.view') }, async () => ({
    orders: db()
      .prepare(
        `SELECT o.id, o.number, o.status, o.required_date, o.created_at, o.sent_at,
                o.doc_number_1c, o.last_error,
                oks.code AS oks_code, oks.name AS oks_name,
                u.full_name AS author_name,
                (SELECT COUNT(*) FROM purchase_order_line l WHERE l.order_id = o.id) AS line_count,
                (SELECT COALESCE(SUM(l.qty),0) FROM purchase_order_line l WHERE l.order_id = o.id) AS total_qty
           FROM purchase_order o
           LEFT JOIN oks ON oks.id = o.oks_id
           LEFT JOIN app_user u ON u.id = o.created_by
          ORDER BY o.id DESC LIMIT 100`,
      )
      .all(),
    statusLabels: ORDER_STATUS_LABELS,
  }));

  app.get('/api/orders/:id', { preHandler: requirePermission('catalog.view') }, async (request, reply) => {
    const order = getOrder(Number((request.params as { id: string }).id));
    if (!order) return reply.code(404).send({ error: 'Заказ не найден' });
    return order;
  });

  app.post('/api/orders', { preHandler: requirePermission('order.create') }, async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    const user = (request as AuthedRequest).user;
    try {
      return reply.code(201).send(
        createOrder({
          oksId: body.oksId ? Number(body.oksId) : null,
          requiredDate: (body.requiredDate as string) ?? null,
          comment: (body.comment as string) ?? null,
          createdBy: user.id,
          lines: ((body.lines as unknown[]) ?? []).map((raw) => {
            const line = raw as Record<string, unknown>;
            return {
              nomenclatureId: Number(line.nomenclatureId),
              warehouseId: line.warehouseId ? Number(line.warehouseId) : null,
              qty: Number(line.qty),
              vorPositionId: line.vorPositionId ? Number(line.vorPositionId) : null,
              comment: (line.comment as string) ?? null,
            };
          }),
        }),
      );
    } catch (err) {
      if (handleDomainError(err, reply)) return;
      throw err;
    }
  });

  /** Передача заказа в 1С — базовый сценарий Заказчика. */
  app.post('/api/orders/:id/send', { preHandler: requirePermission('order.send') }, async (request, reply) => {
    const user = (request as AuthedRequest).user;
    try {
      const result = await sendOrderTo1C(Number((request.params as { id: string }).id), user.id);
      return reply.code(result.ok ? 200 : 502).send(result);
    } catch (err) {
      if (handleDomainError(err, reply)) return;
      throw err;
    }
  });

  app.post('/api/orders/retry', { preHandler: requirePermission('integration.run') }, async (request) => {
    const user = (request as AuthedRequest).user;
    return retryPendingOrders(user.id);
  });

  // --- интеграция ------------------------------------------------------------

  app.get('/api/integration/status', { preHandler: requirePermission('integration.view') }, async () => {
    const adapter = getAdapter();
    const d = db();
    return {
      adapter: adapter.id,
      profile: adapter.profileId,
      baseUrl: config.onec.adapter === 'odata' ? config.onec.baseUrl : null,
      syncIntervalMinutes: config.onec.syncIntervalMinutes,
      journal: journalStats(),
      lastRuns: d.prepare(`SELECT * FROM sync_run ORDER BY id DESC LIMIT 10`).all(),
      availableProfiles: PROFILES.map((p) => ({ id: p.id, name: p.name, description: p.description })),
    };
  });

  app.get('/api/integration/journal', { preHandler: requirePermission('integration.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;
    const where: string[] = [];
    const params: unknown[] = [];
    const statuses = toArray(q.status);
    if (statuses?.length) {
      where.push(`status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
    if (q.direction) {
      where.push('direction = ?');
      params.push(String(q.direction));
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    return {
      entries: db()
        .prepare(
          `SELECT id, created_at, updated_at, direction, operation, entity, entity_id,
                  status, attempt, max_attempts, next_retry_at, http_status, duration_ms, error
             FROM exchange_journal ${clause}
            ORDER BY id DESC LIMIT ?`,
        )
        .all(...params, Number(q.limit ?? 100)),
      stats: journalStats(),
    };
  });

  app.get('/api/integration/journal/:id', { preHandler: requirePermission('integration.view') }, async (request, reply) => {
    const entry = db()
      .prepare(`SELECT * FROM exchange_journal WHERE id = ?`)
      .get(Number((request.params as { id: string }).id));
    if (!entry) return reply.code(404).send({ error: 'Запись журнала не найдена' });
    return entry;
  });

  app.post('/api/integration/sync', { preHandler: requirePermission('integration.run') }, async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    return runSync({
      scope: toArray(body.scope) as never,
      mode: (body.mode as 'full' | 'delta') ?? 'full',
      since: body.since as string | undefined,
    });
  });

  /** Обследование учётной системы прямо из интерфейса (ТЗ п. 16, этап 1). */
  app.post('/api/integration/probe', { preHandler: requirePermission('integration.run') }, async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.baseUrl || body.metadataFile) {
      return probeOneC({
        baseUrl: body.baseUrl as string | undefined,
        username: body.username as string | undefined,
        password: body.password as string | undefined,
        metadataFile: body.metadataFile as string | undefined,
      });
    }
    return getAdapter().probe();
  });

  // --- аналитика и аудит -----------------------------------------------------

  app.get('/api/dashboard', { preHandler: requirePermission('stock.view') }, async () => {
    const d = db();
    return {
      kpis: stockKpis(),
      requestsByStatus: d
        .prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(qty),0) AS qty
                    FROM reservation_request GROUP BY status`)
        .all(),
      reservationsByOks: d
        .prepare(
          `SELECT o.code, o.name, COUNT(r.id) AS requests, COALESCE(SUM(r.qty),0) AS qty
             FROM oks o
             LEFT JOIN reservation_request r ON r.oks_id = o.id AND r.status IN ('confirmed','issued')
            GROUP BY o.id ORDER BY qty DESC`,
        )
        .all(),
      stockByWarehouse: d
        .prepare(
          `SELECT w.name,
                  COALESCE(SUM(vf.qty_total),0)    AS qty_total,
                  COALESCE(SUM(vf.qty_reserved),0) AS qty_reserved,
                  COALESCE(SUM(vf.qty_free),0)     AS qty_free,
                  COUNT(DISTINCT vf.nomenclature_id) AS positions
             FROM warehouse w
             LEFT JOIN v_stock_free vf ON vf.warehouse_id = w.id
            GROUP BY w.id ORDER BY qty_total DESC`,
        )
        .all(),
      expiringSoon: d
        .prepare(
          `SELECT r.number, r.qty, r.reserve_until, n.name AS nomenclature_name, n.unit,
                  o.code AS oks_code, u.full_name AS responsible_name
             FROM reservation_request r
             JOIN nomenclature n ON n.id = r.nomenclature_id
             LEFT JOIN oks o ON o.id = r.oks_id
             LEFT JOIN app_user u ON u.id = r.responsible_id
            WHERE r.status = 'confirmed' AND r.reserve_until IS NOT NULL
              AND r.reserve_until <= date('now', '+14 day')
            ORDER BY r.reserve_until LIMIT 20`,
        )
        .all(),
      ordersByStatus: d
        .prepare(`SELECT status, COUNT(*) AS n FROM purchase_order GROUP BY status`)
        .all(),
      journal: journalStats(),
    };
  });

  app.get('/api/audit', { preHandler: requirePermission('audit.view') }, async (request) => {
    const q = request.query as Record<string, unknown>;
    return {
      entries: listAudit({
        limit: Number(q.limit ?? 100),
        offset: Number(q.offset ?? 0),
        entity: q.entity ? String(q.entity) : undefined,
      }),
    };
  });

  app.get('/api/health', async () => {
    const d = db();
    const items = (d.prepare(`SELECT COUNT(*) AS n FROM nomenclature`).get() as { n: number }).n;
    return {
      status: 'ok',
      adapter: config.onec.adapter,
      nomenclature: items,
      uptimeSec: Math.round(process.uptime()),
    };
  });
}
