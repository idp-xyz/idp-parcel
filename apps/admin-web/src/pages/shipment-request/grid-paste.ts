// 从 Excel、箱单或 CSV 里整块粘进表格的那一步：找表头、认列、认单位与币种、定落到哪几行。拿不准的停下来说清楚，不替人猜——粘错一个数，
// 提交以后就是客户报的数。只做纯逻辑，页面与单测共用。
import { sidesOf } from '../pricing/pasted-sides';
import { inUnit, measureOf, offeredUnit, unitOf, unitWords } from '../pricing/measure-units';

/** 表里的一列：键、粘贴时认得的表头写法。 */
export interface PasteColumn<Key extends string> {
  key: Key;
  names: readonly string[];
  /** 数字列：千分位去掉，右对齐。 */
  number?: boolean;
  /** 这一列的数带单位：重量、尺寸，或者价的币种。 */
  measure?: Measure;
  /** 箱号、品名这类认得出是哪一样东西的列：带着它的才算一整张单子，没有的只是补几列。 */
  leads?: boolean;
}
export type Measure = 'weight' | 'size' | 'money';
export type Units = Partial<Record<Measure, string>>;

export interface PasteOnto<Key extends string> {
  /** 按先后排的全部列，屏上收着的也算：认到了页面自己会展开。 */
  columns: readonly PasteColumn<Key>[];
  rows: readonly Record<Key, string>[];
  blank: Record<Key, string>;
  /** 光标落在哪一格；拖进来的文件没有光标。 */
  at: { row: number; key: Key } | null;
  sides?: readonly [Key, Key, Key];
  /** 没填过的、照旧票带出来还没动过的行：整张单子粘进来时先占它们，占不完的去掉。 */
  isFresh: (row: Record<Key, string>) => boolean;
  /** 表单现在按哪个单位、哪个币种。 */
  units: Units;
  /** 屏上怎么叫一行与各样单位：「件」「重量」。 */
  what: string;
  words: Record<Measure, string>;
}
export type Pasted<Key extends string> =
  | { stop: string }
  | {
      rows: Record<Key, string>[];
      /** 去掉了原来的哪几行，下标从小到大：装箱表跟着去。 */
      dropped: number[];
      units: Units;
      said: string;
      first: number;
    };

/** 切成格。Excel 复制出来按制表符；只有 CSV 文件才按逗号——Excel 里单独一列 1,200.00 也带逗号，不能切开。 */
export function cellsOf(text: string, separator: '\t' | ','): string[][] {
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const quoted = separator === ',' ? /"((?:[^"]|"")*)"(?=\s*(?:,|\n|$))/y : /"((?:[^"]|"")*)"(?=\t|\n|$)/y;
  const rows: string[][] = [[]];
  let cell = '';
  const close = () => {
    rows[rows.length - 1].push(cell.replace(/\s*\n\s*/g, ' ').trim());
    cell = '';
  };
  for (let at = 0; at < body.length; at += 1) {
    if (body[at] === '"' && !cell.trim()) {
      quoted.lastIndex = at;
      const found = quoted.exec(body);
      if (found) {
        cell = found[1].replace(/""/g, '"');
        at = quoted.lastIndex - 1;
        continue;
      }
    }
    if (body[at] === separator) close();
    else if (body[at] === '\n') {
      close();
      rows.push([]);
    } else cell += body[at];
  }
  close();
  // 中间空着的行留着：只粘一列时，空一行就是那一行没有，去掉它后面的都会错上一行。
  while (rows.length && rows[rows.length - 1].every((value) => !value)) rows.pop();
  return rows;
}

/** 是不是整块：一格的字照普通粘贴走，不拦。Excel 复制一格末尾也带换行。 */
export const isBlock = (text: string) => /[\t\n]/.test(text.replace(/\r?\n$/, ''));

const plain = (name: string) =>
  name
    .replace(/[（(【[/].*$/, '')
    .replace(/[\s*＊:：_.#×-]/g, '')
    .toLowerCase();

const currencies = new Map(
  Object.entries({ USD: 'usd us$ 美元 美金', CNY: 'cny rmb 人民币', EUR: 'eur € 欧元', GBP: 'gbp £ 英镑', HKD: 'hkd hk$ 港币 港元', JPY: 'jpy 日元', SGD: 'sgd s$ 新加坡元', CAD: 'cad 加元', AUD: 'aud 澳元', KRW: 'krw 韩元', TWD: 'twd 新台币', THB: 'thb 泰铢', MYR: 'myr', VND: 'vnd', IDR: 'idr', PHP: 'php', INR: 'inr', MXN: 'mxn', BRL: 'brl', AED: 'aed', SAR: 'sar', CHF: 'chf', NZD: 'nzd' }).flatMap(([code, words]) => words.split(' ').map((word) => [word, code] as const)),
);
const unitIn = (word: string, measure: Measure) => {
  if (measure === 'money') return currencies.get(word.trim().toLowerCase());
  const unit = unitOf(word);
  return unit && measureOf(unit) === measure ? unit : undefined;
};
const wordsOf = (measure: Measure) => (measure === 'money' ? [...currencies.keys()] : unitWords(measure));

/** 长宽高写在一格里的那一列，表头常见的写法。 */
const sizeNames = ['尺寸', '规格尺寸', '外箱尺寸', '包装尺寸', '箱规', '外箱规格', 'size', 'dimensions', 'dimension', 'measurement'];
const sizeInOne = /长.{0,3}宽.{0,3}高|\bl\W{0,3}w\W{0,3}h\b/i;
/** 括号里写的不是单位、也不影响怎么读的词。 */
const besides = /^(箱|件|每箱|每件|单箱|单件|个|ctn|ctns|carton|box|pcs?|per|实重|含包装|外箱|申报|必填|选填)$/i;

const SIDES = '@sides';
const CURRENCY = '@currency';
interface Head<Key extends string> {
  key: Key | typeof SIDES | typeof CURRENCY;
  unit?: string;
  measure?: Measure;
  /** 括号里有字，却认不出是什么单位。 */
  vague?: boolean;
}

function headOf<Key extends string>(name: string, columns: readonly PasteColumn<Key>[], sides: boolean): Head<Key> | undefined {
  if (!name) return undefined;
  const word = plain(name);
  const beside = (/[（(【[/](.*)$/.exec(name)?.[1] ?? '').split(/[^a-z$€£"\u4e00-\u9fa5]+/i).filter(Boolean);
  const known = [
    ...columns.map(({ key, names, measure }) => ({ key: key as Head<Key>['key'], names, measure })),
    ...(sides ? [{ key: SIDES as Head<Key>['key'], names: sizeNames, measure: 'size' as Measure }] : []),
    ...(columns.some((column) => column.measure === 'money') ? [{ key: CURRENCY as Head<Key>['key'], names: ['币种', '货币', '币别', 'currency'], measure: undefined }] : []),
  ];
  const at = (each: string) => known.find(({ names }) => names.some((one) => plain(one) === each));
  let found = sides && sizeInOne.test(name) ? known.find(({ key }) => key === SIDES) : at(word);
  let unit: string | undefined;
  if (!found) {
    // 单位直接挨着写的：「毛重KG」「长cm」「USD单价」。
    for (const measure of ['weight', 'size', 'money'] as const)
      for (const each of wordsOf(measure)) {
        const bare = word.endsWith(each) ? word.slice(0, -each.length) : word.startsWith(each) ? word.slice(each.length) : '';
        const hit = bare ? at(bare) : undefined;
        if (hit?.measure === measure && !found) {
          found = hit;
          unit = unitIn(each, measure);
        }
      }
  }
  if (!found) return undefined;
  const { key, measure } = found;
  if (!measure) return { key };
  const said = beside.map((each) => unitIn(each, measure)).find(Boolean);
  const tail = sizeInOne.test(name) ? wordsOf('size').find((each) => each.length > 1 && word.endsWith(each)) : undefined;
  unit = said ?? unit ?? (tail && unitIn(tail, 'size'));
  return { key, measure, unit, vague: !unit && measure !== 'money' && beside.some((each) => !besides.test(each) && !sizeInOne.test(name)) };
}

const bareNumber = /^[\d.,]+$/;
const numeric = (cells: readonly string[]) => cells.some((value) => bareNumber.test(value));

/**
 * 表头在哪一行：前十行里头一个认出两列以上的；只认出一列的，那一行得全是字、底下还有内容。箱单头上常有一两行标题，尺寸常分两行写
 * （上面「尺寸(CM)」、下面「长 宽 高」），两行都是表头的并成一行。
 */
function headerOf<Key extends string>(rows: readonly string[][], columns: readonly PasteColumn<Key>[], sides: boolean) {
  const read = (cells: readonly string[] = []) => cells.map((name) => headOf(name, columns, sides));
  for (let at = 0; at < Math.min(rows.length, 10); at += 1) {
    const heads = read(rows[at]);
    const known = heads.filter(Boolean).length;
    if (!known || numeric(rows[at]) || (known < 2 && (at === rows.length - 1 || (at > 0 && rows[at].filter(Boolean).length < 2)))) continue;
    const under = read(rows[at + 1]);
    if (under.filter(Boolean).length < 2 || numeric(rows[at + 1])) return { at, body: at + 1, heads, names: rows[at] };
    let above: Head<Key> | undefined;
    const names: string[] = [];
    const both = Array.from({ length: Math.max(heads.length, under.length) }, (_, column) => {
      above = rows[at][column] ? heads[column] : above;
      names[column] = rows[at + 1][column] || rows[at][column] || '';
      const low = under[column];
      return low ? { ...low, unit: low.unit ?? (above && above.measure === low.measure ? above.unit : undefined) } : rows[at][column] ? heads[column] : undefined;
    });
    return { at, body: at + 2, heads: both, names };
  }
  return null;
}

const thousands = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;
const totals = /^(合计|总计|小计|共计|total|totals|subtotal|grand total)[:：]?$/i;
const list = (items: readonly (string | number)[], more = 5) => items.slice(0, more).join('、') + (items.length > more ? ` 等 ${items.length} 处` : '');

/** 一格的数拆成数与它带的单位；拆不出的原样交回，提交前会标出来。 */
function amountOf(raw: string, measure: Measure | undefined, commas: boolean): { value: string; unit?: string } {
  const [, before = '', digits, after = ''] = /^([^\d.,-]*?)\s*([\d.,]+)\s*([^\d]*)$/.exec(raw) ?? [];
  if (!digits) return { value: raw };
  const value = commas && thousands.test(digits) ? digits.replace(/,/g, '') : digits;
  const beside = (before || after).trim().replace(/\/.*$/, '').trim();
  if (!beside) return { value };
  if (!measure || (before && after)) return { value: raw };
  // 「$」「¥」「元」好几种币都用，只去掉符号，币种照表单上选的。
  if (measure === 'money' && /^[$¥￥元]$/.test(beside)) return { value };
  const unit = unitIn(beside, measure);
  return unit ? { value, unit } : { value: raw };
}

export function pasteOnto<Key extends string>(text: string, onto: PasteOnto<Key>, separator: '\t' | ',' = '\t'): Pasted<Key> {
  const { columns, rows, blank, at, sides, isFresh, units, what, words } = onto;
  const cells = cellsOf(text, separator);
  if (!cells.length) return { stop: '这一块里没有内容' };
  const nameOf = (key: string) => (key === SIDES ? '尺寸' : columns.find((column) => column.key === key)?.names[0] ?? key);
  const said: string[] = [];

  // 一、每一列是什么。
  const header = headerOf(cells, columns, !!sides);
  let places: (Head<Key> | undefined)[];
  let body = cells;
  if (header) {
    places = header.heads;
    body = cells.slice(header.body).filter((row) => row.some(Boolean));
    if (!body.length) return { stop: '只有表头，底下没有内容' };
    if (header.at) said.push(`表头上面的 ${header.at} 行没带进来`);
  } else {
    // 没有表头：从光标那一列起照先后往右填。落在「长」上的一格写着 40x30x20，它后面那一列就接在「高」后面。
    const start = at ? columns.findIndex((column) => column.key === at.key) : 0;
    let next = start;
    places = Array.from({ length: Math.max(...cells.map((row) => row.length)) }, (_, column) => {
      const place = columns[next];
      if (!place) return undefined;
      if (sides && place.key === sides[0] && cells.some((row) => sidesOf(row[column] ?? ''))) {
        next += sides.length;
        return { key: SIDES, measure: 'size' };
      }
      next += 1;
      return { key: place.key, measure: place.measure };
    });
    const counted = places.flatMap((place, column) => (place && columns.find(({ key }) => key === place.key)?.number ? [column] : []));
    const first = counted.filter((column) => cells[0][column]);
    if (cells.length > 1 && first.length && first.every((column) => !/\d/.test(cells[0][column])) && first.some((column) => cells.slice(1).some((row) => bareNumber.test(row[column] ?? ''))))
      return { stop: `头一行像是表头，可是一列都没认出来：${list(cells[0].filter(Boolean))}。改成表上的列名再粘，或者只粘下面的数` };
  }
  const has = (column: number) => body.some((row) => row[column]);
  const name = (column: number) => header?.names[column] || `第 ${column + 1} 列`;

  // 二、两列都像同一格的：写着不同单位的挑表单在用的那一个，值全一样的用头一列，别的停下来问。
  const same = new Map<string, number[]>();
  places.forEach((place, column) => place && same.set(place.key, [...(same.get(place.key) ?? []), column]));
  if (sides && same.has(SIDES) && sides.some((key) => same.has(key))) {
    for (const column of same.get(SIDES)!) places[column] = undefined;
    same.delete(SIDES);
  }
  /** 有意不用的那几列，另外说过了。 */
  const passed = new Set<number>();
  for (const [key, found] of same) {
    if (found.length < 2) continue;
    const given = found.map((column) => places[column]!.unit);
    const measure = places[found[0]]!.measure;
    const apart = given.every(Boolean) && new Set(given).size === given.length;
    const alike = body.every((row) => new Set(found.map((column) => row[column] ?? '')).size === 1);
    if (!apart && !alike) return { stop: `${found.map((column) => `「${name(column)}」`).join('和')}都像${nameOf(key)}，不知道该用哪一列。去掉不用的那一列再粘` };
    const keep = found[apart ? Math.max(0, given.indexOf(units[measure!] || given[0])) : 0];
    for (const column of found) {
      if (column === keep) continue;
      places[column] = undefined;
      passed.add(column);
    }
    if (apart) said.push(`${nameOf(key)}用的是「${name(keep)}」那一列`);
  }
  const left = places.flatMap((place, column) => (!place && !passed.has(column) && has(column) ? [name(column)] : []));
  if (left.length) said.push(header ? `这几列没带进来：${list(left, 8)}` : `多出来的 ${left.length} 列没带进来`);
  const vague = places.flatMap((place, column) => (place?.vague ? [`「${name(column)}」`] : []));
  if (vague.length) said.push(`${vague.join('')}的单位没认出来，照表单上选的单位记`);

  // 三、逐格读：数里的逗号、带的单位、写在一格里的尺寸。合计行不是货。
  const isTotal = (row: readonly string[]) => row.filter(Boolean).slice(0, 2).some((value) => totals.test(value));
  const items = header ? body.filter((row) => !isTotal(row)) : isTotal(body[body.length - 1]) && body.length > 1 ? body.slice(0, -1) : body;
  if (!items.length) return { stop: '只有合计，没有内容' };
  if (items.length < body.length) said.push('合计那一行没带进来');
  type Read = { key: Key; value: string; unit?: string; measure?: Measure };
  const doubtful: string[] = [];
  const commas = places.map((place, column) => {
    // 一列里有 0,500、1.200,00 这样的，逗号就可能是小数点：整列带逗号的都不猜。
    const doubt = items.some((row) => {
      const [digits = ''] = /[\d.,]+/.exec(row[column] ?? '') ?? [];
      return digits.includes(',') && !thousands.test(digits);
    });
    if (doubt && place && columns.find(({ key }) => key === place.key)?.number) doubtful.push(name(column));
    return !doubt;
  });
  if (doubtful.length) said.push(`${header ? doubtful.map((each) => `「${each}」`).join('') : '有的数'}里的逗号看不出是小数点还是千分位，原样放着，改成点再提交`);
  const unread: number[] = [];
  const read = items.map((row, line) => {
    const money = places.flatMap((place, column) => (place?.key === CURRENCY && row[column] ? [currencies.get(row[column].toLowerCase()) ?? row[column].toUpperCase()] : []))[0];
    return places.flatMap<Read>((place, column) => {
      const raw = row[column];
      if (!place || !raw || place.key === CURRENCY) return [];
      if (place.key === SIDES) {
        const whole = sidesOf(raw);
        if (!whole) {
          unread.push(line);
          return [{ key: sides![0], value: raw, measure: 'size' }];
        }
        return ([whole.length, whole.width, whole.height] as const).map((value, i) => ({ key: sides![i], value, measure: 'size' as Measure, unit: whole.lengthUnit ?? place.unit }));
      }
      const { number, measure } = columns.find(({ key }) => key === place.key)!;
      if (!number) return [{ key: place.key, value: raw }];
      const { value, unit } = amountOf(raw, measure, commas[column]);
      if (!/^\d+(\.\d+)?$/.test(value) && commas[column]) unread.push(line);
      return [{ key: place.key, value, measure, unit: unit ?? place.unit ?? (measure === 'money' ? money : undefined) }];
    });
  });
  if (unread.length) said.push(`第 ${list([...new Set(unread)].map((line) => line + 1))} ${what}有数没看懂，原样放着，改对再提交`);

  // 四、落到哪几行。有箱号、品名的是一整张单子，只占没填过的行，不够往下加；只补几列的，从光标那一行往下。
  const covered = new Set(places.flatMap((place) => (!place || place.key === CURRENCY ? [] : place.key === SIDES ? [...sides!] : [place.key as Key])));
  const whole = !at || (!!header && columns.some(({ key, leads }) => leads && covered.has(key)));
  const dropped: number[] = [];
  const next: Record<Key, string>[] = [];
  /** 新行里第几行是粘进来的第几条。 */
  const from = new Map<number, number>();
  if (whole) {
    rows.forEach((row, i) => {
      if (!isFresh(row)) next.push(row);
      else if (from.size < read.length) {
        from.set(next.length, from.size);
        next.push({ ...blank });
      } else dropped.push(i);
    });
    while (from.size < read.length) {
      from.set(next.length, from.size);
      next.push({ ...blank });
    }
    const kept = next.length - read.length;
    if (kept) said.push(`原来填着的 ${kept} ${what}没动`);
  } else {
    rows.forEach((row) => next.push(row));
    read.forEach((_, i) => {
      const line = at!.row + i;
      from.set(line, i);
      const base = next[line];
      // 照旧票带出来的格，这一块里空着就是没有，不能留着旧的。
      next[line] = base ? (isFresh(base) ? { ...base, ...Object.fromEntries([...covered].map((key) => [key, ''])) } : { ...base }) : { ...blank };
    });
  }

  // 五、单位。表上留着的数按哪个单位，粘进来的就得换到那一个；没有留着的数，才能把表单改成单子上写的单位。
  const turned: Units = {};
  for (const measure of ['weight', 'size', 'money'] as const) {
    const cellsIn = read.flat().filter((cell) => cell.measure === measure);
    const given = [...new Set(cellsIn.flatMap((cell) => cell.unit ?? []))];
    if (!given.length) continue;
    const keys = columns.filter((column) => column.measure === measure).map(({ key }) => key);
    const held = next.some((row, line) => keys.some((key) => row[key].trim() && !read[from.get(line) ?? -1]?.some((cell) => cell.key === key)));
    const current = units[measure] ?? '';
    if (measure === 'money' && given.length > 1) return { stop: `这一块里有 ${given.join('、')} ${given.length} 种币种，一票只能按一种币报价。分开录` };
    const target = held && current ? current : given.includes(current) ? current : offeredUnit(given[0]);
    const off = given.filter((unit) => (measure === 'money' ? unit !== target : inUnit('1', unit, target) === null));
    if (off.length && held && current) return { stop: `表上已经有按 ${current} 填的${words[measure]}，这一块写的是 ${off.join('、')}，合在一起会记错。先换成 ${current} 再粘，或者去掉表上那几${what}` };
    if (off.length) return { stop: `这一块里的${words[measure]}有按 ${given.join('、')} 的，一票只能按一种记。换成一种再粘` };
    if (target !== current) {
      turned[measure] = target;
      said.push(`${words[measure]}改按 ${target}`);
    }
    const changed = given.filter((unit) => unit !== target);
    if (changed.length) said.push(`${words[measure]}从 ${changed.join('、')} 换成了 ${target}`);
    for (const cell of cellsIn) cell.value = inUnit(cell.value, cell.unit ?? given[0], target) ?? cell.value;
  }
  for (const [line, i] of from) for (const { key, value } of read[i]) next[line] = { ...next[line], [key]: value };
  if (header || read.length > 1) said.unshift(`粘进来 ${read.length} ${what}`);
  return { rows: next, dropped, units: turned, said: said.join('；'), first: Math.min(...from.keys()) };
}
