// 停着的计费的运营续办：从「待处理」的一行装续办请求，把续办的答案说成人话。纯 TypeScript，node:test 直接测。

import type { EvaluationResumeRequest, EvaluationResumeResponseBody } from './api';
import { stallCauseText, stallSourceLabels, type SettlementParameterRow } from './parameters';

export type ResumeRequestResult = { kind: 'ready'; request: EvaluationResumeRequest } | { kind: 'incomplete'; reason: string };

/** 客户费用那两支点名运单，供应商成本那两支点名一版发生项。 */
export function resumeRequestOf(row: SettlementParameterRow, reference: string): ResumeRequestResult {
  const resumeReference = reference.trim();
  if (resumeReference === '') return { kind: 'incomplete', reason: '填续办引用：同一个引用再交是重放，不会重复续办' };
  const subject = row.fields.subject ?? '';
  if (subject === '') return { kind: 'incomplete', reason: '这一行没有运单或发生项' };
  const source = row.fields.source ?? '';
  if (source.startsWith('SELL_')) return { kind: 'ready', request: { direction: 'SELL', parcel: subject, resumeReference } };
  if (source.startsWith('BUY_')) {
    const occurrenceVersion = row.fields.occurrenceVersion ?? '';
    if (occurrenceVersion === '') return { kind: 'incomplete', reason: '这一行没带发生项版本，刷新后再试' };
    return { kind: 'ready', request: { direction: 'BUY', occurrence: subject, occurrenceVersion, resumeReference } };
  }
  return { kind: 'incomplete', reason: `认不出这一行停在哪一支（${source}）` };
}

/** 补登对应参数时会自己续办的停因：这几种在这里续办只是兜底（登记时信没推到）。 */
const resolvedByRegistration = new Set([
  'SELL_BILLING_MOMENT_NOT_ADOPTED',
  'SELL_BILLING_MOMENT_SCOPE_ABSENT',
  'SETTLEMENT_ACCOUNT_NOT_REGISTERED',
  'OCCURRENCE_REASON_NOT_REGISTERED',
  'FEE_ITEM_NOT_REGISTERED',
  'FEE_ITEM_MAPPING_INCOMPLETE',
  'REWEIGH_ADJUSTMENT_NOT_ADOPTED',
]);

/** 这一件什么时候该来续办。续办不登任何参数：缺的没补上，只会照实再停一次。 */
export function resumeAdvice(cause: string | undefined): string {
  if (cause === 'SETTLEMENT_POLICY_NOT_ADOPTED') {
    return '结算政策要在客户合同上采用；只续办解不开，会照样再停一次。';
  }
  if (cause !== undefined && resolvedByRegistration.has(cause)) {
    return '补登对应的结算参数之后会自己续办；只在已经补登、这一件却还停着时才来这里续办。';
  }
  return '缺的不在结算参数里（运单归属、计价要用的重量或地址、价卡、代码修复这类）。确认那一边已经补好再续办；没补好，续办只会照实再停一次。';
}

export const resumeResultLabels: Record<string, string> = {
  RESUMED: '已续办，发出了新的计价请求',
  STILL_STALLED: '又停下了',
  ALREADY_RESUMED: '早已续办过',
  NOT_WAITING: '不在等续办（凭这个续办引用办过，或已没有停因）',
  CLOSED: '这一拍本就不计费，已关闭',
  NOT_ACCEPTED: '记下的输入重跑时被拒收，请联系系统管理员',
  UNDECIDED: '依赖答不出，整笔已撤回',
};

export interface ResumeAnswerNote {
  tone: 'answered' | 'refused';
  headline: string;
  details: string[];
}

export function describeResumeAnswer(body: EvaluationResumeResponseBody): ResumeAnswerNote {
  if (body.outcome === 'OPERATOR_RESUME_NOT_ACCEPTED') {
    return { tone: 'refused', headline: '没有受理：方向与点名对不上，或没有续办引用', details: [] };
  }
  if (body.items.length === 0) {
    return { tone: 'answered', headline: '没有在等的：这一件已不停着，或凭这个续办引用都续办过了', details: [] };
  }
  const details = body.items.map((item) => {
    const where = `${stallSourceLabels[item.kind] ?? item.kind}（${stallCauseText(item.cause)}）`;
    const result = resumeResultLabels[item.result] ?? item.result;
    const still = item.stillStalledOn ? `，仍停在「${stallCauseText(item.stillStalledOn)}」` : '';
    return `${where}：${result}${still}`;
  });
  return { tone: 'answered', headline: `续办了 ${body.items.length} 件`, details };
}
