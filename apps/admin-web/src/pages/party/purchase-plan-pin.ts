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

/** 引用串里锁定的版本：`方案@版本` 交回两段，只写方案标识交回 null。 */
export function pinnedVersionOf(reference: string): { planId: string; version: string } | null {
  const at = reference.indexOf('@');
  if (at <= 0 || at === reference.length - 1) return null;
  return { planId: reference.slice(0, at), version: reference.slice(at + 1) };
}

/** 价卡目录 → 协议表单的候选：每个方案先给一项随价卡调价（只写方案标识），再给各版的锁定项。 */
export function purchasePlanOptionsOf(cards: readonly PriceCardRecord[]): PurchasePlanOption[] {
  const plans = new Map<string, PriceCardRecord[]>();
  for (const card of cards) plans.set(card.planId, [...(plans.get(card.planId) ?? []), card]);
  const options: PurchasePlanOption[] = [];
  for (const [planId, versions] of plans) {
    const first = versions[0];
    options.push({ value: planId, label: `${planId} · 随价卡调价 · ${first.direction} · ${first.purpose} · ${first.scope}` });
    for (const card of versions) {
      options.push({ value: `${planId}@${card.planVersion}`, label: `${planId}@${card.planVersion} · 锁定此版本（锁价合同）` });
    }
  }
  return options;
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
