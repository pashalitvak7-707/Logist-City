/**
 * Демонстрационный адаптер: имитирует учётную систему без доступа к 1С.
 *
 * Назначение:
 *   — показать сквозной сценарий на объёме ТЗ (10 000+ карточек) до того,
 *     как открыт доступ к контуру Заказчика;
 *   — воспроизводимо (генератор детерминирован) демонстрировать поведение
 *     Платформы при ошибках обмена: ONEC_MOCK_FAILURE_RATE=0.3 заставляет
 *     треть отправок падать, включая повторную отправку и журнал (ТЗ п. 10).
 *
 * Контракт полностью совпадает с боевым ODataAdapter, поэтому переключение
 * ONEC_ADAPTER=mock → odata не затрагивает ни доменный слой, ни интерфейс.
 */

import type {
  OneCAdapter,
  OutboundOrder,
  OutboundReservation,
  ProbeResult,
  PushResult,
  RawCategory,
  RawIncoming,
  RawNomenclature,
  RawStock,
  RawWarehouse,
} from './types.ts';

/** Детерминированный ГПСЧ (mulberry32): один и тот же seed — те же данные. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function guid(prefix: string, n: number): string {
  const hex = n.toString(16).padStart(12, '0');
  return `${prefix}0000-0000-4000-8000-${hex}`;
}

const pick = <T>(r: () => number, arr: readonly T[]): T => arr[Math.floor(r() * arr.length)];

// --- Предметная область: строительные материалы и оборудование ----------------

interface SubGroup {
  name: string;
  products: string[];
  unit: string;
  /** Оси вариативности, дающие реальный объём номенклатуры. */
  variants: Array<{ key: string; name: string; values: string[]; unitOfAttr?: string }>;
}

interface Section {
  name: string;
  /**
   * Оси вариативности, общие для всего раздела. В строительных каталогах
   * основной объём номенклатуры даёт именно комбинаторика исполнений и
   * цветов, а не число базовых изделий, — здесь воспроизведена та же логика.
   */
  commonVariants?: SubGroup['variants'];
  groups: Array<{ name: string; subs: SubGroup[] }>;
}

const RAL_AXIS = {
  key: 'ral',
  name: 'Цвет по RAL',
  values: ['RAL 9016', 'RAL 7016', 'RAL 9005', 'RAL 7035', 'RAL 1015'],
};

const EXECUTION_AXIS = {
  key: 'execution',
  name: 'Исполнение',
  values: ['стандартное', 'усиленное', 'проектное'],
};

const GRADE_AXIS = {
  key: 'grade',
  name: 'Кондиция',
  values: ['экстра', 'первый сорт', 'стандарт'],
};

const SERIES = ['Advanced', 'Optima', 'Balance', 'Superb', 'Individual'];

const SECTIONS: Section[] = [
  {
    name: 'Чистовая отделка квартир',
    commonVariants: [EXECUTION_AXIS],
    groups: [
      {
        name: 'Двери и фурнитура',
        subs: [
          {
            name: 'Двери межкомнатные',
            unit: 'шт.',
            products: [
              'Дверь межкомнатная скрытого монтажа',
              'Дверь распашная под покраску',
              'Дверь раздвижная одностворчатая',
              'Дверь с алюминиевой кромкой',
              'Дверь шпонированная',
            ],
            variants: [
              { key: 'width', name: 'Ширина полотна', values: ['600', '700', '800', '900'], unitOfAttr: 'мм' },
              { key: 'height', name: 'Высота полотна', values: ['2000', '2100', '2300'], unitOfAttr: 'мм' },
              { key: 'finish', name: 'Отделка', values: ['под покраску', 'эмаль белая', 'шпон дуб', 'шпон орех'] },
            ],
          },
          {
            name: 'Двери технические',
            unit: 'шт.',
            products: [
              'Дверь техническая огнестойкая EI30',
              'Дверь противопожарная EI60',
              'Дверь входная металлическая',
              'Люк ревизионный под плитку',
            ],
            variants: [
              { key: 'width', name: 'Ширина', values: ['800', '900', '1000'], unitOfAttr: 'мм' },
              { key: 'fireRating', name: 'Предел огнестойкости', values: ['EI30', 'EI60', 'EIS60'] },
              { key: 'finish', name: 'Покрытие', values: ['грунт', 'порошковая окраска RAL 7016', 'нержавеющая сталь'] },
            ],
          },
          {
            name: 'Фурнитура дверная',
            unit: 'компл.',
            products: [
              'Комплект дверной фурнитуры',
              'Ручка дверная на розетке',
              'Доводчик дверной',
              'Петля скрытая регулируемая',
              'Замок магнитный межкомнатный',
            ],
            variants: [
              { key: 'finishColor', name: 'Покрытие', values: ['черный матовый', 'никель', 'латунь брашированная', 'белый'] },
              { key: 'series', name: 'Серия', values: SERIES },
            ],
          },
        ],
      },
      {
        name: 'Напольные покрытия',
        subs: [
          {
            name: 'Керамогранит',
            unit: 'м²',
            products: [
              'Керамогранит архитектурный',
              'Керамогранит противоскользящий R11',
              'Керамогранит под натуральный камень',
              'Керамогранит террасный 20 мм',
              'Плита керамогранитная крупноформатная',
            ],
            variants: [
              { key: 'size', name: 'Формат', values: ['600×600', '600×1200', '800×800', '1200×1200', '600×2400'], unitOfAttr: 'мм' },
              { key: 'surface', name: 'Поверхность', values: ['матовая', 'лаппатированная', 'структурированная'] },
              { key: 'color', name: 'Цвет', values: ['светло-серый', 'графит', 'бежевый', 'белый'] },
            ],
          },
          {
            name: 'Инженерная доска',
            unit: 'м²',
            products: [
              'Инженерная доска дуб натуральный',
              'Инженерная доска дуб брашированный',
              'Инженерная доска ёлка',
              'Паркетная доска трёхслойная',
            ],
            variants: [
              { key: 'width', name: 'Ширина планки', values: ['130', '150', '190', '220'], unitOfAttr: 'мм' },
              { key: 'finish', name: 'Отделка', values: ['масло', 'лак матовый', 'масло с УФ'] },
              { key: 'tone', name: 'Тон', values: ['натуральный', 'светлый', 'темный', 'серый'] },
            ],
          },
          {
            name: 'Плинтус',
            unit: 'м',
            products: [
              'Плинтус скрытого монтажа',
              'Плинтус алюминиевый',
              'Плинтус МДФ окрашенный',
              'Плинтус теневой',
            ],
            variants: [
              { key: 'height', name: 'Высота', values: ['40', '60', '80', '100', '120'], unitOfAttr: 'мм' },
              { key: 'finishColor', name: 'Цвет', values: ['белый', 'черный', 'анодированный', 'под покраску'] },
            ],
          },
        ],
      },
      {
        name: 'Стеновые изделия и свет',
        subs: [
          {
            name: 'Молдинги и панели',
            unit: 'м',
            products: [
              'Молдинг интерьерный гладкий',
              'Молдинг стеновой декоративный',
              'Карниз потолочный',
              'Панель стеновая профильная',
              'Профиль теневого шва',
            ],
            variants: [
              { key: 'width', name: 'Ширина', values: ['40', '60', '80', '120'], unitOfAttr: 'мм' },
              { key: 'material', name: 'Материал', values: ['полиуретан', 'МДФ', 'алюминий', 'гипс'] },
            ],
          },
          {
            name: 'Светильники',
            unit: 'шт.',
            products: [
              'Светильник встраиваемый LED',
              'Светильник линейный подвесной',
              'Бра настенное интерьерное',
              'Светильник трековый',
              'Светильник уличный фасадный',
            ],
            variants: [
              { key: 'power', name: 'Мощность', values: ['7', '12', '18', '24', '36'], unitOfAttr: 'Вт' },
              { key: 'temp', name: 'Цветовая температура', values: ['2700K', '3000K', '4000K'] },
              { key: 'ip', name: 'Степень защиты', values: ['IP20', 'IP44', 'IP65'] },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'МОПы и террасы',
    commonVariants: [RAL_AXIS, EXECUTION_AXIS],
    groups: [
      {
        name: 'Отделка МОП',
        subs: [
          {
            name: 'Керамогранит МОП',
            unit: 'м²',
            products: [
              'Керамогранит для МОП',
              'Керамогранит ступени',
              'Керамогранит цокольный',
              'Плитка тактильная',
            ],
            variants: [
              { key: 'size', name: 'Формат', values: ['300×600', '600×600', '600×1200'], unitOfAttr: 'мм' },
              { key: 'surface', name: 'Поверхность', values: ['матовая', 'противоскользящая R10', 'противоскользящая R11'] },
            ],
          },
          {
            name: 'Ограждения и перила',
            unit: 'м',
            products: [
              'Ограждение лестничное',
              'Поручень нержавеющий',
              'Ограждение стеклянное',
              'Поручень деревянный',
            ],
            variants: [
              { key: 'material', name: 'Материал', values: ['нержавеющая сталь', 'алюминий', 'стекло+сталь'] },
              { key: 'height', name: 'Высота', values: ['900', '1100', '1200'], unitOfAttr: 'мм' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Ванные комнаты',
    commonVariants: [EXECUTION_AXIS],
    groups: [
      {
        name: 'Санфаянс',
        subs: [
          {
            name: 'Унитазы и инсталляции',
            unit: 'шт.',
            products: [
              'Унитаз подвесной безободковый',
              'Унитаз напольный компакт',
              'Инсталляция для подвесного унитаза',
              'Инсталляция усиленная',
              'Кнопка смыва двойная',
            ],
            variants: [
              { key: 'series', name: 'Серия', values: SERIES },
              { key: 'finishColor', name: 'Цвет', values: ['белый', 'черный матовый', 'хром'] },
            ],
          },
          {
            name: 'Раковины и тумбы',
            unit: 'шт.',
            products: [
              'Раковина накладная керамическая',
              'Раковина встраиваемая',
              'Раковина подвесная',
              'Тумба под раковину подвесная',
              'Шкаф-пенал для ванной',
            ],
            variants: [
              { key: 'width', name: 'Ширина', values: ['450', '600', '800', '1000', '1200'], unitOfAttr: 'мм' },
              { key: 'material', name: 'Материал', values: ['керамика', 'искусственный камень', 'МДФ влагостойкий'] },
            ],
          },
        ],
      },
      {
        name: 'Смесители и душевые',
        subs: [
          {
            name: 'Смесители',
            unit: 'шт.',
            products: [
              'Смеситель для раковины',
              'Смеситель для ванны',
              'Смеситель термостатический',
              'Смеситель встраиваемый',
            ],
            variants: [
              { key: 'finishColor', name: 'Покрытие', values: ['хром', 'черный матовый', 'никель', 'золото брашированное'] },
              { key: 'series', name: 'Серия', values: SERIES },
            ],
          },
          {
            name: 'Душевые системы и трапы',
            unit: 'шт.',
            products: [
              'Душевая система скрытого монтажа',
              'Верхний душ потолочный',
              'Трап душевой линейный',
              'Трап точечный нержавеющий',
              'Полотенцесушитель водяной',
            ],
            variants: [
              { key: 'size', name: 'Типоразмер', values: ['300', '600', '800', '900', '1200'], unitOfAttr: 'мм' },
              { key: 'finishColor', name: 'Покрытие', values: ['хром', 'черный', 'нержавеющая сталь'] },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'ОВ и ВК',
    commonVariants: [RAL_AXIS, EXECUTION_AXIS],
    groups: [
      {
        name: 'Отопление и вентиляция',
        subs: [
          {
            name: 'Фанкойлы и конвекторы',
            unit: 'шт.',
            products: [
              'Фанкойл канальный',
              'Фанкойл кассетный',
              'Фанкойл напольно-потолочный',
              'Конвектор внутрипольный',
              'Конвектор настенный',
            ],
            variants: [
              { key: 'power', name: 'Холодопроизводительность', values: ['1.5', '2.5', '3.5', '5.0', '7.0'], unitOfAttr: 'кВт' },
              { key: 'pipes', name: 'Исполнение', values: ['двухтрубное', 'четырёхтрубное'] },
            ],
          },
          {
            name: 'Запорная арматура',
            unit: 'шт.',
            products: [
              'Клапан шаровой фланцевый',
              'Затвор дисковый',
              'Клапан балансировочный',
              'Клапан обратный межфланцевый',
              'Регулятор давления',
            ],
            variants: [
              { key: 'dn', name: 'Условный проход', values: ['15', '25', '32', '50', '80', '100', '150'], unitOfAttr: 'DN' },
              { key: 'pn', name: 'Давление', values: ['PN10', 'PN16', 'PN25'] },
            ],
          },
          {
            name: 'Трубы и изоляция',
            unit: 'м',
            products: [
              'Труба стальная водогазопроводная',
              'Труба полипропиленовая армированная',
              'Труба медная отожжённая',
              'Изоляция трубная вспененный каучук',
            ],
            variants: [
              { key: 'dn', name: 'Диаметр', values: ['16', '20', '25', '32', '40', '50', '63'], unitOfAttr: 'мм' },
              { key: 'thickness', name: 'Толщина стенки', values: ['2.0', '2.8', '3.5', '4.5'], unitOfAttr: 'мм' },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Электроснабжение',
    commonVariants: [RAL_AXIS, EXECUTION_AXIS],
    groups: [
      {
        name: 'Кабельная продукция',
        subs: [
          {
            name: 'Кабель силовой',
            unit: 'м',
            products: [
              'Кабель ВВГнг(А)-LS',
              'Кабель ВВГнг(А)-FRLS',
              'Кабель КПСнг(А)-FRLS',
              'Кабель силовой АВБбШв',
            ],
            variants: [
              { key: 'cores', name: 'Число жил', values: ['2', '3', '4', '5'] },
              { key: 'section', name: 'Сечение', values: ['1.5', '2.5', '4', '6', '10', '16', '25', '35', '50'], unitOfAttr: 'мм²' },
            ],
          },
          {
            name: 'Гофра и лотки',
            unit: 'м',
            products: [
              'Труба гофрированная ПНД',
              'Труба гладкая двустенная',
              'Металлорукав герметичный',
              'Лоток лестничный оцинкованный',
              'Лоток перфорированный',
            ],
            variants: [
              { key: 'dn', name: 'Диаметр/ширина', values: ['16', '20', '25', '32', '40', '50', '110', '200', '300'], unitOfAttr: 'мм' },
            ],
          },
          {
            name: 'Щитовое оборудование',
            unit: 'шт.',
            products: [
              'Щит распределительный',
              'Шкаф АВР',
              'Щит этажный',
              'Шкаф управления вентиляцией',
              'Главный распределительный щит',
            ],
            variants: [
              { key: 'modules', name: 'Число модулей', values: ['12', '24', '36', '54', '72'] },
              { key: 'ip', name: 'Степень защиты', values: ['IP31', 'IP54', 'IP65'] },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Благоустройство и озеленение',
    commonVariants: [GRADE_AXIS],
    groups: [
      {
        name: 'Посадочный материал',
        subs: [
          {
            name: 'Деревья',
            unit: 'шт.',
            products: [
              'Клён остролистный',
              'Липа мелколистная',
              'Дуб черешчатый',
              'Рябина обыкновенная',
              'Сосна горная крупномер',
            ],
            variants: [
              { key: 'height', name: 'Высота', values: ['2-3', '3-4', '4-5', '5-6'], unitOfAttr: 'м' },
              { key: 'rootType', name: 'Корневая система', values: ['ком', 'контейнер C35', 'контейнер C90'] },
            ],
          },
          {
            name: 'Кустарники',
            unit: 'шт.',
            products: [
              'Спирея японская',
              'Дёрен белый',
              'Гортензия метельчатая',
              'Можжевельник средний',
              'Барбарис Тунберга',
            ],
            variants: [
              { key: 'rootType', name: 'Контейнер', values: ['C3', 'C5', 'C7.5', 'C10'] },
              { key: 'height', name: 'Высота', values: ['0.3-0.5', '0.5-0.8', '0.8-1.2'], unitOfAttr: 'м' },
            ],
          },
        ],
      },
      {
        name: 'Покрытия и МАФ',
        subs: [
          {
            name: 'Тротуарные покрытия',
            unit: 'м²',
            products: [
              'Плита тротуарная вибропрессованная',
              'Брусчатка гранитная',
              'Покрытие резиновое бесшовное',
              'Плита бетонная крупноформатная',
            ],
            variants: [
              { key: 'thickness', name: 'Толщина', values: ['40', '60', '80', '100'], unitOfAttr: 'мм' },
              { key: 'color', name: 'Цвет', values: ['серый', 'графит', 'песочный', 'красный'] },
            ],
          },
        ],
      },
    ],
  },
];

const MANUFACTURERS = [
  'ГК «Стройкомплект»',
  'Uponor',
  'Kerama Marazzi',
  'Grohe',
  'Systemair',
  'ИЭК',
  'Rehau',
  'Estima',
  'Danfoss',
  'ПКФ «Промстрой»',
  'Hansgrohe',
  'Schneider Electric',
];

const STORAGE_REQUIREMENTS = [
  'Хранение в закрытом отапливаемом складе, температура +5…+25 °C, влажность не более 60 %.',
  'Хранение в горизонтальном положении на поддонах, не более 4 ярусов.',
  'Допускается хранение на открытой площадке под навесом, защита от прямых осадков.',
  'Хранение в вертикальном положении, защита кромок от механических повреждений.',
  'Хранение в заводской упаковке, не вскрывать до момента монтажа.',
  'Требует полива и притенения, срок хранения на площадке не более 14 суток.',
];

const WAREHOUSES: RawWarehouse[] = [
  { guid: guid('a1', 1), code: 'СК-01', name: 'Центральный склад', address: 'Московская обл., Ленинский р-н', ownership: 'own' },
  { guid: guid('a1', 2), code: 'СК-02', name: 'Склад отделочных материалов', address: 'Москва, Промзона Котляково', ownership: 'own' },
  { guid: guid('a1', 3), code: 'СК-03', name: 'Склад инженерного оборудования', address: 'Москва, Варшавское ш.', ownership: 'own' },
  { guid: guid('a1', 4), code: 'СК-04', name: 'Открытая площадка', address: 'Стройплощадка, участок 3', ownership: 'own' },
  { guid: guid('a1', 5), code: 'СК-05', name: 'Склад давальческих материалов', address: 'Стройплощадка, участок 1', ownership: 'tolling' },
];

export interface MockOptions {
  seed?: number;
  /** Целевой объём каталога. ТЗ п. 3 требует не менее 10 000. */
  targetItems?: number;
  /** Доля отправок в 1С, завершающихся ошибкой (для демонстрации ТЗ п. 10). */
  failureRate?: number;
  latencyMs?: number;
}

export class MockAdapter implements OneCAdapter {
  readonly id = 'mock';
  readonly profileId = 'mock';

  private readonly seed: number;
  private readonly targetItems: number;
  private readonly failureRate: number;
  private readonly latencyMs: number;

  private categories: RawCategory[] | null = null;
  private items: RawNomenclature[] | null = null;
  /** Счётчик неудачных попыток по ключу идемпотентности. */
  private readonly attempts = new Map<string, number>();
  private readonly accepted = new Map<string, PushResult>();

  constructor(options: MockOptions = {}) {
    this.seed = options.seed ?? 20260730;
    this.targetItems = options.targetItems ?? 10_400;
    this.failureRate = options.failureRate ?? 0;
    this.latencyMs = options.latencyMs ?? 0;
  }

  async probe(): Promise<ProbeResult> {
    return {
      ok: true,
      reachable: true,
      entitySets: [
        { name: 'Catalog_Номенклатура', properties: ['Ref_Key', 'Code', 'Description', 'Артикул'] },
        { name: 'Catalog_Склады', properties: ['Ref_Key', 'Code', 'Description'] },
        { name: 'AccumulationRegister_ТоварыНаСкладах', properties: [] },
      ],
      candidates: [],
      bestProfile: 'mock',
      confidence: 100,
      coverage: [
        {
          requirement: 'Демонстрационный режим',
          tzRef: '—',
          status: 'ok',
          note: 'Данные генерируются локально. Реальное обследование: npm run probe -- --url ...',
        },
      ],
    };
  }

  private build(): void {
    if (this.items) return;

    const r = rng(this.seed);
    const categories: RawCategory[] = [];
    const items: RawNomenclature[] = [];
    let catId = 1;
    let itemId = 1;

    // Сколько вариантов брать с каждой базовой позиции, чтобы выйти на объём.
    const axesFor = (section: Section, sub: SubGroup): SubGroup['variants'] => [
      ...sub.variants,
      ...(section.commonVariants ?? []),
    ];

    let totalCombos = 0;
    for (const section of SECTIONS)
      for (const group of section.groups)
        for (const sub of group.subs)
          totalCombos +=
            sub.products.length *
            axesFor(section, sub).reduce((acc, v) => acc * v.values.length, 1);
    const keepRatio = Math.min(1, this.targetItems / totalCombos);

    for (const section of SECTIONS) {
      const sectionGuid = guid('c1', catId);
      categories.push({ guid: sectionGuid, code: `Р-${catId}`, name: section.name, parentGuid: null, isFolder: true });
      catId += 1;

      for (const group of section.groups) {
        const groupGuid = guid('c1', catId);
        categories.push({ guid: groupGuid, code: `Г-${catId}`, name: group.name, parentGuid: sectionGuid, isFolder: true });
        catId += 1;

        for (const sub of group.subs) {
          const subGuid = guid('c1', catId);
          categories.push({ guid: subGuid, code: `П-${catId}`, name: sub.name, parentGuid: groupGuid, isFolder: false });
          catId += 1;

          const axes = axesFor(section, sub);

          for (const product of sub.products) {
            const manufacturer = pick(r, MANUFACTURERS);
            const combos = cartesian(axes.map((v) => v.values));

            for (const combo of combos) {
              if (r() > keepRatio) continue;

              const attributes: Record<string, string | number | null> = {};
              const nameParts: string[] = [];
              axes.forEach((v, i) => {
                const value = combo[i];
                attributes[v.key] = /^[\d.]+$/.test(value) ? Number(value) : value;
                nameParts.push(v.unitOfAttr ? `${value} ${v.unitOfAttr}` : value);
              });

              const name = `${product}, ${nameParts.join(', ')}`;
              const g = guid('b1', itemId);
              const leadTime = pick(r, [0, 0, 7, 14, 21, 30, 45]);

              items.push({
                guid: g,
                code: `LC-${String(itemId).padStart(6, '0')}`,
                name,
                fullName: `${name} (${manufacturer})`,
                categoryGuid: subGuid,
                article: `${sub.name.slice(0, 3).toUpperCase()}-${String(itemId).padStart(5, '0')}`,
                unit: sub.unit,
                manufacturer,
                brand: pick(r, SERIES),
                description:
                  `${product}. Применение: ${section.name.toLowerCase()}, ${group.name.toLowerCase()}. ` +
                  `Поставляется в заводской упаковке, комплектность по паспорту изделия.`,
                weightKg: Math.round(r() * 400) / 10 + 0.5,
                dimensions: pick(r, [
                  '600 × 600 × 10 мм',
                  '900 × 2100 × 45 мм',
                  '1200 × 300 × 80 мм',
                  '500 × 500 × 120 мм',
                  '2000 × 100 × 20 мм',
                ]),
                storageRequirements: pick(r, STORAGE_REQUIREMENTS),
                leadTimeDays: leadTime,
                minOrderQty: pick(r, [1, 1, 1, 5, 10, 20, 50]),
                isOrderable: r() > 0.05,
                attributes,
                images: [`/api/catalog/${g}/image.svg`],
                documents: buildDocuments(r, product),
                deletionMark: false,
              });
              itemId += 1;
              if (items.length >= this.targetItems) break;
            }
            if (items.length >= this.targetItems) break;
          }
          if (items.length >= this.targetItems) break;
        }
      }
    }

    this.categories = categories;
    this.items = items;
  }

  async fetchWarehouses(): Promise<RawWarehouse[]> {
    await this.delay();
    return WAREHOUSES;
  }

  async fetchCategories(): Promise<RawCategory[]> {
    await this.delay();
    this.build();
    return this.categories!;
  }

  async fetchNomenclature(): Promise<RawNomenclature[]> {
    await this.delay();
    this.build();
    return this.items!;
  }

  async fetchStock(): Promise<RawStock[]> {
    await this.delay();
    this.build();
    const r = rng(this.seed ^ 0x5f3a);
    const stock: RawStock[] = [];

    for (const item of this.items!) {
      // Позиция лежит на 1–2 складах; часть номенклатуры — только «под заказ».
      const inStock = r() > 0.18;
      if (!inStock) continue;

      const primary = warehouseFor(item, r);
      const qty = Math.round(pick(r, [12, 48, 96, 315, 640, 1280, 2400]) * (0.4 + r()));
      stock.push({
        nomenclatureGuid: item.guid,
        warehouseGuid: primary.guid,
        qtyTotal: qty,
        // Резерв, ведущийся в самой учётной системе (частный случай).
        qtyReserved: r() > 0.85 ? Math.round(qty * 0.1) : 0,
        cell: `${pick(r, ['A', 'B', 'C', 'D'])}-${String(Math.floor(r() * 30) + 1).padStart(2, '0')}-${Math.floor(r() * 5) + 1}`,
      });

      if (r() > 0.75) {
        const secondary = WAREHOUSES.find((w) => w.guid !== primary.guid)!;
        stock.push({
          nomenclatureGuid: item.guid,
          warehouseGuid: secondary.guid,
          qtyTotal: Math.round(qty * (0.1 + r() * 0.4)),
          qtyReserved: 0,
          cell: `E-${String(Math.floor(r() * 20) + 1).padStart(2, '0')}-1`,
        });
      }
    }
    return stock;
  }

  async fetchIncoming(): Promise<RawIncoming[]> {
    await this.delay();
    this.build();
    const r = rng(this.seed ^ 0x77c1);
    const incoming: RawIncoming[] = [];
    const base = new Date('2026-08-01T00:00:00Z').getTime();

    for (const item of this.items!) {
      if (r() > 0.22) continue;
      const days = Math.floor(r() * 60);
      incoming.push({
        nomenclatureGuid: item.guid,
        warehouseGuid: warehouseFor(item, r).guid,
        qty: Math.round(pick(r, [40, 120, 300, 800, 1500]) * (0.5 + r())),
        expectedDate: new Date(base + days * 86_400_000).toISOString().slice(0, 10),
        docNumber: `ЗП-${String(Math.floor(r() * 9000) + 1000)}`,
        supplierName: pick(r, MANUFACTURERS),
      });
    }
    return incoming;
  }

  async pushOrder(order: OutboundOrder, idempotencyKey: string): Promise<PushResult> {
    await this.delay();
    return this.simulatePush(idempotencyKey, 'ЗК', order.number);
  }

  async pushReservation(
    reservation: OutboundReservation,
    idempotencyKey: string,
  ): Promise<PushResult> {
    await this.delay();
    return this.simulatePush(idempotencyKey, 'РЗ', reservation.number);
  }

  /**
   * Идемпотентность: повтор с тем же ключом возвращает ранее созданный
   * документ, а не создаёт второй. Именно это поведение проверяется при
   * приёмке интеграции (ТЗ п. 10 и п. 18).
   */
  private simulatePush(idempotencyKey: string, prefix: string, sourceNumber: string): PushResult {
    const already = this.accepted.get(idempotencyKey);
    if (already) return already;

    const attempt = (this.attempts.get(idempotencyKey) ?? 0) + 1;
    this.attempts.set(idempotencyKey, attempt);

    // Детерминированно: первые попытки падают, пока не «исчерпается» сбой.
    const r = rng(hash(idempotencyKey))();
    if (r < this.failureRate && attempt <= 2) {
      return {
        ok: false,
        httpStatus: 503,
        error: 'Сервис 1С временно недоступен (имитация сбоя обмена)',
        retryable: true,
      };
    }

    const result: PushResult = {
      ok: true,
      docNumber: `${prefix}-${sourceNumber.replace(/\D/g, '').slice(-6) || '000001'}`,
      docGuid: guid('d1', hash(idempotencyKey) % 1_000_000),
      httpStatus: 201,
      response: { Ref_Key: guid('d1', hash(idempotencyKey) % 1_000_000), Posted: false },
    };
    this.accepted.set(idempotencyKey, result);
    return result;
  }

  private async delay(): Promise<void> {
    if (this.latencyMs > 0) await new Promise((res) => setTimeout(res, this.latencyMs));
  }
}

function warehouseFor(item: RawNomenclature, r: () => number): RawWarehouse {
  const name = item.name.toLowerCase();
  if (/клён|липа|дуб череш|рябина|сосна|спирея|дёрен|гортензия|можжевельник|барбарис|плита тротуарная|брусчатка|покрытие резиновое/.test(name))
    return WAREHOUSES[3];
  if (/фанкойл|конвектор|клапан|затвор|труба|изоляция|кабель|гофра|лоток|щит|шкаф/.test(name))
    return WAREHOUSES[2];
  if (r() > 0.9) return WAREHOUSES[4];
  if (/керамогранит|доска|плинтус|молдинг|дверь|светильник|панель/.test(name)) return WAREHOUSES[1];
  return WAREHOUSES[0];
}

function buildDocuments(
  r: () => number,
  product: string,
): NonNullable<RawNomenclature['documents']> {
  const docs: NonNullable<RawNomenclature['documents']> = [
    {
      docType: 'passport',
      title: `Паспорт изделия — ${product}`,
      url: '/api/docs/passport.pdf',
      issuedAt: '2025-11-12',
    },
  ];
  if (r() > 0.4)
    docs.push({
      docType: 'certificate',
      title: 'Сертификат соответствия ТР ТС',
      url: '/api/docs/certificate.pdf',
      issuedAt: '2025-06-01',
      validUntil: '2028-06-01',
    });
  if (r() > 0.7)
    docs.push({
      docType: 'declaration',
      title: 'Декларация о соответствии',
      url: '/api/docs/declaration.pdf',
      issuedAt: '2025-09-15',
      validUntil: '2027-09-15',
    });
  if (r() > 0.75)
    docs.push({
      docType: 'instruction',
      title: 'Инструкция по монтажу',
      url: '/api/docs/instruction.pdf',
    });
  return docs;
}

function cartesian(lists: string[][]): string[][] {
  return lists.reduce<string[][]>(
    (acc, list) => acc.flatMap((prefix) => list.map((value) => [...prefix, value])),
    [[]],
  );
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
