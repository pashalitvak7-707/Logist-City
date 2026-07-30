/**
 * Клиент API.
 *
 * Текущий пользователь передаётся заголовком X-User-Id — это демонстрационная
 * замена корпоративной аутентификации (ТЗ п. 10: SSO/OIDC). При переходе на
 * промышленный контур меняется только эта функция.
 */

let currentUserId = Number(localStorage.getItem('lc.userId') ?? 1);

export function getUserId(): number {
  return currentUserId;
}

export function setUserId(id: number): void {
  currentUserId = id;
  localStorage.setItem('lc.userId', String(id));
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': String(currentUserId),
      ...(init?.headers as Record<string, string>),
    },
  });

  const text = await res.text();
  const body = text ? JSON.parse(text) : null;

  if (!res.ok) {
    throw new ApiError(
      body?.error ?? `Ошибка запроса (${res.status})`,
      res.status,
      body?.code,
      body?.details,
    );
  }
  return body as T;
}

export const api = {
  me: () => request<{ user: User | null; roleLabel: string | null }>('/api/me'),
  users: () => request<{ users: User[] }>('/api/users'),
  reference: () => request<Reference>('/api/reference'),

  catalog: (params: URLSearchParams) =>
    request<{ items: CatalogItem[]; total: number; page: number; pageSize: number }>(
      `/api/catalog?${params.toString()}`,
    ),
  kpis: (warehouseId?: number) =>
    request<Kpis>(`/api/catalog/kpis${warehouseId ? `?warehouseId=${warehouseId}` : ''}`),
  categories: () => request<{ categories: Category[] }>('/api/categories'),
  facets: (categoryId?: number) =>
    request<{ attributes: AttributeFacet[]; manufacturers: Facet[] }>(
      `/api/facets${categoryId ? `?categoryId=${categoryId}` : ''}`,
    ),
  item: (id: number) => request<NomenclatureDetail>(`/api/catalog/${id}`),

  requests: (params?: URLSearchParams) =>
    request<{ requests: RequestRow[]; summary: Array<{ status: string; n: number }>; statusLabels: Record<string, string> }>(
      `/api/requests${params ? `?${params.toString()}` : ''}`,
    ),
  requestDetail: (id: number) => request<RequestDetail>(`/api/requests/${id}`),
  createRequest: (body: unknown) =>
    request<{ id: number; number: string }>('/api/requests', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  confirmRequest: (id: number, body: unknown) =>
    request<{ id: number; number: string; status: string }>(`/api/requests/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changeRequestStatus: (id: number, body: unknown) =>
    request<{ id: number; status: string }>(`/api/requests/${id}/status`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  orders: () => request<{ orders: OrderRow[]; statusLabels: Record<string, string> }>('/api/orders'),
  orderDetail: (id: number) => request<OrderDetail>(`/api/orders/${id}`),
  createOrder: (body: unknown) =>
    request<{ id: number; number: string }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  sendOrder: (id: number) =>
    request<{ ok: boolean; status: string; docNumber?: string; error?: string; willRetry?: boolean }>(
      `/api/orders/${id}/send`,
      { method: 'POST' },
    ),

  integrationStatus: () => request<IntegrationStatus>('/api/integration/status'),
  journal: (params?: URLSearchParams) =>
    request<{ entries: JournalEntry[]; stats: JournalStats }>(
      `/api/integration/journal${params ? `?${params.toString()}` : ''}`,
    ),
  sync: (body: unknown) =>
    request<SyncResult>('/api/integration/sync', { method: 'POST', body: JSON.stringify(body) }),
  probe: (body: unknown) =>
    request<ProbeResult>('/api/integration/probe', { method: 'POST', body: JSON.stringify(body) }),

  dashboard: () => request<Dashboard>('/api/dashboard'),
  audit: () => request<{ entries: AuditEntry[] }>('/api/audit'),
};

// --- типы ответов -------------------------------------------------------------

export interface User {
  id: number;
  login: string;
  full_name: string;
  fullName?: string;
  position: string | null;
  role: string;
  role_label?: string;
  department?: string;
  permissions: string[];
}

export interface Reference {
  warehouses: Array<{ id: number; name: string; code_1c: string | null; ownership: string }>;
  oks: Array<{ id: number; code: string; name: string; stage: string | null }>;
  vor: Array<{ id: number; oks_id: number; code: string; name: string; unit: string | null }>;
  statuses: Array<{ value: string; label: string }>;
  orderStatuses: Array<{ value: string; label: string }>;
}

export interface CatalogItem {
  id: number;
  code_1c: string | null;
  name: string;
  article: string | null;
  unit: string;
  manufacturer: string | null;
  brand: string | null;
  category_name: string | null;
  lead_time_days: number | null;
  min_order_qty: number | null;
  is_orderable: number;
  qty_total: number;
  qty_reserved: number;
  qty_free: number;
  qty_incoming: number;
  nearest_expected: string | null;
  warehouses: string | null;
  image_url: string | null;
  availability: 'in_stock' | 'partial' | 'transit' | 'order';
}

export interface Category {
  id: number;
  parent_id: number | null;
  name: string;
  depth: number;
  path: string;
  item_count: number;
}

export interface Facet {
  value: string;
  n: number;
}

export interface AttributeFacet extends Facet {
  attr_key: string;
  attr_name: string;
  unit: string | null;
}

export interface Kpis {
  qty_total: number;
  qty_reserved: number;
  qty_free: number;
  qty_incoming: number;
  nearest_expected: string | null;
  positions: number;
  active_reservations: number;
  oks_count: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
}

export interface NomenclatureDetail extends CatalogItem {
  full_name: string | null;
  description: string | null;
  weight_kg: number | null;
  dimensions: string | null;
  storage_requirements: string | null;
  content_status: string;
  synced_at: string | null;
  breadcrumbs: Array<{ id: number; name: string }>;
  stock: Array<{
    warehouse_id: number;
    warehouse_name: string;
    ownership: string;
    qty_total: number;
    qty_reserved: number;
    qty_reserved_portal: number;
    qty_free: number;
    cell: string | null;
    synced_at: string;
  }>;
  incoming: Array<{
    qty: number;
    expected_date: string | null;
    doc_number_1c: string | null;
    supplier_name: string | null;
    warehouse_name: string;
  }>;
  attributes: Array<{ attr_key: string; attr_name: string; value_text: string | null; unit: string | null }>;
  documents: Array<{ id: number; doc_type: string; title: string; url: string; valid_until: string | null }>;
  images: Array<{ url: string; is_primary: number }>;
  analogs: Array<{ id: number; name: string; article: string | null; qty_free: number; unit: string }>;
  offers: Array<{
    id: number;
    supplier_name: string | null;
    supplier_article: string | null;
    price: number | null;
    lead_time_days: number | null;
    min_batch: number | null;
  }>;
  requests: RequestRow[];
  history: Array<{
    at: string;
    from_status: string | null;
    to_status: string;
    comment: string | null;
    number: string;
    actor_name: string | null;
  }>;
}

export interface RequestRow {
  id: number;
  number: string;
  kind: string;
  status: string;
  qty: number;
  unit?: string;
  required_date: string | null;
  reserve_until: string | null;
  created_at: string;
  confirmed_at?: string | null;
  nomenclature_name: string;
  nomenclature_code: string | null;
  warehouse_name: string;
  oks_code: string | null;
  oks_name: string | null;
  vor_code?: string | null;
  author_name?: string | null;
  responsible_name: string | null;
}

export interface RequestDetail extends RequestRow {
  purpose: string | null;
  reject_reason: string | null;
  article: string | null;
  vor_name: string | null;
  confirmed_by_name: string | null;
  events: Array<{
    at: string;
    from_status: string | null;
    to_status: string;
    comment: string | null;
    actor_name: string | null;
    payload: string | null;
  }>;
}

export interface OrderRow {
  id: number;
  number: string;
  status: string;
  required_date: string | null;
  created_at: string;
  sent_at: string | null;
  doc_number_1c: string | null;
  last_error: string | null;
  oks_code: string | null;
  oks_name: string | null;
  author_name: string | null;
  line_count: number;
  total_qty: number;
}

export interface OrderDetail extends OrderRow {
  comment: string | null;
  lines: Array<{
    id: number;
    name: string;
    code_1c: string | null;
    article: string | null;
    unit: string;
    qty: number;
    warehouse_name: string | null;
    vor_code: string | null;
    comment: string | null;
  }>;
  exchanges: JournalEntry[];
}

export interface JournalEntry {
  id: number;
  created_at: string;
  updated_at: string;
  direction: 'in' | 'out';
  operation: string;
  entity: string | null;
  entity_id: string | null;
  status: string;
  attempt: number;
  max_attempts: number;
  next_retry_at: string | null;
  http_status: number | null;
  duration_ms: number | null;
  error: string | null;
}

export interface JournalStats {
  ok: number;
  error: number;
  retrying: number;
  dead: number;
  pending: number;
  last24hErrors: number;
}

export interface IntegrationStatus {
  adapter: string;
  profile: string;
  baseUrl: string | null;
  syncIntervalMinutes: number;
  journal: JournalStats;
  lastRuns: Array<{
    id: number;
    started_at: string;
    finished_at: string | null;
    adapter: string;
    profile: string | null;
    mode: string;
    scope: string;
    status: string;
    stats: string | null;
    error: string | null;
  }>;
  availableProfiles: Array<{ id: string; name: string; description: string }>;
}

export interface SyncResult {
  runId: number;
  status: string;
  durationMs: number;
  stats: Record<string, { created: number; updated: number; skipped: number }>;
  errors: string[];
}

export interface ProbeResult {
  ok: boolean;
  baseUrl?: string;
  reachable: boolean;
  entitySets: Array<{ name: string; properties: string[] }>;
  candidates: Array<{ profileId: string; profileName: string; score: number; missing: string[] }>;
  bestProfile?: string;
  confidence: number;
  coverage: Array<{ requirement: string; tzRef: string; status: 'ok' | 'partial' | 'missing'; note: string }>;
  draftProfile?: unknown;
  error?: string;
}

export interface Dashboard {
  kpis: Kpis;
  requestsByStatus: Array<{ status: string; n: number; qty: number }>;
  reservationsByOks: Array<{ code: string; name: string; requests: number; qty: number }>;
  stockByWarehouse: Array<{
    name: string;
    qty_total: number;
    qty_reserved: number;
    qty_free: number;
    positions: number;
  }>;
  expiringSoon: Array<{
    number: string;
    qty: number;
    reserve_until: string;
    nomenclature_name: string;
    unit: string;
    oks_code: string | null;
    responsible_name: string | null;
  }>;
  ordersByStatus: Array<{ status: string; n: number }>;
  journal: JournalStats;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor_name: string | null;
  actor_login: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  details: string | null;
}

// --- форматирование -----------------------------------------------------------

export const fmt = {
  num: (n: number | null | undefined, digits = 0): string =>
    n === null || n === undefined
      ? '—'
      : n.toLocaleString('ru-RU', { maximumFractionDigits: digits }),
  date: (value: string | null | undefined): string => {
    if (!value) return '—';
    const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
    if (Number.isNaN(d.getTime())) return value;
    return d.toLocaleDateString('ru-RU');
  },
  dateTime: (value: string | null | undefined): string => {
    if (!value) return '—';
    const d = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
    if (Number.isNaN(d.getTime())) return value;
    return d.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  },
};

export const AVAILABILITY_LABELS: Record<CatalogItem['availability'], string> = {
  in_stock: 'В наличии',
  partial: 'Частично в наличии',
  transit: 'В пути',
  order: 'Под заказ',
};
