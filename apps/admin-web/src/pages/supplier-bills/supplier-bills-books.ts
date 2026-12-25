import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listPartyRelationships } from '../party/api';
import { findSupplierBillReceptions, getSupplierBillLines, listAuditedPayables, listSettlementCharges, registryConditions, type AuditedPayableRecord, type SupplierBillLineRecord, type SupplierBillLinesResponseBody, type SupplierBillReceptionRecord, type SupplierCostRecord, type UnbilledSupplierRecord } from '../settlement/api';
import { supplierIdsOf } from '../settlement/supplier-parties';
import { lookUpParcelNumbers } from '../shipment-request/api';
import { parcelIdBatches } from '../shipment-request/parcel-numbers';
import { parcelIdsOfDisplay } from '../shipment-request/ref-no';
import { billOfKey, waitingOfKey } from './supplier-bills-address';
import { pastLinesOf, type PastLines } from './supplier-bills-entry';

// 供应商账单与应付页取数：点了名的一张账单与它的各行，一家供应商还没上账单的成本，贴进来的号是哪几件货。

export interface BillInHand {
  bill: SupplierBillReceptionRecord;
  sheet: SupplierBillLinesResponseBody;
  lines: readonly SupplierBillLineRecord[];
  /** 同一份主张的各版，连同这一版；先登的在前。 */
  versions: readonly SupplierBillReceptionRecord[];
}
/** 一张账单连同它的各行；没说第几版的，看在用的那一版。两样有一样没读到就整份重读，找不到的交回空。 */
export async function loadBill(key: string): Promise<ApiResult<BillInHand | null>> {
  const { claim, version } = billOfKey(key);
  const found = await findSupplierBillReceptions({ claim });
  if (found.kind !== 'outcome') return found;
  const rows = found.body.receptions;
  const bill = version ? rows.find((each) => each.claimVersion === version) : (rows.find(({ replacedBy }) => !replacedBy) ?? rows[0]);
  if (!bill) return { ...found, body: null };
  const lines = await getSupplierBillLines(claim, bill.claimVersion);
  if (lines.kind !== 'outcome') return lines;
  return { ...found, body: lines.body.outcome === 'SUPPLIER_BILL_LINES_LISTED' ? { bill, sheet: lines.body, lines: lines.body.lines ?? [], versions: [...rows].sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt)) } : null };
}

/** 一笔应付：按标识找，检索是包含匹配，要一字不差地再认一遍。 */
export async function loadPayable(id: string): Promise<ApiResult<AuditedPayableRecord | null>> {
  const answer = await listAuditedPayables({ q: id, pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.payables.find(({ payable }) => payable === id) ?? null } : answer;
}

const pageSize = 200;
const costsWhere = (filters: Readonly<Record<string, readonly string[]>>, after: string | null = null) => listSettlementCharges(registryConditions('supplier-cost', { pageSize, filters }), after);
export async function loadCost(version: string): Promise<ApiResult<SupplierCostRecord | null>> {
  const answer = await costsWhere({ version: [version] });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.costs.find((each) => each.version === version) ?? null } : answer;
}
/** 一家供应商一次最多列这么多笔等账单的成本；再多的照号贴，或者下一张账单再列。 */
export const costsAtOnce = 1000;
/** 这家还没上账单的成本，早的在前。`currency` 空着就是哪个币种都要。 */
export async function loadWaitingCosts(supplier: string, currency = ''): Promise<ApiResult<{ costs: SupplierCostRecord[]; more: boolean }>> {
  const costs: SupplierCostRecord[] = [];
  let after: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof costsWhere>> = await costsWhere({ supplier: [supplier], progress: ['AWAITING_BILL'], ...(currency ? { currency: [currency] } : {}) }, after);
    if (page.kind !== 'outcome') return page;
    costs.push(...page.body.costs);
    after = page.body.page.next;
  } while (after && costs.length < costsAtOnce);
  return { kind: 'outcome', status: 200, body: { costs, more: !!after } };
}
export interface WaitingInHand {
  row: UnbilledSupplierRecord;
  costs: readonly SupplierCostRecord[];
  more: boolean;
}
export async function loadWaiting(key: string): Promise<ApiResult<WaitingInHand | null>> {
  const { supplier, currency } = waitingOfKey(key);
  const [found, costs] = await Promise.all([listSettlementCharges(registryConditions('unbilled-supplier', { filters: { supplier: [supplier], currency: [currency] } })), loadWaitingCosts(supplier, currency)]);
  if (found.kind !== 'outcome') return found;
  if (costs.kind !== 'outcome') return costs;
  const row = found.body.suppliers.find((each) => each.supplier === supplier && each.currency === currency);
  return { ...found, body: row ? { row, ...costs.body } : null };
}

const askedAtOnce = 100;
const lotsOf = <Each>(all: readonly Each[], size = askedAtOnce): Each[][] => Array.from({ length: Math.ceil(all.length / size) }, (_, at) => all.slice(at * size, (at + 1) * size));

export interface EntryInHand {
  /** 能对的成本：等账单的，和更正前那一版上对着的。 */
  costs: readonly SupplierCostRecord[];
  more: boolean;
  /** 更正的是哪一张；新账单没有。 */
  again: BillInHand | null;
  /** 更正的那一张历版的行号，和各笔成本记在哪几行上；新账单是空的。 */
  past: PastLines;
  /** 补的是哪一张；不是追加的没有。 */
  adds: BillInHand | null;
  /** 供应商近来的几张，追加的从里头挑。 */
  recent: readonly SupplierBillReceptionRecord[];
}
/** 登账单要的底子。更正版把上一版对着的那几笔成本也读回来：它们已经在账单上，不在等账单的里面。 */
export async function loadEntry(supplier: string, { again, adds }: { again?: string; adds?: string }): Promise<ApiResult<EntryInHand | null>> {
  const [waiting, before, original, recent] = await Promise.all([loadWaitingCosts(supplier), again ? loadBill(again) : null, adds ? loadBill(adds) : null, findSupplierBillReceptions({ supplier })]);
  if (waiting.kind !== 'outcome') return waiting;
  if (before && before.kind !== 'outcome') return before;
  if (original && original.kind !== 'outcome') return original;
  if ((again && !before?.body) || (adds && !original?.body)) return { ...waiting, body: null };
  const seen = new Set(waiting.body.costs.map(({ version }) => version));
  const held = [...new Set((before?.body?.lines ?? []).flatMap(({ cost, expectedVersion }) => cost?.replacedBy ?? expectedVersion ?? []))].filter((version) => !seen.has(version));
  const answers = await Promise.all(lotsOf(held).map((version) => costsWhere({ version })));
  const old: SupplierCostRecord[] = [];
  for (const answer of answers) {
    if (answer.kind !== 'outcome') return answer;
    old.push(...answer.body.costs.filter(({ progress }) => progress !== 'WITHDRAWN'));
  }
  // 中间某一版去掉的那几行，行号上还挂着审过的结果：各版都要读回来。
  const others = await Promise.all((before?.body?.versions ?? []).map((each) => (each.claimVersion === before?.body?.bill.claimVersion ? before.body.lines : getSupplierBillLines(each.claim, each.claimVersion))));
  const versions: (readonly SupplierBillLineRecord[])[] = [];
  for (const answer of others) {
    if (!('kind' in answer)) versions.push(answer);
    else if (answer.kind !== 'outcome') return answer;
    else versions.push(answer.body.lines ?? []);
  }
  return { ...waiting, body: { costs: [...old, ...waiting.body.costs], more: waiting.body.more, again: before?.body ?? null, past: pastLinesOf(versions), adds: original?.body ?? null, recent: recent.kind === 'outcome' ? recent.body.receptions.filter(({ replacedBy }) => !replacedBy) : [] } };
}

/** 贴进来的号各是哪几件货：运单号、包裹号、渠道单号、客户件号都认。这一口没答的交回空，照屏上已有的号对。 */
export async function goodsOfNumbers(numbers: readonly string[]): Promise<ReadonlyMap<string, readonly string[]> | null> {
  const typed = new Map<string, string>();
  for (const number of numbers) for (const each of parcelIdsOfDisplay(number.toUpperCase())) typed.set(each, number.toUpperCase());
  const answers = await Promise.all(parcelIdBatches([...new Set([...numbers, ...typed.keys()])]).map((batch) => lookUpParcelNumbers(batch)));
  const found = new Map<string, Set<string>>();
  for (const answer of answers) {
    if (answer.kind !== 'outcome') return null;
    for (const { number, parcel } of answer.body.matches) {
      const key = typed.get(number) ?? number.toUpperCase();
      found.set(key, (found.get(key) ?? new Set()).add(parcel));
    }
  }
  return new Map([...found].map(([number, parcels]) => [number, [...parcels]]));
}
/** 这几件货上这家供应商的成本：没列在表单里的（一次列不完的、已经在别的账单上收过的）也在里面。这一口没答的交回空。 */
export async function costsOnGoods(parcels: readonly string[], { supplier, currency }: { supplier: string; currency: string }): Promise<SupplierCostRecord[] | null> {
  const answers = await Promise.all(lotsOf([...new Set(parcels)]).map((parcel) => everyPage((after) => costsWhere({ parcel, supplier: [supplier], currency: [currency], progress: ['AWAITING_BILL', 'ON_BILL', 'PAYABLE'] }, after), (body) => body.costs)));
  const costs = new Map<string, SupplierCostRecord>();
  for (const answer of answers) {
    if (answer.kind !== 'outcome') return null;
    for (const cost of answer.body) costs.set(cost.version, cost);
  }
  return [...costs.values()];
}

/** 关系册上登成供应商的几家；读不到的交回那一格答复，由页面列出全部往来单位。 */
export async function loadSupplierIds(): Promise<ApiResult<ReadonlySet<string>>> {
  const answer = await everyPage((after) => listPartyRelationships({ pageSize }, after), (body) => body.relationships);
  return answer.kind === 'outcome' ? { ...answer, body: supplierIdsOf(answer.body) } : answer;
}
