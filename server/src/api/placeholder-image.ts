/**
 * Генератор изображений-заглушек для карточек.
 *
 * ТЗ п. 22.3 требует фотографию позиции. Реальные фотографии приходят из
 * файлового хранилища (сценарий выгрузки присоединённых файлов 1С либо
 * загрузка контент-менеджером). До их появления карточка не должна выглядеть
 * пустой, поэтому отдаётся детерминированный SVG по категории позиции.
 */

const PALETTE = [
  { bg: '#f0f2ef', accent: '#bc8c54', stroke: '#576b61' },
  { bg: '#e9efeb', accent: '#7e9299', stroke: '#4f6259' },
  { bg: '#f2eee8', accent: '#5a876c', stroke: '#57685f' },
  { bg: '#edf0f2', accent: '#b5a27e', stroke: '#546258' },
  { bg: '#eef3ed', accent: '#6d7e72', stroke: '#4d5f55' },
];

type ShapeFn = (c: { accent: string; stroke: string }) => string;

const SHAPES: Array<{ test: RegExp; draw: ShapeFn }> = [
  {
    test: /дверь|люк/i,
    draw: (c) =>
      `<rect x="40" y="13" width="70" height="112" rx="3" fill="${c.accent}"/>` +
      `<rect x="47" y="20" width="56" height="98" fill="none" stroke="#dbc6a9"/>` +
      `<circle cx="95" cy="70" r="4" fill="#2f3b36"/>`,
  },
  {
    test: /ручка|фурнитур|доводчик|петл|замок/i,
    draw: (c) =>
      `<path d="M25 65h70" stroke="${c.stroke}" stroke-width="15" stroke-linecap="round"/>` +
      `<circle cx="102" cy="65" r="19" fill="${c.accent}"/><circle cx="102" cy="65" r="7" fill="#e4e8e5"/>`,
  },
  {
    test: /керамогранит|плитка|плита тротуарная|брусчатка/i,
    draw: (c) =>
      `<polygon points="35,25 120,43 95,118 10,98" fill="${c.accent}"/>` +
      `<path d="M36 25L10 98M78 34L52 107M120 43L95 118M20 68L106 86" stroke="#e7dfd5" stroke-width="3"/>`,
  },
  {
    test: /доска|паркет/i,
    draw: () =>
      `<g transform="skewY(-8)"><rect x="15" y="38" width="115" height="22" fill="#a87340"/>` +
      `<rect x="15" y="65" width="115" height="22" fill="#be8a54"/>` +
      `<rect x="15" y="92" width="115" height="22" fill="#996438"/></g>`,
  },
  {
    test: /плинтус|молдинг|карниз|профил|панел/i,
    draw: (c) =>
      `<path d="M18 95h112V62H52V42H18z" fill="${c.accent}"/><path d="M25 88h98" stroke="#d9d1c4" stroke-width="3"/>`,
  },
  {
    test: /светильник|бра/i,
    draw: (c) =>
      `<circle cx="72" cy="58" r="38" fill="#fff5bb" stroke="${c.stroke}" stroke-width="7"/>` +
      `<path d="M72 96v27" stroke="${c.stroke}" stroke-width="10"/>` +
      `<ellipse cx="72" cy="125" rx="25" ry="5" fill="#708078"/>`,
  },
  {
    test: /унитаз|инсталляц|кнопка смыв/i,
    draw: (c) =>
      `<path d="M42 30h62v34c0 30-13 52-31 52S42 94 42 64z" fill="#f9fbfa" stroke="${c.stroke}" stroke-width="3"/>` +
      `<rect x="45" y="19" width="56" height="17" rx="7" fill="#eef2ef"/>`,
  },
  {
    test: /раковин|тумб|пенал/i,
    draw: (c) =>
      `<ellipse cx="72" cy="77" rx="55" ry="35" fill="#f8faf9" stroke="${c.stroke}" stroke-width="3"/>` +
      `<ellipse cx="72" cy="72" rx="39" ry="22" fill="#e8eeeb"/><circle cx="72" cy="77" r="5" fill="${c.stroke}"/>`,
  },
  {
    test: /смесител/i,
    draw: (c) =>
      `<rect x="25" y="82" width="90" height="20" rx="8" fill="${c.accent}"/>` +
      `<path d="M60 84V53c0-27 47-27 47 0v12" fill="none" stroke="${c.stroke}" stroke-width="10"/>` +
      `<path d="M88 37h26" stroke="${c.stroke}" stroke-width="7"/>`,
  },
  {
    test: /душ|трап|полотенцесушител/i,
    draw: (c) =>
      `<path d="M36 123V45c0-22 34-22 34 0" fill="none" stroke="${c.stroke}" stroke-width="8"/>` +
      `<rect x="60" y="35" width="59" height="10" rx="5" fill="${c.accent}"/>` +
      `<circle cx="112" cy="40" r="16" fill="none" stroke="${c.stroke}" stroke-width="5"/>`,
  },
  {
    test: /фанкойл|конвектор/i,
    draw: (c) =>
      `<rect x="18" y="31" width="112" height="85" rx="10" fill="#e5ebe8" stroke="${c.stroke}" stroke-width="3"/>` +
      `<circle cx="73" cy="73" r="29" fill="none" stroke="${c.accent}" stroke-width="8"/>` +
      `<path d="M73 44v58M44 73h58" stroke="${c.stroke}" stroke-width="4"/>`,
  },
  {
    test: /клапан|затвор|регулятор|арматур/i,
    draw: (c) =>
      `<circle cx="72" cy="73" r="31" fill="${c.accent}" stroke="${c.stroke}" stroke-width="7"/>` +
      `<rect x="8" y="62" width="36" height="22" fill="${c.stroke}"/><rect x="100" y="62" width="36" height="22" fill="${c.stroke}"/>` +
      `<path d="M72 18v30M50 18h44" stroke="${c.stroke}" stroke-width="9"/>`,
  },
  {
    test: /кабель/i,
    draw: (c) =>
      `<circle cx="72" cy="75" r="45" fill="none" stroke="#26342e" stroke-width="16"/>` +
      `<circle cx="72" cy="75" r="19" fill="${c.accent}"/>` +
      `<path d="M100 105l29 22" stroke="#26342e" stroke-width="14" stroke-linecap="round"/>`,
  },
  {
    test: /гофр|труба|металлорукав|лоток|изоляц/i,
    draw: (c) =>
      `<path d="M12 78c15-45 30 45 45 0s30 45 45 0 30 45 38 0" fill="none" stroke="${c.stroke}" stroke-width="16"/>` +
      `<path d="M12 78c15-45 30 45 45 0s30 45 45 0 30 45 38 0" fill="none" stroke="#82918a" stroke-width="3" stroke-dasharray="5 5"/>`,
  },
  {
    test: /щит|шкаф/i,
    draw: (c) =>
      `<rect x="35" y="15" width="75" height="118" rx="5" fill="#dfe6e2" stroke="${c.stroke}" stroke-width="3"/>` +
      `<rect x="47" y="31" width="51" height="25" fill="${c.accent}"/>` +
      `<circle cx="54" cy="83" r="6" fill="#45a36c"/><circle cx="73" cy="83" r="6" fill="#e8a044"/>` +
      `<rect x="48" y="99" width="48" height="20" fill="#8b9992"/>`,
  },
  {
    test: /клён|липа|дуб череш|рябина|сосна|дерев/i,
    draw: () =>
      `<rect x="67" y="78" width="12" height="52" fill="#755036"/><circle cx="73" cy="50" r="40" fill="#4f9a60"/>` +
      `<circle cx="43" cy="68" r="25" fill="#65ad70"/><circle cx="99" cy="66" r="24" fill="#5ca568"/>`,
  },
  {
    test: /спирея|дёрен|гортензия|можжевельник|барбарис|кустарник/i,
    draw: () =>
      `<ellipse cx="72" cy="91" rx="58" ry="35" fill="#4f9d61"/><circle cx="40" cy="71" r="28" fill="#65ad71"/>` +
      `<circle cx="80" cy="61" r="32" fill="#5ba268"/><circle cx="110" cy="83" r="23" fill="#70b77b"/>`,
  },
  {
    test: /ограждение|поручень/i,
    draw: (c) =>
      `<path d="M28 30v100M116 30v100M20 40h104M20 70h104M20 100h104" stroke="${c.stroke}" stroke-width="7" stroke-linecap="round"/>`,
  },
];

export function renderPlaceholder(name: string, seed = 0): string {
  const palette = PALETTE[Math.abs(seed) % PALETTE.length];
  const shape = SHAPES.find((s) => s.test.test(name));
  const body = shape
    ? shape.draw(palette)
    : `<rect x="25" y="25" width="95" height="95" rx="15" fill="${palette.accent}"/>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 145 145" role="img" aria-label="${escapeXml(name)}">` +
    `<rect width="145" height="145" rx="20" fill="${palette.bg}"/>${body}</svg>`
  );
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
