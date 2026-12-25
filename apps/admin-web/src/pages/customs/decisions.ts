// 清关的决定口：各在哪个地址、叫什么、答回来怎么说。所属公司与决定人由系统按登录身份记下，不在内容里填。

import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData } from '../catalogue-api';
import { restrictionForms } from './decision-forms';

export type CustomsDecisionKind =
  | 'case-establishment'
  | 'readiness-registration'
  | 'readiness-revocation'
  | 'submission-authorization'
  | 'declaration-submission'
  | 'release-gate-verification'
  | 'case-closure'
  | 'obligation-catalog'
  | 'obligation-item'
  | 'manual-lodgement'
  | 'external-result-entry'
  | 'manifest-reference-entry'
  | 'manifest-revision-entry'
  | 'regulatory-restriction'
  | 'regulatory-restriction-release';

export const customsDecisionEndpoints: Record<CustomsDecisionKind, string> = {
  'case-establishment': '/customs-cases',
  'readiness-registration': '/customs-readiness-registrations',
  'readiness-revocation': '/customs-readiness-revocations',
  'obligation-catalog': '/customs-closure-obligation-catalog-registrations',
  'obligation-item': '/customs-closure-obligation-registrations',
  'submission-authorization': '/customs-submission-authorizations',
  'declaration-submission': '/customs-declaration-submissions',
  'release-gate-verification': '/customs-release-gate-verifications',
  'case-closure': '/customs-case-closures',
  'manual-lodgement': '/customs-declaration-manual-lodgements',
  'external-result-entry': '/customs-external-result-manual-registrations',
  'manifest-reference-entry': '/customs-external-manifest-reference-manual-registrations',
  'manifest-revision-entry': '/customs-external-manifest-reference-revision-manual-registrations',
  'regulatory-restriction': '/customs-regulatory-restrictions',
  'regulatory-restriction-release': '/customs-regulatory-restriction-releases',
};

export const customsDecisionTitles: Record<CustomsDecisionKind, string> = {
  'case-establishment': '建清关单',
  'readiness-registration': '登资料就绪',
  'readiness-revocation': '撤销资料就绪',
  'obligation-catalog': '建核对清单',
  'obligation-item': '登核对',
  'submission-authorization': '授权提交',
  'declaration-submission': '提交申报',
  'release-gate-verification': '放行检查',
  'case-closure': '关单',
  'manual-lodgement': '登递交',
  'external-result-entry': '录海关答复',
  'manifest-reference-entry': '录舱单',
  'manifest-revision-entry': '换舱单版本',
  'regulatory-restriction': '建立监管限制',
  'regulatory-restriction-release': '解除监管限制',
};

const establishment: Record<string, string> = {
  ESTABLISHED: '已建立清关单',
  EXISTING: '同样的清关单已经在了，交回的是在册那一张',
  // 清关单的身份就是辖区、方向、监管程序、关务义务四项：撞上的是四项相同、包裹不同的那一张，本票包裹未必在任何单里。
  SCOPE_CONFLICT:
    '辖区、方向、监管程序、关务义务四项相同的清关单已经有一张，包裹与这次不同，没有再建；关务义务要指名到这一次申报（例如带上委托单号）',
  NOT_REQUIRED: '按登记的建案要求，这一票不用建清关单',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  PARCEL_NOT_ACCEPTED: '有包裹所在的委托还没有被受理，没有建；等委托受理后再建，或换成已受理的包裹',
  NUMBERING_RULE_COLLISION: '清关单号与已有的号重复了，没有建；请到「设置 → 编号规则 → 单据编号」换格式',
  UNDECIDED: '暂时定不了，过一会儿再试',
};

const establishmentUndecided: Record<string, string> = {
  CASE_REQUIREMENT_UNCONFIGURED: '这个辖区、方向和监管程序还没有登记要不要建清关单，到「清关设置」里定',
  CASE_REQUIREMENT_UNAVAILABLE: '此刻读不到建案要求，请稍后重试',
  CASE_STORE_UNAVAILABLE: '此刻写不进清关单，请稍后重试',
  CASE_IDENTITY_UNAVAILABLE: '此刻取不到清关单标识，请稍后重试',
  ACCEPTED_PARCEL_SOURCE_UNAVAILABLE: '此刻读不到包裹的受理情况，请稍后重试',
  CASE_NUMBERING_UNAVAILABLE: '此刻取不到清关单号，请稍后重试',
};

const authorization: Record<string, string> = {
  AUTHORIZATION_CONFIRMED: '已确认提交授权',
  AUTHORIZATION_EXISTING: '这个报关批次已经有提交授权，交回的是在册那一份',
  AUTHORIZATION_NO_LONGER_EFFECTIVE: '这个报关批次的提交授权已经失效，没有另行确认',
  NOT_READY: '资料已经撤销，不能授权',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  AUTHORIZATION_UNDECIDED: '暂时定不了，过一会儿再试',
};

const authorizationUndecided: Record<string, string> = {
  READINESS_UNCONFIGURED: '这个报关批次还没有登记资料已就绪',
  READINESS_UNAVAILABLE: '此刻读不到资料，请稍后重试',
  AUTHORITY_STORE_UNAVAILABLE: '此刻读写不了提交授权，请稍后重试',
};

const submission: Record<string, string> = {
  DECLARATION_SUBMITTED: '已形成提交版本',
  DECLARATION_CORRECTED: '已形成更正版本',
  EXISTING_VERSION: '这一版已经提交过',
  SOURCE_CONFLICT: '与已提交的内容不一致',
  NOT_READY: '资料还没完成或已撤销',
  NOT_AUTHORIZED: '还没有提交授权，或授权已失效',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  CASE_UNKNOWN: '找不到这张清关单',
  UNIT_CONFLICT: '报关批次与已有内容不一致',
  PRIOR_SUBMISSION_NOT_FOUND: '要更正的那一版不在册',
  CORRECTION_TARGET_NOT_CURRENT: '要更正的那一版已经不是当前版',
  DECLARATION_UNDECIDED: '暂时定不了，过一会儿再试',
};

const submissionUndecided: Record<string, string> = {
  MEMBER_MEASUREMENT_UNDETERMINED: '定不下用哪一条实测。到「网点作业」作废多余的那一条，再提交',
  MEMBER_MEASUREMENT_UNAVAILABLE: '此刻读不到实测。请稍后重试',
  READINESS_UNCONFIGURED: '这个报关批次还没有登记资料已就绪',
  AUTHORITY_UNCONFIGURED: '这个报关批次还没有确认提交授权',
  READINESS_UNAVAILABLE: '此刻读不到资料，请稍后重试',
  AUTHORITY_UNAVAILABLE: '此刻读不到提交授权，请稍后重试',
  SUBMISSION_STORE_UNAVAILABLE: '此刻写不进提交版本，请稍后重试',
  VERSION_IDENTITY_UNAVAILABLE: '此刻取不到版本标识，请稍后重试',
  CASE_LOOKUP_UNAVAILABLE: '此刻读不到清关单，请稍后重试',
  UNIT_STORE_UNAVAILABLE: '此刻读写不了报关批次，请稍后重试',
  FOLLOW_UP_STORE_UNAVAILABLE: '此刻写不进后续事项，请稍后重试',
};

const gate: Record<string, string> = {
  RECORDED: '已记下检查结果',
  EXISTING_RESULT: '这次检查已经记过',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  UNDECIDED: '暂时定不了，过一会儿再试',
};

const gateUndecided: Record<string, string> = {
  GATE_CATALOG_NOT_CONFIGURED: '这个报关批次的这一步还没有登记放行检查项目',
  GATE_CONDITION_VIEW_UNAVAILABLE: '此刻读不到放行检查项目，请稍后重试',
  DUTY_PAYMENT_GATE_RULE_NOT_CONFIGURED: '税费付款这一道的检查规则还没有登记',
  DUTY_PAYMENT_GATE_RULE_VIEW_UNAVAILABLE: '此刻读不到税费付款检查规则，请稍后重试',
  DUTY_PAYMENT_FINDING_REGISTERED_BESIDE_RULE: '税费付款这一道既登了结论又登了规则，要先去掉一边',
  DUTY_VERIFICATION_ABSENT: '还有税费没定谁付，或者没对上付款；到「税费与扣货」里办',
  DUTY_VERIFICATION_VIEW_UNAVAILABLE: '此刻读不到税费付款核对，请稍后重试',
  DUTY_VERIFICATION_PENDING: '有一笔税费的付款说不准，到「税费与扣货」里再对一次',
  WEIGHT_DISCREPANCY_GATE_RULE_NOT_CONFIGURED: '毛重差异这一道的检查规则还没有登记',
  WEIGHT_DISCREPANCY_GATE_RULE_VIEW_UNAVAILABLE: '此刻读不到毛重差异检查规则，请稍后重试',
  WEIGHT_DISCREPANCY_FINDING_REGISTERED_BESIDE_RULE: '毛重差异这一道既登了结论又登了规则，要先去掉一边',
  DECLARATION_SUBMISSION_ABSENT: '这个报关批次还没有提交版本',
  DECLARATION_SUBMISSION_VIEW_UNAVAILABLE: '此刻读不到提交版本，请稍后重试',
  MEMBER_MEASUREMENT_ABSENT: '有包裹还没有实测毛重',
  MEMBER_MEASUREMENT_UNDETERMINED: '有包裹定不下用哪一条实测',
  MEMBER_MEASUREMENT_VIEW_UNAVAILABLE: '此刻读不到实测，请稍后重试',
  GATE_STORE_UNAVAILABLE: '此刻写不进检查结果，请稍后重试',
};

const closure: Record<string, string> = {
  CLOSED: '已关闭',
  ALREADY_CLOSED: '此前已经关闭',
  BLOCKED: '还有未了结的事项，不能关闭',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  UNDECIDED: '暂时定不了，过一会儿再试',
};

const closureUndecided: Record<string, string> = {
  OBLIGATION_INVENTORY_UNCONFIGURED: '这张清关单还没有登记关闭核对清单',
  OBLIGATION_INVENTORY_UNAVAILABLE: '此刻读不到关闭核对清单，请稍后重试',
  CLOSURE_STORE_UNAVAILABLE: '此刻写不进关闭结果，请稍后重试',
};

const readiness: Record<string, string> = {
  REGISTERED: '已登记申报资料已就绪',
  EXISTING: '这一份就绪判断已经登过',
  CONTENT_CONFLICT: '这个批次已经登过另一份资料就绪，或者撤销过；刷新看看，要换依据就换一个批次号重新报',
  REVOKED: '已撤销，这个报关批次不再就绪',
  ALREADY_REVOKED: '此前已经撤销',
  NOT_REGISTERED: '这个报关批次还没有登过就绪，无从撤销',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
};

const obligation: Record<string, string> = {
  REGISTERED: '已登记',
  EXISTING: '已经登过：这个起点上生效的那一版内容与此相同',
  CONTENT_CONFLICT: '这个起点上已有内容不同的一版，或起点早于这一项在册的最新一版，没有登；情况变了要用更晚的时间再登一次',
  NOT_REGISTERED: '这张清关单还没建关闭核对清单，没有登',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
};

const restriction: Record<string, string> = {
  ESTABLISHED: '已建立限制',
  EXISTING: '这条限制已经在了',
  CONTENT_CONFLICT: '同一个标识下登的是另一份内容',
  RELEASED: '已解除',
  ALREADY_RELEASED: '此前已经解除',
  NOT_FOUND: '找不到这条限制',
  BASIS_NOT_ACCEPTED: '依据的海关结果不能用（没登记、已被更正、层级不对或有冲突）',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  UNDECIDED: '暂时定不了',
};

const result: Record<string, string> = {
  RESULT_RECORDED: '已记下这条海关结果',
  EXISTING_RESULT: '这条结果已经录过，内容相同',
  SOURCE_CONFLICT: '同一个标识下已经录过另一份内容；要改请用更正',
  UNATTRIBUTABLE: '归属不到已有的申报版本，原文已留存',
  LAYER_CONFLICT: '与同一层已有的结果矛盾，两份都已留存',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  RESULT_UNDECIDED: '暂时定不了，过一会儿再试',
};

const resultUndecided: Record<string, string> = {
  RELEASE_SEMANTICS_UNINTERPRETED: '读不出放行内容',
  EVALUATION_INSTANT_UNTRUSTED: '回执上的时间没填，或晚于现在',
  INTERPRETATION_RULE_UNCONFIGURED: '这个辖区的这一种回执还没定怎么读，到「清关设置」里定',
  JURISDICTION_UNRESOLVED: '定不了这条结果属于哪个辖区',
  CORRECTED_RESULT_NOT_RECORDED: '要更正的那一条不在册',
};

const manifest: Record<string, string> = {
  ASSOCIATED: '已录入，并关联到了唯一匹配的报关批次',
  PENDING_ASSOCIATION: '已录入，暂时没有唯一匹配的报关批次，保持待关联',
  REVISED: '已录入新版本',
  EXISTING: '这一版已经在册',
  CONTENT_CONFLICT: '同一版在册的内容不同，没有覆盖。先核对是哪一方错了；在册的那份录错了，就照承运商实际给的版本号换版本',
  VERSION_CONFLICT: '在册的是另一个版本；承运商换了版本的，在那一份上点「换版本」',
  NOT_FOUND: '这家承运商名下找不到这份舱单',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
};

const lodgement: Record<string, string> = {
  LODGEMENT_RECORDED: '已记为已递交，等待海关结果',
  DECLARATION_ALREADY_SENT: '这一版此前已经发出或已经记过，没有再记一次',
  DECLARATION_SEND_HELD: '资料就绪或提交授权撤销了，没有记',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立（版本不在册、没有递交凭据、递交时间在未来或早于这一版形成的时间），没有受理',
};

/** 各口答复怎么说，一口一张：各口的答复码有重名，共用一张会把一口的话说到另一口头上。 */
export const decisionWords: Record<CustomsDecisionKind, { outcomes: Readonly<Record<string, string>>; undecided?: Readonly<Record<string, string>> }> = {
  'case-establishment': { outcomes: establishment, undecided: establishmentUndecided },
  'readiness-registration': { outcomes: readiness },
  'readiness-revocation': { outcomes: readiness },
  'submission-authorization': { outcomes: authorization, undecided: authorizationUndecided },
  'declaration-submission': { outcomes: submission, undecided: submissionUndecided },
  'release-gate-verification': { outcomes: gate, undecided: gateUndecided },
  'case-closure': { outcomes: closure, undecided: closureUndecided },
  'obligation-catalog': { outcomes: obligation },
  'obligation-item': { outcomes: obligation },
  'manual-lodgement': { outcomes: lodgement },
  'external-result-entry': { outcomes: result, undecided: resultUndecided },
  'manifest-reference-entry': { outcomes: manifest },
  'manifest-revision-entry': { outcomes: manifest },
  'regulatory-restriction': { outcomes: restriction },
  'regulatory-restriction-release': { outcomes: restriction },
};

const identityNote = ' 所属公司与决定人由系统按登录身份记下，不用填；需要持有这一种运营决定的授予。';
const restrictionHints = {
  'regulatory-restriction':
    '依据必须是已登记、可归属、未被更正的过程决定或处置决定。限制的范围与从何时起生效都取自那条结果，这里只说限制哪几步。' + identityNote,
  'regulatory-restriction-release':
    '依据必须与限制同一范围、在限制生效之后：完整放行，或一条过程决定、处置决定。部分放行与附条件放行不能解除；一条决定够不够解除，由你读原文判断。' +
    identityNote,
} as const;
/** 「税费与扣货」整份 JSON 登记里的两个口。 */
export const restrictionDecisionTargets: RegistrationTarget[] = (['regulatory-restriction', 'regulatory-restriction-release'] as const).map((kind) => ({
  id: kind,
  label: customsDecisionTitles[kind],
  title: customsDecisionTitles[kind],
  endpoint: `POST ${customsDecisionEndpoints[kind]}`,
  snapshotHint: restrictionHints[kind],
  form: restrictionForms[kind],
  submit: (snapshot: unknown) => postMasterData<RegistrationResponseBody>(customsDecisionEndpoints[kind], snapshot),
  outcomeLabels: restriction,
}));
