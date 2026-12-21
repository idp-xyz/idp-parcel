// 参考序列目录的收窄，两种都下推到读口（ADR-0144；收哪些键见 ports.ReferenceSeriesPages）。
//
// 两种收窄是两种东西，所以是两个参数而不是一个搜索词：
//
// - `focus` 是「只看这条序列」，按（标识 + 种类）**精确**取：落到 seriesId 与 kind 两个筛选维。它由现行数值那一签上点「各版本」触发，
//   目的是让这条序列的各版本与行上的「复核」按钮收到眼前；`null` 是没选，不是选了空串。键带种类是因为覆盖读口的行键就是
//   （标识 + 种类）——版本表没有把一条标识钉死在一个种类上，同标识两种类各出一行是照实转写；只按标识只看会把后端刻意分开的
//   两行又折回一行。
// - `keyword` 是搜索框里的词，落到 q：不分大小写的包含匹配，扫标识 / 来源 / 登记责任方三格。
//
// 若把只看做成往搜索框里填标识，前缀同名的兄弟序列（`SYN-PRC-FUEL` 与 `SYN-PRC-FUEL-WEEKLY`）会一起出现，而看的人以为自己
// 只看着一条——这与本仓反复记的「两种状态长同一张脸」同族，所以在类型上就分开。两者叠加而不是二选一（筛选维与 q 之间为且）：
// 只看之内还能按责任方再筛。

import type { CatalogueConditions } from '../catalogue-query';

/** 覆盖读口一行的键：标识 + 种类。 */
export interface SeriesKey {
  seriesId: string;
  kind: string;
}

export interface SeriesNarrowing {
  focus: SeriesKey | null;
  keyword: string;
}

export function sameSeries(a: SeriesKey, b: SeriesKey): boolean {
  return a.seriesId === b.seriesId && a.kind === b.kind;
}

export function seriesConditions({ focus, keyword }: SeriesNarrowing): CatalogueConditions {
  if (focus === null) return { q: keyword };
  return { q: keyword, filters: { seriesId: [focus.seriesId], kind: [focus.kind] } };
}
