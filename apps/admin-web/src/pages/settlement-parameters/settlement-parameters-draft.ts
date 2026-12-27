// 结算参数页各张表单的草稿：能定哪几样、照现有的先填什么、哪里没填对、登上去的是什么（纯逻辑，node:test 直接跑）。

import { majorOfMinor, minorOfMajor } from '../settlement/money';
import { billingMomentOf, billingMoments, type Bases, type CustomerRow, type SupplierRow } from './settlement-parameters-words';

// ── 客户账户 ──

export const customerParts = ['moment', 'estimate', 'cutoff', 'cycle', 'reweigh'] as const;
export type CustomerPart = (typeof customerParts)[number];
export interface CustomerDraft {
  /** 新开的账户编号、付款方、依据；早开了的不用。 */
  account: string;
  payer: string;
  basis: string;
  on: Readonly<Record<CustomerPart, boolean>>;
  moment: string;
  scope: string;
  clock: string;
  zone: string;
  kind: string;
  weekday: string;
  monthDay: string;
  since: string;
  reweighBasis: string;
}

/** 这一样还没定、又定得了。合同没读到时不给定几时计费与估价：该带的价格范围没带，登了就补不上。 */
const lacks: Readonly<Record<CustomerPart, (row: CustomerRow) => boolean>> = {
  moment: ({ moment, whole, free, unsure }) => !unsure && !free && (!moment || !whole),
  estimate: ({ estimate, unsure }) => !unsure && !estimate,
  cutoff: ({ cutoff }) => !cutoff,
  cycle: ({ cycle }) => !cycle,
  reweigh: ({ reweigh }) => reweigh === undefined,
};
/** 合同没写销售价格从哪来的，价格范围一户一个，不能几户一起定。 */
const alone = (part: CustomerPart, row: CustomerRow): boolean => (part === 'moment' || part === 'estimate') && row.asksScope;
/** 这一样会登到哪几户上。几户一起定的只补缺着的，用不到的不顺手登上。 */
export const rowsFor = (part: CustomerPart, rows: readonly CustomerRow[]): CustomerRow[] => rows.filter((row) => lacks[part](row) && (rows.length === 1 || (row.gaps.includes(part) && !alone(part, row))));
export const keptAlone = (rows: readonly CustomerRow[]): CustomerRow[] => (rows.length === 1 ? [] : rows.filter((row) => (['moment', 'estimate'] as const).some((part) => lacks[part](row) && row.gaps.includes(part) && alone(part, row))));
/** 几时计费还选得了哪几种：定过逐件的只剩整票的，反过来也是；有逐件的停着，先给逐件的。 */
export const momentChoices = (rows: readonly CustomerRow[]) => billingMoments.filter(({ shipment }) => rowsFor('moment', rows).every(({ moment, whole, waitsMoment }) => (shipment ? !whole && (!waitsMoment || !!moment) : !moment)));

/** 几户的取值都一样才当成习惯，照着先填。 */
function common<T>(values: readonly T[]): T | undefined {
  const [head] = values;
  return head !== undefined && values.every((value) => JSON.stringify(value) === JSON.stringify(head)) ? head : undefined;
}
const defined = <T>(value: T | undefined): value is T => value !== undefined;
export interface Habits {
  moment?: string;
  cutoff?: { minute: number; zone: string };
  cycle?: { kind: string; weekday?: number; monthDay?: number };
}
export const habitsOf = (rows: readonly CustomerRow[]): Habits => ({
  moment: common(rows.map(({ moment, whole }) => (moment ?? whole)?.value).filter(defined)),
  cutoff: common(rows.flatMap(({ cutoff }) => (cutoff ? [{ minute: cutoff.minute, zone: cutoff.zone }] : []))),
  cycle: common(rows.flatMap(({ cycle }) => (cycle ? [{ kind: cycle.kind, weekday: cycle.weekday, monthDay: cycle.monthDay }] : []))),
});

export const clockText = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
/** 「18:00」「1800」「18：00」都认；认不出的是 undefined。 */
export function minuteOf(clock: string): number | undefined {
  const found = /^(\d{1,2})(?:[:：]?(\d{2}))$/.exec(clock.trim());
  if (!found) return undefined;
  const [hour, minute] = [Number(found[1]), Number(found[2])];
  return hour < 24 && minute < 60 ? hour * 60 + minute : undefined;
}

/** 计费时点与估价几本都登价格范围时要同一个：有一本登过，别的只能照它。 */
export const scopeFixed = (row: CustomerRow): string | undefined => row.moment?.scope ?? row.whole?.scope ?? row.estimate?.scope;
export function customerDraft(rows: readonly CustomerRow[], habits: Habits, { account, today, zone, wanted }: { account: string; today: string; zone: string; /** 点名要定的那一样，没缺也先勾上。 */ wanted?: CustomerPart }): CustomerDraft {
  const gaps = new Set(rows.flatMap((row) => row.gaps));
  const on = (part: CustomerPart) => rowsFor(part, rows).length > 0 && (gaps.has(part) || part === wanted);
  const [row] = rows;
  return {
    account,
    payer: '',
    basis: (row.contracts[0] ?? row.ever[0])?.objectId ?? '',
    on: { moment: on('moment'), estimate: on('estimate'), cutoff: on('cutoff'), cycle: on('cycle'), reweigh: on('reweigh') },
    moment: momentChoices(rows).find(({ value }) => value === habits.moment)?.value ?? '',
    // 价格范围一户一个，几户一起定的不带。
    scope: rows.length === 1 ? (scopeFixed(row) ?? (row.asksScope && row.scopes.length === 1 ? row.scopes[0] : '')) : '',
    clock: habits.cutoff ? clockText(habits.cutoff.minute) : '',
    zone: habits.cutoff?.zone ?? zone,
    kind: habits.cycle?.kind ?? '',
    weekday: habits.cycle?.weekday === undefined ? '' : String(habits.cycle.weekday),
    monthDay: habits.cycle?.monthDay === undefined ? '' : String(habits.cycle.monthDay),
    since: today,
    reweighBasis: '',
  };
}

export type CustomerIssues = Partial<Record<'account' | 'basis' | 'moment' | 'scope' | 'clock' | 'zone' | 'kind' | 'day' | 'since' | 'reweighBasis' | 'none', string>>;
export function customerIssues(rows: readonly CustomerRow[], draft: CustomerDraft, taken: readonly string[]): CustomerIssues {
  const { on } = draft;
  const [row] = rows;
  const opening = rows.length === 1 && !row.account;
  const issues: CustomerIssues = {};
  if (opening && !draft.account.trim()) issues.account = '写一个账户编号';
  else if (opening && taken.includes(draft.account.trim())) issues.account = '这个编号有人用了，换一个';
  if (opening && !draft.basis.trim()) issues.basis = '写上依据';
  if (on.moment && !draft.moment) issues.moment = '选一种';
  if (rows.length === 1 && row.asksScope && (on.moment || on.estimate) && !draft.scope) issues.scope = '选一个价格范围';
  if (on.cutoff && minuteOf(draft.clock) === undefined) issues.clock = '写成几点几分，如 18:00';
  if (on.cutoff && !draft.zone) issues.zone = '选一个时区';
  if (on.cycle && !draft.kind) issues.kind = '选一种';
  if (on.cycle && draft.kind === 'WEEKLY' && !draft.weekday) issues.day = '选星期几';
  if (on.cycle && draft.kind === 'MONTHLY' && !draft.monthDay) issues.day = '选哪一天';
  if (on.cycle && !draft.since) issues.since = '选一天';
  if (on.reweigh && !draft.reweighBasis.trim()) issues.reweighBasis = '写上依据';
  if (!opening && !customerParts.some((part) => on[part])) issues.none = '至少勾一样';
  return issues;
}

/** 从这一天之后头一张账单截到哪天；与后端往后找截止日同一个数法。 */
export function firstClosing({ kind, weekday, monthDay, since }: Pick<CustomerDraft, 'kind' | 'weekday' | 'monthDay' | 'since'>): string | undefined {
  const from = Date.parse(`${since}T00:00:00Z`);
  if (Number.isNaN(from) || (kind === 'WEEKLY' && !weekday) || (kind === 'MONTHLY' && !monthDay)) return undefined;
  for (let next = 1; next <= 62; next++) {
    const day = new Date(from + next * 86_400_000);
    const last = new Date(day.getTime() + 86_400_000).getUTCDate() === 1;
    if (kind === 'DAILY' || (kind === 'WEEKLY' && day.getUTCDay() === Number(weekday)) || (kind === 'MONTHLY' && (monthDay === '0' ? last : day.getUTCDate() === Number(monthDay)))) return day.toISOString().slice(0, 10);
  }
  return undefined;
}

/** 登到结算哪一本册上、登什么。 */
export interface Entry {
  kind: string;
  document: Record<string, unknown>;
}
const scoped = (scope: string) => (scope ? { pricingScopeId: scope } : {});
export const accountEntry = (row: CustomerRow, draft: CustomerDraft): Entry => ({
  kind: 'settlement-account',
  document: { accountId: draft.account.trim(), direction: 'RECEIVABLE', legalEntityId: row.entity, counterpartyId: row.customer, currency: row.currency, settlementPolicyId: row.policy, ...(draft.payer ? { payerId: draft.payer } : {}), responsibilityBasis: draft.basis.trim() },
});
/** 一户上的一样。`account` 是早开了的，或这一次刚开的。 */
export function partEntry(part: CustomerPart, account: string, draft: CustomerDraft): Entry {
  const { scope } = draft;
  switch (part) {
    case 'moment':
      return { kind: billingMomentOf(draft.moment)?.shipment ? 'shipment-billing-moment-adoption' : 'sell-billing-moment-adoption', document: { accountId: account, billingMoment: draft.moment, ...scoped(scope) } };
    case 'estimate':
      return { kind: 'pre-acceptance-estimate-adoption', document: { accountId: account, form: 'PER_PARCEL_SELL_TRIAL_SUM', ...scoped(scope) } };
    case 'cutoff':
      return cutoffEntry(account, draft, 0);
    case 'cycle':
      return { kind: 'statement-cycle', document: { accountId: account, kind: draft.kind, ...(draft.kind === 'WEEKLY' ? { closingWeekday: Number(draft.weekday) } : draft.kind === 'MONTHLY' ? { closingMonthDay: Number(draft.monthDay) } : {}), since: draft.since } };
    case 'reweigh':
      return { kind: 'reweigh-adjustment-adoption', document: { accountId: account, basis: draft.reweighBasis.trim() } };
  }
}
/** 几点截单带上照着哪一版：别人在这以后又定过的，服务端不收。 */
export const cutoffEntry = (account: string, { clock, zone }: Pick<CustomerDraft, 'clock' | 'zone'>, seen: number): Entry => ({ kind: 'statement-arrangement', document: { accountId: account, timeZone: zone, cutoffMinute: minuteOf(clock), seenRevision: seen } });

// ── 供应商 ──

export interface PayableLine {
  currency: string;
  account: string;
  /** 早开了应付账户，这一行只定升级金额。 */
  opened: boolean;
  /** 按元填；空着先不定。`null` 是没动过：显示现在定着的那个数。 */
  ceiling: string | null;
}
export interface SupplierDraft {
  auditor: string;
  approver: string;
  lines: PayableLine[];
}
const blankLine: PayableLine = { currency: '', account: '', opened: false, ceiling: null };
export const supplierDraft = (row: SupplierRow): SupplierDraft => ({
  auditor: row.auditorVoid ? '' : (row.auditor ?? ''),
  approver: row.approver ?? '',
  lines: row.payables.length ? row.payables.map(({ currency, account }) => ({ currency, account, opened: true, ceiling: null })) : row.spare.length ? row.spare.map(({ currency, account }) => ({ ...blankLine, currency, account })) : [blankLine],
});
export const addedLine = (row: SupplierRow, lines: readonly PayableLine[]): PayableLine => {
  const spare = row.spare.find(({ currency }) => !lines.some((line) => line.currency === currency));
  return spare ? { ...blankLine, ...spare } : blankLine;
};
/** 审核人要不要定：没定过，或早先登的不是一位操作者。 */
export const needsAuditor = ({ auditor, auditorVoid }: SupplierRow): boolean => auditor === undefined || auditorVoid;
/** 该定的都定了，再打开就是改。 */
export const supplierSettled = (row: SupplierRow): boolean => !row.gaps.length && !needsAuditor(row) && !row.open.length;
/** 换了审核人，或换了、添了、撤了再批的人。 */
export const auditorChanged = (row: SupplierRow, { auditor, approver }: SupplierDraft): boolean => !!auditor && (auditor !== row.auditor || approver !== (row.approver ?? ''));
export function auditorIssues(row: SupplierRow, { auditor, approver }: SupplierDraft): Partial<Record<'auditor' | 'approver', string>> {
  if (!auditor) return approver ? { auditor: '先定审核人' } : row.auditor && !row.auditorVoid ? { auditor: '定了审核人就不能空着，可以换一位' } : {};
  return auditor === approver ? { approver: '不能还是审核人自己，选另一位' } : {};
}
/** 这一格显示的数：没动过就是现在定着的，没定、小数位没读到是空的。 */
export const ceilingText = ({ currency, ceiling }: PayableLine, row: SupplierRow, scale: number | undefined): string => {
  const now = row.ceilings.get(currency);
  return ceiling ?? (now !== undefined && scale !== undefined ? majorOfMinor(BigInt(now), scale) : '');
};
/** 填了一个和现在不一样的数。 */
export const ceilingChanged = ({ currency, ceiling }: PayableLine, row: SupplierRow, scale: number | undefined): boolean => {
  if (!ceiling?.trim()) return false;
  const minor = scale === undefined ? null : minorOfMajor(ceiling, scale);
  return minor === null || minor.toString() !== row.ceilings.get(currency);
};

/** `set` 是这种币现在定着升级金额：可以改，不能空着。 */
export function ceilingIssue(raw: string | null, scale: number | undefined, set = false): string | undefined {
  if (raw === null) return undefined;
  if (!raw.trim()) return set ? '定了就不能空着；想都让审核人放行，写大一些' : undefined;
  if (scale === undefined) return '这种币的小数位还没读到，稍后再填';
  const minor = minorOfMajor(raw, scale);
  if (minor === null) return scale === 0 ? '写成数字，这种币没有小数' : `写成数字，如 1000.00；小数至多 ${scale} 位`;
  return minor > BigInt(Number.MAX_SAFE_INTEGER) ? '数太大了' : undefined;
}
export type LineIssues = Partial<Record<'currency' | 'account' | 'ceiling', string>>;
export function lineIssues(line: PayableLine, lines: readonly PayableLine[], row: SupplierRow, { taken, scale }: { taken: readonly string[]; scale: (currency: string) => number | undefined }): LineIssues {
  const issues: LineIssues = {};
  if (!line.currency) issues.currency = '选一种币';
  else if (!line.opened && (lines.filter(({ currency }) => currency === line.currency).length > 1 || row.payables.some(({ currency }) => currency === line.currency))) issues.currency = '这种币已经有了';
  const account = line.account.trim();
  const spare = row.spare.some((each) => each.currency === line.currency && each.account === account);
  if (!account) issues.account = '写一个账户编号';
  else if (!line.opened && !spare && (taken.includes(account) || lines.filter((each) => each.account.trim() === account).length > 1)) issues.account = '这个编号有人用了，换一个';
  const wrong = line.currency ? ceilingIssue(line.ceiling, scale(line.currency), row.ceilings.has(line.currency)) : undefined;
  if (wrong) issues.ceiling = wrong;
  return issues;
}
/** 审核人与再批的人一起登成一版：不带再批的人就是撤掉。`seenRevision` 是照着哪一版改的，别人先改过就不收。 */
export const auditorEntry = (row: SupplierRow, { auditor, approver }: Pick<SupplierDraft, 'auditor' | 'approver'>): Entry => ({ kind: 'supplier-audit-authority', document: { supplierId: row.supplier, legalEntityId: row.entity, auditorId: auditor, ...(approver ? { escalationApproverId: approver } : {}), seenRevision: row.auditorRevision } });
/** 应付账户的依据是协议；协议没读到、已不用的，记供应商。 */
export const payableEntry = (row: SupplierRow, line: PayableLine): Entry => {
  const basis = row.agreements[0]?.objectId ?? row.supplier;
  return { kind: 'settlement-account', document: { accountId: line.account.trim(), direction: 'PAYABLE', legalEntityId: row.entity, counterpartyId: row.supplier, currency: line.currency, settlementPolicyId: basis, responsibilityBasis: basis } };
};
export const linkEntry = (row: SupplierRow, line: PayableLine): Entry => ({ kind: 'supplier-payable-account', document: { supplierId: row.supplier, legalEntityId: row.entity, currency: line.currency, accountId: line.account.trim() } });
export const ceilingEntry = (row: SupplierRow, line: PayableLine, scale: number): Entry => ({ kind: 'audit-escalation-ceiling', document: { supplierId: row.supplier, legalEntityId: row.entity, currency: line.currency, ceilingMinor: Number(minorOfMajor(line.ceiling ?? '', scale)), seenRevision: row.ceilingRevisions.get(line.currency) ?? 0 } });

// ── 全公司 ──

export const momentEntry = (key: 'confirm' | 'cut'): Entry => ({ kind: 'settlement-moment', document: { moment: key === 'confirm' ? 'CONFIRM' : 'CUT_OFF' } });
export const triggerEntry = (reason: string, feeItem: string): Entry => ({ kind: 'buy-evaluation-trigger', document: { occurrenceReason: reason, moment: 'OCCURRENCE_FORMED', feeItem } });
export const basisEntry = (bases: Bases): Entry => ({ kind: 'operating-basis-adoption', document: { ...bases } });
export const conversionEntry = (currency: string, reporting: string, series: string): Entry => ({ kind: 'operating-conversion', document: { fromCurrency: currency, reportingCurrency: reporting, seriesId: series } });
