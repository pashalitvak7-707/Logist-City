import { readFileSync } from 'node:fs';
import type { MappingProfile } from './integration/onec/profiles.ts';

/**
 * Конфигурация задаётся переменными окружения (12-factor): секреты не попадают
 * в репозиторий, тестовый и промышленный контуры отличаются только окружением
 * (ТЗ п. 15).
 */
export const config = {
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '0.0.0.0',

  onec: {
    /** mock — демонстрационный режим без 1С; odata — боевой обмен. */
    adapter: (process.env.ONEC_ADAPTER ?? 'mock') as 'mock' | 'odata',
    baseUrl: process.env.ONEC_BASE_URL ?? '',
    username: process.env.ONEC_USER ?? '',
    password: process.env.ONEC_PASSWORD ?? '',
    profileId: process.env.ONEC_PROFILE ?? 'ut11',
    profileFile: process.env.ONEC_PROFILE_FILE ?? '',
    pageSize: Number(process.env.ONEC_PAGE_SIZE ?? 1000),
    timeoutMs: Number(process.env.ONEC_TIMEOUT_MS ?? 60_000),
    /** Периодичность автоматической синхронизации, мин. 0 — выключено. */
    syncIntervalMinutes: Number(process.env.ONEC_SYNC_INTERVAL_MIN ?? 0),
  },

  mock: {
    seed: Number(process.env.ONEC_MOCK_SEED ?? 20260730),
    targetItems: Number(process.env.ONEC_MOCK_ITEMS ?? 10_400),
    /** Доля падающих отправок — для демонстрации повторной отправки. */
    failureRate: Number(process.env.ONEC_MOCK_FAILURE_RATE ?? 0),
    latencyMs: Number(process.env.ONEC_MOCK_LATENCY_MS ?? 0),
  },

  retry: {
    maxAttempts: Number(process.env.EXCHANGE_MAX_ATTEMPTS ?? 5),
    baseDelaySeconds: Number(process.env.EXCHANGE_RETRY_BASE_SEC ?? 30),
  },
};

export function loadProfileOverride(): MappingProfile | undefined {
  if (!config.onec.profileFile) return undefined;
  const raw = readFileSync(config.onec.profileFile, 'utf8');
  return JSON.parse(raw) as MappingProfile;
}
