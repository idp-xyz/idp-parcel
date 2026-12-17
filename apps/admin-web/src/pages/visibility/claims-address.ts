// 索赔列表看哪一步、赔付签看哪几笔，放进地址的查询串（`#/claims-recovery?stage=…`、`?compensation=…`）：首页「要你处理的」点进来就
// 落在那几项，刷新、换标签回来、存成视图也都还在。纯函数，只引零依赖的模块，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { claimStageCodes, claimsAwaitingUs, everyClaimStage, type ClaimStageCode, type ClaimStageFilter } from './claim-stages';

const STAGE_PARAM = 'stage';
const addressable: readonly ClaimStageFilter[] = [claimsAwaitingUs, ...claimStageCodes];

/** 地址上写的那一步；没写、或写了一个不认得的词都当作不筛，不拿坏地址去问读口。 */
export function claimStageOf(hash: string): ClaimStageFilter {
  const value = hashQueryValue(hash, STAGE_PARAM);
  return addressable.find((stage) => stage === value) ?? everyClaimStage;
}

export function claimsHash(hash: string, stage: ClaimStageFilter): string {
  return hashWithQueryValue(hash, STAGE_PARAM, stage === everyClaimStage ? '' : stage);
}

/** 开索赔页、落在某一步上的地址。 */
export function claimsAtStageHash(stage: ClaimStageCode): string {
  return claimsHash('#/claims-recovery', stage);
}

// ---- 赔付签 ----

const COMPENSATION_PARAM = 'compensation';

/** 一次核定走到哪（settlement-accounting 的 CompensationProgress 封闭词），次序就是财务先看哪几种。 */
export const compensationProgressCodes = [
  'AWAITING_PAYMENT',
  'PARTLY_PAID',
  'AWAITING_STATEMENT',
  'ON_STATEMENT',
  'PAID',
  'NOTHING_TO_GIVE',
  'SUPERSEDED',
] as const;

/** 还等着财务付钱的几种；「要付的」下推时展开成这几个词。 */
export const progressAwaitingPayment: readonly string[] = ['AWAITING_PAYMENT', 'PARTLY_PAID'];

export const progressToPay = 'TO_PAY';
export const everyProgress = 'ALL';

export type CompensationFilter = typeof everyProgress | typeof progressToPay | (typeof compensationProgressCodes)[number];

const addressableProgress: readonly CompensationFilter[] = [everyProgress, progressToPay, ...compensationProgressCodes];

/** 地址指名赔付签看哪几笔；没指名的答 null，人看的是别的签。 */
export function compensationProgressOf(hash: string): CompensationFilter | null {
  const value = hashQueryValue(hash, COMPENSATION_PARAM);
  return addressableProgress.find((progress) => progress === value) ?? null;
}

export function compensationsHash(hash: string, progress: CompensationFilter): string {
  return hashWithQueryValue(hash, COMPENSATION_PARAM, progress);
}

/** 离开赔付签：地址上不再指名它，别的条件留着。 */
export function withoutCompensations(hash: string): string {
  return hashWithQueryValue(hash, COMPENSATION_PARAM, '');
}

/** 开索赔页、落在赔付签上的地址。 */
export function compensationsAtHash(progress: CompensationFilter): string {
  return compensationsHash('#/claims-recovery', progress);
}

/** 开客户索赔签、按索赔号找到那一项的地址。 */
export function claimNumberedHash(reference: string): string {
  return hashWithQueryValue('#/claims-recovery', ADDRESS_KEYWORD_PARAM, reference);
}
