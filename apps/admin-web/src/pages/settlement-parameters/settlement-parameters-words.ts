// 结算参数页的模型与说法（纯逻辑，node:test 直接跑）：一家客户、一家供应商、全公司各要定哪几样，定了什么、还缺什么。
//
// 参数登在结算自己的册上，要不要定得看合同、结算政策与供应商协议：两边各读各的，哪一边没读到，靠它判的那几格就说不知道，不当成
// 没有，也不当成都定了。

import type { CustomerContractRecord, SettlementPolicyRecord, SupplierAgreementRecord } from '../party/api';
import { chargeReasonLabels, chargeReasons } from '../party/charge-conditions';
import { contractKeyOf, contractOfLabel } from '../party/settlement-cover';
import { versionInUse } from '../party/version-in-use';
import { rowsOfRegister, type SettlementParameterRow } from '../settlement/parameters';
import { isOperatorAuditor } from './auditors';
import { supplierRowKey } from './settlement-parameters-address';

const natural = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const distinct = (values: readonly (string | undefined)[]): string[] => [...new Set(values.filter((value): value is string => !!value))].sort(natural);
const fieldsOf = (rows: readonly SettlementParameterRow[], register: string) => rowsOfRegister(rows, register).map(({ fields }) => fields);
const oneOf = <T>(list: readonly T[], keyOf: (each: T) => string): ReadonlyMap<string, T> => new Map(list.map((each) => [keyOf(each), each]));

// ── 停着的计费 ──

/** 缺的那一样在哪里补。`here` 在本页，其余在别的页，`none` 补不了。 */
export type StallFix = 'account' | 'moment' | 'reweigh' | 'trigger' | 'codes' | 'card' | 'zones' | 'series' | 'record' | 'parcel' | 'charge' | 'none';
interface StallCause {
  short: string;
  /** 为什么停、补了以后会怎样。 */
  text: string;
  fix: StallFix;
  /** 补上以后系统自己接着算；不是的要回来点「续办」。 */
  auto: boolean;
}
const causes: Readonly<Record<string, StallCause>> = {
  SETTLEMENT_ACCOUNT_NOT_REGISTERED: { short: '这一户还没开结算账户', text: '费用要记到结算账户上。开了户，系统自己接着算。', fix: 'account', auto: true },
  SELL_BILLING_MOMENT_NOT_ADOPTED: { short: '没定几时计费', text: '定了几时计费，系统自己接着算。', fix: 'moment', auto: true },
  REWEIGH_ADJUSTMENT_NOT_ADOPTED: { short: '实测和申报不一样，没定调不调', text: '费用确认以后又按实测重算过，差额要不要补收、退还得先定。定了，系统自己接着算。', fix: 'reweigh', auto: true },
  OCCURRENCE_REASON_NOT_REGISTERED: { short: '这种情形没定成本记哪项费用', text: '供应商协议里这种情形要收费，成本记哪项费用还没定。定了，系统自己接着算。', fix: 'trigger', auto: true },
  FEE_ITEM_NOT_REGISTERED: { short: '这种情形没定成本记哪项费用', text: '这种情形定了要算成本，记哪项费用还空着。定了，系统自己接着算。', fix: 'trigger', auto: true },
  FEE_ITEM_MAPPING_INCOMPLETE: { short: '有费用代码没归类', text: '价格表上有费用代码还没归到费用项目，或者折扣单独归了一项。归好以后系统自己接着算。', fix: 'codes', auto: true },
  PRICE_CARD_NOT_CONFIGURED: { short: '没有可用的价格表', text: '这一天没有一张在用的价格表管得到它。新价格表发布以后，系统自己再算一次。', fix: 'card', auto: true },
  PRICE_CARD_APPLICABILITY_CONFLICT: { short: '同时有两张价格表适用', text: '两张价格表都管得到它，系统不挑。把用错的那张收尾，系统自己再算一次。', fix: 'card', auto: true },
  EVALUATION_UNRATABLE: { short: '价格表算不出这一件', text: '价格表上没有能用在它身上的算法。新版发布以后，系统自己再算一次。', fix: 'card', auto: true },
  EVALUATION_CONFLICT: { short: '价格表自己对不上', text: '价格表上同一项有两种说法。改好的新版发布以后，系统自己再算一次。', fix: 'card', auto: true },
  EVALUATION_FAILED: { short: '计价没算成', text: '价格表算到一半出了错。改好的新版发布以后，系统自己再算一次。', fix: 'card', auto: true },
  AMOUNT_ROUNDING_UNDECLARED: { short: '价格表没写金额怎么取整', text: '算出来的金额进不了账。出一版写明取整的价格表，把原来那版收尾，系统自己再算一次。', fix: 'card', auto: true },
  EVALUATION_RATE_NOT_FOUND: { short: '价格表上没有这一段', text: '这个重量或分区在价格表上查不到价，也可能是邮编划错了分区。补好以后，系统自己再算一次。', fix: 'card', auto: true },
  EVALUATION_CATALOGUE_UNRESOLVED: { short: '分区或偏远目录里查不到', text: '收件邮编在分区或偏远目录里查不到，也可能价格表没指明用哪份目录。补好以后，系统自己再算一次。', fix: 'zones', auto: true },
  EVALUATION_SERIES_UNRESOLVED: { short: '汇率或燃油费率缺这一期', text: '计价那一天没有在用的汇率或燃油费率，也可能价格表没指明用哪一条。补好以后，系统自己再算一次。', fix: 'series', auto: true },
  CONVERSION_STEP_MISSING: { short: '缺外币汇率', text: '供应商价格的币种和应付账户的不同，那一天没有在用的汇率，也可能价格表没指明用哪一条。补好以后，系统自己再算一次。', fix: 'series', auto: true },
  EVALUATION_PENDING_JUDGMENT: { short: '计价缺资料', text: '价格表、分区目录、汇率这几样里缺了不止一样，或分不清缺哪一样。到计费记录看这一件卡在哪，补好以后系统自己再算一次。', fix: 'record', auto: true },
  PENDING_JUDGMENT_CAUSE_UNRECORDED: { short: '早先停的，没记缺什么', text: '当时没记下缺哪一样。价格表、分区目录、汇率、费用代码归类看一遍，都齐了再续办。', fix: 'record', auto: false },
  PRICING_INPUT_UNAVAILABLE: { short: '计价要用的重量或地址还没有', text: '货的重量、尺寸或收件地址还没到。那边补上以后，回来续办。', fix: 'parcel', auto: false },
  EVALUATION_INPUT_INCOMPLETE: { short: '货的资料不全', text: '算价要用的重量、尺寸或邮编缺了一样。那边补上以后，回来续办。', fix: 'parcel', auto: false },
  PARCEL_HAS_NO_COMMERCIAL_RESOLUTION: { short: '没认出照哪份合同', text: '运单没有对上客户合同。那边对上以后，回来续办。', fix: 'parcel', auto: false },
  REWEIGH_ADJUSTMENT_EXCEEDS_CHARGE: { short: '要退的比收的还多', text: '按实测重算要退的钱超过了原来那笔费用，系统不往下记。到客户费用里看这一笔，要退多少由人登调整。', fix: 'charge', auto: false },
  SETTLEMENT_POLICY_NOT_ADOPTED: { short: '接单时合同没定怎么结', text: '照接单那一刻的合同算，那时还没有结算政策；现在补上只管以后的货，这一件续办也还是停。', fix: 'none', auto: false },
  SELL_BILLING_MOMENT_SCOPE_ABSENT: { short: '计费时点没写价格范围', text: '这份合同没写销售价格从哪来，要照计费时点上登的价格范围找，当时没填，登了又不能改。以后的货换一版写明价格来源的合同，这一件续办也还是停。', fix: 'none', auto: false },
};
const unknownCause = (cause: string): StallCause => ({ short: cause || '没记停因', text: '系统记的停因这里认不出。', fix: 'none', auto: false });
export const stallCause = (cause: string | undefined): StallCause => causes[cause ?? ''] ?? unknownCause(cause ?? '');

export interface Stall {
  key: string;
  /** 供应商成本；不是就是客户费用。 */
  buy: boolean;
  /** 客户费用是包裹编号，供应商成本是那一次收费的编号。 */
  subject: string;
  version: string;
  cause: string;
  stoppedAt: string;
  /** 客户费用的计费时点，供应商成本是哪种情形。 */
  moment: string;
  account: string;
  supplier: string;
  /** 哪一段运输，或哪个报关批次。 */
  scope: string;
  agreement: string;
  /** 头一件货；供应商成本没认出是哪几件时是空的。 */
  parcel: string;
  parcels: number;
}
export function stallsOf(rows: readonly SettlementParameterRow[]): Stall[] {
  return fieldsOf(rows, 'billing-stall')
    .map((f): Stall => {
      const buy = !(f.source ?? '').startsWith('SELL_');
      const subject = f.subject ?? '';
      return {
        key: [f.source, subject, f.occurrenceVersion, f.moment].map((part) => part ?? '').join('|'),
        buy,
        subject,
        version: f.occurrenceVersion ?? '',
        cause: f.cause ?? '',
        stoppedAt: f.stoppedAt ?? '',
        moment: f.moment ?? '',
        account: f.account ?? '',
        supplier: f.supplier ?? '',
        scope: f.scope ?? '',
        agreement: f.agreement ?? '',
        parcel: buy ? (f.parcel ?? '') : subject,
        parcels: buy ? Number(f.parcels ?? 0) : 1,
      };
    })
    .sort((a, b) => natural(a.stoppedAt, b.stoppedAt) || natural(a.key, b.key));
}
export const customsStall = ({ buy, moment }: Stall): boolean => buy && moment === 'CUSTOMS_CLEARANCE';
/** 停着的各种停因与各有几笔，多的在前。同一句话的两种停因合成一项，值取头一种。 */
export function causeChoices(stalls: readonly Stall[]): { value: string; label: string }[] {
  const counts = new Map<string, { value: string; count: number }>();
  for (const { cause } of stalls) {
    const { short } = stallCause(cause);
    const at = counts.get(short) ?? { value: cause, count: 0 };
    counts.set(short, { ...at, count: at.count + 1 });
  }
  return [...counts].sort((a, b) => b[1].count - a[1].count || natural(a[0], b[0])).map(([short, { value, count }]) => ({ value, label: `${short}（${count}）` }));
}
export const sameCause = (a: string, b: string): boolean => stallCause(a).short === stallCause(b).short;

/** 「有 N 笔客户费用停着没算出来：…」，客户费用页上那一句；没有停着的是 undefined。 */
export function customerStallNote(stalls: readonly Stall[]): string | undefined {
  if (!stalls.length) return undefined;
  const auto = stalls.every(({ cause }) => stallCause(cause).auto);
  return `有 ${stalls.length} 笔客户费用停着没算出来：${causeChoices(stalls).map(({ label }) => label.replace('）', ' 笔）')).join('、')}。${auto ? '缺的补上以后系统自己接着算。' : ''}`;
}

// ── 客户 ──

export const billingMoments = [
  { value: 'NETWORK_INTAKE_ADOPTED', short: '收寄时', label: '每件收寄时', note: '网点收进来、量过重量，这一件的费用就算出来', shipment: false },
  { value: 'EFFECTIVE_DELIVERY_FINALIZED', short: '妥投时', label: '每件妥投时', note: '签收定了案才算', shipment: false },
  { value: 'SHIPMENT_MEMBERS_INTAKE_ADOPTED', short: '整票收齐时', label: '整票各件都收齐时', note: '价格表按整票算的客户才选，一票算一笔；逐件算的选了它，费用照样不出', shipment: true },
] as const;
export const billingMomentOf = (value: string | undefined) => billingMoments.find((each) => each.value === value);

export type CustomerGap = 'account' | 'moment' | 'estimate' | 'cutoff' | 'cycle' | 'reweigh';
export const customerGapWords: Readonly<Record<CustomerGap, { short: string; why: string }>> = {
  account: { short: '没开户', why: '合同定好了怎么结，还没开结算账户，费用没处记' },
  moment: { short: '没定几时计费', why: '运单走完了也不出费用' },
  estimate: { short: '没定下单前估价', why: '合同要先冻结或占用额度，估不出占多少，单子接不下来' },
  cutoff: { short: '没定几点截单', why: '费用算到哪一天定不下来，出不了对账单' },
  cycle: { short: '没定多久出一张账单', why: '到期不会自己出对账单，只能人工出' },
  reweigh: { short: '没定实测差异调不调', why: '有费用按实测重算过，差额停着没处理' },
};
export interface CustomerRow {
  key: string;
  /** 缺席：结算政策在用、还没开户。 */
  account?: string;
  entity: string;
  customer: string;
  currency: string;
  policy: string;
  payer?: string;
  basis?: string;
  /** 在用合同里照这份结算政策结的几份。 */
  contracts: readonly CustomerContractRecord[];
  /** 不论此刻在不在用，照它结过的几份：早先接的货照接单那时的合同算。 */
  ever: readonly CustomerContractRecord[];
  /** 逐件算的几时计费。走逐件还是整票看价格表，两种都用的客户两样都要定。 */
  moment?: { value: string; scope?: string };
  /** 按整票算的几时计费。 */
  whole?: { value: string; scope?: string };
  estimate?: { scope?: string };
  cutoff?: { minute: number; zone: string; revision: number };
  cycle?: Cycle;
  reweigh?: string;
  /** 合同都写明不计销售价：不用定几时计费。 */
  free: boolean;
  /** 有一份合同（早先的也算）没写销售价格从哪来，照登记的价格范围找。没带范围登了就再也补不上。 */
  asksScope: boolean;
  /** 没写价格来源的那几份合同各在哪个价格范围。 */
  scopes: readonly string[];
  /** 合同或结算政策没读到：要不要定几时计费、问不问价格范围说不准。 */
  unsure: boolean;
  /** 合同要做接单前的财务控制。 */
  controlled: boolean;
  /** 没有一份在用的合同照它结。 */
  idle: boolean;
  gaps: CustomerGap[];
  /** 停在这个账户上的客户费用。 */
  stalled: number;
  /** 有逐件算的停在「没定几时计费」：定整票的解不开它。 */
  waitsMoment: boolean;
}
export interface Cycle {
  kind: string;
  weekday?: number;
  monthDay?: number;
  since: string;
}
const cellOf = (entity: string, customer: string, currency: string, policy: string) => [entity, customer, currency, policy].join('|');
/** 合同按这份结算政策结时，要不要定几时计费：显式不计销售价的不用。 */
const pricesSell = (contract: CustomerContractRecord) => !contract.sellPriceArrangement?.noSellPriceBasis;

const policyInUse = (policy: SettlementPolicyRecord, now: Date): boolean => (policy.status === undefined ? policy.effectiveEndsAt === undefined || Date.parse(policy.effectiveEndsAt) > now.getTime() : versionInUse({ ...policy, status: policy.status }, now));
/** 在用的合同里要收销售价、却没有一份在用的结算政策管着的：开不了户，费用没处记。哪一本没读到都说不出来。 */
export function unsettledContracts(policies: readonly SettlementPolicyRecord[] | null, contracts: readonly CustomerContractRecord[] | null, now: Date): CustomerContractRecord[] {
  if (!policies || !contracts) return [];
  const live = oneOf(contracts.filter((each) => versionInUse(each, now)), contractKeyOf);
  const settled = new Set(policies.filter((policy) => policyInUse(policy, now)).flatMap(({ contractLabel }) => contractOfLabel(live, contractLabel) ?? []));
  return [...live.values()].filter((contract) => pricesSell(contract) && !settled.has(contract));
}

/**
 * 应收结算账户，加上在用合同的结算政策里还没开户的。`policies`、`contracts` 没读到的给 null：还没开户的看不出来，已开户的也说不准
 * 要不要估价。`waiting` 是有货停着等开户的客户账户：他们早先的合同、结算政策已经到期的，也列出来开；认不出是谁的那一笔给空串，
 * 到期的都列。
 */
export function customerRowsOf(parameters: readonly SettlementParameterRow[], policies: readonly SettlementPolicyRecord[] | null, contracts: readonly CustomerContractRecord[] | null, now: Date, waiting: readonly string[] = []): CustomerRow[] {
  const blind = !policies || !contracts;
  const every = oneOf(contracts ?? [], contractKeyOf);
  const settling = new Map<string, { policy: SettlementPolicyRecord; live: Map<string, CustomerContractRecord>; ever: Map<string, CustomerContractRecord> }>();
  for (const policy of policies ?? []) {
    const contract = contractOfLabel(every, policy.contractLabel);
    if (!contract) continue;
    const cell = cellOf(policy.legalEntity, policy.counterparty, policy.currency, policy.objectId);
    const at = settling.get(cell) ?? { policy, live: new Map(), ever: new Map() };
    at.ever.set(contractKeyOf(contract), contract);
    if (policyInUse(policy, now) && versionInUse(contract, now)) at.live.set(contractKeyOf(contract), contract);
    settling.set(cell, at);
  }
  const byAccount = (register: string) => oneOf(fieldsOf(parameters, register), (f) => f.account_id ?? '');
  const [parcelMoments, shipmentMoments, estimates, cutoffs, cycles, reweighs] = ['sell-billing-moment-adoption', 'shipment-billing-moment-adoption', 'pre-acceptance-estimate-adoption', 'statement-arrangement', 'statement-cycle', 'reweigh-adjustment-adoption'].map(byAccount);
  const stalls = stallsOf(parameters).filter(({ buy }) => !buy);

  const rowOf = (at: Pick<CustomerRow, 'account' | 'entity' | 'customer' | 'currency' | 'policy' | 'payer' | 'basis'>, own: readonly CustomerContractRecord[], ever: readonly CustomerContractRecord[]): CustomerRow => {
    const account = at.account ?? '';
    const adoptedIn = (register: ReadonlyMap<string, Record<string, string>>) => {
      const f = register.get(account);
      return f && { value: f.billing_moment ?? '', scope: f.pricing_scope_id || undefined };
    };
    const estimate = estimates.get(account);
    const cutoff = cutoffs.get(account);
    const cycle = cycles.get(account);
    const stopped = stalls.filter((stall) => account && stall.account === account);
    const idle = !blind && !own.length;
    const waits = (cause: string) => stopped.some((stall) => stall.cause === cause);
    const waitsMoment = waits('SELL_BILLING_MOMENT_NOT_ADOPTED');
    const unpriced = ever.filter((contract) => pricesSell(contract) && !contract.sellPriceArrangement);
    const terms = own.length ? own : ever;
    const row: Omit<CustomerRow, 'gaps'> = {
      ...at,
      key: at.account ?? cellOf(at.entity, at.customer, at.currency, at.policy),
      contracts: own,
      ever,
      moment: adoptedIn(parcelMoments),
      whole: adoptedIn(shipmentMoments),
      estimate: estimate && { scope: estimate.pricing_scope_id || undefined },
      cutoff: cutoff && { minute: Number(cutoff.cutoff_minute), zone: cutoff.timezone_name ?? '', revision: Number(cutoff.revision) },
      cycle: cycle && { kind: cycle.cycle_kind ?? '', weekday: numberOf(cycle.closing_weekday), monthDay: numberOf(cycle.closing_month_day), since: cycle.since_date ?? '' },
      reweigh: reweighs.get(account)?.basis,
      free: !waitsMoment && terms.length > 0 && !terms.some(pricesSell),
      asksScope: unpriced.length > 0 || (!blind && !ever.length),
      scopes: distinct(unpriced.map(({ scope }) => scope)),
      unsure: blind,
      controlled: own.some(({ bindings }) => bindings.some(({ policyId }) => policyId)),
      idle,
      stalled: stopped.length,
      waitsMoment,
    };
    const gaps: CustomerGap[] = [];
    // 合同到期了还没开户的，是等着给停着的货开：开了就要一路定到出得了账。
    const due = !idle || !at.account;
    if (!at.account) gaps.push('account');
    if (!row.moment && (row.waitsMoment || (!row.whole && !row.free && due))) gaps.push('moment');
    if (!row.estimate && row.controlled) gaps.push('estimate');
    if (!row.cutoff && due) gaps.push('cutoff');
    if (!row.cycle && due) gaps.push('cycle');
    if (row.reweigh === undefined && waits('REWEIGH_ADJUSTMENT_NOT_ADOPTED')) gaps.push('reweigh');
    return { ...row, gaps };
  };
  const opened = fieldsOf(parameters, 'settlement-account').filter(({ direction }) => direction === 'RECEIVABLE');
  const cells = new Set<string>();
  const rows = opened.map((f) => {
    const [entity = '', customer = '', currency = '', policy = ''] = [f.legal_entity_id, f.counterparty_id, f.currency, f.settlement_policy_id];
    const cell = cellOf(entity, customer, currency, policy);
    cells.add(cell);
    return rowOf({ account: f.account_id, entity, customer, currency, policy, payer: f.payer_id && f.payer_id !== customer ? f.payer_id : undefined, basis: f.responsibility_basis }, [...(settling.get(cell)?.live.values() ?? [])], [...(settling.get(cell)?.ever.values() ?? [])]);
  });
  const stuck = (contract: CustomerContractRecord) => waiting.includes('') || (waiting.length > 0 && !contract.customerAccountId) || waiting.includes(contract.customerAccountId ?? '');
  for (const [cell, { policy, live, ever }] of settling)
    if (!cells.has(cell) && (live.size || [...ever.values()].some(stuck))) rows.push(rowOf({ entity: policy.legalEntity, customer: policy.counterparty, currency: policy.currency, policy: policy.objectId }, [...live.values()], [...ever.values()]));
  return rows;
}
/** 停在「还没开结算账户」的一笔该开哪几户。`customer` 是这件货的客户账户，认不出来的给空串，还没开户的都算。 */
export const openingFor = (rows: readonly CustomerRow[], customer: string): CustomerRow[] => rows.filter(({ account, ever }) => !account && (!customer || ever.some(({ customerAccountId }) => !customerAccountId || customerAccountId === customer)));
/** 几时计费一共定了哪几样。 */
export const momentsText = ({ moment, whole }: Pick<CustomerRow, 'moment' | 'whole'>, as: 'short' | 'label'): string => [moment, whole].flatMap((each) => (each ? [billingMomentOf(each.value)?.[as] ?? each.value] : [])).join('、');
const numberOf = (value: string | undefined): number | undefined => (value === undefined || value === '' ? undefined : Number(value));

const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
export const weekdayChoices = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ value: String(day), label: `星期${weekdays[day]}` }));
export const monthDayChoices = [{ value: '0', label: '月末' }, ...Array.from({ length: 28 }, (_, at) => ({ value: String(at + 1), label: `${at + 1} 号` }))];
export function cycleText({ kind, weekday, monthDay }: Pick<Cycle, 'kind' | 'weekday' | 'monthDay'>): string {
  if (kind === 'DAILY') return '每天一张';
  if (kind === 'WEEKLY') return `每周一张，截到星期${weekdays[weekday ?? 0]}`;
  if (kind === 'MONTHLY') return `每月一张，截到${monthDay ? ` ${monthDay} 号` : '月末'}`;
  return kind;
}

/** 编号里认得出是谁的那一截：去掉和别的编号相同的开头。 */
function tailOf(id: string, others: readonly string[]): string {
  const parts = id.split('-');
  const shared = (at: number) => others.length > 1 && others.every((other) => other.split('-').slice(0, at).join('-') === parts.slice(0, at).join('-'));
  let at = 0;
  while (at < parts.length - 1 && shared(at + 1)) at++;
  return parts.slice(at).join('-') || id;
}
/** 已有编号共同的开头，断在横线上；不足两个或没有共同的，用 `SA-`。 */
function prefixOf(accounts: readonly string[]): string {
  if (accounts.length < 2) return 'SA-';
  let prefix = accounts[0];
  for (const each of accounts) while (!each.startsWith(prefix)) prefix = prefix.slice(0, -1);
  const cut = prefix.lastIndexOf('-');
  return cut > 0 ? prefix.slice(0, cut + 1) : 'SA-';
}
/** 新账户的编号给一个照着现有写法的：这一家有别的币种的账户，就在它后面接上币种；没有的，开头照旧，后面是对方、主体、币种。撞了号加后缀。 */
export function suggestAccount(accounts: readonly string[], { party, entity, currency, sibling }: { party: string; entity: string; currency: string; sibling?: { account: string; currency: string } }, known: { parties: readonly string[]; entities: readonly string[] }): string {
  const base = sibling ? `${sibling.account.endsWith(`-${sibling.currency}`) ? sibling.account.slice(0, -sibling.currency.length - 1) : sibling.account}-${currency}` : prefixOf(accounts) + [tailOf(party, known.parties), tailOf(entity, known.entities), currency].filter(Boolean).join('-');
  const taken = new Set(accounts);
  if (!taken.has(base)) return base;
  let at = 2;
  while (taken.has(`${base}-${at}`)) at++;
  return `${base}-${at}`;
}
export const accountIds = (parameters: readonly SettlementParameterRow[]): string[] => fieldsOf(parameters, 'settlement-account').flatMap(({ account_id }) => (account_id ? [account_id] : []));

// ── 供应商 ──

export type SupplierGap = 'payable' | 'auditor' | 'ceiling';
export const supplierGapWords: Readonly<Record<SupplierGap, { short: string; why: string }>> = {
  payable: { short: '没开应付账户', why: '账单审过了，应付没处记' },
  auditor: { short: '没定谁审账单', why: '这家的账单审不了' },
  ceiling: { short: '没定多少钱以上要升级', why: '账单每一行都判不出审核人能不能自己放行' },
};
export interface SupplierRow {
  key: string;
  supplier: string;
  entity: string;
  agreements: readonly SupplierAgreementRecord[];
  /** 登成这家应付账户的。 */
  payables: { currency: string; account: string }[];
  /** 册上有这家的应付结算账户，还没登成这家的应付账户：同币种开户时直接用它。 */
  spare: { currency: string; account: string }[];
  auditor?: string;
  /** 登的不是一位操作者：谁都点不了审核。 */
  auditorVoid: boolean;
  /** 超过升级金额的行由谁再批。 */
  approver?: string;
  /** 谁来审登到第几版，没登是 0；各币种的升级金额也各有各的版次。改的时候照着它来，别人先改过就不收。 */
  auditorRevision: number;
  ceilings: ReadonlyMap<string, string>;
  ceilingRevisions: ReadonlyMap<string, number>;
  /** 没有在用的协议。协议没读到时说不准，是 false。 */
  idle: boolean;
  gaps: SupplierGap[];
  /** 开了应付账户、还没定上限的币种。 */
  open: string[];
}
/** 每家供应商在每家公司主体上一行。`agreements` 没读到的给 null：只列得出登过参数的。`named` 是从账单点名过来的那一行，协议不在用、什么都没登过也列：账单还等着审。 */
export function supplierRowsOf(parameters: readonly SettlementParameterRow[], agreements: readonly SupplierAgreementRecord[] | null, now: Date, named = ''): SupplierRow[] {
  const live = (agreements ?? []).filter((each) => each.supplier && each.legalEntity && versionInUse(each, now));
  const accounts = fieldsOf(parameters, 'settlement-account').filter(({ direction }) => direction === 'PAYABLE');
  const links = fieldsOf(parameters, 'supplier-payable-account');
  const auditors = fieldsOf(parameters, 'supplier-audit-authority');
  const limits = fieldsOf(parameters, 'audit-escalation-ceiling');
  const keyOf = (f: Record<string, string>) => supplierRowKey(f.supplier_id ?? '', f.legal_entity_id ?? '');
  const keys = distinct([...live.map((each) => supplierRowKey(each.supplier!, each.legalEntity!)), ...[...links, ...auditors, ...limits].map(keyOf), named]);
  return keys.map((key): SupplierRow => {
    const [supplier, entity] = key.split('|');
    const own = live.filter((each) => supplierRowKey(each.supplier!, each.legalEntity!) === key);
    const payables = links.filter((f) => keyOf(f) === key).map((f) => ({ currency: f.currency ?? '', account: f.account_id ?? '' })).sort((a, b) => natural(a.currency, b.currency));
    const spare = accounts
      .filter((f) => f.counterparty_id === supplier && f.legal_entity_id === entity && !payables.some(({ currency }) => currency === f.currency))
      .map((f) => ({ currency: f.currency ?? '', account: f.account_id ?? '' }));
    const authority = auditors.find((f) => keyOf(f) === key);
    const auditor = authority?.auditor_id;
    const limited = limits.filter((f) => keyOf(f) === key);
    const ceilings = new Map(limited.map((f) => [f.currency ?? '', f.ceiling_minor ?? '']));
    const ceilingRevisions = new Map(limited.map((f) => [f.currency ?? '', Number(f.revision ?? 0)]));
    const idle = agreements !== null && !own.length;
    const open = payables.map(({ currency }) => currency).filter((currency) => !ceilings.has(currency));
    const auditorVoid = auditor !== undefined && !isOperatorAuditor(auditor);
    const gaps: SupplierGap[] = idle ? [] : [...(payables.length ? [] : (['payable'] as const)), ...(auditor === undefined || auditorVoid ? (['auditor'] as const) : []), ...(open.length || (!payables.length && !ceilings.size) ? (['ceiling'] as const) : [])];
    return { key, supplier, entity, agreements: own, payables, spare, auditor, auditorVoid, approver: authority?.escalation_approver_id || undefined, auditorRevision: Number(authority?.revision ?? 0), ceilings, ceilingRevisions, idle, gaps, open };
  });
}

// ── 全公司 ──

export type CompanyKind = 'confirm' | 'cut' | 'trigger' | 'basis' | 'conversion';
export interface CompanyRow {
  key: string;
  kind: CompanyKind;
  /** 要定的是什么。 */
  title: string;
  /** 管什么、没定会怎样。 */
  why: string;
  state: 'set' | 'missing' | 'spare' | 'unknown';
  /** 触发那几行是哪种情形。 */
  reason?: string;
  feeItem?: string;
  /** 用在哪几家的协议上。 */
  suppliers: string[];
  registeredAt?: string;
}
export interface Conversions {
  reporting?: string;
  /** 外币 → 汇率。 */
  series: ReadonlyMap<string, string>;
  /** 结算账户上用着、还没定汇率的外币；本位币还没定时是用着的各种币。 */
  missing: string[];
  used: string[];
}
export function conversionsOf(parameters: readonly SettlementParameterRow[]): Conversions {
  const rows = fieldsOf(parameters, 'operating-conversion');
  const reporting = rows[0]?.reporting_currency;
  const used = distinct(fieldsOf(parameters, 'settlement-account').map(({ currency }) => currency));
  const series = new Map(rows.map((f) => [f.from_currency ?? '', f.series_id ?? '']));
  return { reporting, series, used, missing: used.length > 1 ? used.filter((currency) => currency !== reporting && !series.has(currency)) : used.filter((currency) => reporting !== undefined && currency !== reporting && !series.has(currency)) };
}
export interface Bases {
  estimated: boolean;
  confirmed: boolean;
}
export function basesOf(parameters: readonly SettlementParameterRow[]): Bases | undefined {
  const [f] = fieldsOf(parameters, 'operating-basis-adoption');
  return f && { estimated: f.adopt_estimated === 'true', confirmed: f.adopt_confirmed === 'true' };
}
export const basesText = ({ estimated, confirmed }: Bases): string => (estimated && confirmed ? '预估和已确认各算一份' : estimated ? '只按预估算' : confirmed ? '只按已确认的算' : '都不算');

const triggerKey = (reason: string) => `trigger:${reason}`;
/** 全公司定一次的几样。`agreements` 没读到的给 null：说不准哪几种情形用得到。 */
export function companyRowsOf(parameters: readonly SettlementParameterRow[], agreements: readonly SupplierAgreementRecord[] | null, now: Date): CompanyRow[] {
  const moments = oneOf(fieldsOf(parameters, 'settlement-moment'), (f) => f.moment ?? '');
  const live = (agreements ?? []).filter((each) => versionInUse(each, now));
  // 册上各版都列，新的在后；早先那一版可能空着费用项目。
  const triggers = oneOf(fieldsOf(parameters, 'buy-evaluation-trigger'), (f) => f.occurrence_reason ?? '');
  const waiting = new Set(stallsOf(parameters).flatMap(({ buy, cause, moment }) => (buy && stallCause(cause).fix === 'trigger' ? [moment] : [])));
  const admitted = (key: 'confirm' | 'cut', moment: string, title: string, why: string): CompanyRow => ({ key, kind: key, title, why, state: moments.has(moment) ? 'set' : 'missing', suppliers: [], registeredAt: moments.get(moment)?.registered_at });
  const bases = basesOf(parameters);
  const { reporting, used, missing } = conversionsOf(parameters);
  return [
    admitted('confirm', 'CONFIRM', '确认客户费用', '放行以后，等到该等的事，费用自己确认；没放行，人去点也确认不了'),
    admitted('cut', 'CUT_OFF', '到期截单出账', '放行以后，各客户到了截单的日子自己出对账单；没放行，到期也不出'),
    ...chargeReasons.map((reason): CompanyRow => {
      const suppliers = distinct(live.filter(({ chargeConditions }) => chargeConditions?.some((each) => each.reason === reason && each.charged)).map(({ supplier }) => supplier));
      const own = triggers.get(reason);
      const wanted = suppliers.length > 0 || waiting.has(reason);
      return {
        key: triggerKey(reason),
        kind: 'trigger',
        title: `${chargeReasonLabels[reason]}的成本记哪项费用`,
        why: '供应商协议里写了这种情形要收费的，发生时照协议估一笔成本；没定，成本停着不出',
        state: own?.fee_item_ref ? 'set' : wanted ? 'missing' : agreements ? 'spare' : 'unknown',
        reason,
        feeItem: own?.fee_item_ref || undefined,
        suppliers,
        registeredAt: own?.registered_at,
      };
    }),
    { key: 'basis', kind: 'basis', title: '毛利按什么算', why: '按预估的费用和成本算、按已确认的算，还是各算一份；没定，经营核算不出数', state: bases ? 'set' : 'missing', suppliers: [] },
    { key: 'conversion', kind: 'conversion', title: '外币折本位币用哪条汇率', why: '一件货收的和付的币种不同，折成一种币才算得出毛利', state: missing.length ? 'missing' : reporting ? 'set' : used.length > 1 ? 'missing' : 'spare', suppliers: [] },
  ];
}
export const seriesText = ({ reporting, series, missing }: Conversions): string =>
  reporting ? `都折成 ${reporting}${series.size ? `：${[...series.keys()].join('、')} 定了` : ''}${missing.length ? `，${missing.join('、')} 没定` : ''}` : '';

// ── 登记以后系统怎么答 ──

const resumeResults: Readonly<Record<string, string>> = {
  RESUMED: '已经重新去算',
  STILL_STALLED: '又停下了',
  ALREADY_RESUMED: '早先已经续办过',
  NOT_WAITING: '已经不在等了',
  CLOSED: '不用计费，已经了结',
  NOT_ACCEPTED: '记下的资料这次没通过，要找系统管理员',
  UNDECIDED: '系统这会儿答不上来，没有动它',
};
export interface ResumeNote {
  text: string;
  /** 还停着：原来那一样没补上，或又缺了别的。 */
  stuck: boolean;
}
/** 一件续办的结果。一件货可能有几笔在等，逐笔说。 */
export function resumeNote({ outcome, items }: { outcome: string; items: readonly { result: string; stillStalledOn?: string }[] }): ResumeNote {
  if (outcome === 'OPERATOR_RESUME_NOT_ACCEPTED') return { text: '系统没认出要续办的是哪一件', stuck: true };
  if (!items.length) return { text: '已经不停着了', stuck: false };
  const says = items.map(({ result, stillStalledOn }) => (resumeResults[result] ?? result) + (stillStalledOn ? `：${stallCause(stillStalledOn).short}` : ''));
  return { text: [...new Set(says)].join('；'), stuck: items.some(({ result }) => ['STILL_STALLED', 'NOT_ACCEPTED', 'UNDECIDED'].includes(result)) };
}
