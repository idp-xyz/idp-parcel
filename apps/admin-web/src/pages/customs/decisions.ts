import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import {
  declarationHandlingPath,
  handlingLanded,
  handlingPayloadOf,
  handlingRefusalText,
  type DeclarationHandlingResponseBody,
} from './declaration-handling';
import type { CaseEstablishmentSources } from './case-establishment-form';
import { caseEstablishmentForm, customsDecisionForm, declarationSubmissionFormWith } from './decision-forms';

/**
 * 清关的运营决定口：建案、提交授权、申报提交、放行检查、关闭清关单，以及监管限制的建立与解除。
 *
 * 这些口逐格填写。点清关列表的一行，把那一行上的原始标识带进同名格。所属公司与
 * 决定人由系统按登录身份记下，不在内容里填。
 */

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
  'case-establishment': '建立清关单',
  'readiness-registration': '登记申报资料已就绪',
  'readiness-revocation': '撤销申报就绪',
  'obligation-catalog': '建立关闭核对清单',
  'obligation-item': '登记一项关闭核对',
  'submission-authorization': '确认提交授权',
  'declaration-submission': '提交申报',
  'release-gate-verification': '放行检查',
  'case-closure': '关闭清关单',
  'manual-lodgement': '标记申报已线下递交',
  'external-result-entry': '录入海关结果',
  'manifest-reference-entry': '录入外部舱单引用',
  'manifest-revision-entry': '录入外部舱单的新版本',
  'regulatory-restriction': '建立监管限制',
  'regulatory-restriction-release': '解除监管限制',
};

const identityNote = ' 所属公司与决定人由系统按登录身份记下，不用填；需要持有这一种运营决定的授予。';

export const customsDecisionHints: Record<CustomsDecisionKind, string> = {
  'case-establishment':
    '从「待建清关单」点进来时，这一票的辖区、方向、监管程序、关务义务与包裹号都已带好。包裹只给号：客户归属与来源资料由系统按已接受的委托取。' + identityNote,
  'readiness-registration':
    '提交授权与提交申报都读它。同一批次同依据同时间重登答已在册；换依据要先撤销再登。需要持有「提交申报」这一种运营决定。' + identityNote,
  'readiness-revocation': '原判断原样留着，只是不再有效；撤销之后不能再授权或提交。' + identityNote,
  'obligation-catalog':
    '关闭清关单前先建这份清单，再把要核对的事逐项登进去；清单里一项都没有时关不了。需要持有「关闭清关单」这一种运营决定。' + identityNote,
  'obligation-item': '清单上的事项逐项登记，全部已了结或已移交才能关闭清关单。新登的一版只从它的起点往后算，不能往前补。' + identityNote,
  'submission-authorization': '确认的是这一批次可以提交申报。' + identityNote,
  'declaration-submission': '这里只形成提交版本，发送由系统随后完成。' + identityNote,
  'release-gate-verification': '检查这个报关批次此刻能不能走这一步，并把结果记下来。' + identityNote,
  'case-closure': '按截点时刻清单上的情况判；还有未了结的事项时答不能关闭并列出来。' + identityNote,
  'manual-lodgement':
    '没有对接报关行或单一窗口时用这一个：这一版申报你已经在线下递交了，在这里记一笔。系统不发送任何东西；这一版记为「已递交、待确认」，' +
    '海关的受理与放行随后用「录入海关结果」录进来。登记之后申报准备或提交授权已经失效的，要先重新取得。' +
    identityNote,
  'external-result-entry':
    '没有对接海关或报关行系统时，照回执在这里录入。放行结果必须另填放行种类与放行机构，附条件放行还要填条件原文。系统会在你填的标识前' +
    '加上 MANUAL/，与接口送来的结果分开；要更正一条人工录入的结果，「更正哪一条」填带 MANUAL/ 的那个标识。' +
    identityNote,
  'manifest-reference-entry':
    '监管舱单由承运商在外部形成并提交，这里只记它的引用。没有对接承运商系统时，照承运商给的材料录入。一份舱单只有一条引用：同一版重录答' +
    '已在册，同一版内容不同答冲突，要换版本请用「录入外部舱单的新版本」。' +
    identityNote,
  'manifest-revision-entry':
    '承运商更正、撤销、替代了舱单或改了范围时用这一个。程序与方向随在册的引用，不随版本改。' + identityNote,
  'regulatory-restriction':
    '依据必须是已登记、可归属、未被更正的过程决定或处置决定。限制的范围与从何时起生效都取自那条结果，这里只说限制哪几步。' + identityNote,
  'regulatory-restriction-release':
    '依据必须与限制同一范围、在限制生效之后：完整放行，或一条过程决定、处置决定。部分放行与附条件放行不能解除；一条决定够不够解除，由你读原文判断。' +
    identityNote,
};

/**
 * 各口答复的中文，一口一张。各口的答复码有重名（建清关单与建限制都答 `ESTABLISHED`，放行检查与关闭都答 `UNDECIDED`），
 * 共用一张表会把一口的话说到另一口头上；没收录的原样示出英文原名。
 */
export const caseEstablishmentOutcomeLabels: Record<string, string> = {
  ESTABLISHED: '已建立清关单',
  EXISTING: '同样的清关单已经在了，交回的是在册那一张',
  // 清关单的身份就是辖区、方向、监管程序、关务义务四项：撞上的是四项相同、包裹不同的那一张，本票包裹未必在任何单里。
  SCOPE_CONFLICT:
    '辖区、方向、监管程序、关务义务四项相同的清关单已经有一张，包裹与这次不同，没有再建；关务义务要指名到这一次申报（例如带上委托单号）',
  NOT_REQUIRED: '按登记的建案要求，这一票不用建清关单',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  PARCEL_NOT_ACCEPTED: '有包裹所在的委托还没有被受理，没有建；等委托受理后再建，或换成已受理的包裹',
  NUMBERING_RULE_COLLISION: '清关单号与已有的号重复了，没有建；请到「设置 → 编号规则 → 单据编号」换格式',
  UNDECIDED: '暂时定不了，原因见下',
};

export const caseEstablishmentUndecidedLabels: Record<string, string> = {
  CASE_REQUIREMENT_UNCONFIGURED: '这个辖区、方向和监管程序还没有登记要不要建清关单，到「清关设置」里定',
  CASE_REQUIREMENT_UNAVAILABLE: '此刻读不到建案要求，请稍后重试',
  CASE_STORE_UNAVAILABLE: '此刻写不进清关单，请稍后重试',
  CASE_IDENTITY_UNAVAILABLE: '此刻取不到清关单标识，请稍后重试',
  ACCEPTED_PARCEL_SOURCE_UNAVAILABLE: '此刻读不到包裹的受理情况，请稍后重试',
  CASE_NUMBERING_UNAVAILABLE: '此刻取不到清关单号，请稍后重试',
};

export const submissionAuthorizationOutcomeLabels: Record<string, string> = {
  AUTHORIZATION_CONFIRMED: '已确认提交授权',
  AUTHORIZATION_EXISTING: '这个报关批次已经有提交授权，交回的是在册那一份',
  AUTHORIZATION_NO_LONGER_EFFECTIVE: '这个报关批次的提交授权已经失效，没有另行确认',
  NOT_READY: '申报准备已经撤销，不能授权',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  AUTHORIZATION_UNDECIDED: '暂时定不了，原因见下',
};

export const submissionAuthorizationUndecidedLabels: Record<string, string> = {
  READINESS_UNCONFIGURED: '这个报关批次还没有登记申报准备已就绪',
  READINESS_UNAVAILABLE: '此刻读不到申报准备，请稍后重试',
  AUTHORITY_STORE_UNAVAILABLE: '此刻读写不了提交授权，请稍后重试',
};

export const declarationSubmissionOutcomeLabels: Record<string, string> = {
  DECLARATION_SUBMITTED: '已形成提交版本',
  DECLARATION_CORRECTED: '已形成更正版本',
  EXISTING_VERSION: '这一版已经提交过',
  SOURCE_CONFLICT: '与已提交的内容不一致',
  NOT_READY: '申报准备还没完成或已撤销',
  NOT_AUTHORIZED: '还没有提交授权，或授权已失效',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  CASE_UNKNOWN: '找不到这张清关单',
  UNIT_CONFLICT: '报关批次与已有内容不一致',
  PRIOR_SUBMISSION_NOT_FOUND: '要更正的那一版不在册',
  CORRECTION_TARGET_NOT_CURRENT: '要更正的那一版已经不是当前版',
  DECLARATION_UNDECIDED: '暂时定不了，原因见下',
};

/** 申报提交停在实测上的两格。定不下要先让租户能选出一条；读不动是过一会儿再试。 */
export const declarationSubmissionUndecidedLabels: Record<string, string> = {
  MEMBER_MEASUREMENT_UNDETERMINED: '定不下用哪一条实测。请先让租户采用当前有效实测的形态，或作废多余的那一条，然后再提交',
  MEMBER_MEASUREMENT_UNAVAILABLE: '此刻读不到实测。请稍后重试',
  READINESS_UNCONFIGURED: '这个报关批次还没有登记申报准备已就绪',
  AUTHORITY_UNCONFIGURED: '这个报关批次还没有确认提交授权',
  READINESS_UNAVAILABLE: '此刻读不到申报准备，请稍后重试',
  AUTHORITY_UNAVAILABLE: '此刻读不到提交授权，请稍后重试',
  SUBMISSION_STORE_UNAVAILABLE: '此刻写不进提交版本，请稍后重试',
  VERSION_IDENTITY_UNAVAILABLE: '此刻取不到版本标识，请稍后重试',
  CASE_LOOKUP_UNAVAILABLE: '此刻读不到清关单，请稍后重试',
  UNIT_STORE_UNAVAILABLE: '此刻读写不了报关批次，请稍后重试',
  FOLLOW_UP_STORE_UNAVAILABLE: '此刻写不进后续事项，请稍后重试',
};

export const releaseGateOutcomeLabels: Record<string, string> = {
  RECORDED: '已记下检查结果',
  EXISTING_RESULT: '这次检查已经记过',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  UNDECIDED: '暂时定不了，原因见下',
};

export const releaseGateUndecidedLabels: Record<string, string> = {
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

export const caseClosureOutcomeLabels: Record<string, string> = {
  CLOSED: '已关闭',
  ALREADY_CLOSED: '此前已经关闭',
  BLOCKED: '还有未了结的事项，不能关闭',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  UNDECIDED: '暂时定不了，原因见下',
};

export const caseClosureUndecidedLabels: Record<string, string> = {
  OBLIGATION_INVENTORY_UNCONFIGURED: '这张清关单还没有登记关闭核对清单',
  OBLIGATION_INVENTORY_UNAVAILABLE: '此刻读不到关闭核对清单，请稍后重试',
  CLOSURE_STORE_UNAVAILABLE: '此刻写不进关闭结果，请稍后重试',
};

/** 申报就绪登记与撤销两口的答复词（案件配置登记族的答复代数）。 */
export const readinessOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记申报资料已就绪',
  EXISTING: '这一份就绪判断已经登过',
  CONTENT_CONFLICT: '这个报关批次已有另一份就绪判断；换依据要先撤销再登',
  REVOKED: '已撤销，这个报关批次不再就绪',
  ALREADY_REVOKED: '此前已经撤销',
  NOT_REGISTERED: '这个报关批次还没有登过就绪，无从撤销',
  NOT_ACCEPTED: '内容不完整或不成立（撤销时间早于判定时间、原因空着等），没有受理',
};

/** 关闭核对清单两口的答复词。一项义务按适用起点分版本，后登的一版从它的起点起顶替前一版。 */
export const obligationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  EXISTING: '已经登过：这个起点上生效的那一版内容与此相同',
  CONTENT_CONFLICT: '这个起点上已有内容不同的一版，或起点早于这一项在册的最新一版，没有登；情况变了请用更晚的「从何时起适用」再登一版',
  NOT_REGISTERED: '这张清关单还没建关闭核对清单，没有登；先用「建立关闭核对清单」建好再登这一项',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
};

/** 监管限制建立与解除两口的答复词。 */
export const restrictionDecisionOutcomeLabels: Record<string, string> = {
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

const answerWords: Record<
  Exclude<CustomsDecisionKind, 'manual-lodgement' | 'manifest-reference-entry' | 'manifest-revision-entry' | 'external-result-entry'>,
  Pick<RegistrationTarget, 'outcomeLabels' | 'undecidedReasonLabels'>
> = {
  'case-establishment': { outcomeLabels: caseEstablishmentOutcomeLabels, undecidedReasonLabels: caseEstablishmentUndecidedLabels },
  'readiness-registration': { outcomeLabels: readinessOutcomeLabels },
  'readiness-revocation': { outcomeLabels: readinessOutcomeLabels },
  'obligation-catalog': { outcomeLabels: obligationOutcomeLabels },
  'obligation-item': { outcomeLabels: obligationOutcomeLabels },
  'submission-authorization': {
    outcomeLabels: submissionAuthorizationOutcomeLabels,
    undecidedReasonLabels: submissionAuthorizationUndecidedLabels,
  },
  'declaration-submission': { outcomeLabels: declarationSubmissionOutcomeLabels, undecidedReasonLabels: declarationSubmissionUndecidedLabels },
  'release-gate-verification': { outcomeLabels: releaseGateOutcomeLabels, undecidedReasonLabels: releaseGateUndecidedLabels },
  'case-closure': { outcomeLabels: caseClosureOutcomeLabels, undecidedReasonLabels: caseClosureUndecidedLabels },
  'regulatory-restriction': { outcomeLabels: restrictionDecisionOutcomeLabels },
  'regulatory-restriction-release': { outcomeLabels: restrictionDecisionOutcomeLabels },
};

export function submitCustomsDecision(kind: CustomsDecisionKind, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  if (kind === 'declaration-submission') return submitDeclarationWithHandling(snapshot);
  return postMasterData<RegistrationResponseBody>(customsDecisionEndpoints[kind], snapshot);
}

/** 提交版本在册的几格：新形成的、更正的、先前已经提交过的。只有这时才接着写由谁报关——别的格批次可能还不存在。 */
const submissionStands: ReadonlySet<string> = new Set(['DECLARATION_SUBMITTED', 'DECLARATION_CORRECTED', 'EXISTING_VERSION']);

/**
 * 提交申报，提交版本在册之后接着写由谁报关。两件事各有一口：申报的报文是封闭的，收不了这一格。第二口没写成不影响申报，答复里
 * 说明去哪里补。`post` 只为测试可换。
 */
export async function submitDeclarationWithHandling(
  snapshot: unknown,
  post: <Body>(path: string, body: unknown) => Promise<ApiResult<Body>> = postMasterData,
): Promise<ApiResult<RegistrationResponseBody>> {
  const { handling, ...declaration } = (snapshot ?? {}) as Record<string, unknown>;
  const answer = await post<RegistrationResponseBody>(customsDecisionEndpoints['declaration-submission'], declaration);
  if (answer.kind !== 'outcome' || !submissionStands.has(answer.body.outcome)) return answer;
  const payload = handlingPayloadOf(String(declaration.unitId ?? ''), typeof handling === 'string' ? handling : '');
  if (payload === null) return answer;
  const stated = await post<DeclarationHandlingResponseBody>(declarationHandlingPath, payload);
  const landed = stated.kind === 'outcome' && handlingLanded(stated.body);
  const why = stated.kind === 'outcome' ? handlingRefusalText(stated.body) : '这一口没有答复。';
  return {
    ...answer,
    body: {
      ...answer.body,
      pageLines: [landed ? '由谁报关已一起写下。' : `由谁报关没有写下：${why}到「报关批次」签再写一次。`],
    },
  };
}

/** 录入海关结果这一口自己的答复词：与别的口重名的格（已有结果、未决）在这里说的是另一件事。 */
export const externalResultEntryOutcomeLabels: Record<string, string> = {
  RESULT_RECORDED: '已记下这条海关结果',
  EXISTING_RESULT: '这条结果已经录过，内容相同',
  SOURCE_CONFLICT: '同一个标识下已经录过另一份内容；要改请用更正',
  UNATTRIBUTABLE: '归属不到已有的申报版本，原文已留存',
  LAYER_CONFLICT: '与同一层已有的结果矛盾，两份都已留存',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  RESULT_UNDECIDED: '暂时定不了，原因见下',
};

/** 外部舱单引用两口的答复词。 */
export const manifestEntryOutcomeLabels: Record<string, string> = {
  ASSOCIATED: '已录入，并关联到了唯一匹配的报关批次',
  PENDING_ASSOCIATION: '已录入，暂时没有唯一匹配的报关批次，保持待关联',
  REVISED: '已录入新版本',
  EXISTING: '这一版已经在册',
  CONTENT_CONFLICT: '同一版在册的内容不同，没有覆盖。请先核对是哪一方错了：在册的那份录错了，就用承运商实际给的版本号重新推进；不要自己编一个版本号',
  VERSION_CONFLICT: '在册的是另一个版本；换版本请用「录入外部舱单的新版本」',
  NOT_FOUND: '这家承运商名下找不到这份舱单',
  NOT_ACCEPTED: '内容不完整或不成立，没有受理',
};

/** 线下递交标记这一口自己的答复词。 */
export const manualLodgementOutcomeLabels: Record<string, string> = {
  LODGEMENT_RECORDED: '已记为已递交，等待海关结果',
  DECLARATION_ALREADY_SENT: '这一版此前已经发出或已经记过，没有再记一次',
  DECLARATION_SEND_HELD: '申报准备或提交授权已经失效，没有记；请先重新取得',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立（版本不在册、没有递交凭据、递交时间在未来或早于这一版形成的时间），没有受理',
};

export const externalResultEntryUndecidedLabels: Record<string, string> = {
  RELEASE_SEMANTICS_UNINTERPRETED: '放行结果没有填 release，或读不出放行内容',
  EVALUATION_INSTANT_UNTRUSTED: '回执上的业务时间没填，或晚于现在',
  INTERPRETATION_RULE_UNCONFIGURED: '这一层结果的读法规则还没有登记',
  JURISDICTION_UNRESOLVED: '定不了这条结果属于哪个辖区',
  CORRECTED_RESULT_NOT_RECORDED: '要更正的那一条不在册',
};

export function customsDecisionTarget(kind: CustomsDecisionKind): RegistrationTarget {
  if (kind === 'manual-lodgement') {
    return {
      id: kind,
      label: customsDecisionTitles[kind],
      title: customsDecisionTitles[kind],
      endpoint: `POST ${customsDecisionEndpoints[kind]}`,
      snapshotHint: customsDecisionHints[kind],
      form: customsDecisionForm(kind),
      submit: (snapshot: unknown) => submitCustomsDecision(kind, snapshot),
      outcomeLabels: manualLodgementOutcomeLabels,
    };
  }
  if (kind === 'manifest-reference-entry' || kind === 'manifest-revision-entry') {
    return {
      id: kind,
      label: customsDecisionTitles[kind],
      title: customsDecisionTitles[kind],
      endpoint: `POST ${customsDecisionEndpoints[kind]}`,
      snapshotHint: customsDecisionHints[kind],
      form: customsDecisionForm(kind),
      submit: (snapshot: unknown) => submitCustomsDecision(kind, snapshot),
      outcomeLabels: manifestEntryOutcomeLabels,
    };
  }
  if (kind === 'external-result-entry') {
    return {
      id: kind,
      label: customsDecisionTitles[kind],
      title: customsDecisionTitles[kind],
      endpoint: `POST ${customsDecisionEndpoints[kind]}`,
      snapshotHint: customsDecisionHints[kind],
      form: customsDecisionForm(kind),
      submit: (snapshot: unknown) => submitCustomsDecision(kind, snapshot),
      outcomeLabels: externalResultEntryOutcomeLabels,
      undecidedReasonLabels: externalResultEntryUndecidedLabels,
    };
  }
  return {
    id: kind,
    label: customsDecisionTitles[kind],
    title: customsDecisionTitles[kind],
    endpoint: `POST ${customsDecisionEndpoints[kind]}`,
    snapshotHint: customsDecisionHints[kind],
    form: customsDecisionForm(kind),
    submit: (snapshot: unknown) => submitCustomsDecision(kind, snapshot),
    ...answerWords[kind],
  };
}

/** 清关单页「运营决定」签上的十三个口，按一张清关单从建到关的顺序排；海关结果在没有对接时由人照回执录入。 */
export const caseDecisionTargets: RegistrationTarget[] = (
  [
    'case-establishment',
    'readiness-registration',
    'readiness-revocation',
    'submission-authorization',
    'declaration-submission',
    'manual-lodgement',
    'external-result-entry',
    'manifest-reference-entry',
    'manifest-revision-entry',
    'release-gate-verification',
    'obligation-catalog',
    'obligation-item',
    'case-closure',
  ] as const
).map(customsDecisionTarget);

/** 同一组口，表单换上读回来的候选：建清关单的参与方与授权依据，申报提交的「由谁报关」。 */
export function caseDecisionTargetsWith(
  handlingOptions: readonly GuidedSelectOption[],
  establishment: CaseEstablishmentSources,
): RegistrationTarget[] {
  return caseDecisionTargets.map((target) => {
    if (target.id === 'case-establishment') return { ...target, form: caseEstablishmentForm(establishment) };
    if (target.id === 'declaration-submission') return { ...target, form: declarationSubmissionFormWith(handlingOptions) };
    return target;
  });
}

/** 限制页登记签上追加的两个口。 */
export const restrictionDecisionTargets: RegistrationTarget[] = (['regulatory-restriction', 'regulatory-restriction-release'] as const).map(
  customsDecisionTarget,
);
