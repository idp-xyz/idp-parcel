// 取数登记上协议与价卡的两种写法（dox/contexts/parcel-shipment.md「渠道择优取数登记」）：版本留空即随协议换版、随价卡调价，择优时
// 认那一刻在用的那一版；填了即锁定那一版，那一版收尾后这个候选就用不上。本文件给取数列表与两处收尾预览共用：一格怎么说、哪些
// 候选锁着某一版、哪些锁着的版本已不在用。
import type { ApiResult } from '../catalogue-api';
import { listSupplierAgreements, type SupplierAgreementRecord } from '../party/api';
import { closedPriceCardVersions } from '../party/purchase-plan-pin';
import { listPriceCards } from '../pricing/api';
import { priceCardListConditions } from '../pricing/price-card-list';
import { listChannelSelectionSourcings, type ChannelCandidateSourcingRecord, type ChannelSelectionSourcingRecord } from './api';

/** 列表上的一格：怎么说，与它是不是锁着一版已不在用的（这个候选出局或带着待判断参选的地方）。 */
export interface PinCell {
  text: string;
  stale: boolean;
}

/** 协议那一格：留空的写「随协议换版」，锁定的写所锁的版本，那一版已不在用的点明。`closed` 是已不在用的 `协议@版本`。 */
export function agreementPin(candidate: ChannelCandidateSourcingRecord, closed: ReadonlySet<string> = new Set()): PinCell {
  if (!candidate.agreementVersion) return { text: `${candidate.agreement}（随协议换版）`, stale: false };
  const pinned = `${candidate.agreement}@${candidate.agreementVersion}`;
  return closed.has(pinned)
    ? { text: `${pinned}（锁定 · 这一版已不在用，这个渠道不参加比价）`, stale: true }
    : { text: `${pinned}（锁定）`, stale: false };
}

/** 价卡那一格，写法同协议。`closed` 是已截止或已退役的 `方案@版本`。 */
export function buyPlanPin(candidate: ChannelCandidateSourcingRecord, closed: ReadonlySet<string> = new Set()): PinCell {
  if (!candidate.buyPlanVersion) return { text: `${candidate.buyPlan}（随价卡调价）`, stale: false };
  const pinned = `${candidate.buyPlan}@${candidate.buyPlanVersion}`;
  return closed.has(pinned)
    ? { text: `${pinned}（锁定 · 这一版已收尾，这个候选只能带着待判断参选）`, stale: true }
    : { text: `${pinned}（锁定）`, stale: false };
}

/** 一个锁着某一版的候选：哪个商业范围、哪个候选。 */
export interface SourcingPin {
  scope: string;
  candidate: string;
}

function pinsWhere(rows: readonly ChannelSelectionSourcingRecord[], locks: (candidate: ChannelCandidateSourcingRecord) => boolean): SourcingPin[] {
  return rows.flatMap((row) => row.candidates.filter(locks).map((candidate) => ({ scope: row.scope, candidate: candidate.candidate })));
}

/** 锁着这一版协议的候选。留空的随协议换版，收尾后自然认后继，不在此列。 */
export function sourcingsPinningAgreement(objectId: string, version: string, rows: readonly ChannelSelectionSourcingRecord[]): SourcingPin[] {
  return pinsWhere(rows, (candidate) => candidate.agreement === objectId && candidate.agreementVersion === version);
}

/** 锁着这一版价卡的候选，同协议。 */
export function sourcingsPinningBuyPlan(planId: string, version: string, rows: readonly ChannelSelectionSourcingRecord[]): SourcingPin[] {
  return pinsWhere(rows, (candidate) => candidate.buyPlan === planId && candidate.buyPlanVersion === version);
}

/** 收尾预览那一问：读各商业范围当前的取数，挑出锁着这一版的候选。 */
export async function loadSourcingsPinning(
  pick: (rows: readonly ChannelSelectionSourcingRecord[]) => SourcingPin[],
): Promise<ApiResult<SourcingPin[]>> {
  const listed = await listChannelSelectionSourcings();
  if (listed.kind !== 'outcome') return listed;
  return { kind: 'outcome', status: listed.status, body: pick(listed.body.rows) };
}

/**
 * 已不在用的那几版协议，按 `协议@版本`：已退役、已过期、被替代，或截止点已过、区间已到头。目录没列到的版本不在其中：不知道就不标。
 * 「在用」照服务端答的状态加截止回显判，同 version-groups.ts；择优那一刻是否真的出局仍以服务端为准。
 */
export function closedAgreementVersions(records: readonly SupplierAgreementRecord[], now: Date): Set<string> {
  const at = now.getTime();
  const passed = (value: string | undefined) => value !== undefined && value !== '' && Date.parse(value) <= at;
  const closed = new Set<string>();
  for (const record of records) {
    if (record.status !== 'EFFECTIVE' || passed(record.selectionEndsAt) || passed(record.effectiveEndsAt)) {
      closed.add(`${record.objectId}@${record.version}`);
    }
  }
  return closed;
}

/** 列表要标的两个集合：锁定着的协议与价卡里已不在用的那几版。只查锁定了的；读不到的不标，不当作没收尾。 */
export async function loadClosedPins(rows: readonly ChannelSelectionSourcingRecord[], now: Date): Promise<{ agreements: Set<string>; plans: Set<string> }> {
  const candidates = rows.flatMap((row) => row.candidates);
  const agreements = [...new Set(candidates.filter((candidate) => candidate.agreementVersion).map((candidate) => candidate.agreement))];
  const plans = [...new Set(candidates.filter((candidate) => candidate.buyPlanVersion).map((candidate) => candidate.buyPlan))];
  const [agreementAnswers, planAnswers] = await Promise.all([
    Promise.all(agreements.map((objectId) => listSupplierAgreements({ q: objectId, pageSize: 50 }))),
    Promise.all(plans.map((planId) => listPriceCards({ ...priceCardListConditions(planId, 'ALL'), pageSize: 50 }))),
  ]);
  const closedAgreements = new Set<string>();
  agreementAnswers.forEach((answer, index) => {
    if (answer.kind !== 'outcome') return;
    const own = answer.body.agreements.filter((record) => record.objectId === agreements[index]);
    for (const key of closedAgreementVersions(own, now)) closedAgreements.add(key);
  });
  const closedPlans = new Set<string>();
  planAnswers.forEach((answer, index) => {
    if (answer.kind !== 'outcome') return;
    const own = answer.body.cards.filter((card) => card.planId === plans[index]);
    for (const key of closedPriceCardVersions(own, now)) closedPlans.add(key);
  });
  return { agreements: closedAgreements, plans: closedPlans };
}
