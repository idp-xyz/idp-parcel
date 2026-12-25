// 「再查一次」以后对人说什么（纯函数，node:test 直接跑）。问的是当时要走的那一次，不是此刻再走一次：过了就不再列在「货走不了」里，
// 没过就说现在卡在什么上。

import type { AdmissionRejudgementResponseBody } from './api';
import { labelFor } from '../../vocabulary/status';

export interface AdmissionRejudgementNote {
  tone: 'success' | 'info' | 'error';
  title: string;
}

export function admissionRejudgementNote(goods: string, body: AdmissionRejudgementResponseBody): AdmissionRejudgementNote {
  switch (body.outcome) {
    case 'REJUDGED':
      return body.admits ? { tone: 'success', title: `${goods} 查过了，能走了` } : { tone: 'info', title: `${goods} 还走不了：${labelFor(body.answer ?? '')}，缘故看右边一项项查的` };
    case 'UNCHANGED':
      // 过了却同册上早先的一份：清单按最晚记下的那一份列，这一行不会走，照实说，不说成已离开。
      return body.admits
        ? { tone: 'info', title: `${goods} 这次查过了，但册上还有一次更晚的没过，先照那一次列着；不用再管就点「不用管了」` }
        : { tone: 'info', title: `${goods} 还走不了，和上次查的一样：${labelFor(body.answer ?? '')}` };
    case 'JUDGEMENT_NOT_FOUND':
      return { tone: 'error', title: `${goods} 的这次检查不在册上，没有查。刷新后再试` };
    case 'UNREADABLE':
      return { tone: 'error', title: `${goods} 没有查成：有一本册这会儿读不到，过一会儿再试` };
    default:
      return { tone: 'error', title: `${goods} 没有查成（${String(body.outcome)}）` };
  }
}
