// 费用项目页的取数与说法（纯逻辑，node:test 直接跑）：一项归了哪些费用代码、在哪头用着、各样规矩定了没有。
//
// 确认条件、归属日、没签收的收几成只管客户费用，分摊规则只管几件货一起的金额：没用在那一头的项，缺了也不挡事。

import type { ChargeCodeRecord } from '../../vocabulary/charge-code-catalogue';
import { rowsOfRegister, type SettlementParameterRow } from '../settlement/parameters';
import type { FeeItemPlace } from './fee-items-address';

export const confirmations = ['EFFECTIVE_DELIVERY_FINALIZED', 'WAREHOUSE_WORK_OCCURRED'] as const;
export const attributions = ['SOURCE_OCCURRED', 'CHARGE_CONFIRMED'] as const;
export const endings = ['RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST', 'REGULATORY_DISPOSITION_EXECUTED'] as const;
export const splitForms = ['BY_WEIGHT', 'BY_PIECE', 'BY_REVENUE', 'NOT_APPLICABLE'] as const;
export type Confirmation = (typeof confirmations)[number];
export type Attribution = (typeof attributions)[number];
export type Ending = (typeof endings)[number];
export type SplitForm = (typeof splitForms)[number];

const words: Readonly<Record<string, string>> = {
  EFFECTIVE_DELIVERY_FINALIZED: '签收以后',
  WAREHOUSE_WORK_OCCURRED: '仓内作业做完以后',
  SOURCE_OCCURRED: '费用发生那天',
  CHARGE_CONFIRMED: '费用算数那天',
  RETURN_COMPLETED: '退回了',
  SERVICE_TERMINATED: '服务终止',
  PARCEL_LOST: '丢了',
  REGULATORY_DISPOSITION_EXECUTED: '被监管处置',
  BY_WEIGHT: '按计费重量',
  BY_PIECE: '按件数',
  BY_REVENUE: '按收入',
  NOT_APPLICABLE: '不分到各件',
  ACTUAL_FULFILLMENT: '运输实际走完',
  CUSTOMS_CLEARANCE: '海关全部放行',
  BOOKING: '订舱',
  CANCELLATION: '取消订舱',
  FAILED_ATTEMPT: '派送没成',
};
/** 认不得的码照原样露出来。 */
export const wordOf = (code: string): string => words[code] ?? code;

export interface FeeItemCode {
  code: string;
  /** 没读到的时候不知道。 */
  inUse?: boolean;
}
export interface RateVersion {
  revision: number;
  bps: number;
  basis: string;
  recordedAt: string;
}
export type Gap = 'confirmation' | 'attribution';
export interface FeeItem {
  feeItem: string;
  /** 缺席：迁移收进来、还没起名的编码。 */
  name?: string;
  registeredAt?: string;
  /** 名称最新是第几版：改名时一并报上去，别人在这以后又改过的不盖掉。 */
  revision: number;
  codes: FeeItemCode[];
  /** 此刻有在用的销售价卡或仓储计费方案会出它的客户费用；费用代码在用的情况没读到时不知道。 */
  sells?: boolean;
  /** 此刻有在用的采购价卡或成本事件会把成本记到它。 */
  buys?: boolean;
  /** 价格表不照它收了，先前算出来的客户费用还没进对账单。 */
  owed: boolean;
  confirmation?: string;
  attribution?: string;
  /** 各种没签收的结局收几成，新的一版在前。 */
  rates: Partial<Record<Ending, RateVersion[]>>;
  /** 几件货一起的金额照哪一版规则分；规则登了、还没写怎么分的没有 form。 */
  split?: { rule: string; form?: string };
  /** 哪些事发生时，供应商成本记到它。 */
  triggers: string[];
  gaps: Gap[];
}
export const nameOf = ({ feeItem, name }: Pick<FeeItem, 'feeItem' | 'name'>): string => name || feeItem;

/** 旧后台不分销售与采购，在用的价卡都当会收客户的钱：宁可多提醒一项。 */
const sold = (entry: ChargeCodeRecord) => (entry.sellPriceCardsInUse ?? entry.priceCardsInUse ?? 0) + (entry.warehousePlansInUse ?? 0) > 0;
const bought = (entry: ChargeCodeRecord) => (entry.priceCardsInUse ?? 0) > (entry.sellPriceCardsInUse ?? entry.priceCardsInUse ?? 0);

/** 缺东西的在前，其余按编码。费用代码在用的情况没读到就给 null；`owing` 是还有客户费用没进对账单的几项。 */
export function feeItemsOf(parameters: readonly SettlementParameterRow[], catalogue: readonly ChargeCodeRecord[] | null, owing: readonly string[] = []): FeeItem[] {
  const all = [...parameters];
  const rows = (register: string) => rowsOfRegister(all, register).map(({ fields }) => fields);
  const entries = new Map(catalogue?.map((entry) => [entry.chargeCode, entry]));
  const [mappings, conditions, days, rates, rules, forms, triggers] = ['fee-item-mapping', 'charge-confirmation-condition', 'charge-attribution', 'final-outcome-charge-rate', 'allocation-fee-item-rule', 'allocation-form', 'buy-evaluation-trigger'].map(rows);
  return rows('fee-item')
    .filter(({ fee_item }) => fee_item)
    .map((fields): FeeItem => {
      const feeItem = fields.fee_item;
      const mine = (each: Record<string, string>) => each.fee_item === feeItem;
      const codes = mappings.filter(mine).map((each) => each.pricing_charge_code ?? '').sort();
      const used = codes.flatMap((code) => entries.get(code) ?? []);
      const sells = catalogue ? used.some(sold) : undefined;
      const owed = sells === false && owing.includes(feeItem);
      const reasons = [...new Set(triggers.filter((each) => each.fee_item_ref === feeItem).map((each) => each.occurrence_reason ?? ''))];
      const confirmation = conditions.find(mine)?.required_basis_kind;
      const attribution = days.find(mine)?.form;
      const rule = rules.find(mine)?.rule_version;
      const versions = (ending: Ending) =>
        rates
          .filter((each) => mine(each) && each.outcome_kind === ending)
          .map((each): RateVersion => ({ revision: Number(each.revision), bps: Number(each.rate_bps), basis: each.basis ?? '', recordedAt: each.recorded_at ?? '' }))
          .sort((left, right) => right.revision - left.revision);
      return {
        feeItem,
        name: fields.name || undefined,
        registeredAt: fields.registered_at,
        revision: Number(fields.revision ?? 0),
        codes: codes.map((code) => (catalogue ? { code, inUse: used.some((entry) => entry.chargeCode === code && (sold(entry) || bought(entry))) } : { code })),
        sells,
        buys: catalogue || reasons.length ? used.some(bought) || reasons.length > 0 : undefined,
        owed,
        confirmation,
        attribution,
        rates: Object.fromEntries(endings.map((ending) => [ending, versions(ending)] as const).filter(([, each]) => each.length)),
        split: rule ? { rule, form: forms.find((each) => each.rule_version === rule)?.form } : undefined,
        triggers: reasons,
        gaps: sells || owed ? [...(confirmation ? [] : (['confirmation'] as const)), ...(attribution ? [] : (['attribution'] as const))] : [],
      };
    })
    .sort((left, right) => Number(right.gaps.length > 0) - Number(left.gaps.length > 0) || left.feeItem.localeCompare(right.feeItem));
}
/** 此刻没有价格表照它收钱、几时算数或归在哪天又没定的几项：先前算出来的费用还在不在等，要另问。 */
export const maybeOwing = (rows: readonly FeeItem[]): string[] => rows.filter(({ sells, confirmation, attribution }) => sells === false && (!confirmation || !attribution)).map(({ feeItem }) => feeItem);
/** 在用、还没归进哪一项的费用代码：它们的费用一算出来就停住。 */
export function unsortedCodes(parameters: readonly SettlementParameterRow[], catalogue: readonly ChargeCodeRecord[]): string[] {
  const mapped = new Set(rowsOfRegister([...parameters], 'fee-item-mapping').map(({ fields }) => fields.pricing_charge_code));
  return catalogue.filter((entry) => (sold(entry) || bought(entry)) && !mapped.has(entry.chargeCode)).map(({ chargeCode }) => chargeCode);
}

export const gapText = (gaps: readonly Gap[]): string => `没定${gaps.map((gap) => (gap === 'confirmation' ? '几时算数' : '归在哪天')).join('、')}`;
export const usedText = ({ sells, buys, owed }: Pick<FeeItem, 'sells' | 'buys' | 'owed'>): string => [sells ? '收客户的费用' : owed ? '先前收客户的费用' : '', buys ? '付供应商的成本' : ''].filter(Boolean).join('、');
export const rateText = (bps: number): string => (bps === 0 ? '不收' : bps === 10_000 ? '全收' : `${bps / 100}%`);
/** 定了的几种写在一行：「退回了 50%、丢了 不收」。 */
export const ratesText = ({ rates }: Pick<FeeItem, 'rates'>): string => endings.flatMap((ending) => (rates[ending]?.length ? [`${wordOf(ending)} ${rateText(rates[ending][0].bps)}`] : [])).join('、');
export const splitText = ({ split }: Pick<FeeItem, 'split'>): string => (split?.form ? wordOf(split.form) : '');

/** 名称、编码、归入的费用代码里有这几个字的。 */
export function shownItems(rows: readonly FeeItem[], { fix }: FeeItemPlace, search: string, codeName: (code: string) => string = (code) => code): FeeItem[] {
  const typed = search.trim().toLowerCase();
  return rows.filter((row) => (!fix || row.gaps.length > 0) && (!typed || [row.feeItem, row.name ?? '', ...row.codes.map(({ code }) => codeName(code))].some((each) => each.toLowerCase().includes(typed))));
}

// ── 登一项 ──

/** 输入时就规整成编码的写法：小写转大写，空格换成横线。 */
export const normalizeCode = (text: string): string => text.toUpperCase().replace(/\s+/g, '-');
/** 已有的编码开头都一样时，新的照着起头：`SYN-FEE-FREIGHT`、`SYN-FEE-CUSTOMS` 之后从 `SYN-FEE-` 往下写。 */
export function codeStart(rows: readonly Pick<FeeItem, 'feeItem'>[]): string {
  const [first = '', ...rest] = rows.map(({ feeItem }) => feeItem);
  if (!rest.length) return '';
  let same = first.length;
  for (const each of rest) while (!each.startsWith(first.slice(0, same))) same -= 1;
  return first.slice(0, Math.max(0, first.slice(0, same).search(/[-._][^-._]*$/) + 1));
}
type Known = readonly Pick<FeeItem, 'feeItem' | 'name'>[];
export function codeIssue(code: string, rows: Known): string | undefined {
  const same = rows.find(({ feeItem }) => feeItem === code);
  if (!code) return '写上编码';
  if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(code)) return '只用大写字母、数字、点、横线和下划线，以字母或数字开头，最多 64 位';
  // 预填的只是起头，光有起头登上去就改不回来了。
  if (/[-._]$/.test(code)) return `「${code}」后面还没写完，如 ${code}FREIGHT`;
  return same ? `${code} 已经登过了${same.name ? `，是「${same.name}」` : ''}` : undefined;
}
/** `mine` 是正在改名的那一项。 */
export function nameIssue(name: string, rows: Known, mine = ''): string | undefined {
  const typed = name.trim();
  if (!typed) return '写上名称';
  if ([...typed].length > 40) return '最多 40 个字';
  const same = rows.find((each) => each.name === typed && each.feeItem !== mine);
  return same ? `「${typed}」已经是 ${same.feeItem} 的名称了，换一个分得开的` : undefined;
}

// ── 没签收的收几成 ──

/** 照百分数写的换成万分比；写得不对的没有。 */
export function bpsOf(text: string): number | undefined {
  const typed = text.trim().replace(/[%％]$/, '').trim();
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(typed)) return undefined;
  const bps = Math.round(Number(typed) * 100);
  return bps <= 100_000 ? bps : undefined;
}
export const percentOf = (bps: number): string => String(bps / 100);

// ── 几件货一起的怎么分 ──

export interface SplitRule {
  rule: string;
  /** 缺席：有费用项目指着它，还没写怎么分。 */
  form?: string;
  /** 照着它的几项。 */
  items: string[];
}
export function splitRulesOf(parameters: readonly SettlementParameterRow[]): SplitRule[] {
  const all = [...parameters];
  const used = rowsOfRegister(all, 'allocation-fee-item-rule').map(({ fields }) => fields);
  const forms = new Map(rowsOfRegister(all, 'allocation-form').map(({ fields }) => [fields.rule_version, fields.form]));
  return [...new Set([...forms.keys(), ...used.map((each) => each.rule_version)])].map((rule) => ({ rule, form: forms.get(rule), items: used.filter((each) => each.rule_version === rule).map((each) => each.fee_item) }));
}
/** 新规则编什么号：照费用项目的编码改个字头，占用了就换下一版。 */
export function ruleStart(feeItem: string, taken: readonly string[]): string {
  const stem = /(^|[-._])FEE(?=[-._])/.test(feeItem) ? feeItem.replace(/(^|[-._])FEE(?=[-._])/, '$1ALLOC') : `ALLOC-${feeItem}`;
  let version = 1;
  while (taken.includes(`${stem}/v${version}`)) version += 1;
  return `${stem}/v${version}`;
}
