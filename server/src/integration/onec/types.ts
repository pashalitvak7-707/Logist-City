/**
 * Канонические типы обмена с учётной системой.
 *
 * Ключевая идея: остальная Платформа НЕ ЗНАЕТ, какая конфигурация 1С стоит у
 * Заказчика. Она работает только с этими типами и с интерфейсом OneCAdapter.
 * Всё, что зависит от конкретной конфигурации (имена наборов сущностей и
 * реквизитов), вынесено в декларативный профиль соответствия — см. profiles.ts.
 *
 * Практическое следствие: смена конфигурации (УТ 11 → ERP 2 → самописная)
 * означает правку JSON-профиля, а не переписывание кода.
 */

export interface RawCategory {
  guid: string;
  code?: string;
  name: string;
  parentGuid?: string | null;
  isFolder?: boolean;
}

export interface RawWarehouse {
  guid: string;
  code?: string;
  name: string;
  address?: string;
  ownership?: 'own' | 'customer' | 'tolling';
}

export interface RawNomenclature {
  guid: string;
  code?: string;
  name: string;
  fullName?: string;
  categoryGuid?: string | null;
  article?: string;
  unit?: string;
  manufacturer?: string;
  brand?: string;
  description?: string;
  weightKg?: number;
  dimensions?: string;
  storageRequirements?: string;
  leadTimeDays?: number;
  minOrderQty?: number;
  isOrderable?: boolean;
  /** Характеристики, зависящие от категории (ТЗ п. 7). */
  attributes?: Record<string, string | number | null>;
  images?: string[];
  documents?: Array<{
    docType: string;
    title: string;
    url: string;
    issuedAt?: string;
    validUntil?: string;
  }>;
  /** Признак «помечен на удаление» в 1С — такие карточки снимаем с публикации. */
  deletionMark?: boolean;
}

export interface RawStock {
  nomenclatureGuid: string;
  warehouseGuid: string;
  qtyTotal: number;
  /** Резерв, который ведёт сама учётная система (если ведёт). */
  qtyReserved?: number;
  cell?: string;
}

export interface RawIncoming {
  nomenclatureGuid: string;
  warehouseGuid: string;
  qty: number;
  expectedDate?: string;
  docNumber?: string;
  supplierName?: string;
}

/** Заказ, уходящий в 1С. */
export interface OutboundOrder {
  number: string;
  date: string;
  oksCode?: string;
  oksName?: string;
  requiredDate?: string;
  comment?: string;
  author: string;
  lines: Array<{
    nomenclatureGuid: string;
    nomenclatureCode?: string;
    nomenclatureName: string;
    warehouseGuid?: string;
    qty: number;
    unit: string;
    vorCode?: string;
    comment?: string;
  }>;
}

/** Подтверждённый резерв, уходящий в 1С (сценарий с обратной записью). */
export interface OutboundReservation {
  number: string;
  date: string;
  nomenclatureGuid: string;
  warehouseGuid: string;
  qty: number;
  oksCode?: string;
  reserveUntil?: string;
  responsible?: string;
}

export interface PushResult {
  ok: boolean;
  docNumber?: string;
  docGuid?: string;
  httpStatus?: number;
  response?: unknown;
  error?: string;
  /** true — ошибка временная, имеет смысл повторить (сеть, 5xx, блокировка). */
  retryable?: boolean;
}

export interface ProbeEntitySet {
  name: string;
  /** Имена реквизитов, обнаруженные в $metadata. */
  properties: string[];
}

export interface ProbeResult {
  ok: boolean;
  baseUrl?: string;
  reachable: boolean;
  /** Наборы сущностей, найденные в $metadata. */
  entitySets: ProbeEntitySet[];
  /** Ранжированные кандидаты профилей соответствия. */
  candidates: Array<{
    profileId: string;
    profileName: string;
    score: number;
    matched: string[];
    missing: string[];
  }>;
  bestProfile?: string;
  confidence: number;
  /** Покрытие обязательных полей Платформы обнаруженными данными. */
  coverage: Array<{
    requirement: string;
    tzRef: string;
    status: 'ok' | 'partial' | 'missing';
    note: string;
  }>;
  /** Черновик профиля, который можно доработать вручную. */
  draftProfile?: unknown;
  error?: string;
}

export interface SyncStats {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

/**
 * Единый интерфейс учётной системы.
 *
 * Реализации:
 *   MockAdapter   — генератор демо-данных, работает без 1С (npm run dev);
 *   ODataAdapter  — боевой, стандартный интерфейс OData 1С:Предприятия 8;
 *   (задел)       — HTTP-сервисы 1С / файловый обмен / брокер сообщений.
 */
export interface OneCAdapter {
  readonly id: string;
  readonly profileId: string;

  /** Обследование источника: что вообще опубликовано и на что похоже. */
  probe(): Promise<ProbeResult>;

  fetchWarehouses(): Promise<RawWarehouse[]>;
  fetchCategories(): Promise<RawCategory[]>;
  /** since — ISO-дата для дельта-обмена; отсутствие означает полную загрузку. */
  fetchNomenclature(since?: string): Promise<RawNomenclature[]>;
  fetchStock(since?: string): Promise<RawStock[]>;
  fetchIncoming(since?: string): Promise<RawIncoming[]>;

  pushOrder(order: OutboundOrder, idempotencyKey: string): Promise<PushResult>;
  pushReservation?(
    reservation: OutboundReservation,
    idempotencyKey: string,
  ): Promise<PushResult>;
}
