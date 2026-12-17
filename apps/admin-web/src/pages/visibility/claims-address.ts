// 索赔列表看哪一步，放进地址的查询串（`#/claims-recovery?stage=…`）：首页「要你处理的」点进来就落在那一步的几项，刷新、换标签回来、
// 存成视图也都还在。纯函数，只引零依赖的模块，node:test 直接跑。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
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
