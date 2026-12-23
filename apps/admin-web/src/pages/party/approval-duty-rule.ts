// 审批规则（领域里叫审批职责规则）：录入的人与批准的人要不要是不同的人、批准的人要不要另持一格授予。一家公司一条，
// 登了之后服务产品、客户合同、供应商协议与各册商业规则的发布稿才批得了；没登时批准口答未配置，谁也批不了。
//
// 登记只对持操作者接入管理授予的人开：规则约束的正是持登记册配置写的人，不让被约束的人自己定。读回有两面——管它的人在
// 「审批规则」里读，录入与批准的人在「审批与发布」里读，形状相同。本文件是接口与叫法，纯 TypeScript，node:test 直接测。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

export interface ApprovalDutyRuleRecord {
  dedicated?: boolean;
  requiresDistinctSubjects: boolean;
  /** 批准的人另须持有的那一格授予；缺席即不另外要求。 */
  requiredApproverLevel?: string;
  registeredAt: string;
  /** 登记人「发行方#sub」；缺席即这一条是实施方用受控命令登的，没有操作者。 */
  registeredBy?: string;
}

export interface ApprovalDutyRuleReadBody {
  outcome: 'APPROVAL_DUTY_RULE_READ';
  registered: boolean;
  rule?: ApprovalDutyRuleRecord;
  /** 登记时可以要求的授予，由服务端给；页面据它摆选项，不抄第二份。 */
  approverLevels: string[];
}

export interface ApprovalDutyRuleRegistrationBody {
  outcome: string;
  /** 登记之后册上的那一条；重放与冲突时是原先那一条。 */
  rule?: ApprovalDutyRuleRecord;
}

/** 录入与批准的人读：守口是主数据与运营查阅读。 */
export function readApprovalDutyRule(): Promise<ApiResult<ApprovalDutyRuleReadBody>> {
  return exchangeMasterData<ApprovalDutyRuleReadBody>('/commercial-approval-duty-rule');
}

/** 管这条规则的人读：守口是操作者接入管理，不要求他另持查阅读。 */
export function readApprovalDutyRuleForAdministration(): Promise<ApiResult<ApprovalDutyRuleReadBody>> {
  return exchangeMasterData<ApprovalDutyRuleReadBody>('/commercial-approval-duty-rule-administration');
}

/** 提交和批准要不要是两个人。没读到、没登记时当要：把自己交的排给自己批，点了也批不下来。 */
export function approverMustDiffer(answer: ApiResult<ApprovalDutyRuleReadBody> | null): boolean {
  return answer?.kind !== 'outcome' || answer.body.rule?.requiresDistinctSubjects !== false;
}

export interface ApprovalDutyRulePayload {
  requiresDistinctSubjects: boolean;
  requiredApproverLevel?: string;
}

export function registerApprovalDutyRule(payload: ApprovalDutyRulePayload): Promise<ApiResult<ApprovalDutyRuleRegistrationBody>> {
  return postMasterData<ApprovalDutyRuleRegistrationBody>('/commercial-approval-duty-rule-registrations', payload);
}

/** 表单草稿。separation 没选就是空串：要不要不同的人必须由人选，不替他选。 */
export interface ApprovalDutyRuleDraft {
  separation: '' | 'DISTINCT' | 'SAME_ALLOWED';
  /** 空串即不另外要求。 */
  level: string;
}

export const emptyApprovalDutyRuleDraft: ApprovalDutyRuleDraft = { separation: '', level: '' };

/** 草稿填得能不能交：只差「要不要不同的人」这一格必选。答 null 即可以提交。 */
export function approvalDutyRuleDraftProblem(draft: ApprovalDutyRuleDraft): string | null {
  return draft.separation === '' ? '先选录入的人与批准的人要不要是不同的人。' : null;
}

export function approvalDutyRulePayloadOf(draft: ApprovalDutyRuleDraft): ApprovalDutyRulePayload {
  return {
    requiresDistinctSubjects: draft.separation === 'DISTINCT',
    ...(draft.level === '' ? {} : { requiredApproverLevel: draft.level }),
  };
}

export const separationChoices: ReadonlyArray<{ value: 'DISTINCT' | 'SAME_ALLOWED'; label: string; note: string }> = [
  { value: 'DISTINCT', label: '必须是不同的人', note: '自己录入的发布稿不能自己批准，要另一位具有相应审批权限的同事来批。' },
  { value: 'SAME_ALLOWED', label: '可以是同一个人', note: '录入的人可以自己批准。只有一位同事负责配置时选这个，否则没人批得了。' },
];

/** 这条规则对「录入与批准」怎么说。 */
export function separationWords(rule: Pick<ApprovalDutyRuleRecord, 'requiresDistinctSubjects'>): string {
  return rule.requiresDistinctSubjects ? '必须是不同的人' : '可以是同一个人';
}

// 可以要求的授予今天就是能力面的那几格；叫法与「操作者与授予」里勾选的那几格同词。
const approverLevelWords: Record<string, string> = {
  REGISTRY_CONFIGURATION_WRITE: '业务配置管理',
  MASTER_DATA_AND_OPERATIONS_READ: '数据查看',
};

/** 批准的人另须持有哪一格授予；没有就是不另外要求。词表之外的码原样显。 */
export function approverLevelWordsOf(level: string | undefined): string {
  if (!level) return '不另外要求';
  return approverLevelWords[level] ? `「${approverLevelWords[level]}」` : level;
}

/** 一句话说完这条规则，给「审批与发布」页头与批准栏用。 */
export function approvalDutyRuleSentence(rule: ApprovalDutyRuleRecord): string {
  if (rule.dedicated) {
    return '录入人与审批人' + separationWords(rule) + '，审批人须有「商业发布审批」' + (rule.requiredApproverLevel ? '和' + approverLevelWordsOf(rule.requiredApproverLevel) : '');
  }
  const level = rule.requiredApproverLevel ? `；批准的人另须持有${approverLevelWordsOf(rule.requiredApproverLevel)}授予` : '';
  return `录入的人与批准的人${separationWords(rule)}${level}`;
}

/** 管理员登记之后看到的那一句。done 为假的都没有改动册上的东西。 */
export function approvalDutyRuleOutcomeNote(outcome: string): { done: boolean; text: string } {
  switch (outcome) {
    case 'REGISTERED':
      return { done: true, text: '已登记。从现在起发布稿按这条规则批准。' };
    case 'ALREADY_REGISTERED':
      return { done: true, text: '册上已经是这一条，没有重复登记。' };
    case 'CONTENT_CONFLICT':
      return { done: false, text: '没有登记：本公司已经登过另一条审批规则，请在审批规则页核对当前版本。下面是册上现在的那一条。' };
    case 'APPROVER_LEVEL_NOT_HOLDABLE':
      return { done: false, text: '没有登记：要求的那一格授予没有人持得到，登了就谁也批不了。请从列表里另选。' };
    default:
      return { done: false, text: `后端答了一个这里不认识的结果（${outcome}），没有当成登上了。` };
  }
}

export const approvalRulePath = '设置 › 审批规则 › 商业发布';

/** 没登规则时，录入与批准的人看到的指路话。 */
export const approvalRuleMissingWords = `本公司尚未登记审批规则，商业发布稿暂时无法批准。请权限管理员在「${approvalRulePath}」登记。`;
