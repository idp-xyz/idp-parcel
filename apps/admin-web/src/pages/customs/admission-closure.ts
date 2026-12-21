// 「了结」一次之后对人说什么、表单拦什么（纯函数，node:test 直接跑）。了结只把这一份移出卡关清单，不放行，措辞不能让人以为货能走了。

import type { AdmissionClosureResponseBody } from './api';
import type { AdmissionRejudgementNote } from './admission-rejudgement';
import { formatInstant } from '../catalogue-view';
import { noOperatorNames, operatorLabel, type OperatorNames } from '../operator-access/operator-names';

/** 与后端 domain.MaxActionAdmissionClosureReason 同值；超了后端不受理，这里先拦住。 */
export const maxClosureReasonLength = 500;

/** 原因填得对不对；答 null 即可以提交。 */
export function closureReasonProblem(draft: string): string | null {
  const length = [...draft.trim()].length;
  if (length === 0) return '写明为什么不用再处理。';
  return length > maxClosureReasonLength ? `原因最多 ${maxClosureReasonLength} 个字，现在 ${length} 个。` : null;
}

/** 一条了结写成一行：谁、什么时候、为什么。 */
export function closureLine(
  closure: { reason: string; closedBy: string; closedAt: string },
  names: OperatorNames = noOperatorNames,
): string {
  return `${operatorLabel(closure.closedBy, names)} 于 ${formatInstant(closure.closedAt)} 了结：${closure.reason}`;
}

/** done 为真即弹窗可以关、清单要重读。 */
export function admissionClosureNote(
  object: string,
  body: AdmissionClosureResponseBody,
  names: OperatorNames = noOperatorNames,
): AdmissionRejudgementNote & { done: boolean } {
  switch (body.outcome) {
    case 'CLOSED':
      return { done: true, tone: 'success', title: `${object} 的这一份已了结，不再列为卡关` };
    case 'ALREADY_CLOSED':
      return {
        done: true,
        tone: 'info',
        title: `${object} 已经有人了结过，这次写的原因没有记下。${body.closure ? closureLine(body.closure, names) : ''}`,
      };
    case 'NOTHING_TO_CLOSE':
      return { done: true, tone: 'info', title: `${object} 的这份检查已经通过，不用了结` };
    case 'JUDGEMENT_NOT_FOUND':
      return { done: false, tone: 'error', title: `${object} 的这份放行检查不在册上，没有了结。请刷新后再试` };
    case 'UNREADABLE':
      return { done: false, tone: 'error', title: `${object} 没有了结：放行记录此刻读不到。请稍后再试` };
    case 'NOT_ACCEPTED':
      return { done: false, tone: 'error', title: '没有了结：原因没写、太长，或带有看不见的字符。请改过再试' };
    default:
      return { done: false, tone: 'error', title: `${object} 没有了结（${body.outcome}）` };
  }
}
