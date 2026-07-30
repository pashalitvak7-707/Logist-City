/**
 * Карточка позиции. Состав реквизитов задан ТЗ п. 22.3 — вкладки соответствуют
 * пунктам перечня: характеристики, остатки по складам, поступления, документы,
 * аналоги, заявки и история.
 */

import { useEffect, useMemo, useState } from 'react';
import { AVAILABILITY_LABELS, ApiError, api, fmt, type NomenclatureDetail } from '../api.ts';
import { useShell } from '../shell.tsx';

type Tab = 'specs' | 'stock' | 'docs' | 'analogs' | 'requests' | 'history';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'specs', label: 'Характеристики' },
  { id: 'stock', label: 'Остатки и поступления' },
  { id: 'docs', label: 'Документация' },
  { id: 'analogs', label: 'Аналоги и поставщики' },
  { id: 'requests', label: 'Заявки' },
  { id: 'history', label: 'История' },
];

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

export default function ProductModal({
  itemId,
  onClose,
}: {
  itemId: number;
  onClose: () => void;
}): JSX.Element {
  const { reference, users, can, notify, addToCart, refresh, user } = useShell();
  const [item, setItem] = useState<NomenclatureDetail | null>(null);
  const [tab, setTab] = useState<Tab>('specs');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Форма заявки — реквизиты, обязательные по ТЗ п. 22.7.
  const [qty, setQty] = useState('1');
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [oksId, setOksId] = useState<number | ''>('');
  const [vorId, setVorId] = useState<number | ''>('');
  const [reserveUntil, setReserveUntil] = useState('');
  const [responsibleId, setResponsibleId] = useState<number | ''>('');
  const [requiredDate, setRequiredDate] = useState('');
  const [purpose, setPurpose] = useState('');

  useEffect(() => {
    api
      .item(itemId)
      .then((data) => {
        setItem(data);
        const best = data.stock.find((s) => s.qty_free > 0) ?? data.stock[0];
        if (best) setWarehouseId(best.warehouse_id);
      })
      .catch((e) => setError(e.message));
  }, [itemId]);

  useEffect(() => {
    if (user && responsibleId === '') setResponsibleId(user.id);
  }, [user, responsibleId]);

  useEffect(() => {
    const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const in14 = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    setReserveUntil((v) => v || in30);
    setRequiredDate((v) => v || in14);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  const vorOptions = useMemo(
    () => (reference?.vor ?? []).filter((v) => !oksId || v.oks_id === oksId),
    [reference, oksId],
  );

  const selectedStock = item?.stock.find((s) => s.warehouse_id === warehouseId);
  const freeHere = selectedStock?.qty_free ?? 0;

  const submit = async (kind: 'reserve' | 'issue'): Promise<void> => {
    if (!item) return;
    setError(null);
    setSubmitting(true);
    try {
      const created = await api.createRequest({
        kind,
        nomenclatureId: item.id,
        warehouseId,
        qty: Number(qty),
        oksId: oksId || null,
        vorPositionId: vorId || null,
        reserveUntil: reserveUntil || null,
        responsibleId: responsibleId || null,
        requiredDate: requiredDate || null,
        purpose: purpose || null,
      });

      notify(
        `Заявка ${created.number} создана и направлена на согласование`,
        'ok',
      );
      refresh();
      onClose();
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : `Не удалось создать заявку: ${(err as Error).message}`;
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  if (error && !item) {
    return (
      <div className="modal" onClick={onClose}>
        <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
          <button className="close" onClick={onClose}>
            ×
          </button>
          <div style={{ padding: 40 }}>
            <div className="error-box">{error}</div>
          </div>
        </div>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="modal">
        <div className="modal-card narrow">
          <div className="loading">Загрузка карточки…</div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <button className="close" onClick={onClose}>
          ×
        </button>

        <div className="detail">
          <div className="detail-left">
            <div className="detail-image">
              <img src={`/api/catalog/${item.id}/image.svg`} alt={item.name} />
            </div>
            <div className="detail-summary">
              <div className="summary-box">
                <span>Основной склад</span>
                <b>{item.stock[0]?.warehouse_name ?? 'нет остатка'}</b>
              </div>
              <div className="summary-box">
                <span>Место хранения</span>
                <b>{item.stock[0]?.cell ? `Ячейка ${item.stock[0].cell}` : '—'}</b>
              </div>
              <div className="summary-box">
                <span>Нормативный срок поставки</span>
                <b>{item.lead_time_days ? `${item.lead_time_days} дн.` : 'со склада'}</b>
              </div>
              <div className="summary-box">
                <span>Минимальная партия</span>
                <b>
                  {fmt.num(item.min_order_qty)} {item.unit}
                </b>
              </div>
            </div>
          </div>

          <div className="detail-right">
            <div className="detail-path">
              {item.breadcrumbs.map((b) => b.name).join(' · ') || item.category_name}
            </div>
            <h2>{item.name}</h2>
            <div className="detail-code">
              {item.manufacturer ?? '—'} · код {item.code_1c ?? '—'} · артикул {item.article ?? '—'}
            </div>

            <div className="status-line">
              <span className={`status-pill ${item.availability}`}>
                {AVAILABILITY_LABELS[item.availability]}
              </span>
              <span className="delivery">
                {item.qty_incoming > 0
                  ? `В пути ${fmt.num(item.qty_incoming)} ${item.unit}, ожидается ${fmt.date(item.nearest_expected)}`
                  : item.qty_free > 0
                    ? 'Доступно со склада'
                    : 'Требуется закупка'}
              </span>
            </div>

            <div className="inventory">
              <div className="inv">
                <span>Общий остаток</span>
                <b>{fmt.num(item.qty_total)}</b>
              </div>
              <div className="inv">
                <span>В резерве</span>
                <b>{fmt.num(item.qty_reserved)}</b>
              </div>
              <div className="inv available">
                <span>Свободно</span>
                <b>
                  {fmt.num(item.qty_free)} {item.unit}
                </b>
              </div>
              <div className="inv">
                <span>В пути</span>
                <b>{fmt.num(item.qty_incoming)}</b>
              </div>
            </div>

            <div className="tabs">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  className={`tab ${tab === t.id ? 'active' : ''}`}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === 'specs' && (
              <>
                <div className="specs">
                  {item.attributes.map((a) => (
                    <div className="spec" key={a.attr_key}>
                      <span>
                        {a.attr_name}
                        {a.unit ? `, ${a.unit}` : ''}
                      </span>
                      <b>{a.value_text ?? '—'}</b>
                    </div>
                  ))}
                  <div className="spec">
                    <span>Единица измерения</span>
                    <b>{item.unit}</b>
                  </div>
                  <div className="spec">
                    <span>Масса</span>
                    <b>{item.weight_kg ? `${item.weight_kg} кг` : '—'}</b>
                  </div>
                  <div className="spec">
                    <span>Габариты</span>
                    <b>{item.dimensions ?? '—'}</b>
                  </div>
                  <div className="spec">
                    <span>Доступна к заказу</span>
                    <b>{item.is_orderable ? 'да' : 'нет'}</b>
                  </div>
                </div>

                {item.storage_requirements && (
                  <>
                    <div className="spec-title">Требования и ограничения по хранению</div>
                    <div className="hint">{item.storage_requirements}</div>
                  </>
                )}
                {item.description && (
                  <>
                    <div className="spec-title">Описание</div>
                    <div className="hint">{item.description}</div>
                  </>
                )}
              </>
            )}

            {tab === 'stock' && (
              <>
                <div className="spec-title">Остатки по складам</div>
                <div className="table-wrap">
                  <table className="data" style={{ minWidth: 520 }}>
                    <thead>
                      <tr>
                        <th>Склад</th>
                        <th>Ячейка</th>
                        <th>Общий</th>
                        <th>Резерв</th>
                        <th>Свободно</th>
                      </tr>
                    </thead>
                    <tbody>
                      {item.stock.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--muted)' }}>
                            Складского остатка нет — позиция доступна только под заказ.
                          </td>
                        </tr>
                      )}
                      {item.stock.map((s) => (
                        <tr key={s.warehouse_id}>
                          <td>
                            {s.warehouse_name}
                            {s.ownership === 'tolling' && <small>давальческое хранение</small>}
                          </td>
                          <td>{s.cell ?? '—'}</td>
                          <td>{fmt.num(s.qty_total)}</td>
                          <td>{fmt.num(s.qty_reserved)}</td>
                          <td>
                            <b style={{ color: 'var(--green)' }}>{fmt.num(s.qty_free)}</b>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="spec-title">Ожидаемые поступления</div>
                <div className="table-wrap">
                  <table className="data" style={{ minWidth: 520 }}>
                    <thead>
                      <tr>
                        <th>Дата</th>
                        <th>Количество</th>
                        <th>Склад</th>
                        <th>Документ 1С</th>
                        <th>Поставщик</th>
                      </tr>
                    </thead>
                    <tbody>
                      {item.incoming.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--muted)' }}>
                            Поступлений не запланировано.
                          </td>
                        </tr>
                      )}
                      {item.incoming.map((i, idx) => (
                        <tr key={idx}>
                          <td>{fmt.date(i.expected_date)}</td>
                          <td>
                            {fmt.num(i.qty)} {item.unit}
                          </td>
                          <td>{i.warehouse_name}</td>
                          <td>{i.doc_number_1c ?? '—'}</td>
                          <td>{i.supplier_name ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint">
                  Количественные данные получены из 1С {fmt.dateTime(item.synced_at)}. Свободный
                  остаток вычисляется Платформой как «остаток 1С минус подтверждённые резервы»
                  и отдельно не хранится (ТЗ п. 22.4, 22.5).
                </div>
              </>
            )}

            {tab === 'docs' && (
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 480 }}>
                  <thead>
                    <tr>
                      <th>Тип</th>
                      <th>Наименование</th>
                      <th>Действует до</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.documents.length === 0 && (
                      <tr>
                        <td colSpan={3} style={{ color: 'var(--muted)' }}>
                          Документы не приложены.
                        </td>
                      </tr>
                    )}
                    {item.documents.map((d) => (
                      <tr key={d.id}>
                        <td>{d.doc_type}</td>
                        <td>{d.title}</td>
                        <td>{fmt.date(d.valid_until)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'analogs' && (
              <>
                <div className="spec-title">Аналоги и заменители</div>
                <div className="table-wrap">
                  <table className="data" style={{ minWidth: 440 }}>
                    <tbody>
                      {item.analogs.length === 0 && (
                        <tr>
                          <td style={{ color: 'var(--muted)' }}>Аналоги не заданы.</td>
                        </tr>
                      )}
                      {item.analogs.slice(0, 8).map((a) => (
                        <tr key={a.id}>
                          <td>{a.name}</td>
                          <td>
                            свободно {fmt.num(a.qty_free)} {a.unit}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="spec-title">Предложения поставщиков</div>
                <div className="table-wrap">
                  <table className="data" style={{ minWidth: 480 }}>
                    <thead>
                      <tr>
                        <th>Поставщик</th>
                        <th>Артикул</th>
                        <th>Цена</th>
                        <th>Срок</th>
                        <th>Мин. партия</th>
                      </tr>
                    </thead>
                    <tbody>
                      {item.offers.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ color: 'var(--muted)' }}>
                            Предложения не загружены.
                          </td>
                        </tr>
                      )}
                      {item.offers.map((o) => (
                        <tr key={o.id}>
                          <td>{o.supplier_name}</td>
                          <td>{o.supplier_article}</td>
                          <td>{o.price ? `${fmt.num(o.price, 2)} ₽` : '—'}</td>
                          <td>{o.lead_time_days ? `${o.lead_time_days} дн.` : '—'}</td>
                          <td>{fmt.num(o.min_batch)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {tab === 'requests' && (
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 560 }}>
                  <thead>
                    <tr>
                      <th>Заявка</th>
                      <th>ОКС</th>
                      <th>Кол-во</th>
                      <th>Срок резерва</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.requests.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ color: 'var(--muted)' }}>
                          Заявок по позиции нет.
                        </td>
                      </tr>
                    )}
                    {item.requests.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.number}
                          <small>{fmt.date(r.created_at)}</small>
                        </td>
                        <td>{r.oks_code ? `${r.oks_code} · ${r.oks_name}` : '—'}</td>
                        <td>{fmt.num(r.qty)}</td>
                        <td>{fmt.date(r.reserve_until)}</td>
                        <td>
                          <span className={`chip ${r.status}`}>
                            {STATUS_LABELS[r.status] ?? r.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {tab === 'history' && (
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 520 }}>
                  <thead>
                    <tr>
                      <th>Дата</th>
                      <th>Заявка</th>
                      <th>Переход</th>
                      <th>Пользователь</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.history.length === 0 && (
                      <tr>
                        <td colSpan={4} style={{ color: 'var(--muted)' }}>
                          История пуста.
                        </td>
                      </tr>
                    )}
                    {item.history.map((h, i) => (
                      <tr key={i}>
                        <td>{fmt.dateTime(h.at)}</td>
                        <td>{h.number}</td>
                        <td>
                          {h.from_status ? `${STATUS_LABELS[h.from_status] ?? h.from_status} → ` : ''}
                          {STATUS_LABELS[h.to_status] ?? h.to_status}
                          {h.comment && <small>{h.comment}</small>}
                        </td>
                        <td>{h.actor_name ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* --- форма заявки ------------------------------------------- */}
            <div className="form-card">
              <div className="form-row">
                <div className="form-field required">
                  <label>Количество ({item.unit})</label>
                  <input
                    type="number"
                    min={item.min_order_qty ?? 1}
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                  />
                </div>
                <div className="form-field required">
                  <label>Склад</label>
                  <select
                    value={warehouseId}
                    onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : '')}
                  >
                    <option value="">Выберите склад</option>
                    {item.stock.map((s) => (
                      <option key={s.warehouse_id} value={s.warehouse_id}>
                        {s.warehouse_name} — свободно {fmt.num(s.qty_free)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <div className="form-field required">
                  <label>ОКС (объект)</label>
                  <select
                    value={oksId}
                    onChange={(e) => {
                      setOksId(e.target.value ? Number(e.target.value) : '');
                      setVorId('');
                    }}
                  >
                    <option value="">Выберите объект</option>
                    {reference?.oks.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code} — {o.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label>Позиция ВОР / спецификации</label>
                  <select
                    value={vorId}
                    onChange={(e) => setVorId(e.target.value ? Number(e.target.value) : '')}
                    disabled={!oksId}
                  >
                    <option value="">Не привязано</option>
                    {vorOptions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.code} — {v.name}
                      </option>
                    ))}
                  </select>
                </div>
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
                    <option value="">Выберите</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <div className="form-field">
                  <label>Требуемая дата</label>
                  <input
                    type="date"
                    value={requiredDate}
                    onChange={(e) => setRequiredDate(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label>Назначение материала</label>
                  <input
                    value={purpose}
                    placeholder="Зона и цель использования"
                    onChange={(e) => setPurpose(e.target.value)}
                  />
                </div>
              </div>

              {error && <div className="error-box">{error}</div>}

              <div className="form-actions">
                <button
                  className="action reserve"
                  disabled={submitting || !can('reservation.create') || !warehouseId}
                  onClick={() => submit('reserve')}
                >
                  Зарезервировать
                </button>
                <button
                  className="action issue"
                  disabled={submitting || !can('reservation.create') || !warehouseId}
                  onClick={() => submit('issue')}
                >
                  Заявка на выдачу
                </button>
                <button
                  className="action order"
                  disabled={!can('order.create') || !item.is_orderable}
                  onClick={() =>
                    addToCart({
                      nomenclatureId: item.id,
                      name: item.name,
                      unit: item.unit,
                      code: item.code_1c,
                      qty: Math.max(Number(qty) || 1, item.min_order_qty ?? 1),
                      minOrderQty: item.min_order_qty ?? 1,
                    })
                  }
                >
                  Заказать в 1С
                </button>
              </div>

              <div className="hint">
                Резерв считается подтверждённым только после присвоения статуса «Резерв
                подтверждён» с указанием ОКС, количества, срока резерва и ответственного лица
                (ТЗ п. 22.7). Сейчас на выбранном складе свободно {fmt.num(freeHere)} {item.unit}.
                {!can('reservation.confirm') &&
                  ' Подтверждение выполняет сотрудник с соответствующими полномочиями.'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
