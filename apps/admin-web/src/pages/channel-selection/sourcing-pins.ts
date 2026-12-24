// 取数登记上协议与价卡的两种写法（dox/contexts/parcel-shipment.md「渠道择优取数登记」）：版本留空即随协议换版、随价卡调价，择优时
// 认那一刻在用的那一版；填了即锁定那一版，那一版收尾后这个候选就用不上。本文件给协议与价卡两处收尾预览共用：哪些候选锁着要收尾的那一版。
import type { ApiResult } from '../catalogue-api';
import { listChannelSelectionSourcings, type ChannelCandidateSourcingRecord, type ChannelSelectionSourcingRecord } from './api';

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
