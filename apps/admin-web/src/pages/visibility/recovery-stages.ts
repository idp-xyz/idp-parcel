// 一项追偿走到哪一步（domain.RecoveryStage 的封闭词）。单立一个零依赖的模块，理由同 claim-stages.ts。

/** 各步的次序就是办理的先后。 */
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
