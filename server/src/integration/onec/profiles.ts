/**
 * Профили соответствия конфигураций 1С.
 *
 * ЗАЧЕМ ЭТО НУЖНО
 * ---------------
 * На старте проекта конфигурация Заказчика неизвестна («1С есть, какая —
 * уточняется»). Стандартный интерфейс OData 1С:Предприятия 8 отдаёт одни и те
 * же ТИПЫ объектов (справочники, регистры накопления, документы), но их ИМЕНА
 * и состав реквизитов различаются от конфигурации к конфигурации и почти
 * всегда доработаны под конкретное предприятие.
 *
 * Поэтому код Платформы не содержит ни одного имени объекта 1С. Все имена
 * лежат здесь, в декларативных профилях. Подключение к реальной базе — это:
 *
 *   1) npm run probe -- --url ... --user ... --password ...
 *      обследование: что реально опубликовано в $metadata;
 *   2) утилита ранжирует профили и печатает черновик соответствия;
 *   3) при необходимости черновик правится руками и кладётся в config/profiles/;
 *   4) ONEC_PROFILE=<id> — и обмен работает.
 *
 * ВАЖНО: значения ниже — типовые для «коробочных» конфигураций и служат
 * стартовой гипотезой для обследования. Они ОБЯЗАТЕЛЬНО проверяются probe
 * на реальной базе: в доработанных конфигурациях имена реквизитов отличаются.
 */

import type { RawNomenclature } from './types.ts';

export interface EntityMap {
  /** Имя набора сущностей в OData, например Catalog_Номенклатура. */
  set: string;
  /** Отбор OData, например 'IsFolder eq false'. */
  filter?: string;
  /** Соответствие «каноническое поле Платформы» → «реквизит 1С». */
  fields: Record<string, string | null>;
}

export interface StockMap {
  /** Регистр накопления с остатками. */
  set: string;
  /** Виртуальная таблица остатков стандартного интерфейса OData. */
  virtualTable: string;
  fields: {
    nomenclature: string;
    warehouse: string;
    qty: string;
    reserved?: string | null;
    cell?: string | null;
  };
}

export interface OutboundMap {
  /** Куда пишем заказ: имя набора документов. */
  set: string;
  /** Табличная часть с товарами. */
  linesProperty: string;
  header: Record<string, string | null>;
  line: Record<string, string | null>;
  /** Константы, проставляемые в шапку документа. */
  constants?: Record<string, unknown>;
}

export interface MappingProfile {
  id: string;
  name: string;
  description: string;
  /** Подстроки, наличие которых в $metadata повышает оценку профиля. */
  hints: string[];
  entities: {
    warehouse: EntityMap;
    category: EntityMap;
    nomenclature: EntityMap;
    incoming?: EntityMap;
  };
  stock: StockMap;
  outbound: { order: OutboundMap };
}

/** Поля, без которых Платформа не закрывает требования ТЗ п. 22.3. */
export const REQUIRED_NOMENCLATURE_FIELDS = [
  'guid',
  'code',
  'name',
  'article',
  'unit',
  'categoryGuid',
] as const;

const COMMON_NOMENCLATURE_FIELDS: Record<string, string | null> = {
  guid: 'Ref_Key',
  code: 'Code',
  name: 'Description',
  fullName: 'НаименованиеПолное',
  categoryGuid: 'ВидНоменклатуры_Key',
  article: 'Артикул',
  unit: 'ЕдиницаИзмерения',
  manufacturer: 'Производитель',
  brand: 'ТорговаяМарка',
  description: 'Комментарий',
  weightKg: 'Вес',
  dimensions: null,
  storageRequirements: null,
  leadTimeDays: null,
  minOrderQty: null,
  deletionMark: 'DeletionMark',
};

export const PROFILES: MappingProfile[] = [
  {
    id: 'ut11',
    name: '1С:Управление торговлей 11',
    description:
      'Типовая УТ 11.4/11.5. Остатки — регистр ТоварыНаСкладах, ресурс ВНаличии.',
    hints: ['Catalog_ВидыНоменклатуры', 'Catalog_Партнеры', 'Document_ЗаказПоставщику'],
    entities: {
      warehouse: {
        set: 'Catalog_Склады',
        filter: 'IsFolder eq false',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          address: 'Адрес',
        },
      },
      category: {
        set: 'Catalog_ВидыНоменклатуры',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          parentGuid: 'Parent_Key',
          isFolder: 'IsFolder',
        },
      },
      nomenclature: {
        set: 'Catalog_Номенклатура',
        filter: 'IsFolder eq false',
        fields: { ...COMMON_NOMENCLATURE_FIELDS },
      },
      incoming: {
        set: 'Document_ЗаказПоставщику',
        filter: "Posted eq true and ЗакрытЗаказ eq false",
        fields: {
          docNumber: 'Number',
          expectedDate: 'ДатаПоступления',
          warehouseGuid: 'Склад_Key',
          supplierName: 'Партнер',
        },
      },
    },
    stock: {
      set: 'AccumulationRegister_ТоварыНаСкладах',
      virtualTable: 'Balance',
      fields: {
        nomenclature: 'Номенклатура_Key',
        warehouse: 'Склад_Key',
        qty: 'ВНаличииBalance',
        reserved: null,
        cell: null,
      },
    },
    outbound: {
      order: {
        set: 'Document_ЗаказПоставщику',
        linesProperty: 'Товары',
        header: {
          number: 'Number',
          date: 'Date',
          comment: 'Комментарий',
          requiredDate: 'ДатаПоступления',
        },
        line: {
          lineNumber: 'LineNumber',
          nomenclature: 'Номенклатура_Key',
          qty: 'Количество',
          unit: 'УпаковкаЕдиницаИзмерения_Key',
          comment: 'Содержание',
        },
        constants: { Posted: false },
      },
    },
  },

  {
    id: 'erp2',
    name: '1С:ERP Управление предприятием 2',
    description:
      'Типовая ERP 2.4/2.5. Номенклатура и склады как в УТ 11, добавлены реквизиты производственного учёта.',
    hints: [
      'Catalog_СтруктураПредприятия',
      'Document_ЗаказМатериаловВПроизводство',
      'Document_ЭтапПроизводства',
    ],
    entities: {
      warehouse: {
        set: 'Catalog_Склады',
        filter: 'IsFolder eq false',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          address: 'Адрес',
        },
      },
      category: {
        set: 'Catalog_ВидыНоменклатуры',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          parentGuid: 'Parent_Key',
          isFolder: 'IsFolder',
        },
      },
      nomenclature: {
        set: 'Catalog_Номенклатура',
        filter: 'IsFolder eq false',
        fields: {
          ...COMMON_NOMENCLATURE_FIELDS,
          storageRequirements: 'ОсобенностиХранения',
        },
      },
      incoming: {
        set: 'Document_ЗаказПоставщику',
        filter: 'Posted eq true',
        fields: {
          docNumber: 'Number',
          expectedDate: 'ДатаПоступления',
          warehouseGuid: 'Склад_Key',
          supplierName: 'Партнер',
        },
      },
    },
    stock: {
      set: 'AccumulationRegister_ТоварыНаСкладах',
      virtualTable: 'Balance',
      fields: {
        nomenclature: 'Номенклатура_Key',
        warehouse: 'Склад_Key',
        qty: 'ВНаличииBalance',
        reserved: null,
        cell: 'Помещение_Key',
      },
    },
    outbound: {
      order: {
        set: 'Document_ЗаказПоставщику',
        linesProperty: 'Товары',
        header: {
          number: 'Number',
          date: 'Date',
          comment: 'Комментарий',
          requiredDate: 'ДатаПоступления',
        },
        line: {
          lineNumber: 'LineNumber',
          nomenclature: 'Номенклатура_Key',
          qty: 'Количество',
          unit: 'УпаковкаЕдиницаИзмерения_Key',
          comment: 'Содержание',
        },
        constants: { Posted: false },
      },
    },
  },

  {
    id: 'buh3',
    name: '1С:Бухгалтерия предприятия 3.0',
    description:
      'Типовая БП 3.0. Остатки — регистр бухгалтерии по счёту 10/41; складской аналитики меньше, чем в УТ/ERP.',
    hints: ['AccountingRegister_Хозрасчетный', 'Catalog_СтатьиЗатрат', 'Document_ПоступлениеТоваровУслуг'],
    entities: {
      warehouse: {
        set: 'Catalog_Склады',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          address: null,
        },
      },
      category: {
        set: 'Catalog_Номенклатура',
        filter: 'IsFolder eq true',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          parentGuid: 'Parent_Key',
          isFolder: 'IsFolder',
        },
      },
      nomenclature: {
        set: 'Catalog_Номенклатура',
        filter: 'IsFolder eq false',
        fields: {
          ...COMMON_NOMENCLATURE_FIELDS,
          categoryGuid: 'Parent_Key',
          fullName: 'НаименованиеПолное',
          brand: null,
          manufacturer: null,
        },
      },
    },
    stock: {
      set: 'AccumulationRegister_ТоварыНаСкладах',
      virtualTable: 'Balance',
      fields: {
        nomenclature: 'Номенклатура_Key',
        warehouse: 'Склад_Key',
        qty: 'КоличествоBalance',
        reserved: null,
        cell: null,
      },
    },
    outbound: {
      order: {
        set: 'Document_ЗаказПоставщику',
        linesProperty: 'Товары',
        header: {
          number: 'Number',
          date: 'Date',
          comment: 'Комментарий',
        },
        line: {
          lineNumber: 'LineNumber',
          nomenclature: 'Номенклатура_Key',
          qty: 'Количество',
          unit: null,
          comment: null,
        },
        constants: { Posted: false },
      },
    },
  },

  {
    id: 'unf',
    name: '1С:Управление нашей фирмой',
    description: 'УНФ 1.6/3.0. Иные имена регистров и реквизитов.',
    hints: ['AccumulationRegister_ЗапасыНаСкладах', 'Catalog_СтруктурныеЕдиницы', 'Catalog_НоменклатурныеГруппы'],
    entities: {
      warehouse: {
        set: 'Catalog_СтруктурныеЕдиницы',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          address: null,
        },
      },
      category: {
        set: 'Catalog_НоменклатурныеГруппы',
        fields: {
          guid: 'Ref_Key',
          code: 'Code',
          name: 'Description',
          parentGuid: 'Parent_Key',
          isFolder: 'IsFolder',
        },
      },
      nomenclature: {
        set: 'Catalog_Номенклатура',
        filter: 'IsFolder eq false',
        fields: {
          ...COMMON_NOMENCLATURE_FIELDS,
          categoryGuid: 'НоменклатурнаяГруппа_Key',
          brand: null,
        },
      },
    },
    stock: {
      set: 'AccumulationRegister_ЗапасыНаСкладах',
      virtualTable: 'Balance',
      fields: {
        nomenclature: 'Номенклатура_Key',
        warehouse: 'СтруктурнаяЕдиница_Key',
        qty: 'КоличествоBalance',
        reserved: 'РезервBalance',
        cell: null,
      },
    },
    outbound: {
      order: {
        set: 'Document_ЗаказПокупателя',
        linesProperty: 'Запасы',
        header: {
          number: 'Number',
          date: 'Date',
          comment: 'Комментарий',
        },
        line: {
          lineNumber: 'LineNumber',
          nomenclature: 'Номенклатура_Key',
          qty: 'Количество',
          unit: null,
          comment: null,
        },
        constants: { Posted: false },
      },
    },
  },
];

export function getProfile(id: string): MappingProfile {
  const p = PROFILES.find((x) => x.id === id);
  if (!p) {
    throw new Error(
      `Неизвестный профиль соответствия «${id}». Доступны: ${PROFILES.map((x) => x.id).join(', ')}. ` +
        `Собственный профиль можно передать через ONEC_PROFILE_FILE=<путь к json>.`,
    );
  }
  return p;
}

/** Применяет карту полей к записи OData и возвращает канонический объект. */
export function applyFieldMap(
  row: Record<string, unknown>,
  fields: Record<string, string | null>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [canonical, source] of Object.entries(fields)) {
    if (!source) continue;
    const value = row[source];
    if (value !== undefined) out[canonical] = value;
  }
  return out;
}

/**
 * Реквизиты, которые в типовых конфигурациях отсутствуют и которые ТЗ п. 22.3
 * требует показывать. Их источник определяется на обследовании: доработка 1С,
 * ведение на стороне Платформы или загрузка из прайсов поставщиков.
 */
export const KNOWN_GAPS: Array<{
  field: keyof RawNomenclature;
  label: string;
  tzRef: string;
  note: string;
}> = [
  {
    field: 'storageRequirements',
    label: 'Требования и ограничения по хранению',
    tzRef: 'п. 22.3',
    note: 'В типовых конфигурациях отсутствует. Варианты: доп. реквизит в 1С или ведение в Платформе.',
  },
  {
    field: 'leadTimeDays',
    label: 'Нормативный срок поставки',
    tzRef: 'п. 22.3',
    note: 'Обычно берётся из условий закупок/договоров либо ведётся в карточке поставщика.',
  },
  {
    field: 'minOrderQty',
    label: 'Минимальная партия',
    tzRef: 'п. 22.3',
    note: 'Как правило, из предложения поставщика (supplier_offer.min_batch).',
  },
  {
    field: 'documents',
    label: 'Ссылки на техническую документацию',
    tzRef: 'п. 22.3',
    note: 'Кандидат на интеграцию с Directum RX (ТЗ п. 10), а не на хранение в 1С.',
  },
  {
    field: 'images',
    label: 'Фотография позиции',
    tzRef: 'п. 22.3',
    note: 'В 1С хранится как присоединённый файл; требуется отдельный сценарий выгрузки.',
  },
];
