/**
 * Стартовый дашборд руководителя (ТЗ п. 13).
 */

import { useEffect, useState } from 'react';
import { api, fmt, type Dashboard } from '../api.ts';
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

export default function DashboardView(): JSX.Element {
  const { notify, revision } = useShell();
  const [data, setData] = useState<Dashboard | null>(null);

  useEffect(() => {
    api.dashboard().then(setData).catch((e) => notify(e.message, 'error'));
  }, [notify, revision]);

  if (!data) return <div className="loading">Загрузка аналитики…</div>;

  const maxWarehouse = Math.max(1, ...data.stockByWarehouse.map((w) => w.qty_total));
  const maxOks = Math.max(1, ...data.reservationsByOks.map((o) => o.qty));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Аналитика</h1>
          <p>Состояние запасов, резервов и обмена с учётной системой</p>
        </div>
      </div>

      <div className="kpis">
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">Позиций в каталоге</span>
            <span className="kpi-icon">▦</span>
          </div>
          <b>{fmt.num(data.kpis.positions)}</b>
          <small>опубликованных карточек</small>
        </div>
        <div className="kpi accent">
          <div className="kpi-top">
            <span className="kpi-label">Свободный остаток</span>
            <span className="kpi-icon">✓</span>
          </div>
          <b>{fmt.num(data.kpis.qty_free)} ед.</b>
          <small>из {fmt.num(data.kpis.qty_total)} ед. общего остатка</small>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">Активных резервов</span>
            <span className="kpi-icon">◉</span>
          </div>
          <b>{fmt.num(data.kpis.active_reservations)}</b>
          <small>под {fmt.num(data.kpis.oks_count)} объектов</small>
        </div>
        <div className={`kpi ${data.journal.dead > 0 ? 'warn' : ''}`}>
          <div className="kpi-top">
            <span className="kpi-label">Состояние обмена</span>
            <span className="kpi-icon">⇄</span>
          </div>
          <b>{data.journal.dead > 0 ? `${data.journal.dead} ошибок` : 'штатное'}</b>
          <small>{fmt.num(data.journal.retrying)} операций ожидают повтора</small>
        </div>
      </div>

      <div className="int-grid">
        <div className="card">
          <h3>Запасы по складам</h3>
          {data.stockByWarehouse.map((w) => (
            <div className="bar-row" key={w.name}>
              <span title={w.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {w.name}
              </span>
              <div className="bar-track">
                <i
                  className="reserved"
                  style={{ width: `${(w.qty_reserved / maxWarehouse) * 100}%` }}
                  title={`В резерве ${fmt.num(w.qty_reserved)}`}
                />
                <i
                  className="free"
                  style={{ width: `${(w.qty_free / maxWarehouse) * 100}%` }}
                  title={`Свободно ${fmt.num(w.qty_free)}`}
                />
              </div>
              <span style={{ textAlign: 'right' }}>{fmt.num(w.qty_total)}</span>
            </div>
          ))}
          <div className="hint">
            Оранжевым — зарезервировано, зелёным — свободно. Свободный остаток вычисляется, а не
            хранится (ТЗ п. 22.4).
          </div>
        </div>

        <div className="card">
          <h3>Резервы по объектам (ОКС)</h3>
          {data.reservationsByOks.map((o) => (
            <div className="bar-row" key={o.code}>
              <span title={o.name}>{o.code}</span>
              <div className="bar-track">
                <i className="free" style={{ width: `${(o.qty / maxOks) * 100}%` }} />
              </div>
              <span style={{ textAlign: 'right' }}>
                {fmt.num(o.qty)} / {o.requests} заявок
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="int-grid">
        <div className="card">
          <h3>Заявки по статусам</h3>
          <div className="table-wrap">
            <table className="data" style={{ minWidth: 320 }}>
              <thead>
                <tr>
                  <th>Статус</th>
                  <th>Заявок</th>
                  <th>Количество</th>
                </tr>
              </thead>
              <tbody>
                {data.requestsByStatus.map((r) => (
                  <tr key={r.status}>
                    <td>
                      <span className={`chip ${r.status}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                    </td>
                    <td>{r.n}</td>
                    <td>{fmt.num(r.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <h3>Резервы с истекающим сроком</h3>
          <div className="table-wrap">
            <table className="data" style={{ minWidth: 380 }}>
              <thead>
                <tr>
                  <th>Заявка</th>
                  <th>Позиция</th>
                  <th>Срок</th>
                  <th>Ответственный</th>
                </tr>
              </thead>
              <tbody>
                {data.expiringSoon.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--muted)' }}>
                      Резервов с истекающим сроком нет.
                    </td>
                  </tr>
                )}
                {data.expiringSoon.map((r) => (
                  <tr key={r.number}>
                    <td>
                      {r.number}
                      <small>{r.oks_code ?? ''}</small>
                    </td>
                    <td>
                      {r.nomenclature_name}
                      <small>
                        {fmt.num(r.qty)} {r.unit}
                      </small>
                    </td>
                    <td>{fmt.date(r.reserve_until)}</td>
                    <td>{r.responsible_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="hint">
            По истечении срока резерв снимается автоматически, остаток возвращается в свободный.
          </div>
        </div>
      </div>
    </>
  );
}
