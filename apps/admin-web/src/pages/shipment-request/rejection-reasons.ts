// 已拒绝的运单为什么被拒：读面带回的没过的检查与主动拒绝原因，示成几句人话。拒绝是终局，不说原因客服就只能翻库。
// 认得的原因码译成中文，认不得的照原码——页面落后于服务端时宁可露出原码。

import { checkGroupLabels } from '../party/acceptance-rule-package-form';
import type { DecisionRecord } from './api';
import { parcelNoOf } from './ref-no';

const checkReasonWords: Record<string, string> = {
  REACHABILITY_UNREACHABLE: '收件地不在我们的网络能送到的范围（路线不可达）',
  FINANCIAL_CONTROL_RESTRICTED: '受理前财务控制不放行',
  PARCEL_OUTSIDE_ACCEPTANCE_BASELINE: '这一件不在受理时的成员里',
};

/** 一条拒绝原因一句；接受、或拒绝上没带任何原因时为空。 */
export function rejectionReasonsOf(decision: DecisionRecord | undefined): string[] {
  if (!decision || decision.kind !== 'REJECTED') return [];
  const lines = (decision.failedChecks ?? []).map((check) => {
    const group = checkGroupLabels[check.group] ?? check.group;
    const reason = check.reason ? checkReasonWords[check.reason] ?? check.reason : '没通过';
    return check.parcel ? `${group}：${reason}（包裹 ${parcelNoOf(check.parcel)}）` : `${group}：${reason}`;
  });
  if (decision.activeRejectionReason) lines.push(`人工拒绝：${decision.activeRejectionReason}`);
  return lines;
}
