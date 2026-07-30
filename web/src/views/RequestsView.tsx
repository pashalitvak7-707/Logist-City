/**
 * Заявки на резервирование и выдачу. Здесь выполняется подтверждение резерва —
 * операция, вокруг которой построен ТЗ п. 22.7.
 */

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, fmt, type RequestDetail, type RequestRow } from '../api.ts';
import { useShell } from '../shell.tsx';

const STATUS_LABELS: Record<string, string> = {
  draft: 'Черновик',
  submitted: 'На согласовании',
  confirmed: 'Резерв подтверждён',
  issued: 'Выдано',
  closed: 'Закрыта',
  rejected: 'Отклонена',
  cancelled: 'Отменена',
  expired: 'Срок истёк',
};

/** Прогресс заявки по маршруту обработки (ТЗ FR-04). */
function routeSteps(status: string): Array<'done' | 'failed' | ''> {
  const order = ['submitted', 'confirmed', 'issued', 'closed'];
  if (['rejected', 'cancelled', 'expired'].includes(status)) return ['done', 'failed', '', ''];
  const idx = order.indexOf(status);
  return order.map((_, i) => (i <= idx ? 'done' : ''));
}

export default function RequestsView(): JSX.Element {
  const { can, notify, refresh, revision, reference, users } = useShell();
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [summary, setSummary] = useState<Array<{ status: string; n: number }>>([]);
  const [filter, setFilter] = useState<string>('');
  const [mine, setMine] = useState(false);
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (mine) params.set('mine', 'true');
    setLoading(true);
    api
      .requests(params)
      .then((r) => {
        setRows(r.requests);
        setSummary(r.summary);
      })
      .catch((e) => notify(e.message, 'error'))
      .finally(() => setLoading(false));
  }, [filter, mine, notify]);

  useEffect(load, [load, revision]);

  const count = (status: string): number => summary.find((s) => s.status === status)?.n ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Заявки и резервы</h1>
          <p>Резервирование, выдача и отгрузка ТМЦ с привязкой к ОКС и позициям ВОР</p>
        </div>
      </div>

      <div className="request-summary">
        <div className="request-stat">
          <b>{count('submitted')}</b>
          <span>на согласовании</span>
        </div>
        <div className="request-stat">
          <b>{count('confirmed')}</b>
          <span>резерв подтверждён</span>
        </div>
        <div className="request-stat">
          <b>{count('issued')}</b>
          <span>выдано на объект</span>
        </div>
        <div className="request-stat">
          <b>{count('expired') + count('rejected')}</b>
          <span>отклонено / истекло</span>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          className="filter-select"
          style={{ width: 230 }}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">Все статусы</option>
          {reference?.statuses.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          Только мои заявки
        </label>
        <button className="btn sm" onClick={load} style={{ marginLeft: 'auto' }}>
          Обновить
        </button>
      </div>

      <div className="table-card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>№ и дата</th>
                <th>Позиция</th>
                <th>ОКС / ВОР</th>
                <th>Количество</th>
                <th>Срок резерва</th>
                <th>Ответственный</th>
                <th>Статус</th>
                <th>Маршрут</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={8} className="loading">
                    Загрузка…
                  </td>
                </tr>
              )}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ color: 'var(--muted)', padding: 30, textAlign: 'center' }}>
                    Заявок не найдено.
                  </td>
                </tr>
              )}
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className="clickable"
                  onClick={() =>
                    api
                      .requestDetail(r.id)
                      .then(setDetail)
                      .catch((e) => notify(e.message, 'error'))
                  }
                >
                  <td>
                    {r.number}
                    <small>{fmt.date(r.created_at)}</small>
                  </td>
                  <td>
                    {r.nomenclature_name}
                    <small>{r.nomenclature_code ?? ''}</small>
                  </td>
                  <td>
                    {r.oks_code ?? '—'}
                    <small>{r.vor_code ?? r.oks_name ?? ''}</small>
                  </td>
                  <td>
                    {fmt.num(r.qty)} {r.unit ?? ''}
                    <small>{r.warehouse_name}</small>
                  </td>
                  <td>{fmt.date(r.reserve_until)}</td>
                  <td>{r.responsible_name ?? '—'}</td>
                  <td>
                    <span className={`chip ${r.status}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                  </td>
                  <td>
                    <div className="timeline">
                      {routeSteps(r.status).map((s, i) => (
                        <i key={i} className={`step ${s}`} />
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <RequestDetailModal
          detail={detail}
          users={users}
          canConfirm={can('reservation.confirm')}
          canIssue={can('reservation.issue')}
          canCancel={can('reservation.cancel')}
          onClose={() => setDetail(null)}
          onChanged={() => {
            setDetail(null);
            load();
            refresh();
          }}
          notify={notify}
        />
      )}
    </>
  );
}

function RequestDetailModal({
  detail,
  users,
  canConfirm,
  canIssue,
  canCancel,
  onClose,
  onChanged,
  notify,
}: {
  detail: RequestDetail;
  users: Array<{ id: number; full_name: string }>;
  canConfirm: boolean;
  canIssue: boolean;
  canCancel: boolean;
  onClose: () => void;
  onChanged: () => void;
  notify: (text: string, kind?: 'ok' | 'error' | 'warn') => void;
}): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reserveUntil, setReserveUntil] = useState(detail.reserve_until ?? '');
  const [responsibleId, setResponsibleId] = useState<number | ''>('');
  const [comment, setComment] = useState('');

  const act = async (fn: () => Promise<unknown>, successText: string): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await fn();
      notify(successText);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
        <button className="close" onClick={onClose}>
          ×
        </button>
        <div style={{ padding: '32px 34px' }}>
          <div className="detail-path">Заявка {detail.kind === 'issue' ? 'на выдачу' : 'на резервирование'}</div>
          <h2 style={{ margin: '8px 0 4px', fontSize: 24 }}>{detail.number}</h2>
          <div className="detail-code">
            создана {fmt.dateTime(detail.created_at)} · {detail.author_name ?? '—'}
          </div>

          <div className="status-line">
            <span className={`chip ${detail.status}`}>
              {STATUS_LABELS[detail.status] ?? detail.status}
            </span>
          </div>

          <dl className="kv" style={{ margin: '16px 0' }}>
            <dt>Позиция</dt>
            <dd>
              {detail.nomenclature_name}
              <br />
              <span style={{ fontWeight: 400, color: 'var(--muted)', fontSize: 11 }}>
                код {detail.nomenclature_code ?? '—'} · артикул {detail.article ?? '—'}
              </span>
            </dd>
            <dt>Склад</dt>
            <dd>{detail.warehouse_name}</dd>
            <dt>Количество</dt>
            <dd>
              {fmt.num(detail.qty)} {detail.unit}
            </dd>
            <dt>ОКС</dt>
            <dd>{detail.oks_code ? `${detail.oks_code} — ${detail.oks_name}` : 'не указан'}</dd>
            <dt>Позиция ВОР</dt>
            <dd>{detail.vor_code ? `${detail.vor_code} — ${detail.vor_name}` : 'не привязана'}</dd>
            <dt>Срок резерва</dt>
            <dd>{fmt.date(detail.reserve_until)}</dd>
            <dt>Ответственное лицо</dt>
            <dd>{detail.responsible_name ?? 'не назначено'}</dd>
            <dt>Требуемая дата</dt>
            <dd>{fmt.date(detail.required_date)}</dd>
            {detail.purpose && (
              <>
                <dt>Назначение</dt>
                <dd style={{ fontWeight: 400 }}>{detail.purpose}</dd>
              </>
            )}
            {detail.reject_reason && (
              <>
                <dt>Причина отклонения</dt>
                <dd style={{ fontWeight: 400 }}>{detail.reject_reason}</dd>
              </>
            )}
            {detail.confirmed_at && (
              <>
                <dt>Подтверждён</dt>
                <dd>
                  {fmt.dateTime(detail.confirmed_at)} · {detail.confirmed_by_name ?? '—'}
                </dd>
              </>
            )}
          </dl>

          {detail.status === 'submitted' && canConfirm && (
            <div className="form-card">
              <div style={{ fontSize: 12, fontWeight: 900, marginBottom: 10 }}>
                Подтверждение резерва
              </div>
              <div className="form-row">
                <div className="form-field required">
                  <label>Срок резерва</label>
                  <input
                    type="date"
                    value={reserveUntil}
                    onChange={(e) => setReserveUntil(e.target.value)}
                  />
                </div>
                <div className="form-field required">
                  <label>Ответственное лицо</label>
                  <select
                    value={responsibleId}
                    onChange={(e) => setResponsibleId(e.target.value ? Number(e.target.value) : '')}
                  >
                    <option value="">
                      {detail.responsible_name ? `Оставить: ${detail.responsible_name}` : 'Выберите'}
                    </option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-field">
                <label>Комментарий</label>
                <input value={comment} onChange={(e) => setComment(e.target.value)} />
              </div>

              {error && <div className="error-box">{error}</div>}

              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () =>
                        api.confirmRequest(detail.id, {
                          reserveUntil: reserveUntil || undefined,
                          responsibleId: responsibleId || undefined,
                          comment: comment || undefined,
                        }),
                      `Резерв по заявке ${detail.number} подтверждён`,
                    )
                  }
                >
                  Подтвердить резерв
                </button>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () =>
                        api.changeRequestStatus(detail.id, {
                          status: 'rejected',
                          rejectReason: comment || 'Отклонено без указания причины',
                        }),
                      `Заявка ${detail.number} отклонена`,
                    )
                  }
                >
                  Отклонить
                </button>
              </div>
              <div className="hint">
                Подтверждение возможно только при указании ОКС, количества, срока резерва и
                ответственного лица (ТЗ п. 22.7). Свободный остаток проверяется в момент
                подтверждения: занять больше свободного нельзя.
              </div>
            </div>
          )}

          {detail.status === 'confirmed' && (canIssue || canCancel) && (
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              {canIssue && (
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => api.changeRequestStatus(detail.id, { status: 'issued', comment: 'Выдано на объект' }),
                      `По заявке ${detail.number} оформлена выдача`,
                    )
                  }
                >
                  Оформить выдачу
                </button>
              )}
              {canCancel && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => api.changeRequestStatus(detail.id, { status: 'cancelled' }),
                      `Резерв по заявке ${detail.number} снят`,
                    )
                  }
                >
                  Снять резерв
                </button>
              )}
            </div>
          )}

          {error && detail.status !== 'submitted' && <div className="error-box">{error}</div>}

          <div className="spec-title">История изменения статуса</div>
          <div className="table-wrap">
            <table className="data" style={{ minWidth: 420 }}>
              <thead>
                <tr>
                  <th>Дата</th>
                  <th>Переход</th>
                  <th>Пользователь</th>
                </tr>
              </thead>
              <tbody>
                {detail.events.map((e, i) => (
                  <tr key={i}>
                    <td>{fmt.dateTime(e.at)}</td>
                    <td>
                      {e.from_status ? `${STATUS_LABELS[e.from_status] ?? e.from_status} → ` : ''}
                      {STATUS_LABELS[e.to_status] ?? e.to_status}
                      {e.comment && <small>{e.comment}</small>}
                    </td>
                    <td>{e.actor_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="hint">
            История заявки неизменяема: записи нельзя изменить или удалить (ТЗ п. 22.3).
          </div>
        </div>
      </div>
    </div>
  );
}
