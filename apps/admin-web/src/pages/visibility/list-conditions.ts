// 索赔、赔付、追偿各列表的查询条件（票 catalogue-read-pagination-rollout/14；契约 ADR-0144 决定三、四）：屏上的检索词、
// 状态胶囊与表头先后换成读口的条件，读口点名的维下推，不在答回来的那一页上再筛再排。各册点名了哪些维只在
// internal/visibilityexception/ports 的 catalogue_pages.go 一处，这里照它取名、不另造——发了没点名的键，整个请求答 400。
// 纯函数，node:test 钉着；页面只负责摆。

import type { WorkbenchSort } from '../../templates/workbench';
import type { CatalogueConditions } from '../catalogue-query';
import { claimsRecoveryConditions, type ClaimsRecoveryConditions } from './case-api';
import { claimStagesAwaitingUs, claimsAwaitingUs, type ClaimStageFilter } from './claim-stages';
import { everyProgress, progressAwaitingPayment, progressToPay, type CompensationFilter } from './claims-address';
import { everyRecoveryStage, recoveriesAwaitingUs, recoveryStagesAwaitingUs, type RecoveryStageFilter } from './recovery-stages';

/** 状态胶囊「全部」的 id：不带状态一维。 */
export const allStatuses = 'ALL';

/**
 * 表头排序态 → 读口的 `sort`。缺省序（读口不带 sort 时的次序）不写进查询串，不带检索的第一页因此是裸路径；其余按列换成读口的
 * 维名，倒序加 `-`。没有对应维的列不该给 sortKey——查不到就当缺省序。
 */
export function workbenchSortParam(
  sort: WorkbenchSort,
  fields: Readonly<Record<string, string>>,
  defaultSort: WorkbenchSort,
): string | undefined {
  const field = fields[sort.key];
  if (field === undefined || (sort.key === defaultSort.key && sort.dir === defaultSort.dir)) return undefined;
  return sort.dir === 1 ? field : `-${field}`;
}

// —— 客户索赔（ports.ClaimItemPages）——

export const defaultClaimSort: WorkbenchSort = { key: 'submitted', dir: -1 };

/** 走到哪一步下推成 stage 一维；提出时间可排。 */
export function claimItemConditions(keyword: string, stage: ClaimStageFilter, sort: WorkbenchSort): ClaimsRecoveryConditions<'claim-item'> {
  return claimsRecoveryConditions('claim-item', {
    q: keyword,
    filters: stage === allStatuses ? {} : { stage: stage === claimsAwaitingUs ? claimStagesAwaitingUs : [stage] },
    sort: workbenchSortParam(sort, { submitted: 'submittedAt' }, defaultClaimSort),
  });
}

// —— 赔付（settlement-accounting 的 ports.ClaimCompensationPages）——

export const defaultCompensationSort: WorkbenchSort = { key: 'decided', dir: -1 };

/** 走到哪下推成 progress 一维，「要付的」展开成还没付清的几个词；核定时间可排。 */
export function compensationConditions(keyword: string, progress: CompensationFilter, sort: WorkbenchSort): CatalogueConditions {
  return {
    q: keyword,
    filters: progress === everyProgress ? {} : { progress: progress === progressToPay ? progressAwaitingPayment : [progress] },
    sort: workbenchSortParam(sort, { decided: 'decidedAt' }, defaultCompensationSort),
  };
}

// —— 追偿（ports.RecoveryMatterPages）——

export const defaultRecoverySort: WorkbenchSort = { key: 'opened', dir: -1 };

/** 走到哪一步下推成 stage 一维；立项时间可排。期限不可排：读口上它是算出来的。 */
export function recoveryMatterConditions(keyword: string, stage: RecoveryStageFilter, sort: WorkbenchSort): ClaimsRecoveryConditions<'recovery-matter'> {
  return claimsRecoveryConditions('recovery-matter', {
    q: keyword,
    filters: stage === everyRecoveryStage ? {} : { stage: stage === recoveriesAwaitingUs ? recoveryStagesAwaitingUs : [stage] },
    sort: workbenchSortParam(sort, { opened: 'openedAt' }, defaultRecoverySort),
  });
}
