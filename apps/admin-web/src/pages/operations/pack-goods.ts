import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import { parcelNumbersPerRequest, type ParcelNumberMatch } from '../shipment-request/api';
import { askedFor, chunksOf, goodsNumberReaders, longestNumber, unitAnswerOf, unitReadsAtOnce } from './handover-goods';
import { listHandlingUnits, markOf, type HandlingUnit } from './handling-units';
import type { ConsolidationUnitRecord } from './records-api';

// 装袋时扫的是货上的号，集包册上记的是网点收货时给它的内部标签。这里把一串号认成收到过的货：没收过的、对上好几件的、已经装在别的
// 袋子里的，动手之前就说出来。

export interface PackReaders {
  /** 按号找包裹；null 是没读到，与「没有」分开。下面两样同此。 */
  parcels: (numbers: readonly string[]) => Promise<readonly ParcelNumberMatch[] | null>;
  units: (conditions: CatalogueConditions) => Promise<readonly HandlingUnit[] | null>;
  bags: (number: string) => Promise<readonly ConsolidationUnitRecord[] | null>;
}

/** 一个号认成了什么：能装的带着记进册的那个标识，`nested` 是一个小袋子；不能装的说为什么。 */
export type PackGoods = { kind: 'goods'; member: string; note: string; warn?: boolean; nested?: boolean } | { kind: 'wrong'; text: string };

const distinct = <Item>(items: readonly Item[]): Item[] => [...new Set(items)];

/** 一批一批地读，有一批没读到就算没读到。 */
async function gathered<Asked, Row>(asked: readonly Asked[], atOnce: number, readOne: (asked: Asked) => Promise<readonly Row[] | null>): Promise<Row[] | null> {
  const rows: Row[] = [];
  for (const chunk of chunksOf(asked, atOnce)) {
    const answers = await Promise.all(chunk.map(readOne));
    for (const answer of answers) {
      if (answer === null) return null;
      rows.push(...answer);
    }
  }
  return rows;
}

const marksOn = (unit: HandlingUnit): string[] => [unit.unit, ...unit.heads.flatMap((head) => [markOf(head), head.externalMark ?? ''])];

/** 这几个号各是哪一件；没读到答 null。`bag` 是要装进去的那一只，还没开的不给。 */
export async function findPackGoods(written: readonly string[], bag: string, readers: PackReaders): Promise<ReadonlyMap<string, PackGoods> | null> {
  const numbers = distinct(written.map((number) => number.trim()).filter(Boolean));
  const [matches, tagged] = await Promise.all([
    gathered(chunksOf(distinct(numbers.flatMap(askedFor)), parcelNumbersPerRequest), unitReadsAtOnce, readers.parcels),
    gathered(chunksOf(numbers, parcelNumbersPerRequest), unitReadsAtOnce, (chunk) => readers.units({ filters: { unit: chunk }, pageSize: 200 })),
  ]);
  if (!matches || !tagged) return null;
  const parcelsOf = (number: string): string[] => {
    const asked = new Set(askedFor(number));
    return distinct(matches.filter((match) => asked.has(match.number)).map((match) => match.parcel));
  };
  const carried = await gathered(chunksOf(distinct(numbers.flatMap(parcelsOf)), parcelNumbersPerRequest), unitReadsAtOnce, (chunk) => readers.units({ filters: { parcel: chunk }, pageSize: 200 }));
  if (!carried) return null;

  // 内部标签一件货一个，扫它就是那一件。别的号照包裹找到了，也还要照货上的号一个一个对：贴着同一个号、还没认出来是谁的，照包裹找不到，
  // 不对就会挑认出来的那件装进去，而人手里拿的可能是另一件。
  const own = new Set(tagged.map((unit) => unit.unit));
  const outer = numbers.filter((number) => !own.has(number) && number.length <= longestNumber);
  const marked = await gathered(outer, unitReadsAtOnce, (number) => readers.units({ q: number, pageSize: 200 }));
  if (!marked) return null;
  const found = new Map<string, HandlingUnit[]>();
  for (const number of numbers) {
    const parcels = new Set(parcelsOf(number));
    const units = own.has(number) ? tagged.filter((unit) => unit.unit === number) : [...carried.filter((unit) => !!unit.parcel && parcels.has(unit.parcel)), ...marked.filter((unit) => marksOn(unit).includes(number))];
    found.set(number, [...new Map(units.map((unit) => [unit.unit, unit])).values()]);
  }

  const bags = new Map<string, readonly ConsolidationUnitRecord[]>();
  const strange = outer.filter((number) => !found.get(number)?.length);
  if (!(await gathered(strange, unitReadsAtOnce, async (number) => {
    const rows = await readers.bags(number);
    if (rows) bags.set(number, rows);
    return rows;
  }))) return null;

  // 扫的是内部标签时，那件包裹的运单号与取消没取消还没有问过。
  const asked = new Set(matches.map((match) => match.parcel));
  const unasked = distinct([...found.values()].flat().flatMap((unit) => unit.parcel ?? [])).filter((parcel) => !asked.has(parcel));
  const told = await gathered(chunksOf(unasked, parcelNumbersPerRequest), unitReadsAtOnce, readers.parcels);
  if (!told) return null;
  matches.push(...told);

  const answers = new Map<string, PackGoods>();
  for (const number of numbers) answers.set(number, answerOf(number, found.get(number) ?? [], { bag, matches, pieces: own.has(number) ? 1 : parcelsOf(number).length, bags: bags.get(number) ?? [] }));
  return answers;
}

function answerOf(number: string, units: readonly HandlingUnit[], { bag, matches, pieces, bags }: { bag: string; matches: readonly ParcelNumberMatch[]; pieces: number; bags: readonly ConsolidationUnitRecord[] }): PackGoods {
  const wrong = (text: string): PackGoods => ({ kind: 'wrong', text });
  if (!units.length) {
    const inner = unitAnswerOf(number, bags);
    if (inner.kind === 'ambiguous') return wrong(inner.words);
    if (inner.kind !== 'units') return wrong(pieces ? '这件货还没收进网点，先做收货登记' : '没有收过这个号的货，核对有没有抄错');
    if (inner.unit === bag) return wrong('这是袋子自己的号');
    return bags.find((each) => each.unitId === inner.unit)?.phase === 'CLOSED' ? wrong('这个袋子已经拆完关掉了') : { kind: 'goods', member: inner.unit, note: `一个小袋子 ${inner.unit === number ? '' : inner.unit}`.trim(), nested: true };
  }
  // 交出去过又收回来的，册上有两件；还在手上的才装得进去。
  const here = units.filter((unit) => !unit.control.releasedAt);
  const candidates = here.length ? here : units;
  if (candidates.length > 1) return wrong(`这个号对上 ${candidates.length} 件货，扫每件货上各自的号`);
  // 一张运单几件、只收到其中一件：手里这件是不是收到的那件，这个号说不出来。
  if (pieces > 1) return wrong(`这个号对着 ${pieces} 件货，收到的只有 1 件，扫这件货上自己的号`);
  const [unit] = candidates;
  if (unit.containedIn === bag && bag) return wrong('已经在这个袋子里了');
  if (unit.containedIn) return wrong(`现在装在 ${unit.containedIn} 里，先从那里取出来`);
  const match = matches.find((each) => each.parcel === unit.parcel && each.documentNumber);
  const cancelled = matches.some((each) => each.parcel === unit.parcel && each.cancelled);
  const concerns = [unit.control.releasedAt ? '册上这件已经交出去了' : '', unit.parcel ? '' : '还没认出来是谁的', cancelled ? '运单已经取消了' : ''].filter(Boolean);
  const names = [match?.documentNumber && match.documentNumber !== number ? `运单 ${match.documentNumber}` : '', ...concerns].filter(Boolean);
  return { kind: 'goods', member: unit.unit, note: names.join(' · '), ...(concerns.length ? { warn: true } : {}) };
}

const bodyOf = <Body>(answer: ApiResult<Body>): Body | null => (answer.kind === 'outcome' ? answer.body : null);
export const packReaders: PackReaders = {
  parcels: goodsNumberReaders.parcels,
  units: async (conditions) => bodyOf(await listHandlingUnits(conditions))?.units ?? null,
  bags: goodsNumberReaders.units,
};
