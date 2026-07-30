import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from './config.ts';
import { db, applySchema, isInitialised } from './db/index.ts';
import { registerRoutes } from './api/routes.ts';
import { runSync } from './integration/sync.ts';
import { expireOverdueReservations } from './domain/reservations.ts';
import { retryPendingOrders } from './domain/orders.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  bodyLimit: 10 * 1024 * 1024,
});

async function start(): Promise<void> {
  const database = db();
  if (!isInitialised(database)) {
    app.log.warn('Схема не найдена, создаю пустую. Наполнение данными: npm run db:reset');
    applySchema(database);
  }

  await app.register(cors, { origin: true });
  await registerRoutes(app);

  // Собранный интерфейс отдаётся тем же процессом (один контур на развёртывание).
  const webDist = resolve(__dirname, '../../web/dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Метод не найден' });
      }
      return reply.sendFile('index.html');
    });
  }

  await app.listen({ port: config.port, host: config.host });

  // --- фоновые регламенты ----------------------------------------------------

  // Снятие резервов с истёкшим сроком (ТЗ п. 22.7: резерв имеет срок).
  const expiryTimer = setInterval(
    () => {
      try {
        const n = expireOverdueReservations();
        if (n > 0) app.log.info({ expired: n }, 'Сняты резервы с истёкшим сроком');
      } catch (err) {
        app.log.error({ err }, 'Ошибка снятия просроченных резервов');
      }
    },
    60 * 60 * 1000,
  );

  // Повторная отправка зависших обменов (ТЗ п. 10).
  const retryTimer = setInterval(async () => {
    try {
      const result = await retryPendingOrders();
      if (result.attempted > 0) app.log.info(result, 'Повторная отправка заказов');
    } catch (err) {
      app.log.error({ err }, 'Ошибка повторной отправки');
    }
  }, 60 * 1000);

  // Периодическая синхронизация: ТЗ п. 22.6 требует обновления сведений
  // автоматически либо не позднее одного рабочего дня.
  let syncTimer: NodeJS.Timeout | undefined;
  if (config.onec.syncIntervalMinutes > 0) {
    syncTimer = setInterval(
      async () => {
        try {
          const result = await runSync({ scope: ['stock', 'incoming'], mode: 'delta' });
          app.log.info({ runId: result.runId, status: result.status }, 'Плановая синхронизация');
        } catch (err) {
          app.log.error({ err }, 'Ошибка плановой синхронизации');
        }
      },
      config.onec.syncIntervalMinutes * 60 * 1000,
    );
    app.log.info(`Плановая синхронизация каждые ${config.onec.syncIntervalMinutes} мин.`);
  }

  const shutdown = async (): Promise<void> => {
    clearInterval(expiryTimer);
    clearInterval(retryTimer);
    if (syncTimer) clearInterval(syncTimer);
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
