import { useState } from 'react';
import { ShellProvider, useShell } from './shell.tsx';
import CatalogView from './views/CatalogView.tsx';
import RequestsView from './views/RequestsView.tsx';
import OrdersView from './views/OrdersView.tsx';
import IntegrationView from './views/IntegrationView.tsx';
import DashboardView from './views/DashboardView.tsx';
import AuditView from './views/AuditView.tsx';
import CartModal from './components/CartModal.tsx';

type ViewId = 'catalog' | 'requests' | 'orders' | 'dashboard' | 'integration' | 'audit';

const NAV: Array<{
  id: ViewId;
  label: string;
  icon: string;
  group: 'work' | 'manage';
  permission: string;
}> = [
  { id: 'catalog', label: 'Витрина ТМЦ', icon: '▦', group: 'work', permission: 'catalog.view' },
  { id: 'requests', label: 'Заявки и резервы', icon: '☷', group: 'work', permission: 'stock.view' },
  { id: 'orders', label: 'Заказы в 1С', icon: '⇢', group: 'work', permission: 'catalog.view' },
  { id: 'dashboard', label: 'Аналитика', icon: '◫', group: 'manage', permission: 'stock.view' },
  { id: 'integration', label: 'Интеграция с 1С', icon: '⚙', group: 'manage', permission: 'integration.view' },
  { id: 'audit', label: 'Журнал действий', icon: '✓', group: 'manage', permission: 'audit.view' },
];

function Shell(): JSX.Element {
  const { user, users, switchUser, can, cart, toasts } = useShell();
  const [view, setView] = useState<ViewId>('catalog');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [cartOpen, setCartOpen] = useState(false);

  const initials = (user?.full_name ?? '')
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('');

  const visible = NAV.filter((n) => can(n.permission));
  const activeView = visible.some((n) => n.id === view) ? view : (visible[0]?.id ?? 'catalog');

  const renderNav = (group: 'work' | 'manage'): JSX.Element[] =>
    visible
      .filter((n) => n.group === group)
      .map((n) => (
        <button
          key={n.id}
          className={`side-btn ${activeView === n.id ? 'active' : ''}`}
          onClick={() => setView(n.id)}
        >
          <span className="side-icon">{n.icon}</span>
          {n.label}
        </button>
      ));

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">LC</div>
          <div className="brand-name">
            ЛОГИСТ
            <br />
            СИТИ
            <small>СКЛАДСКОЙ МОДУЛЬ</small>
          </div>
        </div>

        <div className="side-label">Рабочее пространство</div>
        <nav className="side-nav">{renderNav('work')}</nav>

        {visible.some((n) => n.group === 'manage') && (
          <>
            <div className="side-label">Управление</div>
            <nav className="side-nav">{renderNav('manage')}</nav>
          </>
        )}

        <div className="user-card">
          <div className="user-card-top">
            <div className="avatar">{initials}</div>
            <div style={{ minWidth: 0 }}>
              <b>{user?.full_name ?? '—'}</b>
              <span>{user?.position ?? user?.role_label ?? ''}</span>
            </div>
          </div>
          {/* Переключение роли — демонстрация ролевой модели (ТЗ п. 5, 22.6).
              В промышленном контуре роль приходит из корпоративной учётной записи. */}
          <select value={user?.id ?? ''} onChange={(e) => switchUser(Number(e.target.value))}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name} — {u.role_label}
              </option>
            ))}
          </select>
        </div>
      </aside>

      <section className="main">
        <header className="topbar">
          <div className="search">
            <input
              value={search}
              placeholder="Поиск по наименованию, артикулу, коду или характеристикам"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setAppliedSearch(search);
                  setView('catalog');
                }
              }}
            />
            <i>⌕</i>
          </div>
          <div className="top-actions">
            <button
              className="btn"
              onClick={() => {
                setAppliedSearch(search);
                setView('catalog');
              }}
            >
              Найти
            </button>
            <button className="btn cart-badge" onClick={() => setCartOpen(true)} title="Заказ">
              ⛬ Заказ
              {cart.length > 0 && <span className="cart-count">{cart.length}</span>}
            </button>
          </div>
        </header>

        <div className="content">
          {activeView === 'catalog' && <CatalogView searchTerm={appliedSearch} />}
          {activeView === 'requests' && <RequestsView />}
          {activeView === 'orders' && <OrdersView />}
          {activeView === 'dashboard' && <DashboardView />}
          {activeView === 'integration' && <IntegrationView />}
          {activeView === 'audit' && <AuditView />}
        </div>
      </section>

      {cartOpen && <CartModal onClose={() => setCartOpen(false)} />}

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'ok' ? '' : t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function App(): JSX.Element {
  return (
    <ShellProvider>
      <Shell />
    </ShellProvider>
  );
}
