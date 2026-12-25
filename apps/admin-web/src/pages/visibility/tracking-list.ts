// 一件包裹的追踪投影怎么读成先后几步。node:test 钉着。

import type { ProjectionEntryRecord } from './api';

/**
 * 当前有效条目 = 未被同投影内任何条目指名为前身的条目。替代关系只在同一源上下文、同一事实引用的版本之间成立
 * （CONTEXT「来源事实替代关系」），判据据此取 (source, fact, 版本) 三段；被替代条目继续在场是为可追溯，各维度与里程碑
 * 只由当前有效条目派生（CONTEXT「追踪投影与里程碑」）。
 */
export function currentEffectiveEntries(entries: readonly ProjectionEntryRecord[]): ProjectionEntryRecord[] {
  const superseded = new Set(
    entries.filter((entry) => entry.supersedes).map((entry) => `${entry.source}\u0000${entry.fact}\u0000${entry.supersedes}`),
  );
  return entries.filter((entry) => !superseded.has(`${entry.source}\u0000${entry.fact}\u0000${entry.factVersion}`));
}

/**
 * 货经过的每一步，新的在上；更正过的只留新的那一条。照业务发生时间排，不照条目在投影里的先后：派生侧把迟到的事实追加在末尾，
 * 事后补录的承运商轨迹发生在签收之前、却排在签收之后，按位置取就会把它当成最后一步。同时刻的，后登进来的在上。
 */
export function timelineOf(entries: readonly ProjectionEntryRecord[]): ProjectionEntryRecord[] {
  return currentEffectiveEntries(entries)
    .map((entry, index) => ({ entry, index, at: Date.parse(entry.occurredAt) }))
    .sort((a, b) => b.at - a.at || b.index - a.index)
    .map(({ entry }) => entry);
}
