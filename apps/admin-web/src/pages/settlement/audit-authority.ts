// 审核授权登的审核人（纯 TypeScript，node:test 直接测）。
//
// 审核授权给的是人：登的是操作者标识「发行方#sub」，审核时后端拿点下通过或拒绝的那位比它，不是他就答「不是审核人」。早先登成
// 角色名或工号的行比不了任何人，审核停在未决、要按操作者重登一条，重登换掉旧行。所以表单里的审核人从操作者名册里挑、示姓名，
// 不让手写；持审核应付授予的排前面。没持授予的照样能选——授予可以后补，只是补上之前他点不了审核。

import type { GuidedFormDefinition, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { operatorSubjectOf, type OperatorNames } from '../operator-access/operator-names';
import { supplierBillAuditDecision } from '../operator-grants';

/** 审核授权那本册的标识，与结算参数登记口的 register 同词。 */
export const auditAuthorityRegister = 'supplier-audit-authority';

const auditorPath = 'auditorId';

/** 这一格登的是不是一位操作者：井号前后都不空。与后端审核人标识的判法同一条。 */
export function isOperatorAuditor(value: string | undefined): boolean {
  if (!value) return false;
  const mark = value.lastIndexOf('#');
  return mark > 0 && mark < value.length - 1;
}

/** 册上一行登的不是操作者时，在那一行旁边说的话；审核口答的也是这一句。 */
export const nonOperatorAuditorNote = '审核授权登的不是操作者，按操作者重登一条';

/** 名册里一位操作者在这里用得到的几格。 */
export interface AuditorCandidate {
  issuer: string;
  subject: string;
  name?: string;
  grants: ReadonlyArray<{ decisionKind?: string; effectiveStartsAt?: string; effectiveEndsAt?: string; revocation?: unknown }>;
}

function holdsAuditGrant(candidate: AuditorCandidate, now: Date): boolean {
  const at = now.getTime();
  return candidate.grants.some(
    (grant) =>
      grant.decisionKind === supplierBillAuditDecision &&
      !grant.revocation &&
      (!grant.effectiveStartsAt || Date.parse(grant.effectiveStartsAt) <= at) &&
      (!grant.effectiveEndsAt || Date.parse(grant.effectiveEndsAt) > at),
  );
}

/** 名册上的人摆成审核人的候选：值是「发行方#sub」，示姓名（没登示 sub）；持审核应付授予的在前，其余注明没持。 */
export function auditorOptionsOf(candidates: readonly AuditorCandidate[], now: Date = new Date()): GuidedSelectOption[] {
  const held: GuidedSelectOption[] = [];
  const others: GuidedSelectOption[] = [];
  for (const candidate of candidates) {
    const value = `${candidate.issuer}#${candidate.subject}`;
    const name = candidate.name ?? candidate.subject;
    if (holdsAuditGrant(candidate, now)) held.push({ value, label: name });
    else others.push({ value, label: `${name}（还没持审核应付授予）` });
  }
  return [...held, ...others];
}

/** 读不到名册（没有查阅操作者的授予）时退一步：登了姓名的那些人。授予看不到，不注。 */
export function auditorOptionsOfNames(names: OperatorNames): GuidedSelectOption[] {
  return [...names].map(([operator, name]) => ({ value: operator, label: name }));
}

/**
 * 审核授权那张表单：有候选就把审核人换成下拉；一个候选都没有（名册与姓名都没读到）仍是文本格，提示照「发行方#账号标识」写——
 * 写错了后端答格式不对，不会登上一个比不了的人。
 */
export function auditAuthorityFormWith(form: GuidedFormDefinition, options: readonly GuidedSelectOption[]): GuidedFormDefinition {
  return {
    ...form,
    fields: form.fields.map((field) => {
      if (field.path !== auditorPath) return field;
      if (options.length === 0) {
        return { ...field, kind: 'text', hint: '读不到操作者名册：照「发行方#账号标识」写这位审核人；登的是这个人，审核时比的是点下提交的那位' };
      }
      return { ...field, kind: 'select', options, hint: '从操作者里挑；通过与拒绝只由这个人提交' };
    }),
  };
}

/** 审核人那一格在册上示成什么：操作者示姓名或 sub，旧行原样示。 */
export function auditorCellText(value: string | undefined, names: OperatorNames): string {
  if (!value) return '—';
  if (!isOperatorAuditor(value)) return value;
  return names.get(value) ?? operatorSubjectOf(value);
}
