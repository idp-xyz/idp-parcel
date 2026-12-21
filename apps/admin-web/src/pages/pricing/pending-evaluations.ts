// 现行数值表上方「挂起评价数」那一句的判读（ADR-0105 Decision 五；票 pricing-reference-series-operations/05 第 2 项）。
//
// 与现行数值的判读（series-values）同一条理由放进纯函数：要钉的是**「没问到」与「真零」不得折成同一个 0**——
// 那一句里一个 0 会被读成「今天没有评价被挂起」，而 403 / 传输故障 / 还没回来时它其实是「今天没问到」。
// 组件只负责摆。

import { accessRefusalHeadline, isOperatorRefusal, type AccessRefusalKind } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import type { PendingSeriesEvaluationsResponseBody } from './api';

/**
 * 三种答案。**三种不是两种**：
 *
 * - `unasked`——请求还没回来。不摆数字，也不摆 0。
 * - `unavailable`——问了但没得到答案（接入那一格 / 服务端无法作答 / 传输故障）。同样不摆 0；`reason`
 *   分开，因为续办动作不同：未配置去登记接入渠道，需要登录去重新登录，没有授予去登记授予，其余是故障。
 * - `counted`——服务端作答了。`total` 为 0 时才是真零，措辞才允许说「没有」。
 */
export type PendingEvaluationsCell =
  | { state: 'unasked' }
  | { state: 'unavailable'; reason: AccessRefusalKind | 'failed' }
  | {
      state: 'counted';
      asOf: string;
      total: number;
      byKind: { kind: string; evaluationCount: number }[];
    };

export function pendingEvaluationsCellOf(
  answer: ApiResult<PendingSeriesEvaluationsResponseBody> | null,
): PendingEvaluationsCell {
  if (answer === null) return { state: 'unasked' };
  if (answer.kind === 'unconfigured' || isOperatorRefusal(answer)) {
    return { state: 'unavailable', reason: answer.kind };
  }
  if (answer.kind !== 'outcome') return { state: 'unavailable', reason: 'failed' };
  const byKind = answer.body.counts.map((count) => ({
    kind: count.kind,
    evaluationCount: count.evaluationCount,
  }));
  return {
    state: 'counted',
    asOf: answer.body.asOf,
    // 服务端按种类 COUNT(DISTINCT evaluation_id)；一份评价可能同时挂在两种序列上，各种类之和因此
    // 可能大于评价总数。这里的 total 如实是各种类之和，措辞里说「按种类计」而不说「共几份评价」。
    total: byKind.reduce((sum, count) => sum + count.evaluationCount, 0),
    byKind,
  };
}

/** 三种答案三句话；只有 `counted` 且真零那一句允许说「没有」。 */
export function pendingEvaluationsNote(cell: PendingEvaluationsCell): string {
  switch (cell.state) {
    case 'unasked':
      return `${PENDING_LEAD}：正在查。`;
    case 'unavailable':
      if (cell.reason === 'unconfigured') {
        return `${PENDING_LEAD}：没查到，访问通道尚未配置（403）。这是今天没问到，不是零条。`;
      }
      if (cell.reason === 'failed') return `${PENDING_LEAD}：没查到，稍后刷新再看。这是今天没问到，不是零条。`;
      return `${PENDING_LEAD}：没查到，${accessRefusalHeadline(cell.reason)}。这是今天没问到，不是零条。`;
    case 'counted':
      return cell.total === 0 ? `${PENDING_LEAD}：没有。` : `${PENDING_LEAD}：${cell.total} 条，按种类：`;
  }
}

// 一线叫法：评价 → 计费，「因序列未解析而挂起」→ 缺数值暂未算出。
const PENDING_LEAD = '因缺汇率或费率而暂未算出的计费';
