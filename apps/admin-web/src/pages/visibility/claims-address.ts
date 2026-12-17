// 索赔列表看哪一步、赔付签看哪几笔、追偿签看哪一步，放进地址的查询串（`#/claims-recovery?stage=…`、`?compensation=…`、
// `?recovery=…`）：首页「要你处理的」点进来就落在那几项，刷新、换标签回来、存成视图也都还在。纯函数，只引零依赖的模块，node:test 直接跑。

import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { claimStageCodes, claimsAwaitingUs, everyClaimStage, type ClaimStageCode, type ClaimStageFilter } from './claim-stages';
import { everyRecoveryStage, recoveriesAwaitingUs, recoveryStageCodes, type RecoveryStageFilter } from './recovery-stages';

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

// 赔付与追偿两签各有一个参数，同时只留一个：两个都在时说不清人要看哪一签。
const COMPENSATION_PARAM = 'compensation';
const RECOVERY_PARAM = 'recovery';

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
  return hashWithQueryValue(hashWithQueryValue(hash, RECOVERY_PARAM, ''), COMPENSATION_PARAM, progress);
}

/** 回到客户索赔这边：地址上不再指名赔付或追偿签，别的条件留着。 */
export function withoutOtherTabs(hash: string): string {
  return hashWithQueryValue(hashWithQueryValue(hash, COMPENSATION_PARAM, ''), RECOVERY_PARAM, '');
}

/** 开索赔页、落在赔付签上的地址。 */
export function compensationsAtHash(progress: CompensationFilter): string {
  return compensationsHash('#/claims-recovery', progress);
}

// ---- 追偿签 ----

const addressableRecoveries: readonly RecoveryStageFilter[] = [everyRecoveryStage, recoveriesAwaitingUs, ...recoveryStageCodes];

/** 地址指名追偿签看哪一步；没指名的答 null，人看的是别的签。 */
export function recoveryStageOf(hash: string): RecoveryStageFilter | null {
  const value = hashQueryValue(hash, RECOVERY_PARAM);
  return addressableRecoveries.find((stage) => stage === value) ?? null;
}

export function recoveriesHash(hash: string, stage: RecoveryStageFilter): string {
  return hashWithQueryValue(hashWithQueryValue(hash, COMPENSATION_PARAM, ''), RECOVERY_PARAM, stage);
}

/** 开索赔页、落在追偿签某一步上的地址。 */
export function recoveriesAtHash(stage: RecoveryStageFilter): string {
  return recoveriesHash('#/claims-recovery', stage);
}

/** 开追偿签、找到那一项（或这件包裹的几项）的地址。 */
export function recoveryKeywordHash(keyword: string): string {
  return hashWithQueryValue(recoveriesAtHash(everyRecoveryStage), ADDRESS_KEYWORD_PARAM, keyword);
}

/** 开客户索赔签、按索赔号找到那一项的地址。 */
export function claimNumberedHash(reference: string): string {
  return hashWithQueryValue('#/claims-recovery', ADDRESS_KEYWORD_PARAM, reference);
}
