// 商业版本目录行上「状态」与「有效期」两格怎么说（服务产品、客户合同、供应商协议、授权规则、客户服务规则、接受前财务控制）。
//
// 收尾不改发布时登的区间，后继截止与退役是册上另记的两件事。只照登的区间写，截止或退役过的旧版会照旧显示「持续有效」，和
// 状态对不上，人会以为两版同时在用。所以终点取最早的那个，并说是哪一种收尾。
// 在不在用由服务端按读取时刻答（状态），这里不另算；只在服务端答「已到期」而这一版是被后继截止的时候，把词说准成「已截止」。
//
// 纯函数，node:test 直接跑。

import { periodText, startLabel } from './agreement-period';

export interface VersionClosureFacts {
  selectionEndsAt?: string;
  retiredAt?: string;
}

/** 从哪天到哪天；零点到期的写前一天，含当天。 */
export const periodWords = (startsAt: string, endsAt?: string) => (endsAt ? periodText(startsAt, endsAt) : startLabel(startsAt) + ' 起，长期有效');

/** 起点到最早的那个终点；终点是收尾截出来的，后面说是哪一种。 */
export function versionPeriodText(startsAt: string, endsAt: string | undefined, closure: VersionClosureFacts): string {
  const ends = [
    { at: closure.retiredAt, note: '，已退役' },
    { at: closure.selectionEndsAt, note: '，后继截止' },
    { at: endsAt, note: '' },
  ].filter((end): end is { at: string; note: string } => end.at !== undefined && !Number.isNaN(Date.parse(end.at)));
  if (ends.length === 0) return periodWords(startsAt, endsAt);
  const earliest = ends.reduce((held, end) => (Date.parse(end.at) < Date.parse(held.at) ? end : held));
  return periodWords(startsAt, earliest.at) + earliest.note;
}

/** 目录上显示的状态码：服务端答的那个，被后继截止而走到终点的说「已截止」。 */
export function versionStanding(row: { status: string; selectionEndsAt?: string }): string {
  return row.status === 'EXPIRED' && row.selectionEndsAt !== undefined ? 'CUT_OFF' : row.status;
}

/** 这一版在册上的范围：收尾、认同一对象的各版都按它。接单规则包的正文另有自己的适用范围，占着 `scope`，版本的那一个在 `versionScope`。 */
export const versionScopeOf = (row: { scope?: string; versionScope?: string }) => row.versionScope ?? row.scope;
