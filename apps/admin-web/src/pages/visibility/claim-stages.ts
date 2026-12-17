// 一项索赔走到哪一步（domain.ClaimStage 的封闭词）与按它筛的几种筛法。单立一个零依赖的模块：首页的队列登记表要拼筛好的地址，引进来的
// 东西都进入口块，不能把索赔页的措辞也带进去。

/** 各步的次序就是办理的先后；筛选胶囊照这个次序排。 */
export const claimStageCodes = [
  'AWAITING_SCREEN',
  'AWAITING_SUPPLEMENT',
  'SUPPLEMENT_OVERDUE',
  'AWAITING_CONCLUSION',
  'AWAITING_COMPENSATION',
  'CONCLUDED',
  'INELIGIBLE',
  'WITHDRAWN',
] as const;

export type ClaimStageCode = (typeof claimStageCodes)[number];

/** 用语词典里这几个词的分册名。 */
export const claimStageScope = 'claim-stage';

/** 在等我方动手的几步；等客户补材料的不算，那时轮到客户。列表的行首提醒与「要我们办的」都用这一份。 */
export const claimStagesAwaitingUs: readonly string[] = ['AWAITING_SCREEN', 'SUPPLEMENT_OVERDUE', 'AWAITING_CONCLUSION', 'AWAITING_COMPENSATION'];

/** 「要我们办的」：上面几步合成一枚胶囊，下推时展开成 stage 的几个词（维内为或）。 */
export const claimsAwaitingUs = 'AWAITING_US';

/** 不筛时的那一个值，与各工作台的 allStatuses 同值。 */
export const everyClaimStage = 'ALL';

export type ClaimStageFilter = typeof everyClaimStage | typeof claimsAwaitingUs | ClaimStageCode;
