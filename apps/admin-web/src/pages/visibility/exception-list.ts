// 异常与索赔区一行该亮哪个状态胶囊。node:test 钉着；页面只负责摆。
//
// 状态胶囊一律给「码 + 词典分册」，词与色调由用语词典定；只有册上没有码可指的格（对方还没答复）才由这里给一个派生词，并且派生词
// 与真码分开——「还没答」不演成任何一个已答的值。

import type { StatusTone } from '../../vocabulary/status';
import { statusEntryFor } from '../../vocabulary/status';
import type { ClaimItemRecord } from './case-api';
import { claimStageScope } from './claim-stages';

/** 一枚状态胶囊要的东西：有码给码（与分册），没有码时给派生词与色调。 */
export interface RowStatus {
  code?: string;
  scope?: string;
  label: string;
  tone: StatusTone;
}

export function codeStatus(code: string, scope?: string): RowStatus {
  const entry = statusEntryFor(code, scope);
  return { code, scope, label: entry.label, tone: entry.tone };
}

/** 处置请求还没有接收方答复：等对方判断，蓝（推进中），不是任何一种判断。 */
export const awaitingJudgmentLabel = '等对方答复';

export function dispositionStatus(request: { judgment?: string; supersededBy?: string }): RowStatus {
  // 被替代的请求照列（替代不是删除），但它已不是在办的那一版，状态说「已替代」。
  if (request.supersededBy) return codeStatus('SUPERSEDED');
  return request.judgment ? codeStatus(request.judgment, 'disposition-judgment') : { label: awaitingJudgmentLabel, tone: 'info' };
}

/**
 * 索赔项的状态就是走到哪一步（读口按此刻算出，补充期限一过自己会变）；已有责任结论的显结论本身——走到这一步的人要看的是赔不赔，
 * 不是「已有结论」四个字。
 */
export function claimStatus(item: Pick<ClaimItemRecord, 'stage' | 'conclusion'>): RowStatus {
  if (item.stage === 'CONCLUDED' && item.conclusion) return codeStatus(item.conclusion);
  return codeStatus(item.stage, claimStageScope);
}
