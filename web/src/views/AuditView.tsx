/**
 * Неизменяемый журнал значимых действий (ТЗ FR-11, п. 14).
 */

import { useEffect, useState } from 'react';
import { api, fmt, type AuditEntry } from '../api.ts';
import { useShell } from '../shell.tsx';

const ACTION_LABELS: Record<string, string> = {
  'reservation.create': 'Создание заявки',
  'reservation.confirm': 'Подтверждение резерва',
  'reservation.issued': 'Оформление выдачи',
  'reservation.cancelled': 'Снятие резерва',
  'reservation.rejected': 'Отклонение заявки',
  'reservation.expire_batch': 'Автоснятие просроченных резервов',
  'order.create': 'Создание заказа',
  'order.sent_to_1c': 'Передача заказа в 1С',
  'order.send_failed': 'Ошибка передачи заказа',
};

export default function AuditView(): JSX.Element {
  const { notify, revision } = useShell();
  const [entries, setEntries] = useState<AuditEntry[]>([]);

  useEffect(() => {
    api.audit().then((r) => setEntries(r.entries)).catch((e) => notify(e.message, 'error'));
  }, [notify, revision]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Журнал действий</h1>
          <p>Неизменяемая история значимых операций пользователей и интеграций</p>
        </div>
      </div>

      <div className="table-card">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Время</th>
                <th>Пользователь</th>
                <th>Действие</th>
                <th>Объект</th>
                <th>Детали</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ color: 'var(--muted)', padding: 30, textAlign: 'center' }}>
                    Записей пока нет.
                  </td>
                </tr>
              )}
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{fmt.dateTime(e.at)}</td>
                  <td>
                    {e.actor_name ?? '—'}
                    <small>{e.actor_login ?? ''}</small>
                  </td>
                  <td>{ACTION_LABELS[e.action] ?? e.action}</td>
                  <td>
                    {e.entity ?? '—'}
                    {e.entity_id && <small>#{e.entity_id}</small>}
                  </td>
                  <td style={{ fontSize: 10, color: 'var(--muted)', maxWidth: 420 }}>
                    {e.details}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="hint" style={{ marginTop: 14 }}>
        Записи журнала защищены от изменения и удаления триггерами СУБД: попытка правки
        отклоняется на уровне базы данных, а не только приложением.
      </div>
    </>
  );
}
