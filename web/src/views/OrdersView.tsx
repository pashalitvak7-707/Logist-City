/**
 * Заказы, уходящие в 1С. Базовый сценарий Заказчика: «сформировавшийся заказ
 * падает в 1С», с журналом попыток и повторной отправкой (ТЗ п. 10).
 */

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, fmt, type OrderDetail, type OrderRow } from '../api.ts';
import { useShell } from '../shell.tsx';

export default function OrdersView(): JSX.Element {
  const { can, notify, revision, refresh } = useShell();
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    api
      .orders()
      .then((r) => {
        setOrders(r.orders);
        setLabels(r.statusLabels);
      })
      .catch((e) => notify(e.message, 'error'))
      .finally(() => setLoading(false));
  }, [notify]);

  useEffect(load, [load, revision]);

  const send = async (id: number, number: string): Promise<void> => {
    setBusyId(id);
    try {
      const result = await api.sendOrder(id);
      if (result.ok) {
        notify(`Заказ ${number} принят в 1С, документ ${result.docNumber}`);
      } else {
        notify(
          result.willRetry
            ? `Заказ ${number}: ошибка обмена, запланирована повторная отправка. ${result.error ?? ''}`
            : `Заказ ${number}: обмен не выполнен. ${result.error ?? ''}`,
          result.willRetry ? 'warn' : 'error',
        );
      }
      load();
      refresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : (err as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Заказы в 1С</h1>
          <p>Сформированная потребность передаётся документом в учётную систему</p>
        </div>
        <button className="btn sm" onClick={load}>
          Обновить
        </button>
      </div>

      <div className="table-card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>№ и дата</th>
                <th>ОКС</th>
                <th>Позиций</th>
                <th>Количество</th>
                <th>Требуемая дата</th>
                <th>Статус</th>
                <th>Документ 1С</th>
                <th />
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
              {!loading && orders.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ color: 'var(--muted)', padding: 30, textAlign: 'center' }}>
                    Заказов пока нет. Добавьте позиции из витрины через кнопку «Заказать в 1С».
                  </td>
                </tr>
              )}
              {orders.map((o) => (
                <tr
                  key={o.id}
                  className="clickable"
                  onClick={() =>
                    api.orderDetail(o.id).then(setDetail).catch((e) => notify(e.message, 'error'))
                  }
                >
                  <td>
                    {o.number}
                    <small>{fmt.date(o.created_at)}</small>
                  </td>
                  <td>
                    {o.oks_code ?? '—'}
                    <small>{o.oks_name ?? ''}</small>
                  </td>
                  <td>{o.line_count}</td>
                  <td>{fmt.num(o.total_qty)}</td>
                  <td>{fmt.date(o.required_date)}</td>
                  <td>
                    <span className={`chip ${o.status}`}>{labels[o.status] ?? o.status}</span>
                    {o.last_error && <small style={{ color: 'var(--red)' }}>{o.last_error}</small>}
                  </td>
                  <td>{o.doc_number_1c ?? '—'}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {can('order.send') && o.status !== 'accepted_1c' && (
                      <button
                        className="btn sm primary"
                        disabled={busyId === o.id}
                        onClick={() => send(o.id, o.number)}
                      >
                        {busyId === o.id ? 'Отправка…' : 'Отправить в 1С'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="modal" onClick={() => setDetail(null)}>
          <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
            <button className="close" onClick={() => setDetail(null)}>
              ×
            </button>
            <div style={{ padding: '32px 34px' }}>
              <div className="detail-path">Заказ</div>
              <h2 style={{ margin: '8px 0 4px', fontSize: 24 }}>{detail.number}</h2>
              <div className="detail-code">
                {detail.author_name} · {fmt.dateTime(detail.created_at)}
              </div>

              <dl className="kv" style={{ margin: '16px 0' }}>
                <dt>Статус</dt>
                <dd>
                  <span className={`chip ${detail.status}`}>{labels[detail.status] ?? detail.status}</span>
                </dd>
                <dt>ОКС</dt>
                <dd>{detail.oks_code ? `${detail.oks_code} — ${detail.oks_name}` : '—'}</dd>
                <dt>Документ в 1С</dt>
                <dd>{detail.doc_number_1c ?? 'не создан'}</dd>
                {detail.last_error && (
                  <>
                    <dt>Последняя ошибка</dt>
                    <dd style={{ color: 'var(--red)', fontWeight: 400 }}>{detail.last_error}</dd>
                  </>
                )}
              </dl>

              <div className="spec-title">Состав заказа</div>
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 420 }}>
                  <thead>
                    <tr>
                      <th>Позиция</th>
                      <th>Количество</th>
                      <th>ВОР</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.lines.map((l) => (
                      <tr key={l.id}>
                        <td>
                          {l.name}
                          <small>{l.code_1c}</small>
                        </td>
                        <td>
                          {fmt.num(l.qty)} {l.unit}
                        </td>
                        <td>{l.vor_code ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="spec-title">Журнал обмена</div>
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 420 }}>
                  <thead>
                    <tr>
                      <th>Время</th>
                      <th>Статус</th>
                      <th>Попытка</th>
                      <th>Результат</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.exchanges.length === 0 && (
                      <tr>
                        <td colSpan={4} style={{ color: 'var(--muted)' }}>
                          Обмен ещё не выполнялся.
                        </td>
                      </tr>
                    )}
                    {detail.exchanges.map((e) => (
                      <tr key={e.id}>
                        <td>{fmt.dateTime(e.updated_at)}</td>
                        <td>
                          <span className={`chip ${e.status}`}>{e.status}</span>
                        </td>
                        <td>
                          {e.attempt} / {e.max_attempts}
                        </td>
                        <td>
                          {e.error ?? `HTTP ${e.http_status ?? '—'}`}
                          {e.next_retry_at && <small>повтор в {fmt.dateTime(e.next_retry_at)}</small>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="hint">
                Отправка идемпотентна: повтор после обрыва связи возвращает уже созданный документ
                1С и не порождает дубль (ТЗ п. 10, п. 18).
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
