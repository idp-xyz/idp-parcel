// 把一次没过的放行检查收起来：缘故拦什么、收了以后对人说什么（纯函数，node:test 直接跑）。收起来只是不再列在「货走不了」里，不放行，
// 措辞不能让人以为货能走了。

import type { AdmissionClosureResponseBody } from './api';
import { formatInstant } from '../moment';

/** 与后端 domain.MaxActionAdmissionClosureReason 同值；超了后端不受理，这里先拦住。 */
export const maxClosureReasonLength = 500;

/** 缘故填得对不对；答 null 即可以提交。 */
export function closureReasonProblem(draft: string): string | null {
  const length = [...draft.trim()].length;
  if (length === 0) return '写明为什么不用管';
  return length > maxClosureReasonLength ? `最多 ${maxClosureReasonLength} 个字，现在 ${length} 个` : null;
}

/** done 为真即不用再收：这一次收了，或者早就不列着了。 */
export function admissionClosureNote({ outcome, closure }: AdmissionClosureResponseBody): { done: boolean; title: string } {
  switch (outcome) {
    case 'CLOSED':
      return { done: true, title: '收起来了，不再列在「货走不了」里' };
    case 'ALREADY_CLOSED':
      return { done: true, title: `已经有人收过了，这次写的没有记下${closure ? `。${formatInstant(closure.closedAt)} 写的是：${closure.reason}` : ''}` };
    case 'NOTHING_TO_CLOSE':
      return { done: true, title: '这次检查是过了的，不用收' };
    case 'JUDGEMENT_NOT_FOUND':
      return { done: false, title: '这次检查不在册上，刷新后再试' };
    case 'UNREADABLE':
      return { done: false, title: '放行检查这会儿读不到，过一会儿再试' };
    case 'NOT_ACCEPTED':
      return { done: false, title: '没有记下：缘故没写、太长，或带有看不见的字符' };
    default:
      return { done: false, title: `没有记下（${String(outcome)}）` };
  }
}
