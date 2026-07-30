/**
 * Витрина ТМЦ (ТЗ п. 22.3): каталог с фасетными фильтрами, остатками по
 * складам и переходом в карточку позиции.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AVAILABILITY_LABELS,
  api,
  fmt,
  type AttributeFacet,
  type CatalogItem,
  type Category,
  type Facet,
  type Kpis,
} from '../api.ts';
import { useShell } from '../shell.tsx';
import ProductModal from '../components/ProductModal.tsx';

const AVAILABILITY_OPTIONS: Array<CatalogItem['availability']> = [
  'in_stock',
  'partial',
  'transit',
  'order',
];

export default function CatalogView({ searchTerm }: { searchTerm: string }): JSX.Element {
  const { reference, notify, revision } = useShell();

  const [categories, setCategories] = useState<Category[]>([]);
  const [attributeFacets, setAttributeFacets] = useState<AttributeFacet[]>([]);
  const [manufacturers, setManufacturers] = useState<Facet[]>([]);
  const [kpis, setKpis] = useState<Kpis | null>(null);

  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const [categoryId, setCategoryId] = useState<number | undefined>();
  const [warehouseId, setWarehouseId] = useState<number | undefined>();
  const [availability, setAvailability] = useState<string[]>([]);
  const [selectedManufacturers, setSelectedManufacturers] = useState<string[]>([]);
  const [attrFilters, setAttrFilters] = useState<Record<string, string[]>>({});
  const [minFree, setMinFree] = useState('');
  const [maxFree, setMaxFree] = useState('');
  const [onlyFree, setOnlyFree] = useState(false);
  const [sort, setSort] = useState('relevance');
  const [openItemId, setOpenItemId] = useState<number | null>(null);

  useEffect(() => {
    api.categories().then((r) => setCategories(r.categories)).catch((e) => notify(e.message, 'error'));
  }, [notify]);

  useEffect(() => {
    api
      .facets(categoryId)
      .then((r) => {
        setAttributeFacets(r.attributes);
        setManufacturers(r.manufacturers);
      })
      .catch((e) => notify(e.message, 'error'));
  }, [categoryId, notify]);

  useEffect(() => {
    api.kpis(warehouseId).then(setKpis).catch((e) => notify(e.message, 'error'));
  }, [warehouseId, notify, revision]);

  useEffect(() => setPage(1), [searchTerm, categoryId, warehouseId, availability, selectedManufacturers, attrFilters, minFree, maxFree, onlyFree, sort]);

  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (searchTerm) p.set('q', searchTerm);
    if (categoryId) p.set('categoryId', String(categoryId));
    if (warehouseId) p.set('warehouseId', String(warehouseId));
    if (availability.length) p.set('availability', availability.join(','));
    if (selectedManufacturers.length) p.set('manufacturer', selectedManufacturers.join(','));
    if (minFree) p.set('minFree', minFree);
    if (maxFree) p.set('maxFree', maxFree);
    if (onlyFree) p.set('onlyFree', 'true');
    if (sort !== 'relevance') p.set('sort', sort);
    for (const [key, values] of Object.entries(attrFilters))
      if (values.length) p.set(`attr.${key}`, values.join(','));
    p.set('page', String(page));
    p.set('pageSize', '24');
    return p;
  }, [searchTerm, categoryId, warehouseId, availability, selectedManufacturers, minFree, maxFree, onlyFree, sort, attrFilters, page]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .catalog(params)
      .then((r) => {
        if (cancelled) return;
        setItems(r.items);
        setTotal(r.total);
      })
      .catch((e) => notify(e.message, 'error'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [params, notify, revision]);

  const toggle = useCallback(
    (list: string[], value: string, setter: (next: string[]) => void) =>
      setter(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]),
    [],
  );

  const resetFilters = (): void => {
    setCategoryId(undefined);
    setWarehouseId(undefined);
    setAvailability([]);
    setSelectedManufacturers([]);
    setAttrFilters({});
    setMinFree('');
    setMaxFree('');
    setOnlyFree(false);
  };

  // Характеристики группируются по ключу — набор зависит от категории (ТЗ п. 7).
  const groupedAttributes = useMemo(() => {
    const map = new Map<string, { name: string; unit: string | null; values: AttributeFacet[] }>();
    for (const f of attributeFacets) {
      if (!map.has(f.attr_key))
        map.set(f.attr_key, { name: f.attr_name, unit: f.unit, values: [] });
      map.get(f.attr_key)!.values.push(f);
    }
    return [...map.entries()]
      .filter(([, group]) => group.values.length > 1 && group.values.length <= 14)
      .slice(0, 6);
  }, [attributeFacets]);

  const totalPages = Math.max(1, Math.ceil(total / 24));
  const syncFresh = kpis?.last_sync_status === 'ok';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Складские остатки и резервирование</h1>
          <p>Материалы и оборудование для объектов капитального строительства</p>
        </div>
        <div className={`sync-badge ${syncFresh ? '' : 'warn'}`}>
          <b>{syncFresh ? '● Данные актуальны' : '● Требуется синхронизация'}</b>
          <br />
          Обновлено из 1С: {fmt.dateTime(kpis?.last_sync_at)}
        </div>
      </div>

      <div className="kpis">
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">Фактический остаток</span>
            <span className="kpi-icon">▦</span>
          </div>
          <b>{fmt.num(kpis?.qty_total)} ед.</b>
          <small>{fmt.num(kpis?.positions)} позиций номенклатуры</small>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span className="kpi-label">В резерве</span>
            <span className="kpi-icon">◉</span>
          </div>
          <b>{fmt.num(kpis?.qty_reserved)} ед.</b>
          <small>
            {fmt.num(kpis?.active_reservations)} заявок под {fmt.num(kpis?.oks_count)} ОКС
          </small>
        </div>
        <div className="kpi accent">
          <div className="kpi-top">
            <span className="kpi-label">Свободно</span>
            <span className="kpi-icon">✓</span>
          </div>
          <b>{fmt.num(kpis?.qty_free)} ед.</b>
          <small>доступно к резервированию сейчас</small>
        </div>
        <div className="kpi warn">
          <div className="kpi-top">
            <span className="kpi-label">В пути</span>
            <span className="kpi-icon">⇢</span>
          </div>
          <b>{fmt.num(kpis?.qty_incoming)} ед.</b>
          <small>ближайшая поставка {fmt.date(kpis?.nearest_expected)}</small>
        </div>
      </div>

      <div className="workspace">
        <aside className="filters">
          <div className="filter-title">
            <h3>Фильтры</h3>
            <button onClick={resetFilters}>Сбросить</button>
          </div>

          <div className="filter-group">
            <label className="group-label">Раздел каталога</label>
            <div className="category-tree">
              <div
                className={`cat-node ${!categoryId ? 'active' : ''}`}
                onClick={() => setCategoryId(undefined)}
              >
                Все разделы
              </div>
              {categories.map((c) => (
                <div
                  key={c.id}
                  className={`cat-node ${categoryId === c.id ? 'active' : ''}`}
                  style={{ paddingLeft: 6 + c.depth * 12 }}
                  onClick={() => setCategoryId(c.id)}
                  title={c.name}
                >
                  {c.name}
                  <span className="count">{fmt.num(c.item_count)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <label className="group-label">Склад</label>
            <select
              className="filter-select"
              value={warehouseId ?? ''}
              onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : undefined)}
            >
              <option value="">Все склады</option>
              {reference?.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                  {w.ownership === 'tolling' ? ' (давальческий)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label className="group-label">Наличие</label>
            {AVAILABILITY_OPTIONS.map((value) => (
              <label className="check" key={value}>
                <input
                  type="checkbox"
                  checked={availability.includes(value)}
                  onChange={() => toggle(availability, value, setAvailability)}
                />
                {AVAILABILITY_LABELS[value]}
              </label>
            ))}
          </div>

          <div className="filter-group">
            <label className="group-label">Свободный остаток</label>
            <div className="range-row">
              <input placeholder="От" value={minFree} onChange={(e) => setMinFree(e.target.value)} />
              <input placeholder="До" value={maxFree} onChange={(e) => setMaxFree(e.target.value)} />
            </div>
            <label className="check" style={{ marginTop: 9 }}>
              <input type="checkbox" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} />
              Только со свободным остатком
            </label>
          </div>

          {groupedAttributes.map(([key, group]) => (
            <div className="filter-group" key={key}>
              <label className="group-label">
                {group.name}
                {group.unit ? `, ${group.unit}` : ''}
              </label>
              <div className="facet-scroll">
                {group.values.slice(0, 14).map((f) => (
                  <label className="check" key={f.value}>
                    <input
                      type="checkbox"
                      checked={(attrFilters[key] ?? []).includes(f.value)}
                      onChange={() =>
                        setAttrFilters((prev) => {
                          const current = prev[key] ?? [];
                          const next = current.includes(f.value)
                            ? current.filter((v) => v !== f.value)
                            : [...current, f.value];
                          return { ...prev, [key]: next };
                        })
                      }
                    />
                    {f.value}
                    <span className="count">{fmt.num(f.n)}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}

          <div className="filter-group">
            <label className="group-label">Производитель</label>
            <div className="facet-scroll">
              {manufacturers.slice(0, 12).map((m) => (
                <label className="check" key={m.value}>
                  <input
                    type="checkbox"
                    checked={selectedManufacturers.includes(m.value)}
                    onChange={() => toggle(selectedManufacturers, m.value, setSelectedManufacturers)}
                  />
                  {m.value}
                  <span className="count">{fmt.num(m.n)}</span>
                </label>
              ))}
            </div>
          </div>
        </aside>

        <div style={{ minWidth: 0 }}>
          <div className="catalog-head">
            <div>
              <h2>
                {categoryId
                  ? (categories.find((c) => c.id === categoryId)?.name ?? 'Каталог')
                  : 'Все разделы каталога'}
              </h2>
              <span className="sub">
                Найдено позиций: {fmt.num(total)}
                {searchTerm ? ` по запросу «${searchTerm}»` : ''}
              </span>
            </div>
            <div className="catalog-tools">
              <select value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="relevance">По умолчанию</option>
                <option value="free_desc">Сначала со свободным остатком</option>
                <option value="total_desc">По общему остатку</option>
                <option value="name">По наименованию</option>
                <option value="code">По коду</option>
              </select>
            </div>
          </div>

          {loading && items.length === 0 ? (
            <div className="loading">Загрузка каталога…</div>
          ) : (
            <div className="grid">
              {items.length === 0 && (
                <div className="empty">
                  По выбранным условиям позиции не найдены.
                  <br />
                  Измените фильтры или уточните поисковый запрос.
                </div>
              )}
              {items.map((item) => (
                <article className="product" key={item.id} onClick={() => setOpenItemId(item.id)}>
                  <div className="photo">
                    <img src={`/api/catalog/${item.id}/image.svg`} alt={item.name} loading="lazy" />
                    <span className={`status ${item.availability}`}>
                      {AVAILABILITY_LABELS[item.availability]}
                    </span>
                  </div>
                  <div className="product-body">
                    <div className="cat-line">{item.category_name ?? '—'}</div>
                    <h3>{item.name}</h3>
                    <div className="maker">
                      {item.manufacturer ?? '—'}
                      {item.brand ? ` · ${item.brand}` : ''}
                    </div>
                    <div className="warehouse-line">
                      {item.warehouses ? `⌂ ${item.warehouses}` : '⌂ нет складского остатка'}
                    </div>
                    <div className="stock-row">
                      <div className="stock-cell">
                        <span>Остаток</span>
                        <b>{fmt.num(item.qty_total)}</b>
                      </div>
                      <div className="stock-cell">
                        <span>Резерв</span>
                        <b>{fmt.num(item.qty_reserved)}</b>
                      </div>
                      <div className="stock-cell available">
                        <span>Свободно</span>
                        <b>
                          {fmt.num(item.qty_free)} {item.unit}
                        </b>
                      </div>
                    </div>
                    <div className="product-foot">
                      <span className="article">{item.code_1c ?? item.article ?? ''}</span>
                      <button
                        className="quick"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenItemId(item.id);
                        }}
                      >
                        Подробнее
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="pager">
              <button className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                ← Назад
              </button>
              <span>
                Страница {page} из {fmt.num(totalPages)}
              </span>
              <button
                className="btn sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Вперёд →
              </button>
            </div>
          )}
        </div>
      </div>

      {openItemId !== null && (
        <ProductModal itemId={openItemId} onClose={() => setOpenItemId(null)} />
      )}
    </>
  );
}
