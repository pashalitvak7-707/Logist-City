/**
 * Формирование заказа из отобранных позиций и его передача в 1С.
 */

import { useState } from 'react';
import { ApiError, api, fmt } from '../api.ts';
import { useShell } from '../shell.tsx';

export default function CartModal({ onClose }: { onClose: () => void }): JSX.Element {
  const { cart, updateCartQty, removeFromCart, clearCart, reference, notify, can, refresh } =
    useShell();
  const [oksId, setOksId] = useState<number | ''>('');
  const [requiredDate, setRequiredDate] = useState(
    new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10),
  );
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (andSend: boolean): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const order = await api.createOrder({
        oksId: oksId || null,
        requiredDate: requiredDate || null,
        comment: comment || null,
        lines: cart.map((l) => ({ nomenclatureId: l.nomenclatureId, qty: l.qty })),
      });

      if (!andSend) {
        notify(`Заказ ${order.number} сформирован`);
      } else {
        const result = await api.sendOrder(order.id);
        if (result.ok) {
          notify(`Заказ ${order.number} принят в 1С, документ ${result.docNumber}`);
        } else {
          notify(
            result.willRetry
              ? `Заказ ${order.number} создан, но обмен не прошёл — запланирован повтор`
              : `Заказ ${order.number} создан, обмен завершился ошибкой`,
            result.willRetry ? 'warn' : 'error',
          );
        }
      }

      clearCart();
      refresh();
      onClose();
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
          <div className="detail-path">Формирование заказа</div>
          <h2 style={{ margin: '8px 0 16px', fontSize: 24 }}>Позиции к заказу</h2>

          {cart.length === 0 ? (
            <div className="empty" style={{ padding: 40 }}>
              Заказ пуст. Откройте карточку позиции в витрине и нажмите «Заказать в 1С».
            </div>
          ) : (
            <>
              <div className="cart-lines">
                {cart.map((l) => (
                  <div className="cart-line" key={l.nomenclatureId}>
                    <div style={{ minWidth: 0 }}>
                      <b>{l.name}</b>
                      <span>
                        {l.code ?? ''} · мин. партия {fmt.num(l.minOrderQty)} {l.unit}
                      </span>
                    </div>
                    <input
                      type="number"
                      min={l.minOrderQty}
                      value={l.qty}
                      onChange={(e) => updateCartQty(l.nomenclatureId, Number(e.target.value))}
                    />
                    <button className="icon-x" onClick={() => removeFromCart(l.nomenclatureId)}>
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <div className="form-row">
                <div className="form-field">
                  <label>ОКС (объект)</label>
                  <select
                    value={oksId}
                    onChange={(e) => setOksId(e.target.value ? Number(e.target.value) : '')}
                  >
                    <option value="">Не указан</option>
                    {reference?.oks.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code} — {o.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label>Требуемая дата поставки</label>
                  <input
                    type="date"
                    value={requiredDate}
                    onChange={(e) => setRequiredDate(e.target.value)}
                  />
                </div>
              </div>
              <div className="form-field">
                <label>Комментарий к заказу</label>
                <input value={comment} onChange={(e) => setComment(e.target.value)} />
              </div>

              {error && <div className="error-box">{error}</div>}

              <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                <button className="btn" disabled={busy} onClick={() => submit(false)}>
                  Сформировать заказ
                </button>
                {can('order.send') && (
                  <button className="btn primary" disabled={busy} onClick={() => submit(true)}>
                    {busy ? 'Передача…' : 'Сформировать и передать в 1С'}
                  </button>
                )}
                <button className="btn" onClick={clearCart} style={{ marginLeft: 'auto' }}>
                  Очистить
                </button>
              </div>
              <div className="hint">
                Заказ создаётся документом в 1С. Количество проверяется на соответствие минимальной
                партии (ТЗ п. 22.3); позиции без сопоставления с номенклатурой 1С к передаче не
                допускаются.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
