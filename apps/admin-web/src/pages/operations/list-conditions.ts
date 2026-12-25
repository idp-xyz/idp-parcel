// 外部轨迹时间确认页的列表条件（票 catalogue-read-pagination-rollout/14）：检索框下推成 `q`，状态胶囊能下推的
// 下推成读口点名的筛选维；下推不了的——读口派生、不是筛选维的状态词——留成只筛本页的胶囊，页面在胶囊旁字面写明。
// 单独成模块、不依赖 React：条件拼没拼对，拿 node:test 就能钉住。

import type { WorkbenchChip } from '../../templates';
import type { CatalogueConditions } from '../catalogue-query';
import { effectiveBasisLabels } from './effective-time-judgment';

export const allStatuses = 'ALL';

/** 一册的状态胶囊下推到读口的哪一维；labels 的键即该维词表里的词——读口不认的词整问答 400，所以胶囊只出这几格。 */
export interface PushedStatus {
  dimension: string;
  labels: Readonly<Record<string, string>>;
}

/** 外部轨迹的确认方式按 effectiveBasis（ports.ExternalTrackingFactPages）。 */
export const effectiveBasisStatus: PushedStatus = { dimension: 'effectiveBasis', labels: effectiveBasisLabels };

/** 下推的胶囊落成哪一维：选了「全部」或这一册没有可下推的维时，这一维缺席。 */
export function pushedStatusFilters(pushed: PushedStatus | undefined, status: string): Record<string, readonly string[]> {
  return pushed && status !== allStatuses ? { [pushed.dimension]: [status] } : {};
}

/** 检索词、下推的状态胶囊与本册别的筛选维拼成一问的条件；选择器由各读口的 *Conditions 加上。 */
export function reviewListConditions(
  keyword: string,
  pushed: PushedStatus | undefined,
  status: string,
  filters: Readonly<Record<string, readonly string[]>> = {},
): Omit<CatalogueConditions, 'selectors'> {
  return { q: keyword, filters: { ...filters, ...pushedStatusFilters(pushed, status) } };
}

/** 下推的胶囊：「全部」加词表各词。不带计数——读口分页时到手的只是一页，页上的数不是总数。 */
export function pushedStatusChips(pushed: PushedStatus, status: string, onPick: (status: string) => void): WorkbenchChip[] {
  return [
    { id: allStatuses, label: '全部', active: status === allStatuses, onClick: () => onPick(allStatuses) },
    ...Object.entries(pushed.labels).map(([code, label]) => ({
      id: code,
      label,
      active: status === code,
      onClick: () => onPick(status === code ? allStatuses : code),
    })),
  ];
}

/**
 * 只筛本页的胶囊：词取这一页上出现过的，选中的那一格翻到没有它的页也留着、好点掉。同样不带计数。字面的「只筛本页」由页面摆在胶囊旁
 * （visibility/page-only 的 PageOnlyNote），这里不往每格里塞。
 */
export function pageStatusChips(labelsOnPage: readonly string[], status: string, onPick: (status: string) => void): WorkbenchChip[] {
  const labels = [...new Set(labelsOnPage.filter((label) => label !== ''))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  if (status !== allStatuses && !labels.includes(status)) labels.push(status);
  return [
    { id: allStatuses, label: '全部', active: status === allStatuses, onClick: () => onPick(allStatuses) },
    ...labels.map((label) => ({
      id: label,
      label,
      active: status === label,
      onClick: () => onPick(status === label ? allStatuses : label),
    })),
  ];
}
