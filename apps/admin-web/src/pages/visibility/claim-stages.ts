// 一项索赔走到哪一步（domain.ClaimStage 的封闭词）。单立一个零依赖的模块：首页的队列登记表要拼到那一步的地址，引进来的东西都进入口块，
// 不能把索赔页的措辞也带进去。

/** 各步的次序就是办理的先后。 */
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
