/**
 * Общий контекст приложения: текущий пользователь, справочники, корзина,
 * уведомления. Вынесен отдельно, чтобы представления оставались тонкими.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, setUserId, getUserId, type Reference, type User } from './api.ts';

export interface CartLine {
  nomenclatureId: number;
  name: string;
  unit: string;
  code: string | null;
  qty: number;
  minOrderQty: number;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'ok' | 'error' | 'warn';
}

interface Shell {
  user: User | null;
  users: User[];
  reference: Reference | null;
  switchUser: (id: number) => void;
  can: (permission: string) => boolean;

  cart: CartLine[];
  addToCart: (line: CartLine) => void;
  updateCartQty: (nomenclatureId: number, qty: number) => void;
  removeFromCart: (nomenclatureId: number) => void;
  clearCart: () => void;

  toasts: Toast[];
  notify: (text: string, kind?: Toast['kind']) => void;

  /** Счётчик, увеличение которого заставляет представления перечитать данные. */
  revision: number;
  refresh: () => void;
}

const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error('useShell вне ShellProvider');
  return ctx;
}

export function ShellProvider({ children }: { children: ReactNode }): JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [reference, setReference] = useState<Reference | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [revision, setRevision] = useState(0);

  const notify = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5200);
  }, []);

  const loadUser = useCallback(async () => {
    const [me, list] = await Promise.all([api.me(), api.users()]);
    setUser(me.user);
    setUsers(list.users);
  }, []);

  useEffect(() => {
    loadUser().catch((err) => notify(err.message, 'error'));
    api.reference().then(setReference).catch((err) => notify(err.message, 'error'));
  }, [loadUser, notify]);

  const switchUser = useCallback(
    (id: number) => {
      setUserId(id);
      loadUser().catch((err) => notify(err.message, 'error'));
      setRevision((r) => r + 1);
    },
    [loadUser, notify],
  );

  const can = useCallback(
    (permission: string) => Boolean(user?.permissions?.includes(permission)),
    [user],
  );

  const addToCart = useCallback(
    (line: CartLine) => {
      setCart((prev) => {
        const existing = prev.find((l) => l.nomenclatureId === line.nomenclatureId);
        if (existing) {
          return prev.map((l) =>
            l.nomenclatureId === line.nomenclatureId ? { ...l, qty: l.qty + line.qty } : l,
          );
        }
        return [...prev, line];
      });
      notify(`«${line.name}» добавлено в заказ`);
    },
    [notify],
  );

  const value = useMemo<Shell>(
    () => ({
      user,
      users,
      reference,
      switchUser,
      can,
      cart,
      addToCart,
      updateCartQty: (id, qty) =>
        setCart((prev) => prev.map((l) => (l.nomenclatureId === id ? { ...l, qty } : l))),
      removeFromCart: (id) => setCart((prev) => prev.filter((l) => l.nomenclatureId !== id)),
      clearCart: () => setCart([]),
      toasts,
      notify,
      revision,
      refresh: () => setRevision((r) => r + 1),
    }),
    [user, users, reference, switchUser, can, cart, addToCart, toasts, notify, revision],
  );

  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export { getUserId };
