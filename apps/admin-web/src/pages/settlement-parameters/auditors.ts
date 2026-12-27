// 供应商账单的审核人（纯逻辑，node:test 直接跑）。
//
// 登的是一位操作者「发行方#账号标识」：审核时后端拿点下通过或拒绝的那位比它，不是他就不收。早先登成角色名或工号的行比不了任何
// 人，要按操作者重登一条换掉。所以审核人从操作者名册里挑，不让手写；持审核授予的排前面，没持的照样能选，授予可以后补。

import { operatorSubjectOf, type OperatorNames } from '../operator-access/operator-names';
import { supplierBillAuditDecision } from '../operator-grants';

/** 登的是不是一位操作者：井号前后都不空。与后端审核人标识的判法同一条。 */
export function isOperatorAuditor(value: string | undefined): boolean {
  if (!value) return false;
  const mark = value.lastIndexOf('#');
  return mark > 0 && mark < value.length - 1;
}

/** 名册里一位操作者在这里用得到的几格。 */
export interface AuditorCandidate {
  issuer: string;
  subject: string;
  name?: string;
  grants: ReadonlyArray<{ decisionKind?: string; effectiveStartsAt?: string; effectiveEndsAt?: string; revocation?: unknown }>;
}
export interface AuditorOption {
  value: string;
  label: string;
  /** 持着审核授予；名册没读到、只有姓名时是 undefined。 */
  granted?: boolean;
}
const holdsAuditGrant = ({ grants }: AuditorCandidate, at: number): boolean =>
  grants.some(
    ({ decisionKind, revocation, effectiveStartsAt, effectiveEndsAt }) =>
      decisionKind === supplierBillAuditDecision && !revocation && (!effectiveStartsAt || Date.parse(effectiveStartsAt) <= at) && (!effectiveEndsAt || Date.parse(effectiveEndsAt) > at),
  );
/** 名册上的人当审核人的候选，持授予的在前。 */
export const auditorOptionsOf = (candidates: readonly AuditorCandidate[], now: Date = new Date()): AuditorOption[] =>
  candidates
    .map((each) => ({ value: `${each.issuer}#${each.subject}`, label: each.name ?? each.subject, granted: holdsAuditGrant(each, now.getTime()) }))
    .sort((a, b) => Number(b.granted) - Number(a.granted) || a.label.localeCompare(b.label, 'zh-CN'));
/** 读不到名册（没有查阅操作者的授予）时退一步：登了姓名的那些人。 */
export const auditorOptionsOfNames = (names: OperatorNames): AuditorOption[] => [...names].map(([value, label]) => ({ value, label }));

/** 操作者示姓名，没登姓名示账号标识；旧行原样示。 */
export const auditorText = (value: string | undefined, names: OperatorNames): string => (!value ? '—' : isOperatorAuditor(value) ? (names.get(value) ?? operatorSubjectOf(value)) : value);
