// 「重新检查」一次之后对人说什么（纯函数，node:test 直接跑）。问的是当时那一次动作，不是此刻再做一次：过了就不再列为卡关，没过就说
// 现在卡在什么上。

import type { AdmissionRejudgementResponseBody } from './api';
import { labelFor } from '../../vocabulary/status';

export interface AdmissionRejudgementNote {
  tone: 'success' | 'info' | 'error';
  title: string;
}

export function admissionRejudgementNote(object: string, body: AdmissionRejudgementResponseBody): AdmissionRejudgementNote {
  switch (body.outcome) {
    case 'REJUDGED':
      return body.admits
        ? { tone: 'success', title: `${object} 这次检查通过了，这一项不再列为卡关` }
        : { tone: 'info', title: `${object} 还没过，现在的结论是「${labelFor(body.answer ?? '')}」，原因看逐项检查` };
    case 'UNCHANGED':
      // 过了却同册上早先的一份：清单按最晚记下的那一份列，这一行不会走，照实说，不说成已离开。
      return body.admits
        ? { tone: 'info', title: `${object} 这次检查通过了，但册上还有一份更晚的没过记录，先照那一份列着；不用再处理就点「了结」` }
        : { tone: 'info', title: `${object} 还没过，结论是「${labelFor(body.answer ?? '')}」，和册上已有的一份相同，原因看逐项检查` };
    case 'JUDGEMENT_NOT_FOUND':
      return { tone: 'error', title: `${object} 的这份放行检查不在册上，没有重新检查。请刷新后再试` };
    case 'UNREADABLE':
      return { tone: 'error', title: `${object} 没有检查成：有一本登记册此刻读不到（${body.unreadableReason ?? '未指明'}）。请稍后再试` };
    default:
      return { tone: 'error', title: `${object} 没有检查成（${body.outcome}）` };
  }
}
