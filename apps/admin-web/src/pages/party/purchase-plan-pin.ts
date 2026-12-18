// 供应商协议上的采购价卡引用有两种写法，计价选卡按写法认（dox/contexts/parcel-pricing.md「选卡」）：只写方案标识的随价卡调价，
// 认该方案此刻在用的那一版；写成 `方案@版本` 的锁定那一版，那一版收尾了就选不到。锁定是锁价合同的商务安排，要人显式选，
// 所以选单把「随价卡调价」排在前面，锁定的各版跟在后面、标明锁定。
import type { PriceCardRecord } from '../pricing/api';
import { priceCardStatus } from '../pricing/price-card-content';
import type { ApiResult } from '../catalogue-api';
import { listSupplierAgreements, type SupplierAgreementRecord } from './api';
import { versionStatusFilters } from './version-groups';

export interface PurchasePlanOption {
  value: string;
  label: string;
}

/** 选单与提醒要一起看的：哪个范围的协议、以什么时刻算在用。范围还没选时是空串，不按范围收。 */
export interface PurchasePlanContext {
  scope: string;
  now: Date;
  /** 这份协议的供应商与各价格表此刻用在谁的协议上；不给就不标。 */
  supplier?: string;
  users?: PlanUsers;
  supplierName?: (supplier: string) => string;
}

/** 方案标识 → 在用协议里约定了它的各家供应商。价卡上没有供应商，选错别家的只能从这里看出来。 */
export type PlanUsers = ReadonlyMap<string, readonly string[]>;

export function planUsersOf(agreements: readonly SupplierAgreementRecord[]): PlanUsers {
  const users = new Map<string, string[]>();
  for (const agreement of agreements) {
    if (agreement.status !== 'EFFECTIVE' || !agreement.supplier) continue;
    for (const reference of [agreement.purchasePlan, ...(agreement.additionalPurchasePlans ?? [])]) {
      if (!reference) continue;
      const planId = pinnedVersionOf(reference)?.planId ?? reference;
      const suppliers = users.get(planId) ?? [];
      if (!suppliers.includes(agreement.supplier)) users.set(planId, [...suppliers, agreement.supplier]);
    }
  }
  return users;
}

const named = (context: PurchasePlanContext, suppliers: readonly string[]) =>
  suppliers.map((supplier) => context.supplierName?.(supplier) ?? supplier).join('、');

/** 排在前面的是这家供应商正在用的，其次是没人用的，最后是别家在用的。 */
function planRank(planId: string, { supplier, users }: PurchasePlanContext): number {
  const suppliers = users?.get(planId) ?? [];
  if (suppliers.length === 0) return 1;
  return supplier && suppliers.includes(supplier) ? 0 : 2;
}

/** 收尾或过了适用期的版本算不出新成本；还没到起点的留着，协议可以先签。 */
function stillUsable(card: PriceCardRecord, now: Date): boolean {
  const status = priceCardStatus(card, now);
  return status === 'IN_FORCE' || status === 'NOT_YET';
}

/** 引用串里锁定的版本：`方案@版本` 交回两段，只写方案标识交回 null。 */
export function pinnedVersionOf(reference: string): { planId: string; version: string } | null {
  const at = reference.indexOf('@');
  if (at <= 0 || at === reference.length - 1) return null;
  return { planId: reference.slice(0, at), version: reference.slice(at + 1) };
}

/**
 * 价卡目录 → 协议表单的候选：每个方案先给一项随价卡调价（只写方案标识），再给各版的锁定项。只收成本价卡，并且与协议同一个适用
 * 范围：算成本时按协议的范围找价卡，别的方向、别的范围的卡选上也找不到。收了尾的版本不给锁定项，锁上就算不出成本。
 */
export function purchasePlanOptionsOf(cards: readonly PriceCardRecord[], context: PurchasePlanContext): PurchasePlanOption[] {
  const { scope, now } = context;
  const plans = new Map<string, PriceCardRecord[]>();
  for (const card of cards) {
    if (card.direction !== 'BUY' || (scope !== '' && card.scope !== scope)) continue;
    plans.set(card.planId, [...(plans.get(card.planId) ?? []), card]);
  }
  const options: PurchasePlanOption[] = [];
  const ordered = [...plans].sort(([left], [right]) => planRank(left, context) - planRank(right, context));
  for (const [planId, versions] of ordered) {
    const suppliers = context.users?.get(planId) ?? [];
    const usedBy = suppliers.length > 0 ? ` · ${named(context, suppliers)}在用` : '';
    const inForce = versions.filter((card) => priceCardStatus(card, now) === 'IN_FORCE').map((card) => card.planVersion);
    const current = inForce.length > 0 ? `现在用 ${inForce.join('、')}` : '现在没有在用的版本';
    options.push({ value: planId, label: `${planId} · 随价卡调价，${current}${usedBy}` });
    for (const card of versions.filter((candidate) => stillUsable(candidate, now))) {
      options.push({ value: `${planId}@${card.planVersion}`, label: `${planId}@${card.planVersion} · 锁定这一版（锁价合同）${usedBy}` });
    }
  }
  return options;
}

export interface PurchasePlanNote {
  /** true：照这样签，算不出成本。 */
  warn: boolean;
  text: string;
}

/**
 * 选好的一张价格表下面那句话：这样写成本怎么算，或者为什么算不出来。`complete` 说手上的目录是不是全的：只读到一页时找不到不等于没有。
 */
export function purchasePlanNote(
  reference: string,
  cards: readonly PriceCardRecord[],
  context: PurchasePlanContext & { complete: boolean; scopeName: (scope: string) => string },
): PurchasePlanNote | null {
  const { scope, now, complete, scopeName } = context;
  if (reference.trim() === '') return null;
  const pinned = pinnedVersionOf(reference);
  const planId = pinned?.planId ?? reference;
  const versions = cards.filter((card) => card.planId === planId);
  if (versions.length === 0) {
    return complete ? { warn: true, text: '价格表里还没有它。先这样签也可以，等它发布了才算得出成本。' } : null;
  }
  if (versions.every((card) => card.direction !== 'BUY')) return { warn: true, text: '这不是成本价卡，供应商成本按它算不出来。' };
  if (scope !== '' && versions.every((card) => card.scope !== scope)) {
    return {
      warn: true,
      text: `这张价格表在「${scopeName(versions[0].scope)}」，协议在「${scopeName(scope)}」。系统按协议的适用范围找价格表，找不到它。`,
    };
  }
  // 两家共用一张价格表不合常理，但拦不得（同一家换了主体就会这样），只提醒核对。
  const suppliers = context.users?.get(planId) ?? [];
  if (context.supplier && suppliers.length > 0 && !suppliers.includes(context.supplier)) {
    return { warn: true, text: `这张价格表用在「${named(context, suppliers)}」的协议上，请核对是不是选错了。` };
  }
  if (pinned === null) {
    return versions.some((card) => priceCardStatus(card, now) === 'IN_FORCE')
      ? { warn: false, text: '价卡发了新版，成本就按新版算。' }
      : { warn: true, text: '它现在没有在用的版本，算不出成本。' };
  }
  const locked = versions.find((card) => card.planVersion === pinned.version);
  if (locked === undefined) return complete ? { warn: true, text: `价格表里没有 ${pinned.version} 这一版。` } : null;
  return stillUsable(locked, now)
    ? { warn: false, text: `一直按 ${pinned.version} 算，价卡发了新版也不跟。` }
    : { warn: true, text: `${pinned.version} 已经停用，按它算不出成本。改选随价卡调价，或锁定还在用的一版。` };
}

/** 一条引用拆成两行说的：哪个方案，怎么跟价。`closed` 同 purchasePlanPinText。 */
export function purchasePlanParts(reference: string, closed: ReadonlySet<string>): { planId: string; pin: string; closed: boolean } {
  const pinned = pinnedVersionOf(reference);
  if (pinned === null) return { planId: reference, pin: '随价卡调价', closed: false };
  return closed.has(reference)
    ? { planId: pinned.planId, pin: `锁定 ${pinned.version}，这一版已停用，算不出成本`, closed: true }
    : { planId: pinned.planId, pin: `锁定 ${pinned.version}`, closed: false };
}

/** 列表与发布摘要上的一格：引用串后括注写法，锁定且那一版已收尾的再点明。`closed` 是已收尾的 `方案@版本` 集合。 */
export function purchasePlanPinText(reference: string, closed: ReadonlySet<string> = new Set()): string {
  const pinned = pinnedVersionOf(reference);
  if (pinned === null) return `${reference}（随价卡调价）`;
  return closed.has(reference) ? `${reference}（锁定 ${pinned.version} · 这一版已收尾）` : `${reference}（锁定 ${pinned.version}）`;
}

/** 目录里已截止或已退役的那几版，按 `方案@版本`。目录没列到的版本不在其中：不知道就不标。 */
export function closedPriceCardVersions(cards: readonly PriceCardRecord[], now: Date): Set<string> {
  const closed = new Set<string>();
  for (const card of cards) {
    const status = priceCardStatus(card, now);
    if (status === 'CUT_OFF' || status === 'RETIRED') closed.add(`${card.planId}@${card.planVersion}`);
  }
  return closed;
}

/**
 * 收尾某一版价卡之前要看见的：此刻在用的供应商协议里，锁定着这一版的那几份。「在用」只看服务端答的状态，同 version-groups.ts。
 * 只写方案标识的协议随价卡调价，收尾后自然认后继，不在此列。
 */
export function agreementsPinning(
  planId: string,
  planVersion: string,
  agreements: readonly SupplierAgreementRecord[],
): SupplierAgreementRecord[] {
  const reference = `${planId}@${planVersion}`;
  return agreements.filter(
    (agreement) =>
      agreement.status === 'EFFECTIVE' &&
      [agreement.purchasePlan, ...(agreement.additionalPurchasePlans ?? [])].some((plan) => plan === reference),
  );
}

export interface PinningAgreements {
  agreements: SupplierAgreementRecord[];
  /** 检索那一页后面还有，没有把后面的页拼进来；页面据它说「可能不止这些」。 */
  truncated: boolean;
}

/**
 * 收尾预览要的那一问：按方案标识检索在用的供应商协议（读口的检索词覆盖正文里的价格表），再在本地按 `方案@版本` 逐字比对。
 * 检索是包含匹配，比对才是认定。
 */
export async function loadAgreementsPinning(planId: string, planVersion: string): Promise<ApiResult<PinningAgreements>> {
  const listed = await listSupplierAgreements({ q: planId, filters: versionStatusFilters('in-use'), pageSize: 200 });
  if (listed.kind !== 'outcome') return listed;
  return {
    kind: 'outcome',
    status: listed.status,
    body: { agreements: agreementsPinning(planId, planVersion, listed.body.agreements), truncated: listed.body.page.next !== null },
  };
}

/** 在用协议里约定了某个方案的一条：哪份协议、它的引用怎么写的（随价卡调价或锁定某一版）。 */
export interface PlanUse {
  agreement: SupplierAgreementRecord;
  reference: string;
}

/**
 * 此刻在用的供应商协议里约定了这个方案的各条，主价卡与另约定的都算，锁不锁版本都算。算成本只在协议约定的价卡里选（选卡规则见
 * dox/contexts/parcel-pricing.md「选卡」），一条都没有的方案不会被用来算成本：成本价卡用不用由协议说了算，价卡上不另设开关。
 */
export function agreementsUsingPlan(planId: string, agreements: readonly SupplierAgreementRecord[]): PlanUse[] {
  const uses: PlanUse[] = [];
  for (const agreement of agreements) {
    if (agreement.status !== 'EFFECTIVE') continue;
    for (const reference of [agreement.purchasePlan, ...(agreement.additionalPurchasePlans ?? [])]) {
      if (reference && (pinnedVersionOf(reference)?.planId ?? reference) === planId) uses.push({ agreement, reference });
    }
  }
  return uses;
}

/** 在用协议约定了的各方案标识。 */
export function plansInUseOf(agreements: readonly SupplierAgreementRecord[]): Set<string> {
  const plans = new Set<string>();
  for (const agreement of agreements) {
    if (agreement.status !== 'EFFECTIVE') continue;
    for (const reference of [agreement.purchasePlan, ...(agreement.additionalPurchasePlans ?? [])]) {
      if (reference) plans.add(pinnedVersionOf(reference)?.planId ?? reference);
    }
  }
  return plans;
}

export interface PlanUses {
  uses: PlanUse[];
  /** 检索那一页后面还有；页面据它不下「没有协议用」的断言。 */
  truncated: boolean;
}

/** 成本价卡详情要的那一问：按方案标识检索在用的供应商协议（检索词覆盖正文里的价格表），再在本地逐字认定。 */
export async function loadAgreementsUsingPlan(planId: string): Promise<ApiResult<PlanUses>> {
  const listed = await listSupplierAgreements({ q: planId, filters: versionStatusFilters('in-use'), pageSize: 200 });
  if (listed.kind !== 'outcome') return listed;
  return {
    kind: 'outcome',
    status: listed.status,
    body: { uses: agreementsUsingPlan(planId, listed.body.agreements), truncated: listed.body.page.next !== null },
  };
}

/** 价格表列表要的：在用协议约定了的各方案。没读到，或在用协议不止一页没读全，交回 null：不全的集合会把没读到的说成没人用。 */
export async function loadPlansInUse(): Promise<ReadonlySet<string> | null> {
  const listed = await listSupplierAgreements({ filters: versionStatusFilters('in-use'), pageSize: 200 });
  if (listed.kind !== 'outcome' || listed.body.page.next !== null) return null;
  return plansInUseOf(listed.body.agreements);
}
