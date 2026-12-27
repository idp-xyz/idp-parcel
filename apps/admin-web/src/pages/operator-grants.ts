// 操作者授予自查答复的判读（ADR-0315）。`GET /operator-grants` 答这个会话的操作者此刻持有哪几格能力面授予与哪几种运营决定授予；
// 管理台据此不摆这个操作者做不了的写入口。纯函数，node:test 钉着；取数与钩子在 use-operator-grants.ts。只做类型导入，好让
// run-tests 的 CommonJS 发射直接加载本文件。
//
// **摆不摆只是呈现，不是裁决**：每个写口照旧在服务端判授予，拒绝仍是服务端的答案。所以这里只在「明确知道没有」时才收起入口——
// 答不出（未配置、拒绝、依赖故障、读不到、答复形状不对）一律当作不知道，入口照摆，让服务端去答。

import type { ApiResult } from './catalogue-api';

export interface OperatorGrantsResponseBody {
  outcome: string;
  grants: string[];
  decisions: string[];
  /** 端点表上各写口要的那一格授予（identityhttp.OperatorEntryGate）。缺席是旧的服务端，当作不知道。 */
  entries?: OperatorEntryGateBody[];
  /** 信封上的客户可见范围。缺席是旧的服务端，当作不知道。 */
  customerVisibility?: { all: boolean; accounts: string[] };
}

export interface OperatorEntryGateBody {
  path: string;
  grant: string;
  decisions: string[];
}

/**
 * 一个写口要的那一格：能力面原词，运营决定再带这一口认的决定种类（持任一种即过）。对照只来自服务端的端点表，管理台不另抄
 * 「哪一口要哪一种」——抄的那份会在端点表改授予时无声变旧。`segments` 是路径按斜杠切开的各段，`{参数}` 段认任何一段。
 */
export interface EntryGate {
  path: string;
  segments: readonly string[];
  grant: string;
  decisions: readonly string[];
}

/** 运营决定，原词取自 accessidentity.CapabilityOperationDecision。 */
export const operationDecisionFace = 'OPERATION_DECISION';

/** 登记册配置写：ADR-0085 那一族登记与发布端点的能力面，原词取自 accessidentity.CapabilityRegistryConfigurationWrite。 */
export const registryWriteFace = 'REGISTRY_CONFIGURATION_WRITE';

/** 主数据与运营查阅读，原词取自 accessidentity.CapabilityMasterDataAndOperationsRead。 */
export const operationsReadFace = 'MASTER_DATA_AND_OPERATIONS_READ';

/** 明确知道没有主数据与运营查阅读才是 false；还不知道时不当成没有。自查口被挡住时查阅面确定没有。 */
export function mayReadOperations(held: HeldGrants | undefined): boolean {
  if (held === undefined) return true;
  if (held.readProbeRefused) return false;
  return held.faces.has(operationsReadFace);
}

/**
 * 自查口的判读。没有授予只确定没有查阅面；其余各态交给 heldGrantsOf，答不出仍是不知道。
 */
export function heldGrantsFromSelfQuery(answer: ApiResult<OperatorGrantsResponseBody> | null): HeldGrants | undefined {
  if (answer?.kind === 'notGranted') {
    return { faces: new Set(), decisions: new Set(), readProbeRefused: true };
  }
  return heldGrantsOf(answer);
}

/** 自查被拒后，操作者册只能证实有没有接入管理权限，无法判断审批等其他授予。 */
export type StandingWithoutRead = 'administrator' | 'notAdministrator' | 'unknown';

export function standingWithoutRead(operatorCatalogue: Pick<ApiResult<unknown>, 'kind'> | null): StandingWithoutRead {
  if (operatorCatalogue?.kind === 'outcome') return 'administrator';
  if (operatorCatalogue?.kind === 'notGranted') return 'notAdministrator';
  return 'unknown';
}

/** 操作者接入管理：操作者册的写面与本租户操作者册查阅的能力面（ADR-0363），原词取自 accessidentity.CapabilityOperatorAccessAdministration。 */
export const operatorAccessAdministrationFace = 'OPERATOR_ACCESS_ADMINISTRATION';

export interface HeldGrants {
  faces: ReadonlySet<string>;
  decisions: ReadonlySet<string>;
  /**
   * 自查口被主数据与运营查阅读挡住：查阅面确定没有。登记与运营决定的入口都摆在先读册的页上，读不了册就不摆，左栏也照同一条不摆
   * 那些页。接入管理另有自己的页，首个管理员往往只有这一格，这份答复没查到它，照摆。
   */
  readProbeRefused?: boolean;
  /** 端点表上各写口要的授予。缺席即答复没带对照：各写口摆不摆退回各页自己的判读。 */
  entryGates?: readonly EntryGate[];
  /** 客户可见范围。缺席即答复没带：替客户录单的客户下拉照列全部，让服务端去答不可见。 */
  customerVisibility?: { all: boolean; accounts: ReadonlySet<string> };
}

/**
 * 判成持有的授予。只有业务成格且两个数组都在场才算拿到；其余各态一律 undefined——「不知道」，不折成「什么都没有」。
 */
export function heldGrantsOf(answer: ApiResult<OperatorGrantsResponseBody> | null): HeldGrants | undefined {
  if (answer?.kind !== 'outcome' || answer.body?.outcome !== 'OPERATOR_GRANTS_RESOLVED') return undefined;
  const { grants, decisions, entries } = answer.body;
  if (!Array.isArray(grants) || !Array.isArray(decisions)) return undefined;
  const held: HeldGrants = { faces: new Set(grants), decisions: new Set(decisions) };
  if (Array.isArray(entries)) held.entryGates = entries.flatMap(entryGateOf);
  const visibility = answer.body.customerVisibility;
  if (visibility && typeof visibility.all === 'boolean' && Array.isArray(visibility.accounts)) {
    held.customerVisibility = { all: visibility.all, accounts: new Set(visibility.accounts.filter((id) => typeof id === 'string')) };
  }
  return held;
}

/**
 * 这个客户账户在不在本会话的客户可见范围里。只有明确知道不在才是 false；没答出、自查被挡、答复没带范围都当不知道。用在替客户
 * 录单的客户下拉上：看不见的客户选了也只会答不可见，不先摆出来（服务端仍是裁决方）。
 */
export function mayActForCustomer(held: HeldGrants | undefined, customerAccountId: string): boolean {
  const visibility = held?.customerVisibility;
  if (visibility === undefined || held?.readProbeRefused) return true;
  return visibility.all || visibility.accounts.has(customerAccountId);
}

/** 明确知道一个客户都没授给这个人。没答出来时当不知道，不说看不见。 */
export function seesNoCustomer(held: HeldGrants | undefined): boolean {
  const visibility = held?.customerVisibility;
  return visibility !== undefined && !held?.readProbeRefused && !visibility.all && visibility.accounts.size === 0;
}

/** 一行对照的判读；形状不对的那一行丢掉，那一口就当不知道、入口照摆。 */
function entryGateOf(entry: unknown): EntryGate[] {
  if (typeof entry !== 'object' || entry === null) return [];
  const { path, grant, decisions } = entry as Partial<OperatorEntryGateBody>;
  if (typeof path !== 'string' || !path.startsWith('/') || typeof grant !== 'string' || grant === '') return [];
  const kinds = Array.isArray(decisions) ? decisions.filter((kind): kind is string => typeof kind === 'string') : [];
  return [{ path, segments: path.split('/'), grant, decisions: kinds }];
}

function isParameterSegment(segment: string): boolean {
  return segment.length > 2 && segment.startsWith('{') && segment.endsWith('}');
}

/**
 * 这个写口在端点表上要的那一格。各页给的口串有的以方法词打头（`POST` 之类，登记面在技术详情里照原样示给人看），方法词与查询串都
 * 不算。答复没带对照、或这一口不在对照里，是 undefined。
 */
export function entryGateFor(held: HeldGrants | undefined, endpoint: string): EntryGate | undefined {
  const path = endpoint.replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+/, '').split('?')[0];
  // 读不了册的人先差的是查阅那一格，别的授予轮不到问。
  if (held?.readProbeRefused) return { path, segments: path.split('/'), grant: operationsReadFace, decisions: [] };
  const gates = held?.entryGates;
  if (gates === undefined) return undefined;
  const exact = gates.find((gate) => gate.path === path);
  if (exact !== undefined) return exact;
  const segments = path.split('/');
  return gates.find(
    (gate) =>
      gate.segments.length === segments.length &&
      gate.segments.every((segment, index) => segment === segments[index] || (isParameterSegment(segment) && segments[index] !== '')),
  );
}

/**
 * 某个写口的入口摆不摆：只有明确知道这一口要的那一格不在身上才收起（ADR-0315）。答出之前、答不出、答复没带对照、这一口不在
 * 对照里，一律照摆，让服务端去答。运营决定一口按决定种类比，持其中任一种即摆。
 */
export function mayCallEntry(held: HeldGrants | undefined, endpoint: string): boolean {
  if (held === undefined) return true;
  const gate = entryGateFor(held, endpoint);
  if (gate === undefined) return true;
  if (gate.grant === operationDecisionFace && gate.decisions.length > 0) return gate.decisions.some((kind) => held.decisions.has(kind));
  return held.faces.has(gate.grant);
}

/**
 * 入口按对照收起时原处那一句：运营决定说到种类（几种之一时用「或」连），其余说到能力面。授予的中文名由调用方给（本文件只做
 * 类型导入）。
 */
export function hiddenEntryGateHint(action: string, gate: EntryGate, grantLabel: (code: string) => string): string {
  return hiddenDecisionHint(action, entryGateGrantText(gate, grantLabel));
}

/** 这一口要的那一格的说法：运营决定说到种类，几种之一用「或」连；其余说到能力面。 */
export function entryGateGrantText(gate: EntryGate, grantLabel: (code: string) => string): string {
  if (gate.grant === operationDecisionFace && gate.decisions.length > 0) return gate.decisions.map(grantLabel).join('或');
  return grantLabel(gate.grant);
}

/**
 * 一签里收起的几口按要的那一格并成句：同一种授予的几口写在一句里，免得十几口各占一行、句句只差动作名。先后照各口原来的次序。
 */
export function groupedHiddenHints(hidden: readonly { action: string; grant: string }[]): string[] {
  const order: string[] = [];
  const actions = new Map<string, string[]>();
  for (const { action, grant } of hidden) {
    if (!actions.has(grant)) {
      actions.set(grant, []);
      order.push(grant);
    }
    actions.get(grant)?.push(action);
  }
  return order.map((grant) => hiddenDecisionHint((actions.get(grant) ?? []).join('、'), grant));
}

/** 结束信号发作期的授予（运营决定一族），原词取自 accessidentity.DecisionSignalEpisodeEnd。 */
export const signalEpisodeEndDecision = 'SIGNAL_EPISODE_END';

/** 手工登记异常的授予（运营决定一族），原词取自 accessidentity.DecisionExceptionSignalRecord。 */
export const exceptionSignalRecordDecision = 'EXCEPTION_SIGNAL_RECORD';

/** 接单与把一条信号立成案件的授予，原词取自 accessidentity.DecisionExceptionCaseTakeUp。 */
export const exceptionCaseTakeUpDecision = 'EXCEPTION_CASE_TAKE_UP';

/** 关闭案件的授予，原词取自 accessidentity.DecisionExceptionCaseClosure。 */
export const exceptionCaseClosureDecision = 'EXCEPTION_CASE_CLOSURE';

/** 并案与把一条信号并进已有案件的授予，原词取自 accessidentity.DecisionExceptionCaseMerge。 */
export const exceptionCaseMergeDecision = 'EXCEPTION_CASE_MERGE';

/** 登记、评价证据与准备披露版本的授予，原词取自 accessidentity 的 DecisionEvidenceSubmission、DecisionEvidenceAppraisal、DecisionEvidenceDisclosurePreparation。 */
export const evidenceSubmissionDecision = 'EVIDENCE_SUBMISSION';
export const evidenceAppraisalDecision = 'EVIDENCE_APPRAISAL';
export const evidenceDisclosureDecision = 'EVIDENCE_DISCLOSURE_PREPARATION';

/** 判断要不要告诉客户、确认可以告诉、告诉客户的授予，原词取自 accessidentity 的 DecisionCustomerDisclosureDecision、DecisionCustomerDisclosureAuthorization、DecisionCustomerExceptionNotification。 */
export const customerDisclosureDecision = 'CUSTOMER_DISCLOSURE_DECISION';
export const customerDisclosureAuthorizationDecision = 'CUSTOMER_DISCLOSURE_AUTHORIZATION';
export const customerNotificationDecision = 'CUSTOMER_EXCEPTION_NOTIFICATION';

/** 索赔代登记的授予（运营决定一族）：替客户登记与撤回索赔共用这一种，原词取自 accessidentity.DecisionClaimRecordOnBehalf。 */
export const claimRecordOnBehalfDecision = 'CLAIM_RECORD_ON_BEHALF';

/** 核索赔资格、登记与撤销材料收讫的授予，原词取自 accessidentity.DecisionClaimEligibilityScreening。 */
export const claimScreeningDecision = 'CLAIM_ELIGIBILITY_SCREENING';

/** 裁定系统核不了的资格、延长补充期限的授予，原词取自 accessidentity.DecisionClaimEligibilityRuling。 */
export const claimRulingDecision = 'CLAIM_ELIGIBILITY_RULING';

/** 下索赔责任结论的授予，原词取自 accessidentity.DecisionClaimLiabilityConclusion。 */
export const claimConclusionDecision = 'CLAIM_LIABILITY_CONCLUSION';

/** 复核索赔责任结论的授予，原词取自 accessidentity.DecisionClaimLiabilityReview。 */
export const claimReviewDecision = 'CLAIM_LIABILITY_REVIEW';

/** 核定索赔赔付的授予，原词取自 accessidentity.DecisionClaimCompensation。 */
export const claimCompensationDecision = 'CLAIM_COMPENSATION';

/** 办理追偿（立项、期限、提出、记答复）的授予，原词取自 accessidentity.DecisionRecoveryHandling。 */
export const recoveryHandlingDecision = 'RECOVERY_HANDLING';

/** 核定应追偿金额的授予，原词取自 accessidentity.DecisionRecoveryAmount。 */
export const recoveryAmountDecision = 'RECOVERY_AMOUNT';

/** 结束一项追偿的授予，与办理分开，原词取自 accessidentity.DecisionRecoveryClosure。 */
export const recoveryClosureDecision = 'RECOVERY_CLOSURE';

/** 生成与作废一批记账凭证的授予，原词取自 accessidentity.DecisionVoucherPreparation。 */
export const voucherPreparationDecision = 'VOUCHER_PREPARATION';

/** 登记一批凭证已入账与撤回的授予，与生成分开，原词取自 accessidentity.DecisionVoucherPostingConfirmation。 */
export const voucherPostingDecision = 'VOUCHER_POSTING_CONFIRMATION';

/** 运单代录的授予（运营决定一族）：替客户提交、撤回运单与取消包裹共用这一种，原词取自 accessidentity.DecisionShipmentRequestRecordOnBehalf。 */
export const shipmentRecordOnBehalfDecision = 'SHIPMENT_REQUEST_RECORD_ON_BEHALF';

/** 收寄后服务处置决定的授予（运营决定一族），原词取自 accessidentity.DecisionPostIntakeServiceDisposition。 */
export const postIntakeDispositionDecision = 'POST_INTAKE_SERVICE_DISPOSITION';

/** 待人工处理项登记的授予，与处置决定分开授予（ADR-0341 决定三），原词取自 accessidentity.DecisionPostIntakeManualItemHandling。 */
export const postIntakeManualItemDecision = 'POST_INTAKE_MANUAL_ITEM_HANDLING';

// 线路与运力区几个决定入口的授予原词，各取自 accessidentity 同名的 DecisionKind。写成常量、在单测里钉住等于服务端原词：
// 拼错一个字，持这一种授予的人会悄悄看不到按钮，而服务端那边照常放行，没有任何地方会报。
/** 授权改路，原词取自 accessidentity.DecisionAuthorizedReroute；改路建议与初始路由成本并列两个决定口认同一种。 */
export const authorizedRerouteDecision = 'AUTHORIZED_REROUTE';
/** 送站交接确认，原词取自 accessidentity.DecisionDeliveryHandoverConfirmation。 */
export const deliveryHandoverConfirmationDecision = 'DELIVERY_HANDOVER_CONFIRMATION';
/** 外部轨迹有效时间判断，原词取自 accessidentity.DecisionEffectiveTimeJudgment。 */
export const effectiveTimeJudgmentDecision = 'EFFECTIVE_TIME_JUDGMENT';
/** 录入承运商轨迹，原词取自 accessidentity.DecisionExternalTrackingEntry。 */
export const externalTrackingEntryDecision = 'EXTERNAL_TRACKING_ENTRY';
/** 录入预计到达，原词取自 accessidentity.DecisionETAEntry。 */
export const etaEntryDecision = 'ETA_ENTRY';
/** 待识别复核，原词取自 accessidentity.DecisionPendingIdentityRecheck。 */
export const pendingIdentityRecheckDecision = 'PENDING_IDENTITY_RECHECK';
/** 身份冲突处置，原词取自 accessidentity.DecisionIdentityConflictDisposition。 */
export const identityDispositionDecision = 'IDENTITY_CONFLICT_DISPOSITION';
/** 手工登记收寄，原词取自 accessidentity.DecisionManualReceptionEntry。 */
export const manualReceptionDecision = 'MANUAL_RECEPTION_ENTRY';
/** 录入称重量方，原词取自 accessidentity.DecisionManualMeasurementEntry。 */
export const manualMeasurementDecision = 'MANUAL_MEASUREMENT_ENTRY';
/** 手工登记集包，原词取自 accessidentity.DecisionManualConsolidationEntry。 */
export const manualConsolidationDecision = 'MANUAL_CONSOLIDATION_ENTRY';

/** 运输页各写口：照单据登交接、派送结果与签收，建派送任务、定对不上的结果、叫系统再建一次。 */
export const manualTransportFactDecision = 'MANUAL_TRANSPORT_FACT_ENTRY';
export const dispatchTaskDecision = 'DISPATCH_TASK_REGISTRATION';
export const attemptResultDecision = 'DELIVERY_ATTEMPT_RESULT_CONFIRMATION';
export const dispatchReaskDecision = 'DELIVERY_DISPATCH_REASK';
/** 运输段：谁来运的（委托或自营）与解除、关段、哪件不往下走了。 */
export const segmentAdoptionDecision = 'FULFILLMENT_SEGMENT_COMMISSION_ADOPTION';
export const segmentAdoptionWithdrawalDecision = 'FULFILLMENT_SEGMENT_COMMISSION_ADOPTION_WITHDRAWAL';
export const selfPerformanceDeclarationDecision = 'FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION';
export const selfPerformanceWithdrawalDecision = 'FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL';
export const segmentClosureDecision = 'SEGMENT_CLOSURE';
export const participationTerminationDecision = 'PARTICIPATION_TERMINATION';
/** 运输委托：提交、换协议版本、把算错的成本作废与重算；承运商对订舱的答复。 */
export const commissionSubmissionDecision = 'TRANSPORT_COMMISSION_SUBMISSION';
export const commissionRevisionDecision = 'TRANSPORT_COMMISSION_AGREEMENT_REVISION';
export const occurrenceInvalidationDecision = 'TRANSPORT_CHARGE_OCCURRENCE_INVALIDATION';
export const occurrenceRegistrationDecision = 'TRANSPORT_CHARGE_OCCURRENCE_REGISTRATION';
export const bookingAnswerDecision = 'BOOKING_ANSWER_ENTRY';

/** 代客户登记对账单争议，原词取自 accessidentity.DecisionStatementDisputeRegistration（ADR-0354 决定一）。 */
export const statementDisputeRegistrationDecision = 'STATEMENT_DISPUTE_REGISTRATION';
/** 核实后处理对账单争议，与登记分开授予，原词取自 accessidentity.DecisionStatementDisputeResolution（ADR-0354 决定二）。 */
export const statementDisputeResolutionDecision = 'STATEMENT_DISPUTE_RESOLUTION';

/** 提交申报，也管写明一个报关批次由谁报关，原词取自 accessidentity.DecisionCustomsDeclarationSubmission。 */
export const customsDeclarationSubmissionDecision = 'CUSTOMS_DECLARATION_SUBMISSION';
/** 清关单从建到关各一种，词以 internal/accessidentity 的 DecisionKind 为准。 */
export const customsCaseEstablishmentDecision = 'CUSTOMS_CASE_ESTABLISHMENT';
export const customsSubmissionAuthorizationDecision = 'CUSTOMS_SUBMISSION_AUTHORIZATION';
export const customsManualLodgementDecision = 'CUSTOMS_MANUAL_LODGEMENT';
export const customsResultEntryDecision = 'CUSTOMS_EXTERNAL_RESULT_ENTRY';
/** 更正接口送来的海关结果另有这一种；更正人工录入的只要上面那一种。 */
export const customsInterfaceCorrectionDecision = 'CUSTOMS_INTERFACE_RESULT_CORRECTION';
export const customsCaseClosureDecision = 'CUSTOMS_CASE_CLOSURE';
export const externalManifestEntryDecision = 'EXTERNAL_MANIFEST_ENTRY';
export const regulatoryCredentialDecision = 'REGULATORY_CREDENTIAL_REGISTRATION';

/** 放行门禁核对，也管卡关清单上的「重新检查」与「了结」，原词取自 accessidentity.DecisionReleaseGateVerification。 */
export const releaseGateVerificationDecision = 'RELEASE_GATE_VERIFICATION';

/** 人工登记一笔供应商成本（承运商调整、报关费、服务费）与撤下，原词取自 accessidentity.DecisionSupplierCostAdjustmentRegistration。 */
export const manualSupplierCostDecision = 'SUPPLIER_COST_ADJUSTMENT_REGISTRATION';

/** 照来件登记一份供应商账单并逐行裁决匹配，原词取自 accessidentity.DecisionSupplierBillReception（ADR-0340 决定一）。 */
export const supplierBillReceptionDecision = 'SUPPLIER_BILL_RECEPTION';
/**
 * 对账单一行上的一段给出结论（通过形成审核应付、或拒绝），与接收分开授予，原词取自 accessidentity.DecisionSupplierBillAudit
 * （ADR-0340 决定二、ADR-0357 决定二）。
 */
export const supplierBillAuditDecision = 'SUPPLIER_BILL_AUDIT';
/** 把一段挂成争议与对争议再审，与审核应付分开授予，原词取自 accessidentity.DecisionSupplierBillDisputeDecision（ADR-0357 决定二）。 */
export const supplierBillDisputeDecision = 'SUPPLIER_BILL_DISPUTE_DECISION';

/** 运营决定入口摆不摆：同登记入口，明确知道没有那一种运营决定授予才收起，不知道就摆。 */
export function mayMakeDecision(held: HeldGrants | undefined, decision: string): boolean {
  return held === undefined || held.decisions.has(decision);
}

/** 登记与发布入口摆不摆：明确知道没有登记册配置写授予才收起，不知道就摆。 */
export function mayWriteRegistry(held: HeldGrants | undefined): boolean {
  return held === undefined || held.faces.has(registryWriteFace);
}

/** 操作者页的写入口摆不摆：明确知道没有操作者接入管理授予才收起；自查口被挡住时没查到这一格，照摆。 */
export function mayAdministerAccess(held: HeldGrants | undefined): boolean {
  return held === undefined || held.readProbeRefused === true || held.faces.has(operatorAccessAdministrationFace);
}

/** 入口按授予收起时，原本指向它的文案改说这一句：说谁能用，不让人去找本页没有摆出的签或按钮。 */
export const hiddenEntryHint = '登记与发布入口只对持登记册配置写授予的操作者显示。';

/**
 * 空态与说明里指向写入口的那半句。入口摆着时照说它在哪（`pointer`）；入口按授予收起时换成 `whenHidden`，默认 hiddenEntryHint——
 * 文案跟着入口走，否则查阅员会被指去一个看不见的「登记」签。本页本来就没有那个入口、只是在说载体从哪来的，另给一句或给空串。
 */
export function entryHint(mayWrite: boolean, pointer: string, whenHidden: string = hiddenEntryHint): string {
  return mayWrite ? pointer : whenHidden;
}

/**
 * 运营决定入口按授予收起时，原处改说的那一句：说这个动作只对持哪一种授予的人显示，与 hiddenEntryHint 同一个说法，不让人以为
 * 页面坏了、也不指去一个看不见的按钮。授予的中文名由调用方取用语词典（本文件只做类型导入，不引词典）。授予名与动作同名时不把
 * 同一个词念两遍；有的调用方给授予名带了书名号式的引号，比的时候去掉。
 */
export function hiddenDecisionHint(action: string, grant: string): string {
  if (grant.replace(/[「」]/g, '') === action) return `${action}入口只对持这项授予的操作者显示。`;
  return `${action}入口只对持${grant}授予的操作者显示。`;
}
