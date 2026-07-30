/**
 * Раздел «Интеграция с 1С»: состояние обмена, журнал с повторной отправкой и
 * обследование учётной системы (ТЗ п. 10, п. 16 этап 1).
 *
 * Обследование отвечает на вопрос, который на старте проекта открыт: какая
 * конфигурация 1С стоит у Заказчика и хватает ли её данных для ТЗ п. 22.3.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  api,
  fmt,
  type IntegrationStatus,
  type JournalEntry,
  type ProbeResult,
} from '../api.ts';
import { useShell } from '../shell.tsx';

const COV_LABELS = { ok: 'ЕСТЬ', partial: 'ЧАСТИЧНО', missing: 'НЕТ' } as const;

export default function IntegrationView(): JSX.Element {
  const { can, notify, refresh } = useShell();
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [probeOpen, setProbeOpen] = useState(false);

  const load = useCallback(() => {
    api.integrationStatus().then(setStatus).catch((e) => notify(e.message, 'error'));
    api
      .journal(new URLSearchParams({ limit: '60' }))
      .then((r) => setEntries(r.entries))
      .catch((e) => notify(e.message, 'error'));
  }, [notify]);

  useEffect(load, [load]);

  const runSync = async (scope?: string[]): Promise<void> => {
    setSyncing(true);
    try {
      const result = await api.sync({ scope, mode: 'full' });
      const summary = Object.entries(result.stats)
        .map(([k, v]) => `${k}: +${v.created}/~${v.updated}`)
        .join(', ');
      notify(
        result.status === 'ok'
          ? `Синхронизация завершена за ${(result.durationMs / 1000).toFixed(1)} с. ${summary}`
          : `Синхронизация завершена с замечаниями: ${result.errors.join('; ')}`,
        result.status === 'ok' ? 'ok' : 'warn',
      );
      load();
      refresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : (err as Error).message, 'error');
    } finally {
      setSyncing(false);
    }
  };

  const journal = status?.journal;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Интеграция с 1С</h1>
          <p>Обмен справочниками и остатками, журнал операций и обследование учётной системы</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" onClick={() => setProbeOpen(true)}>
            Обследовать 1С
          </button>
          {can('integration.run') && (
            <>
              <button className="btn" disabled={syncing} onClick={() => runSync(['stock', 'incoming'])}>
                Обновить остатки
              </button>
              <button className="btn primary" disabled={syncing} onClick={() => runSync()}>
                {syncing ? 'Синхронизация…' : 'Полная синхронизация'}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="kpis">
        <div className="kpi accent">
          <div className="kpi-top">
            <span className="kpi-label">Успешных обменов</span>
            <span className="kpi-icon">✓</span>
          </div>
          <b>{fmt.num(journal?.ok)}</b>
          <small>всего операций в журнале</small>
        </div>
        <div className="kpi warn">
          <div className="kpi-top">
            <span className="kpi-label">Ожидают повтора</span>
            <span className="kpi-icon">↻</span>
          </div>
          <b>{fmt.num(journal?.retrying)}</b>
          <small>будут отправлены автоматически</small>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">Требуют вмешательства</span>
            <span className="kpi-icon">!</span>
          </div>
          <b style={{ color: journal?.dead ? 'var(--red)' : undefined }}>{fmt.num(journal?.dead)}</b>
          <small>исчерпаны попытки отправки</small>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">Ошибок за сутки</span>
            <span className="kpi-icon">◷</span>
          </div>
          <b>{fmt.num(journal?.last24hErrors)}</b>
          <small>мониторинг обмена</small>
        </div>
      </div>

      <div className="int-grid">
        <div className="card">
          <h3>Текущее подключение</h3>
          <dl className="kv">
            <dt>Режим обмена</dt>
            <dd>
              {status?.adapter === 'mock'
                ? 'Демонстрационный (без 1С)'
                : 'Стандартный интерфейс OData 1С'}
            </dd>
            <dt>Профиль соответствия</dt>
            <dd>{status?.profile ?? '—'}</dd>
            <dt>Адрес базы</dt>
            <dd>{status?.baseUrl ?? 'не задан'}</dd>
            <dt>Плановая синхронизация</dt>
            <dd>
              {status?.syncIntervalMinutes
                ? `каждые ${status.syncIntervalMinutes} мин.`
                : 'по требованию'}
            </dd>
          </dl>
          <div className="hint">
            Переключение на боевой контур выполняется переменными окружения
            (ONEC_ADAPTER=odata, ONEC_BASE_URL, ONEC_PROFILE) без изменения кода Платформы.
          </div>
        </div>

        <div className="card">
          <h3>Последние сеансы синхронизации</h3>
          <div className="table-wrap">
            <table className="data" style={{ minWidth: 400 }}>
              <thead>
                <tr>
                  <th>Начат</th>
                  <th>Режим</th>
                  <th>Статус</th>
                  <th>Итог</th>
                </tr>
              </thead>
              <tbody>
                {(status?.lastRuns ?? []).map((run) => {
                  const stats = run.stats ? (JSON.parse(run.stats) as Record<string, { created: number; updated: number }>) : {};
                  return (
                    <tr key={run.id}>
                      <td>{fmt.dateTime(run.started_at)}</td>
                      <td>{run.mode}</td>
                      <td>
                        <span className={`chip ${run.status === 'ok' ? 'ok' : 'error'}`}>{run.status}</span>
                      </td>
                      <td style={{ fontSize: 10 }}>
                        {Object.entries(stats)
                          .map(([k, v]) => `${k} +${v.created}/~${v.updated}`)
                          .join(', ') || run.error || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="table-card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Время</th>
                <th>Направление</th>
                <th>Операция</th>
                <th>Объект</th>
                <th>Статус</th>
                <th>Попытка</th>
                <th>Длительность</th>
                <th>Результат</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{fmt.dateTime(e.updated_at)}</td>
                  <td>{e.direction === 'in' ? 'из 1С' : 'в 1С'}</td>
                  <td>{e.operation}</td>
                  <td>
                    {e.entity ?? '—'}
                    {e.entity_id && <small>#{e.entity_id}</small>}
                  </td>
                  <td>
                    <span className={`chip ${e.status}`}>{e.status}</span>
                  </td>
                  <td>
                    {e.attempt} / {e.max_attempts}
                  </td>
                  <td>{e.duration_ms !== null ? `${e.duration_ms} мс` : '—'}</td>
                  <td style={{ maxWidth: 320 }}>
                    {e.error ?? (e.http_status ? `HTTP ${e.http_status}` : 'выполнено')}
                    {e.next_retry_at && <small>повтор в {fmt.dateTime(e.next_retry_at)}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {probeOpen && <ProbeModal onClose={() => setProbeOpen(false)} notify={notify} />}
    </>
  );
}

/** Обследование: подключение к 1С либо разбор сохранённого $metadata. */
function ProbeModal({
  onClose,
  notify,
}: {
  onClose: () => void;
  notify: (text: string, kind?: 'ok' | 'error' | 'warn') => void;
}): JSX.Element {
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [metadataFile, setMetadataFile] = useState('');
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.probe({
        baseUrl: baseUrl || undefined,
        username: username || undefined,
        password: password || undefined,
        metadataFile: metadataFile || undefined,
      });
      setResult(r);
      if (!r.ok) setError(r.error ?? 'Обследование не выполнено');
      else notify(`Обследование выполнено: найдено ${r.entitySets.length} наборов сущностей`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <button className="close" onClick={onClose}>
          ×
        </button>
        <div style={{ padding: '32px 34px' }}>
          <div className="detail-path">Предпроектное обследование</div>
          <h2 style={{ margin: '8px 0 6px', fontSize: 24 }}>Какая у вас 1С?</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0, lineHeight: 1.6 }}>
            Утилита читает $metadata стандартного интерфейса OData, определяет конфигурацию,
            сверяет её состав с требованиями ТЗ п. 22.3 и формирует черновик профиля
            соответствия. Если доступ к контуру закрыт, достаточно файла $metadata,
            сохранённого администратором 1С, — обследование выполняется офлайн.
          </p>

          <div className="form-row">
            <div className="form-field">
              <label>Адрес OData</label>
              <input
                value={baseUrl}
                placeholder="http://1c.example.ru/base/odata/standard.odata"
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label>Либо путь к сохранённому $metadata</label>
              <input
                value={metadataFile}
                placeholder="/path/to/metadata.xml"
                onChange={(e) => setMetadataFile(e.target.value)}
              />
            </div>
          </div>
          <div className="form-row">
            <div className="form-field">
              <label>Пользователь 1С</label>
              <input value={username} onChange={(e) => setUsername(e.target.value)} />
            </div>
            <div className="form-field">
              <label>Пароль</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>

          <button className="btn primary" disabled={busy} onClick={run} style={{ marginTop: 6 }}>
            {busy ? 'Обследование…' : 'Выполнить обследование'}
          </button>

          {error && <div className="error-box">{error}</div>}

          {result?.ok && (
            <>
              <div className="spec-title">Определение конфигурации</div>
              {result.bestProfile ? (
                <div className="hint" style={{ background: 'var(--green3)' }}>
                  Наиболее вероятно: <b>{result.candidates[0]?.profileName}</b> — совпадение{' '}
                  {result.confidence}%. Найдено {result.entitySets.length} наборов сущностей.
                </div>
              ) : (
                <div className="hint" style={{ background: '#fff3e7' }}>
                  Типовая конфигурация не определена — вероятна доработанная или самописная база.
                  Профиль соответствия составляется вручную по черновику ниже.
                </div>
              )}

              {result.candidates.map((c) => (
                <div key={c.profileId} style={{ margin: '10px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span>{c.profileName}</span>
                    <b>{c.score}%</b>
                  </div>
                  <div className="score-bar">
                    <i style={{ width: `${c.score}%` }} />
                  </div>
                </div>
              ))}

              <div className="spec-title">Покрытие требований ТЗ п. 22.3</div>
              <div className="card" style={{ padding: '4px 14px' }}>
                {result.coverage.map((c, i) => (
                  <div className="coverage-row" key={i}>
                    <span className={`cov-mark ${c.status}`}>{COV_LABELS[c.status]}</span>
                    <div>
                      <b style={{ fontSize: 11 }}>{c.requirement}</b>{' '}
                      <span style={{ color: 'var(--muted)', fontSize: 10 }}>({c.tzRef})</span>
                      {c.status !== 'ok' && <span className="note">{c.note}</span>}
                    </div>
                  </div>
                ))}
              </div>

              <div className="spec-title">Черновик профиля соответствия</div>
              <pre className="code">{JSON.stringify(result.draftProfile, null, 2)}</pre>
              <div className="hint">
                Черновик сверяется с администратором 1С, дополняется источниками для полей со
                статусом «НЕТ» и подключается переменной ONEC_PROFILE_FILE. Ни одно имя объекта 1С
                в коде Платформы не зашито.
              </div>

              <div className="spec-title">Обнаруженные наборы сущностей</div>
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 380 }}>
                  <thead>
                    <tr>
                      <th>Набор</th>
                      <th>Реквизитов</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.entitySets.slice(0, 60).map((s) => (
                      <tr key={s.name}>
                        <td>{s.name}</td>
                        <td>{s.properties.length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
