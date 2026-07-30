import { config, loadProfileOverride } from '../../config.ts';
import { MockAdapter } from './mock-adapter.ts';
import { ODataAdapter } from './odata-adapter.ts';
import type { OneCAdapter } from './types.ts';

let cached: OneCAdapter | null = null;

/**
 * Единственная точка, где Платформа выбирает реализацию обмена.
 * Весь остальной код работает через интерфейс OneCAdapter, поэтому переход
 * с демонстрационного режима на боевой не затрагивает домен и API.
 */
export function getAdapter(): OneCAdapter {
  if (cached) return cached;

  if (config.onec.adapter === 'odata') {
    if (!config.onec.baseUrl) {
      throw new Error(
        'ONEC_ADAPTER=odata требует ONEC_BASE_URL ' +
          '(например http://1c.example.ru/base/odata/standard.odata).',
      );
    }
    cached = new ODataAdapter({
      baseUrl: config.onec.baseUrl,
      username: config.onec.username,
      password: config.onec.password,
      profileId: config.onec.profileId,
      profileOverride: loadProfileOverride(),
      pageSize: config.onec.pageSize,
      timeoutMs: config.onec.timeoutMs,
    });
  } else {
    cached = new MockAdapter({
      seed: config.mock.seed,
      targetItems: config.mock.targetItems,
      failureRate: config.mock.failureRate,
      latencyMs: config.mock.latencyMs,
    });
  }

  return cached;
}

export function resetAdapter(): void {
  cached = null;
}
