// 一项追偿走到哪一步（domain.RecoveryStage 的封闭词）与按它筛的几种筛法。单立一个零依赖的模块，理由同 claim-stages.ts：首页的队列
// 登记表要拼筛好的地址，不能把追偿页的措辞也带进入口块。

/** 各步的次序就是办理的先后；筛选胶囊照这个次序排。 */
export const recoveryStageCodes = [
  'AMOUNT_PENDING',
  'TO_CLAIM',
  'AWAITING_ANSWER',
  'MATERIALS_WANTED',
  'AWAITING_PAYMENT',
  'RECOVERED',
  'REFUSED',
  'ENDED',
] as const;

export type RecoveryStageCode = (typeof recoveryStageCodes)[number];

/** 用语词典里这几个词的分册名。 */
export const recoveryStageScope = 'recovery-stage';

/** 在等我方动手的几步。等对方答复的不算；拒赔的要有人定是再提一次还是不追了。 */
export const recoveryStagesAwaitingUs: readonly string[] = ['AMOUNT_PENDING', 'TO_CLAIM', 'MATERIALS_WANTED', 'AWAITING_PAYMENT', 'REFUSED'];

/** 「要我们办的」：上面几步合成一枚胶囊，下推时展开成 stage 的几个词（维内为或）。 */
export const recoveriesAwaitingUs = 'AWAITING_US';

/** 不筛时的那一个值，与各工作台的 allStatuses 同值。 */
export const everyRecoveryStage = 'ALL';

export type RecoveryStageFilter = typeof everyRecoveryStage | typeof recoveriesAwaitingUs | RecoveryStageCode;
