import type { ApiResult } from '../catalogue-api';
import { lookUpParcelNumbers, parcelNumbersPerRequest, type ParcelNumberMatch } from '../shipment-request/api';
import { parcelIdsOfDisplay, parcelNoOf, shipmentRequestIdsOfDisplay } from '../shipment-request/ref-no';
import { listNodeOperationsRecords, nodeOperationsConditions, type ConsolidationUnitRecord } from './records-api';

// 照交接单录货：单据上抄来的是号，交接册认的是系统里的货——包裹或集运单元。这里把一串号认成货，认不出、对上几件的说得出是哪一个号，
// 不把抄错的号登成一件不存在的货。

export interface GoodsNumberReaders {
  /** 按号找包裹；null 是没读到，与「没有」分开。 */
  parcels: (numbers: readonly string[]) => Promise<readonly ParcelNumberMatch[] | null>;
  /** 按号找集运单元；null 同上。 */
  units: (number: string) => Promise<readonly ConsolidationUnitRecord[] | null>;
}

export interface ResolvedGoods {
  /** 认出来的货：包裹标识或集运单元标识，照写的先后，同一件只留一次。 */
  objects: string[];
  /** 每件货是照哪个号认出来的：办完说到它时照人写的号叫，不换成人没见过的包裹号。 */
  written: ReadonlyMap<string, string>;
  parcels: number;
  units: number;
  /** 整票货按运单号写的，逐张说换成了几件。 */
  notes: string[];
  /** 挡着提交的：没找到的号、对上几件的号。 */
  problems: string[];
  /** 不挡提交、但要人看一眼的：号指的包裹已经取消。 */
  warnings: string[];
}

export type GoodsResolution = { kind: 'resolved'; goods: ResolvedGoods } | { kind: 'unavailable' };

/** 一个号在读口上最长多少字；再长的不可能是单据号，不拿去问（读口会整问拒掉，连累同一问里别的号）。 */
export const longestNumber = 100;

/** 集运单元逐个号问，一次最多这么多个在途。 */
export const unitReadsAtOnce = 6;

/** 一串号在一句话里的写法：前几个照写，多出来的说共几个。 */
export function numbersInWords(numbers: readonly string[], shown = 8): string {
  const head = numbers.slice(0, shown).map(parcelNoOf).join('、');
  return numbers.length > shown ? `${head} 等 ${numbers.length} 个` : head;
}

export function chunksOf<Item>(items: readonly Item[], size: number): Item[][] {
  const chunks: Item[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

const distinct = (values: readonly string[]) => [...new Set(values)];

/** 屏上一个号拿去问哪几个：原样、补回包裹号与委托标识前缀的。 */
export const askedFor = (number: string): string[] =>
  distinct([...parcelIdsOfDisplay(number), ...shipmentRequestIdsOfDisplay(number)]).filter((candidate) => candidate.length <= longestNumber);

const orderKinds = new Set(['SHIPMENT_REQUEST_ID', 'DOCUMENT_NUMBER']);

type NumberAnswer =
  | { kind: 'parcels'; parcels: string[]; order: boolean; cancelled: string[] }
  | { kind: 'units'; unit: string }
  | { kind: 'ambiguous'; words: string }
  | { kind: 'missing' };

/**
 * 包裹那一半：先认本系统自己的号（包裹号、运单号），再认别人给的号（客户包裹号、承运单号、箱标）。别人的号只在给号的那一方里唯一，
 * 两家客户用了同一个包裹号就对上两件，这时不替人挑。运单号代表整票货，已经取消的那几件不在里面。
 */
function parcelAnswerOf(matches: readonly ParcelNumberMatch[]): NumberAnswer {
  const own = matches.find((match) => match.kind === 'PARCEL_ID');
  if (own) return { kind: 'parcels', parcels: [own.parcel], order: false, cancelled: own.cancelled ? [own.parcel] : [] };
  const ofOrder = matches.filter((match) => orderKinds.has(match.kind));
  if (ofOrder.length > 0) {
    const live = distinct(ofOrder.filter((match) => !match.cancelled).map((match) => match.parcel));
    return live.length > 0 ? { kind: 'parcels', parcels: live, order: true, cancelled: [] } : { kind: 'ambiguous', words: '这张运单的货都已经取消了' };
  }
  const given = distinct(matches.map((match) => match.parcel));
  if (given.length === 0) return { kind: 'missing' };
  if (given.length > 1) return { kind: 'ambiguous', words: `对上 ${given.length} 件不同的包裹，改填包裹号` };
  const cancelled = matches.some((match) => match.cancelled);
  return { kind: 'parcels', parcels: given, order: false, cancelled: cancelled ? given : [] };
}

/** 集运单元那一半：单元号逐字对上就是它；写的是箱袋号时，箱袋会反复用，只认此刻还没关闭的那一个，都关了才认关了的。 */
export function unitAnswerOf(number: string, units: readonly ConsolidationUnitRecord[]): NumberAnswer {
  if (units.some((unit) => unit.unitId === number)) return { kind: 'units', unit: number };
  const carried = units.filter((unit) => unit.asset === number);
  const live = carried.filter((unit) => unit.phase !== 'CLOSED');
  const candidates = live.length > 0 ? live : carried;
  if (candidates.length === 0) return { kind: 'missing' };
  if (candidates.length > 1) return { kind: 'ambiguous', words: `有 ${candidates.length} 个袋子用着这个袋号，改填袋子在系统里的编号` };
  return { kind: 'units', unit: candidates[0].unitId };
}

export async function resolveGoods(written: readonly string[], readers: GoodsNumberReaders): Promise<GoodsResolution> {
  const numbers = distinct(written.map((number) => number.trim()).filter((number) => number !== ''));
  const byNumber = new Map<string, ParcelNumberMatch[]>();
  const answers = await Promise.all(chunksOf(distinct(numbers.flatMap(askedFor)), parcelNumbersPerRequest).map((chunk) => readers.parcels(chunk)));
  for (const answer of answers) {
    if (answer === null) return { kind: 'unavailable' };
    for (const match of answer) byNumber.set(match.number, [...(byNumber.get(match.number) ?? []), match]);
  }
  const found = new Map<string, NumberAnswer>();
  for (const number of numbers) found.set(number, parcelAnswerOf(askedFor(number).flatMap((asked) => byNumber.get(asked) ?? [])));

  const unmatched = numbers.filter((number) => found.get(number)?.kind === 'missing' && number.length <= longestNumber);
  for (const chunk of chunksOf(unmatched, unitReadsAtOnce)) {
    const units = await Promise.all(chunk.map((number) => readers.units(number)));
    for (const [index, number] of chunk.entries()) {
      const read = units[index];
      if (read === null) return { kind: 'unavailable' };
      found.set(number, unitAnswerOf(number, read));
    }
  }

  const parcels: string[] = [];
  const units: string[] = [];
  const objects: string[] = [];
  const called = new Map<string, string>();
  const took = (number: string, taken: readonly string[]) => {
    objects.push(...taken);
    for (const object of taken) if (!called.has(object)) called.set(object, number);
  };
  const notes: string[] = [];
  const cancelled: string[] = [];
  const missing: string[] = [];
  const problems: string[] = [];
  for (const number of numbers) {
    const answer = found.get(number) ?? { kind: 'missing' };
    if (answer.kind === 'parcels') {
      parcels.push(...answer.parcels);
      took(number, answer.parcels);
      cancelled.push(...answer.cancelled);
      if (answer.order && answer.parcels.length > 1) notes.push(`运单 ${number} 整票 ${answer.parcels.length} 件`);
    } else if (answer.kind === 'units') {
      units.push(answer.unit);
      took(number, [answer.unit]);
    } else if (answer.kind === 'ambiguous') {
      problems.push(`${number}：${answer.words}`);
    } else {
      missing.push(number);
    }
  }
  if (missing.length > 0) problems.unshift(`没找到 ${missing.length} 个号：${numbersInWords(missing)}。核对有没有抄错，或这票货是不是还没受理`);
  return {
    kind: 'resolved',
    goods: {
      objects: distinct(objects),
      written: called,
      parcels: distinct(parcels).length,
      units: distinct(units).length,
      notes,
      problems,
      warnings: cancelled.length > 0 ? [`已经取消的包裹也写在里面：${numbersInWords(distinct(cancelled))}`] : [],
    },
  };
}

/** 认出来多少货，一句话。 */
export function goodsCountWords(goods: Pick<ResolvedGoods, 'parcels' | 'units'>): string {
  const parts = [goods.parcels > 0 ? `${goods.parcels} 件货` : '', goods.units > 0 ? `${goods.units} 个袋子` : ''].filter((part) => part !== '');
  return parts.length === 0 ? '一件都没认出来' : `认出 ${parts.join('、')}`;
}

const bodyOf = <Body>(answer: ApiResult<Body>): Body | null => (answer.kind === 'outcome' ? answer.body : null);

/** 生产读法。集运单元按含有这个号检索，逐字比在 unitAnswerOf。 */
export const goodsNumberReaders: GoodsNumberReaders = {
  parcels: async (numbers) => bodyOf(await lookUpParcelNumbers(numbers))?.matches ?? null,
  units: async (number) => bodyOf(await listNodeOperationsRecords(nodeOperationsConditions('consolidation-unit', { q: number, pageSize: 200 })))?.units ?? null,
};

// ---- 货物那一格的文字：一行一个号 ----

/** 货物格里写着的各个号，拆法同引导表单的 string-list。 */
export function goodsLinesOf(value: unknown): string[] {
  const items = Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[\n,，]+/);
  return items.map((item) => item.trim()).filter((item) => item !== '');
}

/** 把挑中的号加到货物格后面：已经写着的不再加一遍，一行一个。 */
export function goodsWith(value: unknown, added: readonly string[]): string {
  return distinct([...goodsLinesOf(value), ...added]).join('\n');
}
