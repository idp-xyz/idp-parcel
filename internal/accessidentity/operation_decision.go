package accessidentity

import (
	"errors"
	"strings"
	"time"
)

// ErrDecisionKindUnknown 表示给出的决定种类不在 ADR-0151 决定一列出的那几种里。
var ErrDecisionKindUnknown = errors.New("access identity: decision kind is unknown")

// ErrDecisionKindRequired 表示「运营决定」这一格没带决定种类：它的授予按租户 × 决定种类登记
// （ADR-0151 决定一），不带种类的一笔等于把所有决定一并授出。经 NewOperationDecisionGrant 建。
var ErrDecisionKindRequired = errors.New("access identity: operation decision grant needs a decision kind")

// DecisionKind 是「运营决定」能力面下的决定种类（ADR-0151 决定一）。
//
// 种类是册的列，由产品的角色模型定；某租户把哪位操作者授予哪一种决定，才是租户取值。待识别重核是复核页上对指名的一件待识别
// 实物按存下的号再问一次 PS（ADR-0199 决定三），管理台上作判断的口照决定一归这一面。
// 身份冲突处置是复核页上对一件判身份冲突的作业实物指定一件候选或确认都不是（ADR-0210 决定一）；授予就是它全部的授权门。
// 运输委托提交是运营人员向外部服务提供方
// 提出明确的运输范围与条件（ADR-0202 决定一），委托、订舱、取消各口每口一种，授予的粒度等于权力的粒度。
type DecisionKind string

const (
	DecisionManualReviewCompletion              DecisionKind = "MANUAL_REVIEW_COMPLETION"
	DecisionActiveRejection                     DecisionKind = "ACTIVE_REJECTION"
	DecisionAuthorizedDisposition               DecisionKind = "AUTHORIZED_DISPOSITION"
	DecisionControlledClosure                   DecisionKind = "CONTROLLED_CLOSURE"
	DecisionControlledReopening                 DecisionKind = "CONTROLLED_REOPENING"
	DecisionSegmentClosure                      DecisionKind = "SEGMENT_CLOSURE"
	DecisionDispatchTaskRegistration            DecisionKind = "DISPATCH_TASK_REGISTRATION"
	DecisionLoadAssignment                      DecisionKind = "LOAD_ASSIGNMENT"
	DecisionParticipationTermination            DecisionKind = "PARTICIPATION_TERMINATION"
	DecisionEffectiveTimeJudgment               DecisionKind = "EFFECTIVE_TIME_JUDGMENT"
	DecisionCarrierFirstEffectivePickupJudgment DecisionKind = "CARRIER_FIRST_EFFECTIVE_PICKUP_JUDGMENT"
	DecisionPendingIdentityRecheck              DecisionKind = "PENDING_IDENTITY_RECHECK"
	DecisionIdentityConflictDisposition         DecisionKind = "IDENTITY_CONFLICT_DISPOSITION"
	DecisionTransportCommissionSubmission       DecisionKind = "TRANSPORT_COMMISSION_SUBMISSION"
)

// DecisionBookingRequestSubmission 是订舱提交（ADR-0202 决定一、五）：运营人员针对一份已提交的运输委托，向它的服务提供方
// 就一个在册的具体班次申请舱位。它与委托提交分开授予：能提交委托的不因此能替任何班次订舱。
const DecisionBookingRequestSubmission DecisionKind = "BOOKING_REQUEST_SUBMISSION"

// DecisionTransportChargeOccurrenceRegistration 是运输收费发生项登记（ADR-0207 决定六）：对已发生的履约事实作一次
// 采购判断——断言采用协议的发生条件已满足、指名服务方与协议版本。它不是现场作业事实，所以归运营决定而不归作业事实面。
const DecisionTransportChargeOccurrenceRegistration DecisionKind = "TRANSPORT_CHARGE_OCCURRENCE_REGISTRATION"

// 容量预占与容量释放（ADR-0203 决定三）：为一个业务范围占住一个池的一段容量，与把其中未消耗的部分还回去。两者是运营
// 人员作出的生产决定，各成一种：能占的不因此能放，授予的粒度等于权力的粒度。
const (
	DecisionCapacityReservation DecisionKind = "CAPACITY_RESERVATION"
	DecisionCapacityRelease     DecisionKind = "CAPACITY_RELEASE"
)

// 履约段采用运输委托、取消运输委托、取消订舱（ADR-0202 决定一、ADR-0204）：三者都是运营人员作出的生产决定，各成一种。
// 采用把一个在册的实际履约段声明为在一份已提交委托下履约，并随之登记委托下的运输已开始——之后这份委托就取消不了；
// 能提交委托的不因此能取消它，能取消的也不因此能把它挂到段上，授予的粒度等于权力的粒度。
const (
	DecisionFulfillmentSegmentCommissionAdoption DecisionKind = "FULFILLMENT_SEGMENT_COMMISSION_ADOPTION"
	DecisionTransportCommissionCancellation      DecisionKind = "TRANSPORT_COMMISSION_CANCELLATION"
	DecisionBookingRequestCancellation           DecisionKind = "BOOKING_REQUEST_CANCELLATION"
)

// DecisionDeliveryHandoverConfirmation 是送站交接确认（ADR-0212 决定三）：持这一种授予的人指名送站交接单、客户账户、交付方参与方与
// 依据引用，依 party-commercial 的授权交付关系确认交接单对那个客户账户的绑定。只能确认、不能否认——否认是客户账户自己的话，走客户面。
const DecisionDeliveryHandoverConfirmation DecisionKind = "DELIVERY_HANDOVER_CONFIRMATION"

// 关务立案、提交授权确认与申报提交执行（ADR-0227 决定一）：三者都是运营人员作出的生产决定，各成一种。批准与实际提交
// 分开授予——关务 CONTEXT 要求请求、批准、撤销与实际提交权限分别表达，持其中一种不因此取得另一种；首发不启用生产自动申报，
// 提交只经持后一种授予的人逐次发起。
const (
	DecisionCustomsCaseEstablishment       DecisionKind = "CUSTOMS_CASE_ESTABLISHMENT"
	DecisionCustomsSubmissionAuthorization DecisionKind = "CUSTOMS_SUBMISSION_AUTHORIZATION"
	DecisionCustomsDeclarationSubmission   DecisionKind = "CUSTOMS_DECLARATION_SUBMISSION"
)

// DecisionDeliveryDispatchReask 是派送重问（ADR-0230 决定四、七）：让派送发起执行器对派送待形成册上的对象再问一次所有者——按册
// 批量重问与对单个（段，对象）补拍是同一种权力，一种授予：它们都只能在所有者给齐派送要求时形成任务，不能指名工作范围的任何一件，
// 与手工建派送任务（DISPATCH_TASK_REGISTRATION）不是一回事。
const DecisionDeliveryDispatchReask DecisionKind = "DELIVERY_DISPATCH_REASK"

// 外部资金事实采用与监管凭证登记（ADR-0236 决定一）：租户的财务、关务人员照银行回单、凭证原件在管理台手工采用。事实本身仍由外部
// 系统拥有，采用的这一步是运营人员作出的生产决定，所以归运营决定而不归作业事实面；两类各成一种——能采用资金事实的不因此能登凭证，
// 反过来也一样，管钱的与管关务的通常不是一个人。资金事实的更正与首版同一种：更正是采用的一种，随首版的认证与授予（ADR-0151 决定四
// 的同一条判据）。
const (
	DecisionExternalFundsFactAdoption        DecisionKind = "EXTERNAL_FUNDS_FACT_ADOPTION"
	DecisionRegulatoryCredentialRegistration DecisionKind = "REGULATORY_CREDENTIAL_REGISTRATION"
)

// DecisionTransportCommissionAgreementRevision 是委托协议换版（ADR-0231 决定三）：运营人员指名一份运输委托自哪一业务时刻起改按同一协议
// 对象的后继版本采购。它改的是委托此后形成的成本按哪一版协议判，与提交委托、取消委托都不是同一种权力——能提交的不因此能事后改一份
// 已在途委托的协议版本，所以另成一种。
const DecisionTransportCommissionAgreementRevision DecisionKind = "TRANSPORT_COMMISSION_AGREEMENT_REVISION"

// 解除履约段采用与运输收费发生项失效（ADR-0232 决定一、四）：两者都是对已登记声明的更正，各成一种。解除采用撤掉一段与一份委托之间
// 那条声明，委托的开始随之撤回或重新派生；发生项失效说一项已登记的发生项所说的范围不成立，结算据此追加纠错。两者分开授予：能让
// 发生项失效的不因此能改采购组织，能解除采用的也不因此能撤一笔已形成的成本来源——解除被挡在已形成的发生项上，正是要那一步由
// 持后一种授予的人显式做。能采用、能登记的也不因此能更正，更正与登记分开授予，先例是受控关闭与重开分成两种。
const (
	DecisionFulfillmentSegmentCommissionAdoptionWithdrawal DecisionKind = "FULFILLMENT_SEGMENT_COMMISSION_ADOPTION_WITHDRAWAL"
	DecisionTransportChargeOccurrenceInvalidation          DecisionKind = "TRANSPORT_CHARGE_OCCURRENCE_INVALIDATION"
)

// 声明本段由本公司自营与解除它：运营逐段声明一个实际履约段由租户自己的人与车完成，结算据此把那一段当作成本已齐。它与采用委托
// 同是对段由谁履约的声明，却不向外部服务方要任何东西，所以不借采用那一种授予——能把一段挂到委托上的人，不因此能说这一段没有供应商
// 成本。声明与解除分开授予，理由同采用与解除采用。
const (
	DecisionFulfillmentSegmentSelfPerformanceDeclaration DecisionKind = "FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION"
	DecisionFulfillmentSegmentSelfPerformanceWithdrawal  DecisionKind = "FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL"
)

// DecisionAuthorizedReroute 是授权改路（ADR-0284 决定一）：授权角色据一份改路建议择一候选、形成改路决定与新计划。它是路由侧
// 的生产决定，与运输、关务各口的授予互不相通——能提交委托的不因此能改一件包裹的路由。
const DecisionAuthorizedReroute DecisionKind = "AUTHORIZED_REROUTE"

// DecisionControlReleaseRefusalHandling 是释放拒收处理（ADR-0293 决定三）：运维核对后在结算侧释放一笔被提供方确定不受理的占用，或把它
// 标记为已在别处处理，并让接受链重驱那份委托。它不与授权处置（AUTHORIZED_DISPOSITION）共用——授权处置是对一份受限委托去向的业务处置，
// 这一种是对已越过业务决定的资金占用的运维处理，职责不同，授予也分开：能处置委托的不因此能替一笔被拒收的释放销账。
const DecisionControlReleaseRefusalHandling DecisionKind = "CONTROL_RELEASE_REFUSAL_HANDLING"

// DecisionCancellationOrderConflictResolution 是取消先后冲突的解开（ADR-0295 决定二）：有权主体对册上一份冲突决定「认定取消依据不成立」或「认定
// 边界事实有误、交来源方更正」。它不与授权处置（AUTHORIZED_DISPOSITION）共用——授权处置是对一份受限委托去向的业务处置，这一种是对一件包裹上
// 取消与边界事实谁在先的裁断，认错了会让一件已取消的包裹长出责任起点，或让一件已在网络手里的包裹挂着取消终局，职责不同，授予也分开。
const DecisionCancellationOrderConflictResolution DecisionKind = "CANCELLATION_ORDER_CONFLICT_RESOLUTION"

// 履约尝试待确认结果的认定（ADR-0297 决定二）：复核人核对来源之后，把一件对象在一次上门里还停在待确认的结果定成确定结果。揽收与
// 派送各成一种——能认定揽收的不因此能认定派送，两侧通常不是同一批人；也不与承运商首次有效收寄判断（CARRIER_FIRST_EFFECTIVE_PICKUP_JUDGMENT）
// 共用，那一种判的是承运主体首次接触，这一种认定的是这一次上门里某件对象的结果。
const (
	DecisionPickupAttemptResultConfirmation   DecisionKind = "PICKUP_ATTEMPT_RESULT_CONFIRMATION"
	DecisionDeliveryAttemptResultConfirmation DecisionKind = "DELIVERY_ATTEMPT_RESULT_CONFIRMATION"
)

// DecisionPostIntakeServiceDisposition 是收寄后服务处置（ADR-0332 决定二）：有权主体对一件越过取消边界的包裹形成继续、拦截、改送、退运或服务终止的处置决定，
// 向各对象所有者提出范围化请求。它不与授权处置（AUTHORIZED_DISPOSITION）共用——授权处置是对一份受限委托去向的业务处置，这一种改的是一件已在网络手里的包裹
// 的实物去向与后续服务，认错了会让包裹被扣、被退或被终止服务；也不与取消先后冲突的解开共用，那一种裁断的是取消与边界事实谁在先。谁持有是租户取值，未登记时没有人能决定。
const DecisionPostIntakeServiceDisposition DecisionKind = "POST_INTAKE_SERVICE_DISPOSITION"

// 监管运输处置承接与替代/退运旅程启动（ADR-0337 决定一）：运输运营对关务协作事项形成承接决定，与授权业务角色启动独立的备用或退运
// 旅程，各成一种。不与运输委托提交（TRANSPORT_COMMISSION_SUBMISSION）共用——那一种是向服务提供方提出运输范围，这两种是接受
// 监管移动责任与开一条新旅程；能承接的不因此能开旅程，开旅程的也不因此能替运输方接受监管责任。
const (
	DecisionRegulatoryDispositionAcceptance DecisionKind = "REGULATORY_DISPOSITION_ACCEPTANCE"
	DecisionAlternateJourneyStart           DecisionKind = "ALTERNATE_JOURNEY_START"
)

// 内部合规限制的建立与决定（ADR-0334 决定七）：限制责任来源之下的运营人员形成一份内部合规限制，与对限制自己的覆盖项追加确认或解除决定，
// 各成一种。能建立的不因此能解除——解除是限制责任来源的话，授予的粒度等于权力的粒度；也不与授权处置（AUTHORIZED_DISPOSITION）共用，那一种
// 处置的是一份受限委托的去向，这两种改的是动作准入读到的限制册。谁持有是租户取值，未登记时没有人能建立或解除。
const (
	DecisionInternalRestrictionEstablishment DecisionKind = "INTERNAL_RESTRICTION_ESTABLISHMENT"
	DecisionInternalRestrictionDecision      DecisionKind = "INTERNAL_RESTRICTION_DECISION"
)

// DecisionCustomsCaseClosure 是关务案件关闭（UC-CC-010 的关闭入口）：有权角色对进行中的关务案件请求关闭，关闭核对逐项盘点义务、全部终结或被有效承接才
// 形成关闭决定。它与关务建案（CUSTOMS_CASE_ESTABLISHMENT）分开授予——关务 CONTEXT 要求关闭决定角色不由管理员或通用关务角色代替，能建案的
// 不因此能关案。受控重开是另一种权力（原关闭责任来源约束），不在这一种里。谁持有是租户取值，未登记时没有人能关案。
const DecisionCustomsCaseClosure DecisionKind = "CUSTOMS_CASE_CLOSURE"

// DecisionReleaseGateVerification 是放行门禁核对（UC-CC-009）：有权角色对一个申报范围、一个拟执行动作和一个监管边界请求形成放行门禁核对，
// 落册并向下游发意图。门禁满足不生成放行，所以它与关务建案、申报提交、关案都不共用——UC-CC-009 要求税费结果接收、付款核对、门禁核对与
// 外部放行接收分别授权，持其中一种不因此取得另一种。谁持有是租户取值，未登记时没有人能请求核对。
const DecisionReleaseGateVerification DecisionKind = "RELEASE_GATE_VERIFICATION"

// 节点监管协作承接（ADR-0338 决定一）：节点作业责任角色对关务协作事项形成承接决定（已承接、部分承接、待补充、拒绝），自成一种。不与
// 送站交接确认（DELIVERY_HANDOVER_CONFIRMATION）或身份冲突处置共用——那两种裁断的是交付范围与实物身份，这一种是接受现场监管作业责任；
// 也不与现场执行事实登记（作业事实登记面的 NODE_COLLABORATION_EXECUTION）共用：能承接的人不因此能替现场登记已做了什么。
const DecisionNodeCollaborationAcceptance DecisionKind = "NODE_COLLABORATION_ACCEPTANCE"

// 结算的两种运营决定（ADR-0339 决定一、二）：点名一笔客户费用补拍确认，与发布一期客户对账单。确认只把一笔费用按它自己的确认条件
// 定格，发布要列一期的费用、报合计并固定单号与账期，做这两件事的通常不是同一批人，授予分开。
const (
	DecisionChargeConfirmation   DecisionKind = "CHARGE_CONFIRMATION"
	DecisionStatementPublication DecisionKind = "STATEMENT_PUBLICATION"
)

// 供应商账单的两种运营决定（ADR-0340 决定一、二）：接收一份账单并裁决逐行匹配，与对一行形成审核应付。UC-SA-004 要求账单接收与
// 审核应付分别授权——能录账单的人不因此能放行应付，审核的人也不因此能改供应商的主张。
const (
	DecisionSupplierBillReception DecisionKind = "SUPPLIER_BILL_RECEPTION"
	DecisionSupplierBillAudit     DecisionKind = "SUPPLIER_BILL_AUDIT"
)

// DecisionSupplierBillDisputeDecision 是供应商账单的争议决定（ADR-0357 决定二）：把一行上的一段挂成争议，与核实后对争议再审。
// UC-SA-004 要求争议决定与审核应付分别授权——能把一段挂起或解开的人不因此能放行应付或终局拒绝，那两样仍要审核应付授予；再审给出
// 通过或拒绝，所以两种都要。
const DecisionSupplierBillDisputeDecision DecisionKind = "SUPPLIER_BILL_DISPUTE_DECISION"

// DecisionPostIntakeManualItemHandling 是待人工处理项的处理结果登记（ADR-0341 决定三）：运营人员对收寄后服务处置决定留下的一项人工请求项登记「已处理」
// 或「无法处理」。它与收寄后服务处置（POST_INTAKE_SERVICE_DISPOSITION）分开授予——形成决定的人与在现场办完这些事的人通常不是同一批，登记的结果还是
// 其后各方读回承接情况的依据。谁持有是租户取值，未登记时没有人能登记。
const DecisionPostIntakeManualItemHandling DecisionKind = "POST_INTAKE_MANUAL_ITEM_HANDLING"

// 客户对账单争议的两种运营决定（ADR-0354 决定一、二）：照客户来电或来信代登记一项争议，与核实后形成处理结果。UC-SA-003 要求争议
// 处理单独授权；登记的通常是客服、处理的是财务，能代客户提出异议的人不因此能裁定它，能裁定的人也不因此能替客户提出。
const (
	DecisionStatementDisputeRegistration DecisionKind = "STATEMENT_DISPUTE_REGISTRATION"
	DecisionStatementDisputeResolution   DecisionKind = "STATEMENT_DISPUTE_RESOLUTION"
)

// DecisionRegulatoryRestrictionEstablishment 与 DecisionRegulatoryRestrictionRelease 是关务人员依据一条已接收的外部监管结果
// 建立、解除监管限制的两种决定。两种分开授予：能把一条扣留决定登成限制的人，不因此能凭一条放行结果解除它。依据由关务
// 的编排对外部结果册核，本册只管谁此刻持有哪一种。
const (
	DecisionRegulatoryRestrictionEstablishment DecisionKind = "REGULATORY_RESTRICTION_ESTABLISHMENT"
	DecisionRegulatoryRestrictionRelease       DecisionKind = "REGULATORY_RESTRICTION_RELEASE"
)

// DecisionExceptionCaseTakeUp、DecisionExceptionCaseClosure 与 DecisionExceptionCaseMerge 是异常运营人员对一份异常案件的三种
// 决定：接单、以明确结论关闭、把重复案件归并进主案件。三种分开授予——能接单的不因此能下关闭结论，能关闭的不因此能把
// 一份案件并进另一份。
const (
	DecisionExceptionCaseTakeUp  DecisionKind = "EXCEPTION_CASE_TAKE_UP"
	DecisionExceptionCaseClosure DecisionKind = "EXCEPTION_CASE_CLOSURE"
	DecisionExceptionCaseMerge   DecisionKind = "EXCEPTION_CASE_MERGE"
)

// DecisionEvidenceSubmission、DecisionEvidenceAppraisal 与 DecisionEvidenceDisclosurePreparation 是异常运营人员对证据的三种
// 决定：把收到的一份材料登成证据项、经调查对它作出采信或不采信的评价、为它准备一份对外披露的脱敏版本。三种分开授予——
// 能登材料的不因此能评价它的真伪，能评价的不因此能决定把什么给外面看。
const (
	DecisionEvidenceSubmission            DecisionKind = "EVIDENCE_SUBMISSION"
	DecisionEvidenceAppraisal             DecisionKind = "EVIDENCE_APPRAISAL"
	DecisionEvidenceDisclosurePreparation DecisionKind = "EVIDENCE_DISCLOSURE_PREPARATION"
)

// DecisionCustomerDisclosureDecision 与 DecisionCustomerDisclosureAuthorization 是客户可见异常披露上的两种决定：对一条异常
// 信号发起披露判断（结论由披露规则给，人不给结论），以及对一份停在待授权的决定确认发布。两种分开授予——能发起判断的
// 不因此能放行对客户的披露；首发的默认口径是逐条由授权角色确认。
const (
	DecisionCustomerDisclosureDecision      DecisionKind = "CUSTOMER_DISCLOSURE_DECISION"
	DecisionCustomerDisclosureAuthorization DecisionKind = "CUSTOMER_DISCLOSURE_AUTHORIZATION"
)

// DecisionCustomerExceptionNotification 是把一份已成立的`披露`决定通知客户：首次发送与失败后的重发是同一种决定。它与
// 披露授权分开授予——确认可以披露的人不因此是按下发送的人。
const DecisionCustomerExceptionNotification DecisionKind = "CUSTOMER_EXCEPTION_NOTIFICATION"

// 对账单发布之后的四种结算运营决定：对一笔已确认费用登记调整（计价纠错或商业让利）、依据作废整张对账单、把后到的已确认
// 费用纳入后续账期、把一笔既有调整纳入后续账期。四种分开授予——能登记让利的不因此能作废整单。
const (
	DecisionChargeAdjustmentRegistration DecisionKind = "CHARGE_ADJUSTMENT_REGISTRATION"
	DecisionStatementVoid                DecisionKind = "STATEMENT_VOID"
	DecisionLateChargeInclusion          DecisionKind = "LATE_CHARGE_INCLUSION"
	DecisionAdjustmentInclusion          DecisionKind = "ADJUSTMENT_INCLUSION"
)

// DecisionCustomsExternalResultEntry 是关务人员照海关回执把一条外部监管结果录进来。它与集成客户端族的同一类事实并存：
// 有对接的由外部系统推，没有对接的由人照原件录，录入人与原件记在结果上。
const DecisionCustomsExternalResultEntry DecisionKind = "CUSTOMS_EXTERNAL_RESULT_ENTRY"

// DecisionCustomsInterfaceResultCorrection 是用人工录入更正一条海关接口送来的结果。它与录入分开授予：照回执补录的人不因此能
// 改掉接口送来的那一份；更正人工录入的结果只要录入那一种。
const DecisionCustomsInterfaceResultCorrection DecisionKind = "CUSTOMS_INTERFACE_RESULT_CORRECTION"

// DecisionExternalTrackingEntry 是操作员照承运商给的材料把轨迹录进来或批量导入。认领规则与轨迹源适配器那一路相同，
// 录入人与原件另记一本留痕。
const DecisionExternalTrackingEntry DecisionKind = "EXTERNAL_TRACKING_ENTRY"

// DecisionCustomsManualLodgement 是关务人员在线下递交一版申报之后回来记「已递交」。它与提交执行分开授予：形成提交
// 版本的人不因此是递交它的人。
const DecisionCustomsManualLodgement DecisionKind = "CUSTOMS_MANUAL_LODGEMENT"

// DecisionBookingAnswerEntry 是操作员照承运方的电话或邮件把订舱答复录进来。它与订舱提交分开授予：提出订舱的人不因此
// 能替承运方记下「已接受」。
const DecisionBookingAnswerEntry DecisionKind = "BOOKING_ANSWER_ENTRY"

// DecisionExternalManifestEntry 是操作员照承运商给的材料把外部监管舱单的引用（及其版本推进）录进来。
const DecisionExternalManifestEntry DecisionKind = "EXTERNAL_MANIFEST_ENTRY"

// DecisionETAEntry 是操作员把一件包裹到某个里程碑的预计到达录进来：承运商告知的，或运营自己估的。
const DecisionETAEntry DecisionKind = "ETA_ENTRY"

// DecisionManualMeasurementEntry 是操作员照现场单据把一次称重或量方录进来，或作废一条已登记的测量。
// 设备上报走作业事实登记，不走这一种决定。
const DecisionManualMeasurementEntry DecisionKind = "MANUAL_MEASUREMENT_ENTRY"

// DecisionGoodsRecordOnBehalf 是商品代录（ADR-0384 决定二）：持这一种授予的人按货主授权，替一个本租户已登记的货主客户账户登记商品修订。
// 货主自己维护商品走客户面，不因此取得这一种决定；谁持有是租户取值。
const DecisionGoodsRecordOnBehalf DecisionKind = "GOODS_RECORD_ON_BEHALF"

// DecisionInboundPreAdviceRecordOnBehalf 是入库预报代录（ADR-0384 决定二）：持这一种授予的人按货主授权代录提交、告知更新与撤回。
// 货主自己提交走客户面；谁持有是租户取值。代录撤回不带决定标识，重放身份取被指名的预报。
const DecisionInboundPreAdviceRecordOnBehalf DecisionKind = "INBOUND_PRE_ADVICE_RECORD_ON_BEHALF"

// DecisionInboundPreAdviceClose 是入库预报完结（ADR-0384 决定二）：持这一种授予的人确认一份预报收货结束。
// 不带决定标识，重放身份取被指名的预报。谁持有是租户取值。
const DecisionInboundPreAdviceClose DecisionKind = "INBOUND_PRE_ADVICE_CLOSE"

// DecisionReceiptDiscrepancyRecordOnBehalf 是收货差异结论代录（ADR-0384 决定二）：持这一种授予的人按货主授权代录结论。
// 不带决定标识，重放身份取被指名的差异。谁持有是租户取值。
const DecisionReceiptDiscrepancyRecordOnBehalf DecisionKind = "RECEIPT_DISCREPANCY_RECORD_ON_BEHALF"

// DecisionUnclaimedArrivalClaim 是待认领到货的认领与认领撤销（UC-WF-005；ADR-0384 决定二）。
// 认领与撤销共用这一种授予，各自按自己的决定标识判重。谁持有是租户取值。
const DecisionUnclaimedArrivalClaim DecisionKind = "UNCLAIMED_ARRIVAL_CLAIM"

// DecisionUnclaimedArrivalDisposition 是待认领到货的处置（UC-WF-005；ADR-0384 决定二）。
// 与认领分开授予：能认领的不因此能处置。谁持有是租户取值。
const DecisionUnclaimedArrivalDisposition DecisionKind = "UNCLAIMED_ARRIVAL_DISPOSITION"

// DecisionConditionRestore 是次品转良品（UC-WF-007；ADR-0384 决定二）。
// 与库内作业事实分开授予：能登记移库的不因此能把次品转回良品。谁持有是租户取值。
const DecisionConditionRestore DecisionKind = "CONDITION_RESTORE"

// DecisionProcessingInstruction 是加工指令的运营发起与作废（UC-WF-008；ADR-0384 决定二）。
// 发起与作废共用这一种授予。拆分与加工同一词。谁持有是租户取值。
const DecisionProcessingInstruction DecisionKind = "PROCESSING_INSTRUCTION"

// DecisionRelabelInstruction 是商品换标指令的运营发起与作废（UC-WF-008；ADR-0384 决定二）。
// 与加工分开授予。谁持有是租户取值。
const DecisionRelabelInstruction DecisionKind = "RELABEL_INSTRUCTION"

// DecisionStockFreeze 是库存冻结与解冻（UC-WF-009；ADR-0384 决定二）。
// 冻结与解冻共用这一种授予。谁持有是租户取值。
const DecisionStockFreeze DecisionKind = "STOCK_FREEZE"

// DecisionStockCount 是盘点的创建、开始、完成与作废（UC-WF-010；ADR-0384 决定二）。
// 四步共用这一种授予。谁持有是租户取值。
const DecisionStockCount DecisionKind = "STOCK_COUNT"

// DecisionStockAdjustmentApproval 是库存差异、库存调整与建账导入的批准和驳回（UC-WF-011；ADR-0384 决定二）。
// 这一支先接到盘点差额。谁持有是租户取值。
const DecisionStockAdjustmentApproval DecisionKind = "STOCK_ADJUSTMENT_APPROVAL"

// DecisionStockAdjustmentSubmission 是库存调整的提交（UC-WF-011；ADR-0384 决定二）。
// 提交不改账。谁持有是租户取值。
const DecisionStockAdjustmentSubmission DecisionKind = "STOCK_ADJUSTMENT_SUBMISSION"

// DecisionOutboundRequestRecordOnBehalf 是出库请求代录（UC-WF-012；ADR-0384 决定二）。
// 谁持有是租户取值。
const DecisionOutboundRequestRecordOnBehalf DecisionKind = "OUTBOUND_REQUEST_RECORD_ON_BEHALF"

// DecisionWaveRelease 是把已预占的出库请求放进波次（UC-WF-013）。谁持有是租户取值。
const DecisionWaveRelease DecisionKind = "WAVE_RELEASE"

// DecisionOutboundConfirmationCorrection 是出库确认的更正（UC-WF-015）。改时点当场成立；判不成立只留下待回补，回补的批准仍用库存调整批准。谁持有是租户取值。
const DecisionOutboundConfirmationCorrection DecisionKind = "OUTBOUND_CONFIRMATION_CORRECTION"

// DecisionReturnRecordOnBehalf 是退货代录（UC-WF-017；ADR-0384 决定二）。预报与处置共用这一种授予。谁持有是租户取值。
const DecisionReturnRecordOnBehalf DecisionKind = "RETURN_RECORD_ON_BEHALF"

// DecisionStockImportSubmission 是建账导入提交（UC-WF-006；ADR-0384 决定二）。
// 带决定标识的是提交，重放身份就是导入标识。批准与驳回是另一种授予。谁持有是租户取值。
const DecisionStockImportSubmission DecisionKind = "STOCK_IMPORT_SUBMISSION"

// DecisionLabelTransactionOperation 是面单交易的经办：建立（手工指名渠道依据或按映射择优）、提交渠道、标记结果
// 不确定、追加后续动作。它是运营企业自己对一笔面单交易的动作，与下面那种「照渠道门户或邮件录入渠道结果」分开授予
// （dox/decisions.md「产品形态」里手工口的同一条纪律）：经办的人不因此取得替渠道作答的资格。谁持有是租户取值。
const DecisionLabelTransactionOperation DecisionKind = "LABEL_TRANSACTION_OPERATION"

// DecisionLabelChannelResultEntry 是人工录入面单渠道结果：没有渠道连接器时，操作员照渠道门户、回执或邮件把一笔
// 面单交易的渠道结果（成功 / 部分成功 / 失败与逐件面单号）录进来，录入人与所凭原件另记留痕。谁持有是租户取值。
const DecisionLabelChannelResultEntry DecisionKind = "LABEL_CHANNEL_RESULT_ENTRY"

// DecisionLabelChannelEndpointRegistration 是登记渠道端点：一个渠道账号走哪家连接器、去哪个地址、凭据变量叫什么、等多久、
// 渠道要的固定取值。它决定钱从哪个账号出、面单从哪里买，与经办交易分开授予。谁持有是租户取值。
const DecisionLabelChannelEndpointRegistration DecisionKind = "LABEL_CHANNEL_ENDPOINT_REGISTRATION"

// DecisionSupplierCostAdjustmentRegistration 是登记与撤下承运商调整成本：承运商事后在账单上单方面加的钱，评价算不出来，
// 凭承运商的原件按件登成一份预期成本，账单行才有成本可对、审核才通过得了。它等于认下一笔应付的依据，与接收账单、审核
// 账单分开授予——能审核的人不因此能给自己要通过的那一行造出成本来。谁持有是租户取值。
const DecisionSupplierCostAdjustmentRegistration DecisionKind = "SUPPLIER_COST_ADJUSTMENT_REGISTRATION"

// DecisionChannelSelectionSourcingRegistration 是登记渠道择优取数：一个商业范围下客户对渠道有没有约束、各候选在哪个采购
// 计价范围里比，以及每个渠道产品走哪条账号使用授权、按哪一版供应商协议、用哪一版采购价卡。它定下面单从哪个账号、按
// 什么价买，与经办交易分开授予。谁持有是租户取值。
const DecisionChannelSelectionSourcingRegistration DecisionKind = "CHANNEL_SELECTION_SOURCING_REGISTRATION"

// DecisionLabelChannelTieRuling 是裁决渠道并列：择优在最低价上并列、选不出唯一一条时，点名并列中的一条并给依据。它是在
// 比不出高下时替系统指定渠道，经办交易的人不因此能指定。谁持有是租户取值。
const DecisionLabelChannelTieRuling DecisionKind = "LABEL_CHANNEL_TIE_RULING"

// DecisionManualReceptionEntry 是手工登记收寄：网点没有作业终端时，操作员照现场的收货单据把一次送站的接收、拒收或只扫描录进来，
// 与设备上报同走一个收寄用例。设备上报走作业事实登记，不走这一种决定；它与录入称重量方分开授予——能补录测量的人不因此能替网点
// 认下控制。待识别实物的「补录货物上的号码」同归这一种：补录是照货物写下观察，不是身份判断，能照收货单据录一次送站的人也就能
// 照货物把号补上。谁持有是租户取值。
const DecisionManualReceptionEntry DecisionKind = "MANUAL_RECEPTION_ENTRY"

// DecisionManualConsolidationEntry 是手工登记集包：网点没有作业终端时，操作员照装袋单把开袋、装进、取出、封袋、开封与用完关掉录进来。
// 六步共用这一种——照单据录现场装了什么是同一种权力；与手工登记收寄、录入称重量方分开授予，封过的袋子交运输时照它展开成包裹，
// 能收货的人不因此能说袋里装了什么。谁持有是租户取值。
const DecisionManualConsolidationEntry DecisionKind = "MANUAL_CONSOLIDATION_ENTRY"

// DecisionManualTransportFactEntry 是手工登记运输事实：运输全部外包、没有场外作业设备的租户，操作员照承运方给的交接单与签收单
// 把交接、派送结果与有效交付录进来，各走设备上报背后的同一个用例。三样共用这一种：照单据录承运方做了什么是同一种权力。它与
// 手工登记收寄分开授予——替网点认下控制与替承运方认下交付不是同一件事。谁持有是租户取值。
const DecisionManualTransportFactEntry DecisionKind = "MANUAL_TRANSPORT_FACT_ENTRY"

// DecisionSignalEpisodeEnd 是异常运营人员结束一期信号发作期：凭一份解除依据说明这段影响已经过去。它与案件的三种决定分开
// 授予——能关案件的不因此能说信号背后的那件事已经解除；发作期结束也不关闭关联的案件。谁持有是租户取值。
const DecisionSignalEpisodeEnd DecisionKind = "SIGNAL_EPISODE_END"

// DecisionExceptionSignalRecord 是手工登记异常：派送失败、海关扣货、客户投诉破损这类今天没有来源自动形成信号的事，操作员照一份
// 原件登进来，与自动形成的信号走同一个分诊。它与案件、发作期的各种决定分开授予——能登异常的不因此能接单、关案或说影响已经过去。
// 谁持有是租户取值。
const DecisionExceptionSignalRecord DecisionKind = "EXCEPTION_SIGNAL_RECORD"

// 索赔受理之后各步的运营决定，五种分开授予（UC-VE-007「证据查看、索赔受理、延期批准、撤回确认、责任裁定、复核……分别授权」）。
// 谁持有是租户取值。
const (
	// DecisionClaimRecordOnBehalf 是客服替客户登记一项索赔、凭客户的撤回要求替他撤回：都是照客户的原件转述，不作判断。
	DecisionClaimRecordOnBehalf DecisionKind = "CLAIM_RECORD_ON_BEHALF"
	// DecisionClaimEligibilityScreening 是按规则核资格，以及记下索赔材料收到了哪些：结论由规则与事实给，办的人不替它判断。
	DecisionClaimEligibilityScreening DecisionKind = "CLAIM_ELIGIBILITY_SCREENING"
	// DecisionClaimEligibilityRuling 是裁定系统核不了的那几件事、批准补充延期、对逾期未补的定去留：这几步由人判断，与照规则核分开。
	DecisionClaimEligibilityRuling DecisionKind = "CLAIM_ELIGIBILITY_RULING"
	// DecisionClaimLiabilityConclusion 是认定赔偿责任。
	DecisionClaimLiabilityConclusion DecisionKind = "CLAIM_LIABILITY_CONCLUSION"
	// DecisionClaimLiabilityReview 是复核责任结论，与认定分开授予，租户可以交给另一个人。
	DecisionClaimLiabilityReview DecisionKind = "CLAIM_LIABILITY_REVIEW"
)

// DecisionClaimCompensation 是核定一项索赔赔多少、怎么给（UC-SA-007）。它定下给客户的钱，与认定责任分开授予：认得了责任的人不
// 因此能定金额。改定先前的核定也是它。谁持有是租户取值。
const DecisionClaimCompensation DecisionKind = "CLAIM_COMPENSATION"

// 向供应商（或别的责任方）追偿的三种运营决定，谁持有是租户取值。
const (
	// DecisionRecoveryHandling 是办理追偿：立一项、记期限、通知与提出、记对方怎么答的。都照往来的原件记，不作金额判断。
	DecisionRecoveryHandling DecisionKind = "RECOVERY_HANDLING"
	// DecisionRecoveryClosure 是结束一项没追到或不再追的。与办理分开：办的人自己结掉一项，就没有第二个人看过放弃得对不对。
	DecisionRecoveryClosure DecisionKind = "RECOVERY_CLOSURE"
	// DecisionRecoveryAmount 是核定向对方主张多少。它与给客户的赔付分开授予：向谁要钱、给谁钱是两件事。
	DecisionRecoveryAmount DecisionKind = "RECOVERY_AMOUNT"
)

// 记账凭证的两种运营决定，谁持有是租户取值。
const (
	// DecisionVoucherPreparation 是从结算事实生成一批记账凭证，与作废一批还没入账的。
	DecisionVoucherPreparation DecisionKind = "VOUCHER_PREPARATION"
	// DecisionVoucherPostingConfirmation 是登记一批凭证在财务系统里已经入账，与撤回这次登记。与生成分开：登记之后这一批就不能再
	// 作废重出，说「已入账」的该是在财务系统里过账的那个人。
	DecisionVoucherPostingConfirmation DecisionKind = "VOUCHER_POSTING_CONFIRMATION"
)

// DecisionShipmentRequestRecordOnBehalf 是运单代录：运营照客户的指令原件，替客户提交运单、撤回运单、取消包裹。三个口共用
// 这一种授予，每次必带所凭原件、记下代录人，不问合同委派（dox/decisions.md「运单代录」）。谁持有是租户取值。
const DecisionShipmentRequestRecordOnBehalf DecisionKind = "SHIPMENT_REQUEST_RECORD_ON_BEHALF"

// 资金映射、核销与核销撤销（dox/decisions.md「结算与经营核算」）：财务照银行回单把一笔已采用的资金指到对账单或账户、按写全的分配
// 核掉、撤回一笔核错的。三步各成一种（UC-SA-005）：能映射的不因此能核销，能核销的不因此能撤销。谁持有是租户取值。
const (
	DecisionFundsMapping             DecisionKind = "FUNDS_MAPPING"
	DecisionFundsApplication         DecisionKind = "FUNDS_APPLICATION"
	DecisionFundsApplicationReversal DecisionKind = "FUNDS_APPLICATION_REVERSAL"
)

// DecisionEnvelopeRedelivery 是重新投递一份停放的事件投递：派发预算耗尽、不再自动重投的信封，运维看过原因后让它经同一条
// 通道再送一次。下游会再处理一次，所以必带原因。它是平台的运维动作，不是哪个上下文的业务决定，与业务决定分开授予——能处置
// 运单的不因此能让任意一份事件重放。谁持有是租户取值。
const DecisionEnvelopeRedelivery DecisionKind = "ENVELOPE_REDELIVERY"

// 试点治理的五种登记决定（2026-12-10 定）：在「试点治理」页上开通准入（准入对照连同生产权威区间）、暂停新准入、提议一次阶段评审
// 或恢复或接管、确认别人的提议、撤回自己的提议。它们是产品实例级的治理动作，不是哪个业务上下文的决定，与 ENVELOPE_REDELIVERY
// 一样不进任何角色组、逐人授予；谁持有、对应租户的哪个角色名是租户取值。分成五种是为了配得出两人规则：评审、恢复、接管由一人
// 提议、另一人确认（规则在 pilotgovernance 的 RegistrationProposal），提议与确认分开授，才能让「这个人只提、那个人只确认」。
const (
	DecisionGovernanceAdmissionOpening   DecisionKind = "GOVERNANCE_ADMISSION_OPENING"
	DecisionGovernanceSuspension         DecisionKind = "GOVERNANCE_SUSPENSION"
	DecisionGovernanceProposal           DecisionKind = "GOVERNANCE_PROPOSAL"
	DecisionGovernanceConfirmation       DecisionKind = "GOVERNANCE_CONFIRMATION"
	DecisionGovernanceProposalWithdrawal DecisionKind = "GOVERNANCE_PROPOSAL_WITHDRAWAL"
)

var decisionKinds = []DecisionKind{
	DecisionManualReviewCompletion, DecisionActiveRejection, DecisionAuthorizedDisposition,
	DecisionControlledClosure, DecisionControlledReopening,
	DecisionSegmentClosure, DecisionDispatchTaskRegistration, DecisionLoadAssignment, DecisionParticipationTermination,
	DecisionEffectiveTimeJudgment, DecisionCarrierFirstEffectivePickupJudgment,
	DecisionPendingIdentityRecheck,
	DecisionIdentityConflictDisposition,
	DecisionTransportCommissionSubmission,
	DecisionTransportChargeOccurrenceRegistration,
	DecisionCapacityReservation, DecisionCapacityRelease,
	DecisionBookingRequestSubmission,
	DecisionFulfillmentSegmentCommissionAdoption, DecisionTransportCommissionCancellation, DecisionBookingRequestCancellation,
	DecisionDeliveryHandoverConfirmation,
	DecisionCustomsCaseEstablishment, DecisionCustomsSubmissionAuthorization, DecisionCustomsDeclarationSubmission,
	DecisionDeliveryDispatchReask,
	DecisionExternalFundsFactAdoption, DecisionRegulatoryCredentialRegistration,
	DecisionTransportCommissionAgreementRevision,
	DecisionFulfillmentSegmentCommissionAdoptionWithdrawal, DecisionTransportChargeOccurrenceInvalidation,
	DecisionAuthorizedReroute,
	DecisionControlReleaseRefusalHandling,
	DecisionCancellationOrderConflictResolution,
	DecisionPickupAttemptResultConfirmation, DecisionDeliveryAttemptResultConfirmation,
	DecisionPostIntakeServiceDisposition,
	DecisionRegulatoryDispositionAcceptance, DecisionAlternateJourneyStart,
	DecisionInternalRestrictionEstablishment, DecisionInternalRestrictionDecision,
	DecisionCustomsCaseClosure,
	DecisionReleaseGateVerification,
	DecisionNodeCollaborationAcceptance,
	DecisionChargeConfirmation, DecisionStatementPublication,
	DecisionSupplierBillReception, DecisionSupplierBillAudit,
	DecisionPostIntakeManualItemHandling,
	DecisionSupplierBillDisputeDecision,
	DecisionStatementDisputeRegistration, DecisionStatementDisputeResolution,
	DecisionChargeAdjustmentRegistration, DecisionStatementVoid, DecisionLateChargeInclusion, DecisionAdjustmentInclusion,
	DecisionCustomsExternalResultEntry, DecisionCustomsInterfaceResultCorrection,
	DecisionExternalTrackingEntry,
	DecisionCustomsManualLodgement,
	DecisionBookingAnswerEntry,
	DecisionExternalManifestEntry,
	DecisionETAEntry,
	DecisionManualMeasurementEntry,
	DecisionGoodsRecordOnBehalf,
	DecisionInboundPreAdviceRecordOnBehalf,
	DecisionRegulatoryRestrictionEstablishment, DecisionRegulatoryRestrictionRelease,
	DecisionExceptionCaseTakeUp, DecisionExceptionCaseClosure, DecisionExceptionCaseMerge,
	DecisionEvidenceSubmission, DecisionEvidenceAppraisal, DecisionEvidenceDisclosurePreparation,
	DecisionCustomerDisclosureDecision, DecisionCustomerDisclosureAuthorization,
	DecisionCustomerExceptionNotification,
	DecisionInboundPreAdviceClose,
	DecisionReceiptDiscrepancyRecordOnBehalf,
	DecisionUnclaimedArrivalClaim,
	DecisionUnclaimedArrivalDisposition,
	DecisionConditionRestore,
	DecisionProcessingInstruction,
	DecisionRelabelInstruction,
	DecisionStockFreeze,
	DecisionStockCount,
	DecisionStockAdjustmentApproval,
	DecisionStockAdjustmentSubmission,
	DecisionOutboundRequestRecordOnBehalf,
	DecisionWaveRelease,
	DecisionOutboundConfirmationCorrection,
	DecisionReturnRecordOnBehalf,
	DecisionStockImportSubmission,
	DecisionLabelTransactionOperation,
	DecisionLabelChannelResultEntry,
	DecisionLabelChannelEndpointRegistration,
	DecisionSignalEpisodeEnd,
	DecisionShipmentRequestRecordOnBehalf,
	DecisionSupplierCostAdjustmentRegistration,
	DecisionChannelSelectionSourcingRegistration,
	DecisionLabelChannelTieRuling,
	DecisionManualReceptionEntry,
	DecisionManualConsolidationEntry,
	DecisionManualTransportFactEntry,
	DecisionExceptionSignalRecord,
	DecisionClaimRecordOnBehalf, DecisionClaimEligibilityScreening, DecisionClaimEligibilityRuling,
	DecisionClaimLiabilityConclusion, DecisionClaimLiabilityReview, DecisionClaimCompensation,
	DecisionRecoveryHandling, DecisionRecoveryClosure, DecisionRecoveryAmount,
	DecisionFundsMapping, DecisionFundsApplication, DecisionFundsApplicationReversal,
	DecisionVoucherPreparation, DecisionVoucherPostingConfirmation,
	DecisionEnvelopeRedelivery,
	DecisionGovernanceAdmissionOpening, DecisionGovernanceSuspension, DecisionGovernanceProposal,
	DecisionGovernanceConfirmation, DecisionGovernanceProposalWithdrawal,
	DecisionFulfillmentSegmentSelfPerformanceDeclaration, DecisionFulfillmentSegmentSelfPerformanceWithdrawal,
}

// DecisionKinds 交出全部决定种类，顺序固定：这是「运营决定」一格的列，管理台据它摆选项而不在前端抄第二份（ADR-0363 决定二）。
// 交出的是拷贝。
func DecisionKinds() []DecisionKind {
	return append([]DecisionKind(nil), decisionKinds...)
}

// ParseDecisionKind 按字面取值认决定种类，大小写不折叠：册里存的就是这些字面量。
func ParseDecisionKind(value string) (DecisionKind, error) {
	for _, kind := range decisionKinds {
		if string(kind) == value {
			return kind, nil
		}
	}
	return "", ErrDecisionKindUnknown
}

func (kind DecisionKind) String() string { return string(kind) }

// NewOperationDecisionGrant 登一笔「运营决定」授予：能力面固定为 CapabilityOperationDecision，
// 决定种类必填且须是已知的一种。其余各件的纪律同 NewOperatorGrant。
func NewOperationDecisionGrant(
	tenantID string,
	grantID string,
	subject OperatorSubject,
	kind DecisionKind,
	interval EffectiveInterval,
	basis string,
) (OperatorGrant, error) {
	if _, err := ParseDecisionKind(string(kind)); err != nil {
		return OperatorGrant{}, err
	}
	tenant := strings.TrimSpace(tenantID)
	id := strings.TrimSpace(grantID)
	reference := strings.TrimSpace(basis)
	if tenant == "" || id == "" || subject.issuer == "" || interval.startsAt.IsZero() || reference == "" {
		return OperatorGrant{}, ErrIncompleteOperatorRegistration
	}
	return OperatorGrant{
		tenantID:     tenant,
		grantID:      id,
		subject:      subject,
		face:         CapabilityOperationDecision,
		decisionKind: kind,
		interval:     interval,
		basis:        reference,
	}, nil
}

// DecisionKind 交回「运营决定」授予的决定种类；别的能力面上为空。
func (grant OperatorGrant) DecisionKind() DecisionKind { return grant.decisionKind }

// HoldsDecisionAt 答这个操作者在 at 那一刻是否持有 kind 这一种运营决定的生效授予。
func (standing OperatorStanding) HoldsDecisionAt(kind DecisionKind, at time.Time) bool {
	if kind == "" {
		return false
	}
	for _, recorded := range standing.grants {
		if recorded.grant.face == CapabilityOperationDecision && recorded.grant.decisionKind == kind && recorded.EffectiveAt(at) {
			return true
		}
	}
	return false
}
