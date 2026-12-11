import { formatInstant } from '../catalogue-view';
import type { StageReviewDeviation, StageReviewRecord } from './api';

// 阶段评审册的三组封闭码在页上的读法。词取 internal/pilotgovernance/domain 的 stage_review.go 头注与 dox 上下文文件的原词：
// 执行阶段四格、结论 `Go` / `No-Go` 两值、No-Go 处理方式四值。读口出的是码，没收录的码原样显示——不认识就照实给人看，
// 不猜一个译法。

const stageLabels: Record<string, string> = {
  NOT_YET_IN_EXECUTION: '尚未进入执行阶段',
  HISTORICAL_REPLAY: '历史回放',
  SHADOW_RUN: '影子运行',
  LIMITED_PRODUCTION: '限量生产',
};

const verdictLabels: Record<string, string> = {
  GO: 'Go',
  NO_GO: 'No-Go',
};

const dispositionLabels: Record<string, string> = {
  KEEP_CURRENT_SCOPE: '保持当前范围',
  SUSPEND_NEW_ADMISSION: '暂停新准入',
  FIX_AND_REASSESS: '修复后重评',
  OBJECT_LEVEL_TAKEOVER: '对象级接管',
};

const optionsOf = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

/** 提议阶段评审的表单里三组封闭码的选项，次序同上。 */
export const stageOptions = optionsOf(stageLabels);
export const verdictOptions = optionsOf(verdictLabels);
export const dispositionOptions = optionsOf(dispositionLabels);

export function stageLabel(code: string): string {
  return stageLabels[code] ?? code;
}

/** 结论本身的词：`Go` / `No-Go`。 */
export function verdictLabel(code: string): string {
  return verdictLabels[code] ?? code;
}

/** No-Go 的处理方式的词。 */
export function dispositionLabel(code: string): string {
  return dispositionLabels[code] ?? code;
}

/** 结论一格：No-Go 带上处理方式（它必须显式写明，系统不代推）；Go 不带处理方式。 */
export function verdictText(review: Pick<StageReviewRecord, 'verdict' | 'disposition'>): string {
  const verdict = verdictLabels[review.verdict] ?? review.verdict;
  if (review.disposition === undefined) return verdict;
  return `${verdict} · ${dispositionLabels[review.disposition] ?? review.disposition}`;
}

/** 保留偏差一件一行，六件照登：范围、控制、责任人、关闭期限、残余风险、接受引用。 */
export function deviationLine(deviation: StageReviewDeviation): string {
  return `${deviation.scope}：${deviation.control}；责任人 ${deviation.owner}；${formatInstant(deviation.closeBy)} 前关闭；残余风险 ${deviation.residualRisk}；接受引用 ${deviation.acceptanceRef}`;
}

/** 没有保留偏差时说「无」：No-Go 不得保留偏差，Go 也可以一件不留，留白读起来像数据缺件。 */
export function deviationLines(review: Pick<StageReviewRecord, 'deviations'>): string[] {
  return review.deviations.length === 0 ? ['无'] : review.deviations.map(deviationLine);
}
