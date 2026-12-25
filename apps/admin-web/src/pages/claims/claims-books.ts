import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { goodsLinesOf, goodsNumberReaders, resolveGoods } from '../operations/handover-goods';
import { readRecoveryAmount, type RecoveryAmountStandingRecord } from '../settlement/recovery-amount-api';
import { listClaimCompensations, readClaimCompensation, type CompensationDecisionRecord, type CompensationStandingRecord } from '../settlement/claim-compensation-api';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { claimsRecoveryConditions, listClaimsRecoveryRecords, type ClaimItemRecord, type RecoveryMatterRecord } from '../visibility/case-api';
import { describeClaim, type ClaimHandlingResponseBody, type ClaimReference } from '../visibility/claim-api';
import { describeRecovery, type AgreedDeadlinesRecord, type RecoveryDescriptionRecord } from '../visibility/recovery-api';
import { claimIdOf, claimOfId } from './claims-address';

// 索赔与追偿页取数：点了名的几项，与登记、立项时照号认出来的货。

const atOnce = 6;
/** 一项一问的几项一起读：找不到的不算；有一项没答出来就整份重读，不拿半份去办。 */
export async function eachOne<Id, Body, Row>(ids: readonly Id[], load: (id: Id) => Promise<ApiResult<Body>>, rowOf: (body: Body) => Row | undefined): Promise<ApiResult<Row[]>> {
  const rows: Row[] = [];
  for (let start = 0; start < ids.length; start += atOnce) {
    for (const answer of await Promise.all(ids.slice(start, start + atOnce).map(load))) {
      if (answer.kind === 'callerProblem' && answer.status === 404) continue;
      if (answer.kind !== 'outcome') return answer;
      const row = rowOf(answer.body);
      if (row) rows.push(row);
    }
  }
  return { kind: 'outcome', status: 200, body: rows };
}

export interface ClaimInHand {
  id: string;
  ref: ClaimReference;
  claim: ClaimItemRecord;
  handling: ClaimHandlingResponseBody;
}
export const loadClaims = (ids: readonly string[]): Promise<ApiResult<ClaimInHand[]>> =>
  eachOne(ids.flatMap((id) => claimOfId(id) ?? []), describeClaim, (handling) => {
    const { claim } = handling;
    return claim && { id: claimIdOf(claim.batch, claim.itemId), ref: { batch: claim.batch, item: claim.itemId }, claim, handling };
  });
/** 索赔连同系统此刻算的赔付。 */
export interface Compensable extends ClaimInHand {
  standing: CompensationStandingRecord;
}
export async function loadCompensable(ids: readonly string[]): Promise<ApiResult<Compensable[]>> {
  const claims = await loadClaims(ids);
  if (claims.kind !== 'outcome') return claims;
  const standings = await eachOne(claims.body, ({ ref }) => readClaimCompensation(ref), ({ standing }) => standing);
  if (standings.kind !== 'outcome') return standings;
  const byClaim = new Map(standings.body.map((standing) => [claimIdOf(standing.claim.batch, standing.claim.item), standing]));
  return {
    ...claims,
    body: claims.body.flatMap((row) => {
      const standing = byClaim.get(row.id);
      return standing ? [{ ...row, standing }] : [];
    }),
  };
}
export interface MatterInHand {
  matter: RecoveryDescriptionRecord;
  /** 照协议此刻算出来的期限。 */
  agreed?: AgreedDeadlinesRecord;
}
export const loadMatters = (ids: readonly string[]): Promise<ApiResult<MatterInHand[]>> => eachOne(ids, describeRecovery, ({ matter, agreed }) => matter && { matter, agreed });

/** 追偿连同系统此刻算的应追偿金额。 */
export async function loadValuable(id: string): Promise<ApiResult<{ matter: RecoveryDescriptionRecord; standing: RecoveryAmountStandingRecord }[]>> {
  const [matters, standing] = await Promise.all([loadMatters([id]), readRecoveryAmount(id)]);
  if (matters.kind !== 'outcome') return matters;
  if (!matters.body.length) return { ...matters, body: [] };
  if (standing.kind !== 'outcome') return standing;
  return { ...matters, body: matters.body.map(({ matter }) => ({ matter, standing: standing.body.standing })) };
}

/** 册上那一行：来源案件与索赔叫什么号，只有它带着。 */
export async function loadMatterRow(id: string): Promise<ApiResult<RecoveryMatterRecord | null>> {
  const answer = await listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', { q: id, pageSize: 20 }));
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.matters.find(({ matterId }) => matterId === id) ?? null } : answer;
}
export async function loadCompensation(id: string): Promise<ApiResult<CompensationDecisionRecord | null>> {
  const answer = await listClaimCompensations({ filters: { compensation: [id] }, pageSize: 20 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.compensations.find(({ compensation }) => compensation === id) ?? null } : answer;
}
/** 这件货上向各家追的，结束了的也在。 */
export const loadRecoveriesOf = (parcel: string) => listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', { filters: { parcel: [parcel] }, sort: '-openedAt', pageSize: 20 }));

// ── 照号认货 ──

async function findGoods(numbers: readonly string[]): Promise<ApiResult<{ parcels: string[]; wrong: string }>> {
  const found = await resolveGoods(numbers, { ...goodsNumberReaders, units: async () => [] });
  if (found.kind === 'unavailable') return { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' };
  return { kind: 'outcome', status: 200, body: { parcels: found.goods.objects, wrong: found.goods.problems.join('；') } };
}
export interface GoodsFound {
  parcels: readonly string[];
  /** 认不出、对上几件时说的那一句。 */
  wrong: string;
  reading: boolean;
  failed: boolean;
  retry: () => void;
}
/** 写下一个运单号或包裹号，停一停就认成货。 */
export function useGoods(text: string): GoodsFound {
  const written = text.trim();
  const term = useSettledKeyword(text).trim();
  const { answer, retry } = useAnswer(['shipment-request', 'goods-named', term], () => findGoods(goodsLinesOf(term)), { enabled: term !== '' });
  const current = written === term ? answer : null;
  const body = current?.kind === 'outcome' ? current.body : null;
  return { parcels: body?.parcels ?? [], wrong: body?.wrong ?? '', reading: written !== '' && !current, failed: !!current && current.kind !== 'outcome', retry };
}
