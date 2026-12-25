package main

import (
	"context"
	"errors"
	"time"

	collectiondomain "go.idp.xyz/idp-parcel/internal/collectionremittance/domain"
	collectionports "go.idp.xyz/idp-parcel/internal/collectionremittance/ports"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	customsdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	customsports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	networkapp "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	networkdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	networkports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	nodeopsdomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	nodeopsports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	pricingdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	pricingports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	commercialports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	govports "go.idp.xyz/idp-parcel/internal/pilotgovernance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	settlementapp "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	settlementdomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	settlementports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	visibilitydomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	visibilityports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 各端点构造函数的第二参是应用编排；未配置 Intake 在它之前就拒了，因此本文件这几个
// 类型一个都到不了。它们存在只为回答「到不了的那一格填什么」。
//
// 不填 nil：nil 接口被调会 panic，路由层的 Recoverer 把它兜成一个没有稳定 code 的
// 500，读的人分不出那是进程坏了还是依赖坏了。显式交回错误则落在 ADR-0022 已有的那格
// ——没形成答案，5xx `NO_ANSWER_FORMED`，离线客户端照旧留队重发，而服务端记录里留着
// 下面这句话指明真正的原因。
//
// 它们也不是红线所禁的「开发用」实现：那条禁的是替租户拟一种认证方式、从请求内容铸造
// 来源信封（穿透 ADR-0003）。这几个类型不读请求、不构造任何东西、不作任何业务判断，
// 连一个零值结果都不交回。
//
// 换编排与换 Intake 是两笔可独立发生的工作：运行期未配置 Intake 拒在编排之前，装配期
// 把哪一格换成真编排不动 Intake。提交编排已按审计票 13 经真库与治理桥接真，撤回编排随
// UI 阶段 B 后端序列接真，NO 收寄、TF 交付、VE 索赔与 CC 外部结果四格编排按
// `.scratch/parcel-api-remaining-endpoint-wiring` 的接线票（01、02、04、05）接真，取消
// 编排随第十端点挂载接真（传输层随 UC-PS-006 切片先行落库），运营追踪查阅读口随
// ADR-0076 端点挂载接真库投影库，均由装配点入参交入，不再从本文件取。各格至此全部
// 接真：本文件全部类型只被装配测试用来钉「未配置面」的形状，生产装配没有任何一格再
// 从这里取。真渠道 Intake 就位那笔工作只替换 Intake 本身。
var errOrchestrationNotWired = errors.New("parcel-api: business orchestration is not wired; the unconfigured intake should have refused first")

type unwiredSubmission struct{}

func (unwiredSubmission) Handle(
	context.Context,
	shipmentapp.SubmitShipmentRequestCommand,
) (shipmentapp.SubmitShipmentRequestResult, error) {
	return shipmentapp.SubmitShipmentRequestResult{}, errOrchestrationNotWired
}

type unwiredWithdrawal struct{}

func (unwiredWithdrawal) Handle(
	context.Context,
	shipmentapp.WithdrawShipmentRequestCommand,
) (shipmentapp.WithdrawShipmentRequestResult, error) {
	return shipmentapp.WithdrawShipmentRequestResult{}, errOrchestrationNotWired
}

type unwiredActualMeasurement struct{}

func (unwiredActualMeasurement) Handle(
	context.Context,
	nodeopsapp.RecordActualMeasurementCommand,
) (nodeopsapp.RecordActualMeasurementResult, error) {
	return nodeopsapp.RecordActualMeasurementResult{}, errOrchestrationNotWired
}

func (unwiredActualMeasurement) Invalidate(
	context.Context,
	nodeopsapp.InvalidateActualMeasurementCommand,
) (nodeopsapp.InvalidateActualMeasurementResult, error) {
	return nodeopsapp.InvalidateActualMeasurementResult{}, errOrchestrationNotWired
}

type unwiredReception struct{}

func (unwiredReception) Handle(
	context.Context,
	nodeopsapp.ReceiveDeliveredUnitCommand,
) (nodeopsapp.ReceiveDeliveredUnitResult, error) {
	return nodeopsapp.ReceiveDeliveredUnitResult{}, errOrchestrationNotWired
}

// unwiredNodeOperationsRecords 是节点作业查阅页各册读口的占位，方法表与
// nodeopsports.ReviewCatalogueRead 逐一对上（票 admin-skeleton-closure-batch/05）。
// 独立成形的理由同 unwiredPricingEvaluations：并进命令占位会盖不住「册接错适配器」。
type unwiredNodeOperationsRecords struct{}

func (unwiredNodeOperationsRecords) ListReceptions(
	context.Context,
	nodeopsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[nodeopsports.ReceptionCatalogueRow], error) {
	return cataloguepage.Result[nodeopsports.ReceptionCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredNodeOperationsRecords) ListUnidentifiedItems(
	context.Context,
	nodeopsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[nodeopsports.UnidentifiedItemCatalogueRow], error) {
	return cataloguepage.Result[nodeopsports.UnidentifiedItemCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredNodeOperationsRecords) ListConsolidationUnits(
	context.Context,
	nodeopsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[nodeopsports.ConsolidationUnitCatalogueRow], error) {
	return cataloguepage.Result[nodeopsports.ConsolidationUnitCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredNodeOperationsRecords) ListConsolidationMembers(
	context.Context,
	nodeopsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[nodeopsports.ConsolidationMemberCatalogueRow], error) {
	return cataloguepage.Result[nodeopsports.ConsolidationMemberCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredDelivery 一个类型顶两个端点：首登与更正共用 DeliveryHandler 这一个接口。
type unwiredDelivery struct{}

func (unwiredDelivery) Register(
	context.Context,
	tfapp.RegisterEffectiveDeliveryCommand,
) (tfapp.RegisterEffectiveDeliveryResult, error) {
	return tfapp.RegisterEffectiveDeliveryResult{}, errOrchestrationNotWired
}

func (unwiredDelivery) Correct(
	context.Context,
	tfapp.CorrectDeliveryProofCommand,
) (tfapp.RegisterEffectiveDeliveryResult, error) {
	return tfapp.RegisterEffectiveDeliveryResult{}, errOrchestrationNotWired
}

// unwiredHandover 一个类型顶两个端点：首登与更正共用 HandoverHandler（票
// tf-segment-lifecycle-closure/04），理由同 unwiredDelivery。
type unwiredHandover struct{}

func (unwiredHandover) Register(
	context.Context,
	tfapp.RegisterTransportHandoverCommand,
) (tfapp.RegisterTransportHandoverResult, error) {
	return tfapp.RegisterTransportHandoverResult{}, errOrchestrationNotWired
}

func (unwiredHandover) Correct(
	context.Context,
	tfapp.CorrectTransportHandoverCommand,
) (tfapp.RegisterTransportHandoverResult, error) {
	return tfapp.RegisterTransportHandoverResult{}, errOrchestrationNotWired
}

// unwiredPickupRegistration 与 unwiredPickupAttempt 分立：揽收登记与揽收执行是两条编排、两个
// 处理器接口，合成一个会让装配测试盖不住「单对象口接了多对象编排」。
type unwiredPickupRegistration struct{}

func (unwiredPickupRegistration) Register(
	context.Context,
	tfapp.RegisterOffsitePickupCommand,
) (tfapp.RegisterOffsitePickupResult, error) {
	return tfapp.RegisterOffsitePickupResult{}, errOrchestrationNotWired
}

// unwiredPickupCorrection 是揽收更正口的编排占位（票 tf-segment-lifecycle-closure/08）。与首登占位分立，
// 随传输层的两个接口：生产侧是同一条编排的两个入口、两格装配。
type unwiredPickupCorrection struct{}

func (unwiredPickupCorrection) Correct(
	context.Context,
	tfapp.CorrectOffsitePickupCommand,
) (tfapp.RegisterOffsitePickupResult, error) {
	return tfapp.RegisterOffsitePickupResult{}, errOrchestrationNotWired
}

type unwiredPickupAttempt struct{}

func (unwiredPickupAttempt) Handle(
	context.Context,
	tfapp.PerformOffsitePickupCommand,
) (tfapp.PerformOffsitePickupResult, error) {
	return tfapp.PerformOffsitePickupResult{}, errOrchestrationNotWired
}

// unwiredDeliveryAttempt 是派送尝试登记口的编排占位（票 product-strategy-boundary/19）。
type unwiredDeliveryAttempt struct{}

func (unwiredDeliveryAttempt) Handle(
	context.Context,
	tfapp.RecordDeliveryAttemptCommand,
) (tfapp.RecordDeliveryAttemptResult, error) {
	return tfapp.RecordDeliveryAttemptResult{}, errOrchestrationNotWired
}

// unwiredMovementFact 是移动事实口的编排占位（票 tf-segment-lifecycle-closure/05）。
type unwiredMovementFact struct{}

func (unwiredMovementFact) Record(
	context.Context,
	tfapp.RecordMovementFactCommand,
) (tfapp.RecordMovementFactResult, error) {
	return tfapp.RecordMovementFactResult{}, errOrchestrationNotWired
}

// TF 四个 admin 写面的编排占位（票 tf-segment-lifecycle-closure/07）。四个类型分立，随生产侧的四个事务
// 包装：合成一个会让装配测试盖不住「某一口接错了编排」。
type unwiredSegmentCloser struct{}

func (unwiredSegmentCloser) Close(
	context.Context,
	tfapp.CloseFulfillmentSegmentCommand,
) (tfapp.CloseFulfillmentSegmentResult, error) {
	return tfapp.CloseFulfillmentSegmentResult{}, errOrchestrationNotWired
}

type unwiredDispatchTaskOpener struct{}

func (unwiredDispatchTaskOpener) Open(
	context.Context,
	tfapp.OpenDispatchTaskCommand,
) (tfapp.OpenDispatchTaskResult, error) {
	return tfapp.OpenDispatchTaskResult{}, errOrchestrationNotWired
}

// unwiredDeliveryDispatchTrigger 是末端派送任务内部触发执行器（补拍口背后那一个，ADR-0216 决定四）的占位。
// 与 unwiredDispatchTaskOpener 分立：手工建任务与按拍触发是两条编排、两个处理器接口，合成一个会让装配测试盖不住
// 「触发口接了手工建任务编排」。
type unwiredDeliveryDispatchTrigger struct{}

func (unwiredDeliveryDispatchTrigger) Trigger(
	context.Context,
	tfapp.TriggerDeliveryDispatchCommand,
) (tfapp.TriggerDeliveryDispatchResult, error) {
	return tfapp.TriggerDeliveryDispatchResult{}, errOrchestrationNotWired
}

type unwiredLoadAssigner struct{}

func (unwiredLoadAssigner) Form(
	context.Context,
	tfapp.FormLoadAssignmentCommand,
) (tfapp.FormLoadAssignmentResult, error) {
	return tfapp.FormLoadAssignmentResult{}, errOrchestrationNotWired
}

type unwiredParticipationEnder struct{}

func (unwiredParticipationEnder) End(
	context.Context,
	tfapp.EndFulfillmentParticipationCommand,
) (tfapp.EndFulfillmentParticipationResult, error) {
	return tfapp.EndFulfillmentParticipationResult{}, errOrchestrationNotWired
}

type unwiredSegmentAutoClosureRuleRegistrar struct{}

func (unwiredSegmentAutoClosureRuleRegistrar) Register(
	context.Context,
	tfapp.RegisterSegmentAutoClosureRuleCommand,
) (tfapp.RegisterSegmentAutoClosureRuleResult, error) {
	return tfapp.RegisterSegmentAutoClosureRuleResult{}, errOrchestrationNotWired
}

// unwiredCredentialRegistration 一个类型顶两个端点：凭证首登与改变适用关系共用 CredentialRegistrar
// （票 label-channel/18）。
type unwiredCredentialRegistration struct{}

func (unwiredCredentialRegistration) Register(
	context.Context,
	tfapp.RegisterExternalCarrierCredentialCommand,
) (tfapp.RegisterExternalCarrierCredentialResult, error) {
	return tfapp.RegisterExternalCarrierCredentialResult{}, errOrchestrationNotWired
}

func (unwiredCredentialRegistration) ChangeApplicability(
	context.Context,
	tfapp.ChangeCredentialApplicabilityCommand,
) (tfapp.RegisterExternalCarrierCredentialResult, error) {
	return tfapp.RegisterExternalCarrierCredentialResult{}, errOrchestrationNotWired
}

// unwiredMasterDocumentRegistration 一个类型顶两个端点：总单首登与形成新版本共用 MasterDocumentRegistrar
// （ADR-0113 决定五）。
type unwiredMasterDocumentRegistration struct{}

func (unwiredMasterDocumentRegistration) Register(
	context.Context,
	tfapp.RegisterMasterDocumentCommand,
) (tfapp.RegisterMasterDocumentResult, error) {
	return tfapp.RegisterMasterDocumentResult{}, errOrchestrationNotWired
}

func (unwiredMasterDocumentRegistration) Revise(
	context.Context,
	tfapp.ReviseMasterDocumentCommand,
) (tfapp.RegisterMasterDocumentResult, error) {
	return tfapp.RegisterMasterDocumentResult{}, errOrchestrationNotWired
}

// unwiredTransportScheduleRegistration 一个类型顶周期安排与具体班次两个端点：两口共用 TransportScheduleRegistrar
// （ADR-0201 决定一）。
type unwiredTransportScheduleRegistration struct{}

func (unwiredTransportScheduleRegistration) RegisterTemplate(
	context.Context,
	tfapp.RegisterScheduleTemplateCommand,
) (tfapp.ScheduleRegistrationResult, error) {
	return tfapp.ScheduleRegistrationResult{}, errOrchestrationNotWired
}

func (unwiredTransportScheduleRegistration) RegisterSchedule(
	context.Context,
	tfapp.RegisterTransportScheduleCommand,
) (tfapp.ScheduleRegistrationResult, error) {
	return tfapp.ScheduleRegistrationResult{}, errOrchestrationNotWired
}

// unwiredCapacityPoolRegistration 是容量池登记口的占位（ADR-0201 决定一）。
type unwiredCapacityPoolRegistration struct{}

func (unwiredCapacityPoolRegistration) EstablishPool(
	context.Context,
	tfapp.EstablishPoolCommand,
) (tfapp.OpportunityResult, error) {
	return tfapp.OpportunityResult{}, errOrchestrationNotWired
}

// unwiredTransportCommissionSubmission 是运输委托提交口的占位（ADR-0202 决定一）。
type unwiredTransportCommissionSubmission struct{}

func (unwiredTransportCommissionSubmission) SubmitCommission(
	context.Context,
	tfapp.SubmitCommissionCommand,
) (tfapp.CommissionResult, error) {
	return tfapp.CommissionResult{}, errOrchestrationNotWired
}

// unwiredBookingFaces 是订舱提交与承运答复两口的占位（ADR-0202 决定二、五）。
type unwiredBookingFaces struct{}

func (unwiredBookingFaces) SubmitBooking(context.Context, tfapp.SubmitBookingCommand) (tfapp.CommissionResult, error) {
	return tfapp.CommissionResult{}, errOrchestrationNotWired
}

func (unwiredBookingFaces) AnswerBooking(context.Context, tfapp.AnswerBookingCommand) (tfapp.CommissionResult, error) {
	return tfapp.CommissionResult{}, errOrchestrationNotWired
}

// unwiredSegmentCommissionAdoption 是履约段采用运输委托口的占位（ADR-0204）。
type unwiredSegmentCommissionAdoption struct{}

func (unwiredSegmentCommissionAdoption) Adopt(context.Context, tfapp.AdoptSegmentCommissionCommand) (tfapp.CommissionAdoptionResult, error) {
	return tfapp.CommissionAdoptionResult{}, errOrchestrationNotWired
}

// unwiredCancellationFaces 是取消委托与取消订舱两口的占位（ADR-0204 决定三）。
type unwiredCancellationFaces struct{}

func (unwiredCancellationFaces) CancelCommission(context.Context, tfapp.CancelCommissionCommand) (tfapp.CommissionResult, error) {
	return tfapp.CommissionResult{}, errOrchestrationNotWired
}

func (unwiredCancellationFaces) CancelBooking(context.Context, tfapp.CancelBookingCommand) (tfapp.CommissionResult, error) {
	return tfapp.CommissionResult{}, errOrchestrationNotWired
}

// unwiredDepartureGatePreview 是设备出发前门禁问询口的占位（ADR-0219）。
type unwiredDepartureGatePreview struct{}

func (unwiredDepartureGatePreview) Preview(context.Context, tfapp.PreviewDepartureGateCommand) (tfapp.PreviewDepartureGateResult, error) {
	return tfapp.PreviewDepartureGateResult{}, errOrchestrationNotWired
}

// unwiredEffectiveTimeRuleRegistration 是轨迹源有效时间规则登记口的占位（票 label-channel/19）。
type unwiredEffectiveTimeRuleRegistration struct{}

func (unwiredEffectiveTimeRuleRegistration) Register(
	context.Context,
	tfapp.RegisterEffectiveTimeRuleCommand,
) (tfapp.RegisterEffectiveTimeRuleResult, error) {
	return tfapp.RegisterEffectiveTimeRuleResult{}, errOrchestrationNotWired
}

// unwiredTrackingSourceEndpointRegistration 是轨迹源端点登记口的占位。
type unwiredTrackingSourceEndpointRegistration struct{}

func (unwiredTrackingSourceEndpointRegistration) Register(
	context.Context,
	tfapp.RegisterTrackingSourceEndpointCommand,
) (tfapp.RegisterTrackingSourceEndpointResult, error) {
	return tfapp.RegisterTrackingSourceEndpointResult{}, errOrchestrationNotWired
}

// unwiredTrackingSources 是各家轨迹源现状查阅口的读占位；读不回交回稳定错误而不是空册，理由同 unwiredExternalTrackingFactReview。
type unwiredTrackingSources struct{}

func (unwiredTrackingSources) ListTrackingSources(context.Context, tfdomain.TenantID, customerscope.Visibility) ([]tfports.TrackingSourceOverview, error) {
	return nil, errOrchestrationNotWired
}

// unwiredExternalTrackingFactReview 是外部承运轨迹事实当前版读口的占位（票 label-channel/21 读半边）。
// 读不回交回稳定错误而不是空册：空册是「这家源此刻没有待判断的事实」这一真答案，一次读故障顶成它
// 会让两态在页面上同形。
type unwiredExternalTrackingFactReview struct{}

func (unwiredExternalTrackingFactReview) ListCurrentExternalTrackingFacts(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	tfdomain.TrackingSourceReference,
	tfports.EffectiveTimeReviewFilter,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.ExternalTrackingFactReviewRow], error) {
	return cataloguepage.Result[tfports.ExternalTrackingFactReviewRow]{}, errOrchestrationNotWired
}

// ListPendingEffectiveTimeSources 同上：读不回交回稳定错误，不答「没有待判断的源」。
func (unwiredExternalTrackingFactReview) ListPendingEffectiveTimeSources(context.Context, tfdomain.TenantID, customerscope.Visibility) ([]tfports.PendingEffectiveTimeSource, error) {
	return nil, errOrchestrationNotWired
}

// unwiredEffectiveTimeJudgment 是有效时间显式判断口的编排占位（票 label-channel/21 写半边）。
type unwiredEffectiveTimeJudgment struct{}

func (unwiredEffectiveTimeJudgment) Judge(
	context.Context,
	tfapp.JudgeEffectiveTimeCommand,
) (tfapp.JudgeEffectiveTimeResult, error) {
	return tfapp.JudgeEffectiveTimeResult{}, errOrchestrationNotWired
}

// unwiredCarrierPickupChain 是实际承运商首次有效收寄链读口的占位（票 label-channel/31 读半边）。读不回交回稳定
// 错误而不是空链：空链是「这个对象没有收寄」这一真答案，一次读故障顶成它会让两态在页面上同形。
type unwiredCarrierPickupChain struct{}

func (unwiredCarrierPickupChain) ListByObject(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	tfdomain.CarriedObjectReference,
) ([]tfports.CarrierFirstEffectivePickupRecord, error) {
	return nil, errOrchestrationNotWired
}

// unwiredCarrierPickupJudgment 是实际承运商首次有效收寄显式判断口的编排占位（票 label-channel/31 写半边）。
type unwiredCarrierPickupJudgment struct{}

func (unwiredCarrierPickupJudgment) Judge(
	context.Context,
	tfapp.JudgeCarrierFirstEffectivePickupCommand,
) (tfapp.JudgeCarrierFirstEffectivePickupResult, error) {
	return tfapp.JudgeCarrierFirstEffectivePickupResult{}, errOrchestrationNotWired
}

// unwiredTransportFulfillmentRecords 是运输履约查阅页各册读口的占位，方法表与
// tfports.ReviewCatalogueRead 逐一对上（票 admin-skeleton-closure-batch/05）。
type unwiredTransportFulfillmentRecords struct{}

func (unwiredTransportFulfillmentRecords) ListTransportSchedules(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.TransportScheduleCatalogueRow], error) {
	return cataloguepage.Result[tfports.TransportScheduleCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListScheduleTemplates(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.ScheduleTemplateCatalogueRow], error) {
	return cataloguepage.Result[tfports.ScheduleTemplateCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListCapacityPools(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.CapacityPoolCatalogueRow], error) {
	return cataloguepage.Result[tfports.CapacityPoolCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListTransportHandovers(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.TransportHandoverCatalogueRow], error) {
	return cataloguepage.Result[tfports.TransportHandoverCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListEffectiveDeliveries(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.EffectiveDeliveryCatalogueRow], error) {
	return cataloguepage.Result[tfports.EffectiveDeliveryCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListCarrierMasterDocuments(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.CarrierMasterDocumentCatalogueRow], error) {
	return cataloguepage.Result[tfports.CarrierMasterDocumentCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListDeliveryDispatchPendings(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.DeliveryDispatchPendingRecord], error) {
	return cataloguepage.Result[tfports.DeliveryDispatchPendingRecord]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListDeliveryDispatchReaskCadences(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.DeliveryDispatchReaskCadenceRecord], error) {
	return cataloguepage.Result[tfports.DeliveryDispatchReaskCadenceRecord]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListActualFulfillmentSegments(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.ActualFulfillmentSegmentCatalogueRow], error) {
	return cataloguepage.Result[tfports.ActualFulfillmentSegmentCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListFulfillmentParticipations(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.FulfillmentParticipationCatalogueRow], error) {
	return cataloguepage.Result[tfports.FulfillmentParticipationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListActualCarrierJudgmentVersions(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.ActualCarrierJudgmentVersionRow], error) {
	return cataloguepage.Result[tfports.ActualCarrierJudgmentVersionRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListSegmentCommissionAdoptions(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.SegmentCommissionAdoptionCatalogueRow], error) {
	return cataloguepage.Result[tfports.SegmentCommissionAdoptionCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListSegmentAutoClosureRules(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfdomain.SegmentAutoClosureRule], error) {
	return cataloguepage.Result[tfdomain.SegmentAutoClosureRule]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListActualFulfillmentUnformed(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.ActualFulfillmentUnformedRecord], error) {
	return cataloguepage.Result[tfports.ActualFulfillmentUnformedRecord]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListTransportPreparations(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.TransportPreparationCatalogueRow], error) {
	return cataloguepage.Result[tfports.TransportPreparationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListBookingRequests(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.BookingRequestCatalogueRow], error) {
	return cataloguepage.Result[tfports.BookingRequestCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListBookingAnswerBounces(
	context.Context,
	tfdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.BookingAnswerBounceCatalogueRow], error) {
	return cataloguepage.Result[tfports.BookingAnswerBounceCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListOpenDeliveryTasks(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.OpenDeliveryTaskRow], error) {
	return cataloguepage.Result[tfports.OpenDeliveryTaskRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListDeliveredAttempts(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.DeliveredAttemptRow], error) {
	return cataloguepage.Result[tfports.DeliveredAttemptRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListDeliveryStandings(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.DeliveryStandingRow], error) {
	return cataloguepage.Result[tfports.DeliveryStandingRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListHandoverSheets(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.HandoverSheetRow], error) {
	return cataloguepage.Result[tfports.HandoverSheetRow]{}, errOrchestrationNotWired
}

func (unwiredTransportFulfillmentRecords) ListPendingAttemptResults(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[tfports.PendingAttemptResultRow], error) {
	return cataloguepage.Result[tfports.PendingAttemptResultRow]{}, errOrchestrationNotWired
}

// unwiredHandoverScopeSummary 是交接范围汇总读用例的占位，方法表与
// tfhttp.HandoverScopeSummarizer 对上（票 admin-web-audit-followups/06）。
//
// 它填的是**应用读用例**那一格而不是读口，因此不能照读口那样答一个零值结果：
// SummarizeHandoverScopeResult 的零值 outcome 是 Invalid，端点会把它判成
// UNNAMED_OUTCOME 的 5xx——那条路径本是用来抓「应用层漏了一格没具名」的，占位走
// 上去等于把一次未接线伪装成一处结果代数缺口。交回稳定错误落在 NO_ANSWER_FORMED，
// 与其余占位同形。
type unwiredHandoverScopeSummary struct{}

func (unwiredHandoverScopeSummary) Summarize(
	context.Context,
	tfapp.SummarizeHandoverScopeQuery,
) (tfapp.SummarizeHandoverScopeResult, error) {
	return tfapp.SummarizeHandoverScopeResult{}, errOrchestrationNotWired
}

// unwiredTrackingViews 只被装配测试使用：生产装配（main）把 VE 真库读适配器交进装配
// 点，这里的占位让「未配置面」测试不必开库。填法照旧：读不回按 ADR-0022 是「没形成
// 答案」的 5xx，绝不能顶成 VIEW_NOT_FOUND——那会把一次进程故障伪装成「查无此件」的
// 终局答案。
type unwiredTrackingViews struct{}

func (unwiredTrackingViews) FindCurrent(
	context.Context,
	visibilitydomain.TenantID,
	visibilitydomain.CustomerAccountReference,
	visibilitydomain.TrackedParcelReference,
) (visibilitydomain.CustomerTrackingView, bool, error) {
	return visibilitydomain.CustomerTrackingView{}, false, errOrchestrationNotWired
}

// unwiredRequestViews 只被装配测试使用：生产装配（main）把真库读适配器交进装配点，
// 这里的占位让「未配置面」测试不必开库。填法同 unwiredTrackingViews——读不回是
// 「没形成答案」的 5xx，绝不顶成一个空列表或统一不可见。
type unwiredRequestViews struct{}

func (unwiredRequestViews) ListVisible(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[shipmentports.ShipmentRequestSummaryRecord], error) {
	return cataloguepage.Result[shipmentports.ShipmentRequestSummaryRecord]{}, errOrchestrationNotWired
}

func (unwiredRequestViews) FindVisibleByID(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentdomain.ShipmentRequestID,
) (shipmentports.ShipmentRequestDetailRecord, bool, error) {
	return shipmentports.ShipmentRequestDetailRecord{}, false, errOrchestrationNotWired
}

func (unwiredRequestViews) ListVisibleByDocumentNumber(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentdomain.ShipmentDocumentNumber,
) ([]shipmentports.ShipmentRequestSummaryRecord, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredRequestViews) LookUpParcelNumbers(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	[]string,
) ([]shipmentports.ParcelNumberMatch, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredRequestViews) ListVisibleByIDs(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	[]shipmentdomain.ShipmentRequestID,
) ([]shipmentports.ShipmentRequestSummaryRecord, error) {
	return nil, errOrchestrationNotWired
}

type unwiredManualReview struct{}

func (unwiredManualReview) Handle(
	context.Context,
	shipmentapp.CompleteManualReviewCommand,
) (shipmentapp.CompleteManualReviewResult, error) {
	return shipmentapp.CompleteManualReviewResult{}, errOrchestrationNotWired
}

type unwiredRejection struct{}

func (unwiredRejection) Handle(
	context.Context,
	shipmentapp.RejectShipmentRequestCommand,
) (shipmentapp.RejectShipmentRequestResult, error) {
	return shipmentapp.RejectShipmentRequestResult{}, errOrchestrationNotWired
}

// unwiredDisposition 是授权处置命令口的编排占位（票 sa-preacceptance-policy-view/04，ADR-0132）。填法同其余
// 命令占位：不交回零值业务答案——DisposeShipmentRequestResult 的零值 outcome 是 Invalid，端点会把它判成
// UNNAMED_OUTCOME，那条路径本是用来抓「应用层漏了一格没具名」的；稳定错误让「越过了 Intake」可观察为
// NO_ANSWER_FORMED。
type unwiredDisposition struct{}

func (unwiredDisposition) Handle(
	context.Context,
	shipmentapp.DisposeShipmentRequestCommand,
) (shipmentapp.DisposeShipmentRequestResult, error) {
	return shipmentapp.DisposeShipmentRequestResult{}, errOrchestrationNotWired
}

// unwiredSupplement 是受控补充命令口的编排占位（票 first-tenant-runway/09，ADR-0106 Decision 四）。
// 填法同其余命令占位：不交回零值业务答案——FormNewSubmissionVersionResult 的零值 outcome 是 Invalid，
// 端点会把它判成 UNNAMED_OUTCOME，那条路径本是用来抓「应用层漏了一格没具名」的；稳定错误让「越过了
// Intake」可观察为 NO_ANSWER_FORMED。
type unwiredSupplement struct{}

func (unwiredSupplement) Handle(
	context.Context,
	shipmentapp.FormNewSubmissionVersionCommand,
) (shipmentapp.FormNewSubmissionVersionResult, error) {
	return shipmentapp.FormNewSubmissionVersionResult{}, errOrchestrationNotWired
}

// unwiredAmendment 是资料修订命令口的编排占位（票 ps-port-remainder/04）。填法同其余命令占位：不交回
// 零值业务答案——AmendCustomerSourceDataResult 的零值 outcome 是 Invalid，端点会把它判成 UNNAMED_OUTCOME，
// 那条路径本是用来抓「应用层漏了一格没具名」的；稳定错误让「越过了 Intake」可观察为 NO_ANSWER_FORMED。
type unwiredAmendment struct{}

func (unwiredAmendment) Handle(
	context.Context,
	shipmentapp.AmendCustomerSourceDataCommand,
) (shipmentapp.AmendCustomerSourceDataResult, error) {
	return shipmentapp.AmendCustomerSourceDataResult{}, errOrchestrationNotWired
}

// unwiredReviewQueue 是复核队列读口的占位（票 09）。生产装配交入的是委托查阅适配器
// 本尊（同表同作用域纪律）；这里独立成形，装配测试才盖得住「队列口接错适配器」。
type unwiredReviewQueue struct{}

func (unwiredReviewQueue) ListAwaitingManualReview(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[shipmentports.AcceptanceReviewQueueRecord], error) {
	return cataloguepage.Result[shipmentports.AcceptanceReviewQueueRecord]{}, errOrchestrationNotWired
}

func (unwiredReviewQueue) FindVisibleByID(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentdomain.ShipmentRequestID,
) (shipmentports.ShipmentRequestDetailRecord, bool, error) {
	return shipmentports.ShipmentRequestDetailRecord{}, false, errOrchestrationNotWired
}

// unwiredLabelTransactions 是面单交易查阅读口的占位（票 admin-skeleton-closure-batch/08）。
// 生产装配交入的是本上下文自己的面单交易读适配器；独立成形，装配测试才盖得住「这一口
// 接错了适配器」。**读不回交回稳定错误而不是空册**：写那一半的组合根已在启动时装配（assemble_label_channel.go，
// 票 label-channel/28 / 34），但今天没有触发面、三取数口又显式未配置，登记册在生产上仍是空册——而空册是真答案，
// 一次读故障顶成空册会让「登记册确实没有行」与「库连不上」在页面上长得一模一样。
type unwiredLabelTransactions struct{}

func (unwiredLabelTransactions) ListLabelTransactions(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[shipmentports.LabelTransactionRecord], error) {
	return cataloguepage.Result[shipmentports.LabelTransactionRecord]{}, errOrchestrationNotWired
}

// unwiredChannelSelectionDecisions 是渠道择优决定查阅读口的占位（票 label-channel/23）；读不回交回稳定错误
// 而不是空册，理由同 unwiredLabelTransactions。
type unwiredChannelSelectionDecisions struct{}

func (unwiredChannelSelectionDecisions) ListTiedChannelSelectionDecisions(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentports.TiedChannelSelectionFilter,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[shipmentdomain.ChannelSelectionDecision], error) {
	return cataloguepage.Result[shipmentdomain.ChannelSelectionDecision]{}, errOrchestrationNotWired
}

func (unwiredChannelSelectionDecisions) FindChannelSelectionDecision(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentdomain.ChannelSelectionDecisionID,
) (shipmentdomain.ChannelSelectionDecision, bool, error) {
	return shipmentdomain.ChannelSelectionDecision{}, false, errOrchestrationNotWired
}

func (unwiredChannelSelectionDecisions) ListChannelSelectionDecisionsOfParcel(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	shipmentdomain.DeclaredParcelID,
	int,
) ([]shipmentdomain.ChannelSelectionDecision, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredChannelSelectionDecisions) ListChannelTieRulings(
	context.Context,
	shipmentdomain.TenantID,
	[]shipmentdomain.ChannelSelectionDecisionID,
) ([]shipmentdomain.ChannelTieRuling, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredChannelSelectionDecisions) ListChannelTieFollowUps(
	context.Context,
	shipmentdomain.TenantID,
	[]shipmentdomain.ChannelSelectionDecisionID,
) ([]shipmentports.ChannelTieFollowUp, error) {
	return nil, errOrchestrationNotWired
}

// unwiredDispositionQueue 是授权处置队列读口的占位（票 sa-preacceptance-policy-view/04）。生产装配交入的是
// 委托查阅适配器本尊（同表同作用域纪律）；这里独立成形，装配测试才盖得住「队列口接错适配器」。读不回交回
// 稳定错误而不是空册，理由同 unwiredReviewQueue。
type unwiredDispositionQueue struct{}

func (unwiredDispositionQueue) ListAwaitingAuthorizedDisposition(
	context.Context,
	shipmentdomain.ShipmentReadScope,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[shipmentports.AuthorizedDispositionQueueRecord], error) {
	return cataloguepage.Result[shipmentports.AuthorizedDispositionQueueRecord]{}, errOrchestrationNotWired
}

type unwiredReviewJudgments struct{}

func (unwiredReviewJudgments) LoadRecordedJudgments(
	context.Context,
	shipmentdomain.TenantID,
	shipmentdomain.ShipmentRequestID,
	shipmentdomain.SubmissionVersionID,
) (shipmentports.RecordedJudgments, error) {
	return shipmentports.RecordedJudgments{}, errOrchestrationNotWired
}

// unwiredProjectionViews 只被装配测试使用：生产装配（main）把真库投影读适配器交进
// 装配点。填法同 unwiredTrackingViews——读不回按 ADR-0022 是「没形成答案」的 5xx，
// 绝不顶成空列表或「投影未形成」。
type unwiredProjectionViews struct{}

func (unwiredProjectionViews) ListCurrent(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilitydomain.TrackingProjection], error) {
	return cataloguepage.Result[visibilitydomain.TrackingProjection]{}, errOrchestrationNotWired
}

func (unwiredProjectionViews) ReadCurrent(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	visibilitydomain.TrackedParcelReference,
) (visibilitydomain.TrackingProjection, bool, error) {
	return visibilitydomain.TrackingProjection{}, false, errOrchestrationNotWired
}

func (unwiredProjectionViews) ReadByVersion(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	visibilitydomain.ProjectionVersionID,
) (visibilitydomain.TrackingProjection, bool, error) {
	return visibilitydomain.TrackingProjection{}, false, errOrchestrationNotWired
}

// 主数据目录的 unwired* 同样只供装配测试。生产 main 为同一上下文的端点交入同一只
// 真库适配器；这里按上下文合成替身，既钉住接口形状，也避免把一次读故障伪装成空目录。
type unwiredPricingCatalogue struct{}

func (unwiredPricingCatalogue) ListPriceCards(
	context.Context,
	pricingdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingports.PriceCardCatalogueRow], error) {
	return cataloguepage.Result[pricingports.PriceCardCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredPricingCatalogue) PriceCardVersionLabels(context.Context, pricingdomain.TenantID, string) (pricingports.PriceCardVersionLabels, error) {
	return pricingports.PriceCardVersionLabels{}, errOrchestrationNotWired
}

func (unwiredPricingCatalogue) ListReferenceSeries(
	context.Context,
	pricingdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingports.ReferenceSeriesCatalogueRow], error) {
	return cataloguepage.Result[pricingports.ReferenceSeriesCatalogueRow]{}, errOrchestrationNotWired
}

type unwiredWarehousePlans struct{}

func (unwiredWarehousePlans) ListPlans(
	context.Context,
	pricingdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingports.WarehousePlanCatalogueRow], error) {
	return cataloguepage.Result[pricingports.WarehousePlanCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredPriceCardContent 是价卡内容读口的占位。不并进 unwiredPricingCatalogue：生产装配点上它是另一只适配器
// （价卡仓储，带整图重验的门；目录适配器只读列面），并成一个会让装配测试盖不住「这本册接错了适配器」这一格。
type unwiredPriceCardContent struct{}

// unwiredPriceCardWorkbook 是价卡工作簿读口的占位。生产上它是登记册、草稿册与模板投影的编排，
// 不并进内容读口：内容口交的是规范化文档，这一口交的是可再导入的工作簿。
type unwiredPriceCardWorkbook struct{}

func (unwiredPriceCardWorkbook) Handle(
	context.Context,
	pricingapp.ReadPriceCardWorkbookQuery,
) (pricingapp.ReadPriceCardWorkbookResult, error) {
	return pricingapp.ReadPriceCardWorkbookResult{}, errOrchestrationNotWired
}

func (unwiredPriceCardContent) ReadPriceCardContent(
	context.Context,
	pricingdomain.TenantID,
	pricingdomain.VersionReference,
) (pricingports.PriceCardContent, bool, error) {
	return pricingports.PriceCardContent{}, false, errOrchestrationNotWired
}

// unwiredSellPriceScope 是按范围名点读在用售价卡的占位。生产上这一口与价卡内容共用一只 PriceCards，
// 占位仍分开：并进内容占位会让装配测试盖不住「这一口没接」。
type unwiredSellPriceScope struct{}

func (unwiredSellPriceScope) CountCardsInForceRegardlessOfProduct(
	context.Context,
	pricingdomain.TenantID,
	pricingdomain.PricingScopeID,
	pricingdomain.PricingDirection,
	pricingdomain.PricingPurpose,
	time.Time,
) (int, error) {
	return 0, errOrchestrationNotWired
}

// unwiredPriceCardTemplateSpec 是价卡导入模板规格读口的占位。生产装配点上它是进程内的静态规格、读它不会失败；占位如实答没接线，
// 装配测试因此核得到这一行「接线是否到位」，而不是因为内容静态就从核对里缺席。
type unwiredPriceCardTemplateSpec struct{}

func (unwiredPriceCardTemplateSpec) ReadPriceCardTemplateSpec(context.Context) (pricingports.PriceCardTemplateSpec, error) {
	return pricingports.PriceCardTemplateSpec{}, errOrchestrationNotWired
}

// unwiredReferenceSeriesCoverage 是覆盖地平线读口的占位（票
// pricing-reference-series-operations/05 切片 05a）。不并进 unwiredPricingCatalogue：
// 生产装配点上它是独立适配器（那两口只读版本表一张，这一口连版本与复核两张），并成一个
// 会让装配测试盖不住「这本册接错了适配器」这一格——判据同下面评价册那条。
type unwiredReferenceSeriesCoverage struct{}

func (unwiredReferenceSeriesCoverage) ListReferenceSeriesCoverage(
	context.Context,
	pricingdomain.TenantID,
	time.Time,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingports.ReferenceSeriesCoverageRow], error) {
	return cataloguepage.Result[pricingports.ReferenceSeriesCoverageRow]{}, errOrchestrationNotWired
}

// unwiredPendingSeriesEvaluations 是被挂起评价联动读口的占位（ADR-0105 Decision 五）。独立成型的理由同上：
// 生产装配点上它只读问题项子表，与覆盖地平线读的是不同的表。
type unwiredPendingSeriesEvaluations struct{}

func (unwiredPendingSeriesEvaluations) CountPendingSeriesEvaluations(
	context.Context,
	pricingdomain.TenantID,
) ([]pricingports.PendingSeriesEvaluationCount, error) {
	return nil, errOrchestrationNotWired
}

// unwiredPricingEvaluations 是评价册列表读口的占位，方法表与
// pricingports.EvaluationCatalogueRead 逐一对上（票 admin-skeleton-closure-batch/03）。
// 不并进 unwiredPricingCatalogue：生产装配点上评价册是独立适配器，并成一个会让装配
// 测试盖不住「这本册接错了适配器」这一格（判据同结算四占位）。
type unwiredPricingEvaluations struct{}

func (unwiredPricingEvaluations) ListEvaluations(
	context.Context,
	pricingdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingports.EvaluationCatalogueRow], error) {
	return cataloguepage.Result[pricingports.EvaluationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredPricingEvaluations) FindByIDs(
	context.Context,
	pricingdomain.TenantID,
	[]pricingdomain.EvaluationID,
) ([]pricingdomain.PricingEvaluation, error) {
	return nil, errOrchestrationNotWired
}

// 价卡与序列登记两格的命令占位（ADR-0085，票 admin-write-faces/01）：与其余命令占位
// 同形——不交回零值业务答案，稳定错误让「越过了 Intake」在传输层可观察为
// NO_ANSWER_FORMED。两个类型不合并，判据同生产侧的两个事务包装。
type unwiredPriceCardRegistration struct{}

func (unwiredPriceCardRegistration) Handle(
	context.Context,
	pricingapp.RegisterPriceCardCommand,
) (pricingapp.RegisterPriceCardOutcome, error) {
	return pricingapp.RegisterPriceCardOutcomeInvalid, errOrchestrationNotWired
}

type unwiredReferenceSeriesRegistration struct{}

func (unwiredReferenceSeriesRegistration) Handle(
	context.Context,
	pricingapp.RegisterReferenceSeriesCommand,
) (pricingapp.RegisterReferenceSeriesOutcome, error) {
	return pricingapp.RegisterReferenceSeriesOutcomeInvalid, errOrchestrationNotWired
}

// unwiredReferenceSeriesReview 是序列版本复核的命令占位（票
// pricing-reference-series-operations/04）。不与两个登记占位合并，判据同生产侧的三个
// 事务包装：合成一个会让装配测试盖不住「复核端点接了登记编排」。
type unwiredReferenceSeriesReview struct{}

func (unwiredReferenceSeriesReview) Handle(
	context.Context,
	pricingapp.ReviewReferenceSeriesCommand,
) (pricingapp.ReviewReferenceSeriesOutcome, error) {
	return pricingapp.ReviewReferenceSeriesOutcomeInvalid, errOrchestrationNotWired
}

// unwiredReferenceSeriesPreview 是序列登记前预览的占位（票 pricing-reference-series-operations/08）。
// 判据同上：不交回零值预览，稳定错误让「越过了 Intake」可观察为 NO_ANSWER_FORMED。
type unwiredReferenceSeriesPreview struct{}

func (unwiredReferenceSeriesPreview) Handle(
	context.Context,
	pricingapp.PreviewReferenceSeriesCommand,
) (pricingapp.ReferenceSeriesPreview, error) {
	return pricingapp.ReferenceSeriesPreview{}, errOrchestrationNotWired
}

// unwiredReferenceCatalogueRegistration 是计价参考目录登记的命令占位（票 price-card-shape-gaps/01）。
// 不与序列登记占位合并，判据同生产侧的事务包装。
type unwiredReferenceCatalogueRegistration struct{}

func (unwiredReferenceCatalogueRegistration) Handle(
	context.Context,
	pricingapp.RegisterReferenceCatalogueCommand,
) (pricingapp.RegisterReferenceCatalogueOutcome, error) {
	return pricingapp.RegisterReferenceCatalogueOutcomeInvalid, errOrchestrationNotWired
}

// unwiredEvaluationReplay 是评价回放的命令占位（ADR-0124，票 wiring-baseline-remainder/06）。
// 判据同上：不交回零值答复，稳定错误让「越过了 Intake」可观察为 NO_ANSWER_FORMED。
type unwiredEvaluationReplay struct{}

func (unwiredEvaluationReplay) Handle(
	context.Context,
	pricingapp.ReplayPricingEvaluationCommand,
) (pricingapp.ReplayPricingEvaluationResult, error) {
	return pricingapp.ReplayPricingEvaluationResult{}, errOrchestrationNotWired
}

// unwiredPriceCardPreview 是价卡导入预览的命令占位（ADR-0101，票 price-card-import/02），判据同试算占位。
type unwiredPriceCardPreview struct{}

func (unwiredPriceCardPreview) Handle(
	context.Context,
	pricingapp.PreviewPriceCardImportCommand,
) (pricingapp.PriceCardImportPreview, error) {
	return pricingapp.PriceCardImportPreview{}, errOrchestrationNotWired
}

// unwiredPriceCardDraftSubmission 是价卡录入的命令占位（ADR-0101 决定三，票 price-card-import/03），判据同预览占位。
type unwiredPriceCardDraftSubmission struct{}

func (unwiredPriceCardDraftSubmission) Handle(
	context.Context,
	pricingapp.SubmitPriceCardDraftCommand,
) (pricingapp.SubmitPriceCardDraftResult, error) {
	return pricingapp.SubmitPriceCardDraftResult{}, errOrchestrationNotWired
}

// unwiredPriceCardDraftApproval 与 unwiredPriceCardDraftPublication 是价卡草稿批准与发布的命令占位（ADR-0101 决定五，
// 票 price-card-import/04），判据同录入占位。
type unwiredPriceCardDraftApproval struct{}

func (unwiredPriceCardDraftApproval) Handle(
	context.Context,
	pricingapp.ApprovePriceCardDraftCommand,
) (pricingapp.ApprovePriceCardDraftResult, error) {
	return pricingapp.ApprovePriceCardDraftResult{}, errOrchestrationNotWired
}

type unwiredPriceCardDraftPublication struct{}

func (unwiredPriceCardDraftPublication) Handle(
	context.Context,
	pricingapp.PublishPriceCardDraftCommand,
) (pricingapp.PublishPriceCardDraftResult, error) {
	return pricingapp.PublishPriceCardDraftResult{}, errOrchestrationNotWired
}

// unwiredPriceCardDraftWithdrawal 是价卡草稿撤下的命令占位。没接上时走到它就是装配漏了，不是业务答案。
type unwiredPriceCardDraftWithdrawal struct{}

func (unwiredPriceCardDraftWithdrawal) Handle(
	context.Context,
	pricingapp.WithdrawPriceCardDraftCommand,
) (pricingapp.WithdrawPriceCardDraftResult, error) {
	return pricingapp.WithdrawPriceCardDraftResult{}, errOrchestrationNotWired
}

// unwiredPriceCardDrafts 是草稿册查阅读口的占位（票 price-card-import/03）。不并进 unwiredPricingCatalogue：草稿不是
// 价卡版本，生产装配点上它是草稿册自己的适配器，判据同 unwiredPricingEvaluations。
type unwiredPriceCardDrafts struct{}

func (unwiredPriceCardDrafts) ListPriceCardDrafts(
	context.Context,
	pricingdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[pricingdomain.PriceCardDraft], error) {
	return cataloguepage.Result[pricingdomain.PriceCardDraft]{}, errOrchestrationNotWired
}

// unwiredPricingEstimate 是运营试算的命令占位（ADR-0152，票 operator-workspace-gaps/05）。判据同回放占位：不交回零值答复，
// 稳定错误让「越过了 Intake」可观察为 NO_ANSWER_FORMED。
type unwiredPricingEstimate struct{}

func (unwiredPricingEstimate) Handle(
	context.Context,
	pricingapp.FormEstimateEvaluationsCommand,
) (pricingapp.FormEstimateEvaluationsResult, error) {
	return pricingapp.FormEstimateEvaluationsResult{}, errOrchestrationNotWired
}

// 网络各族登记的命令占位（票 admin-write-faces/02 切片 02a）。各族一个类型，随生产侧
// 的 transactionalNetworkCatalogRegistration：传输层只要一个 CatalogRegistrar，拆成一族一个
// 换不来第二道保障。
type unwiredNetworkCatalogRegistration struct{}

func (unwiredNetworkCatalogRegistration) RegisterNodeVersion(
	context.Context,
	networkapp.RegisterNodeVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterConnectionVersion(
	context.Context,
	networkapp.RegisterConnectionVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterLineVersion(
	context.Context,
	networkapp.RegisterLineVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterServiceAreaVersion(
	context.Context,
	networkapp.RegisterServiceAreaVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterServiceCalendarVersion(
	context.Context,
	networkapp.RegisterServiceCalendarVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterAvailabilityAdjustment(
	context.Context,
	networkapp.RegisterAvailabilityAdjustmentCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterRouteStrategyVersion(
	context.Context,
	networkapp.RegisterRouteStrategyVersionCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogRegistration) RegisterLegPricingZones(
	context.Context,
	networkapp.RegisterLegPricingZonesCommand,
) (networkapp.RegisterCatalogResult, error) {
	return networkapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

// 关务四类配置登记的命令占位（票 admin-write-faces/02 切片 02b）。四个类型分立，随
// 生产侧的四个事务包装：合成一个会让装配测试盖不住「某一格接错了编排」。
type unwiredInterpretationRuleRegistration struct{}

func (unwiredInterpretationRuleRegistration) Handle(
	context.Context,
	customsapp.RegisterInterpretationRuleCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredGateCatalogRegistration struct{}

func (unwiredGateCatalogRegistration) Handle(
	context.Context,
	customsapp.RegisterGateCatalogCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredDutyPaymentGateRuleRegistration struct{}

func (unwiredDutyPaymentGateRuleRegistration) Handle(
	context.Context,
	customsapp.RegisterDutyPaymentGateRuleCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredPayerRequirementRegistration struct{}

func (unwiredPayerRequirementRegistration) Handle(
	context.Context,
	customsapp.RegisterPayerRequirementCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredWeightDiscrepancyGateRuleRegistration struct{}

func (unwiredWeightDiscrepancyGateRuleRegistration) Handle(
	context.Context,
	customsapp.RegisterWeightDiscrepancyGateRuleCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredCandidatePortRegistration struct{}

func (unwiredCandidatePortRegistration) Handle(
	context.Context,
	customsapp.RegisterCandidatePortCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredDeclarationPathRegistration struct{}

func (unwiredDeclarationPathRegistration) Handle(
	context.Context,
	customsapp.RegisterDeclarationPathCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredCaseRequirementRegistration struct{}

func (unwiredCaseRequirementRegistration) Handle(
	context.Context,
	customsapp.RegisterCaseRequirementRuleCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

// 凭证、税费付款协作事项、税费付款核对三册登记的命令占位（票 sa-cc/07 步二）。三个类型
// 分立，随生产侧的三个事务包装：协作与核对在生产上共用一只 DutyPaymentReconciliationHandler，
// 但传输层按用例方法名分成两个契约，一个占位同时实现两个方法就盖不住「协作口接了核对
// 编排」——那正是把契约按方法名分开要换来的那道编译期红。核对与协作不交回零值结果：
// DutyReconciliationResult 零值的 outcome 是 Invalid，端点会判成 UNNAMED_OUTCOME，那条路径本
// 是用来抓「应用层漏了一格没具名」的。
type unwiredRegulatoryCredentialRegistration struct{}

func (unwiredRegulatoryCredentialRegistration) Handle(
	context.Context,
	customsapp.RegisterCredentialCommand,
) (customsapp.CaseConfigurationOutcome, error) {
	return customsapp.CaseConfigurationOutcomeInvalid, errOrchestrationNotWired
}

type unwiredDutyCollaborationRegistration struct{}

func (unwiredDutyCollaborationRegistration) FormCollaboration(
	context.Context,
	customsapp.FormDutyCollaborationCommand,
) (customsapp.DutyReconciliationResult, error) {
	return customsapp.DutyReconciliationResult{}, errOrchestrationNotWired
}

type unwiredDutyPaymentVerificationRegistration struct{}

func (unwiredDutyPaymentVerificationRegistration) VerifyPayment(
	context.Context,
	customsapp.VerifyDutyPaymentCommand,
) (customsapp.DutyReconciliationResult, error) {
	return customsapp.DutyReconciliationResult{}, errOrchestrationNotWired
}

// VE 六类配置登记的命令占位（票 admin-write-faces/02 切片 02d）。六个类型分立不是抄
// 六遍：六个 Registrar 契约的方法同名 `Handle` 而命令类型互不相同，一个类型实现不了
// 六个。
type unwiredMilestoneMappingRegistration struct{}

func (unwiredMilestoneMappingRegistration) Handle(
	context.Context,
	visibilityapp.RegisterMilestoneMappingCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredTriageRulesRegistration struct{}

func (unwiredTriageRulesRegistration) Handle(
	context.Context,
	visibilityapp.RegisterTriageRulesCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredNotificationPolicyRegistration struct{}

func (unwiredNotificationPolicyRegistration) Handle(
	context.Context,
	visibilityapp.RegisterNotificationPolicyCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredClaimEligibilityRegistration struct{}

func (unwiredClaimEligibilityRegistration) Handle(
	context.Context,
	visibilityapp.RegisterClaimEligibilityCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredClaimAuthorizationRegistration struct{}

func (unwiredClaimAuthorizationRegistration) Handle(
	context.Context,
	visibilityapp.RegisterClaimAuthorizationCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredDisclosurePolicyRegistration struct{}

func (unwiredDisclosurePolicyRegistration) Handle(
	context.Context,
	visibilityapp.RegisterDisclosurePolicyCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

// 异常披露规则与冲突信号规则两册写面的命令占位（票 ve-disclosure-policy-view/02 步二），
// 形随上面各类目录登记的占位。
type unwiredExceptionDisclosureRulesRegistration struct{}

func (unwiredExceptionDisclosureRulesRegistration) Handle(
	context.Context,
	visibilityapp.RegisterExceptionDisclosureRulesCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredConflictSignalRuleRegistration struct{}

func (unwiredConflictSignalRuleRegistration) Handle(
	context.Context,
	visibilityapp.RegisterConflictSignalRuleCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

type unwiredDepartureGateSignalRuleRegistration struct{}

func (unwiredDepartureGateSignalRuleRegistration) Handle(
	context.Context,
	visibilityapp.RegisterDepartureGateSignalRuleCommand,
) (visibilityapp.RegisterCatalogResult, error) {
	return visibilityapp.RegisterCatalogResult{}, errOrchestrationNotWired
}

// 材料收讫两口的占位：答案代数是 MaterialReceiptResult，与目录登记不同族，单立两个类型。
type unwiredMaterialReceiptRegistration struct{}

func (unwiredMaterialReceiptRegistration) Handle(
	context.Context,
	visibilityapp.RegisterMaterialReceiptCommand,
) (visibilityapp.MaterialReceiptResult, error) {
	return visibilityapp.MaterialReceiptResult{}, errOrchestrationNotWired
}

type unwiredMaterialReceiptRevocation struct{}

func (unwiredMaterialReceiptRevocation) Handle(
	context.Context,
	visibilityapp.RevokeMaterialReceiptCommand,
) (visibilityapp.MaterialReceiptResult, error) {
	return visibilityapp.MaterialReceiptResult{}, errOrchestrationNotWired
}

// 商业八类配置写面的命令占位（票 admin-write-faces/02 切片 02c）。按族分三个类型，随
// 生产侧的三个事务包装：同族的方法各自具名，一个类型装得下全族。
type unwiredCommercialPublication struct{}

func (unwiredCommercialPublication) Handle(
	context.Context,
	commercialapp.PublishCommercialAuthorityCommand,
) (commercialapp.PublishCommercialAuthorityResult, error) {
	return commercialapp.PublishCommercialAuthorityResult{}, errOrchestrationNotWired
}

// unwiredCommercialPublicationPreview 与 unwiredPublicationDrafts 是运营操作者面发布路径的占位（ADR-0126，票
// admin-write-faces/08）：预览一格，载体三口一族。判据同 PP 预览占位：不交回零值答复，稳定错误让「越过了 Intake」
// 可观察为 NO_ANSWER_FORMED。
type unwiredCommercialPublicationPreview struct{}

func (unwiredCommercialPublicationPreview) Handle(
	context.Context,
	commercialapp.PreviewCommercialPublicationCommand,
) (commercialapp.CommercialPublicationPreview, error) {
	return commercialapp.CommercialPublicationPreview{}, errOrchestrationNotWired
}

type unwiredPublicationDrafts struct{}

func (unwiredPublicationDrafts) Submit(
	context.Context,
	commercialapp.SubmitPublicationDraftCommand,
) (commercialapp.SubmitPublicationDraftResult, error) {
	return commercialapp.SubmitPublicationDraftResult{}, errOrchestrationNotWired
}

func (unwiredPublicationDrafts) Approve(
	context.Context,
	commercialapp.ApprovePublicationDraftCommand,
) (commercialapp.ApprovePublicationDraftResult, error) {
	return commercialapp.ApprovePublicationDraftResult{}, errOrchestrationNotWired
}

func (unwiredPublicationDrafts) Publish(
	context.Context,
	commercialapp.PublishPublicationDraftCommand,
) (commercialapp.PublishPublicationDraftResult, error) {
	return commercialapp.PublishPublicationDraftResult{}, errOrchestrationNotWired
}

type unwiredPartyIdentityRegistration struct{}

func (unwiredPartyIdentityRegistration) RegisterBusinessParty(
	context.Context,
	commercialapp.RegisterBusinessPartyCommand,
) (commercialapp.PartyRegistryResult, error) {
	return commercialapp.PartyRegistryResult{}, errOrchestrationNotWired
}

func (unwiredPartyIdentityRegistration) RegisterLegalEntity(
	context.Context,
	commercialapp.RegisterLegalEntityCommand,
) (commercialapp.PartyRegistryResult, error) {
	return commercialapp.PartyRegistryResult{}, errOrchestrationNotWired
}

func (unwiredPartyIdentityRegistration) RegisterCustomerAccount(
	context.Context,
	commercialapp.RegisterCustomerAccountCommand,
) (commercialapp.PartyRegistryResult, error) {
	return commercialapp.PartyRegistryResult{}, errOrchestrationNotWired
}

func (unwiredPartyIdentityRegistration) RegisterRelationship(
	context.Context,
	commercialapp.RegisterPartyRelationshipCommand,
) (commercialapp.PartyRegistryResult, error) {
	return commercialapp.PartyRegistryResult{}, errOrchestrationNotWired
}

func (unwiredPartyIdentityRegistration) Deactivate(
	context.Context,
	commercialapp.DeactivatePartyIdentityCommand,
) (commercialapp.PartyRegistryResult, error) {
	return commercialapp.PartyRegistryResult{}, errOrchestrationNotWired
}

type unwiredProductChannelRegistration struct{}

func (unwiredProductChannelRegistration) RegisterServiceProductForm(
	context.Context,
	commercialapp.RegisterServiceProductFormCommand,
) (commercialapp.ProductChannelResult, error) {
	return commercialapp.ProductChannelResult{}, errOrchestrationNotWired
}

func (unwiredProductChannelRegistration) RegisterMapping(
	context.Context,
	commercialapp.RegisterProductChannelMappingCommand,
) (commercialapp.ProductChannelResult, error) {
	return commercialapp.ProductChannelResult{}, errOrchestrationNotWired
}

func (unwiredProductChannelRegistration) RegisterChannelProduct(
	context.Context,
	commercialapp.RegisterChannelProductCommand,
) (commercialapp.ProductChannelResult, error) {
	return commercialapp.ProductChannelResult{}, errOrchestrationNotWired
}

type unwiredRegistrationNumberTypeRegistration struct{}

func (unwiredRegistrationNumberTypeRegistration) Register(
	context.Context,
	commercialapp.RegisterRegistrationNumberTypeCommand,
) (commercialapp.RegistrationNumberTypeResult, error) {
	return commercialapp.RegistrationNumberTypeResult{}, errOrchestrationNotWired
}

func (unwiredRegistrationNumberTypeRegistration) Deactivate(
	context.Context,
	commercialapp.DeactivateRegistrationNumberTypeCommand,
) (commercialapp.RegistrationNumberTypeResult, error) {
	return commercialapp.RegistrationNumberTypeResult{}, errOrchestrationNotWired
}

type unwiredReferenceEnablementRegistration struct{}

func (unwiredReferenceEnablementRegistration) Register(
	context.Context,
	commercialapp.RegisterReferenceEnablementCommand,
) (commercialapp.ReferenceEnablementResult, error) {
	return commercialapp.ReferenceEnablementResult{}, errOrchestrationNotWired
}

// unwiredReferenceEnablements 是启用范围读口的占位。
type unwiredReferenceEnablements struct{}

func (unwiredReferenceEnablements) ListReferenceEnablements(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.ReferenceKind,
) (time.Time, []commercialapp.ReferenceEnablementEntry, error) {
	return time.Time{}, nil, errOrchestrationNotWired
}

type unwiredSigningEvidenceRegistration struct{}

func (unwiredSigningEvidenceRegistration) Handle(
	context.Context,
	commercialapp.RegisterSigningEvidenceCommand,
) (commercialapp.SigningEvidenceRegistrationResult, error) {
	return commercialapp.SigningEvidenceRegistrationResult{}, errOrchestrationNotWired
}

type unwiredSigningEvidenceRequirementRegistration struct{}

func (unwiredSigningEvidenceRequirementRegistration) Handle(
	context.Context,
	commercialapp.RegisterSigningEvidenceRequirementCommand,
) (commercialapp.SigningEvidenceRequirementResult, error) {
	return commercialapp.SigningEvidenceRequirementResult{}, errOrchestrationNotWired
}

type unwiredSigningEvidenceRead struct{}

func (unwiredSigningEvidenceRead) Handle(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectKind,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialapp.SigningEvidenceRead, error) {
	return commercialapp.SigningEvidenceRead{}, errOrchestrationNotWired
}

type unwiredLegalEntityProfileRegistration struct{}

func (unwiredLegalEntityProfileRegistration) Register(
	context.Context,
	commercialapp.RegisterLegalEntityProfileCommand,
) (commercialapp.LegalEntityProfileResult, error) {
	return commercialapp.LegalEntityProfileResult{}, errOrchestrationNotWired
}

type unwiredBusinessPartyProfileRegistration struct{}

func (unwiredBusinessPartyProfileRegistration) Register(
	context.Context,
	commercialapp.RegisterBusinessPartyProfileCommand,
) (commercialapp.BusinessPartyProfileResult, error) {
	return commercialapp.BusinessPartyProfileResult{}, errOrchestrationNotWired
}

// unwiredBusinessPartyProfileRevisions 是参与方资料修订历史读口的占位，分法同 unwiredLegalEntityProfileRevisions。
type unwiredBusinessPartyProfileRevisions struct{}

func (unwiredBusinessPartyProfileRevisions) ListBusinessPartyProfileRevisions(
	context.Context, commercialdomain.TenantID, commercialdomain.PartyID,
) ([]commercialports.RecordedBusinessPartyProfileRevision, error) {
	return nil, errOrchestrationNotWired
}

// unwiredBusinessPartyContactBook 是往来单位通讯录读口的占位，分法同 unwiredBusinessPartyProfileRevisions。
type unwiredBusinessPartyContactBook struct{}

func (unwiredBusinessPartyContactBook) ListBusinessPartyContacts(
	context.Context, commercialdomain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[commercialports.BusinessPartyContactRow], error) {
	return cataloguepage.Result[commercialports.BusinessPartyContactRow]{}, errOrchestrationNotWired
}

// unwiredRegistrationNumberTypeReferences 是注册号类型参考配置读口的占位。生产装配交入的是装配时读好的那一份，不是商业目录
// 适配器；占位答稳定错误，「越过了 Intake」才观察得到是 NO_ANSWER_FORMED 而不是一张空表。
type unwiredRegistrationNumberTypeReferences struct{}

func (unwiredRegistrationNumberTypeReferences) RegistrationNumberTypeReferences() ([]registrationjson.RegistrationNumberTypeReference, error) {
	return nil, errOrchestrationNotWired
}

// unwiredReferenceConfigurations 是参考配置读口的占位，分法与答法同上。
type unwiredReferenceConfigurations struct{}

func (unwiredReferenceConfigurations) ReferenceConfigurations() ([]registrationjson.ReferenceConfiguration, error) {
	return nil, errOrchestrationNotWired
}

// unwiredProductTemplates 是产品模板读口的占位，分法与答法同上。
type unwiredProductTemplates struct{}

func (unwiredProductTemplates) ProductTemplates() ([]registrationjson.ProductTemplate, error) {
	return nil, errOrchestrationNotWired
}

// unwiredLegalEntityProfileRevisions 是法人资料修订历史读口的占位。不挂在 unwiredCommercialCatalogue 上：生产装配交入
// 的是资料登记册适配器，不是商业目录适配器，占位跟着生产的分法走。
type unwiredLegalEntityProfileRevisions struct{}

func (unwiredLegalEntityProfileRevisions) ListLegalEntityProfileRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.LegalEntityReference,
) ([]commercialports.LegalEntityProfileRevisionRow, error) {
	return nil, errOrchestrationNotWired
}

type unwiredLegalEntityProfileResolver struct{}

func (unwiredLegalEntityProfileResolver) Resolve(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.LegalEntityReference,
	time.Time,
) (commercialdomain.LegalEntityProfileResolution, error) {
	return commercialdomain.LegalEntityProfileResolution{}, errOrchestrationNotWired
}

type unwiredChannelAccountUseRegistration struct{}

func (unwiredChannelAccountUseRegistration) Register(
	context.Context,
	commercialapp.RegisterChannelAccountUseCommand,
) (commercialapp.ChannelAccountUseResult, error) {
	return commercialapp.ChannelAccountUseResult{}, errOrchestrationNotWired
}

func (unwiredChannelAccountUseRegistration) Revoke(
	context.Context,
	commercialapp.RevokeChannelAccountUseCommand,
) (commercialapp.ChannelAccountUseResult, error) {
	return commercialapp.ChannelAccountUseResult{}, errOrchestrationNotWired
}

type unwiredNetworkCatalogue struct{}

func (unwiredNetworkCatalogue) ListNodeVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.NodeDefinitionVersion], error) {
	return cataloguepage.Result[networkports.NodeDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListConnectionVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.ConnectionDefinitionVersion], error) {
	return cataloguepage.Result[networkports.ConnectionDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListLineVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.LineDefinitionVersion], error) {
	return cataloguepage.Result[networkports.LineDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListServiceAreaVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.ServiceAreaDefinitionVersion], error) {
	return cataloguepage.Result[networkports.ServiceAreaDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListServiceCalendarVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.ServiceCalendarDefinitionVersion], error) {
	return cataloguepage.Result[networkports.ServiceCalendarDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListAvailabilityAdjustments(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.AvailabilityAdjustmentStatement], error) {
	return cataloguepage.Result[networkports.AvailabilityAdjustmentStatement]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) ListRouteStrategyVersions(
	context.Context,
	networkdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.RouteStrategyDefinitionVersion], error) {
	return cataloguepage.Result[networkports.RouteStrategyDefinitionVersion]{}, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) LoadLineLegs(
	context.Context,
	networkdomain.TenantID,
	[]networkports.LineVersionKey,
) (map[networkports.LineVersionKey]networkports.LineLegs, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredNetworkCatalogue) TakenCatalogVersions(
	context.Context, networkdomain.TenantID, networkports.VersionNumberingSubject,
) ([]int32, error) {
	return nil, errOrchestrationNotWired
}

// unwiredRoutePlans 是路由判断两册与逐件路由现状读口的占位，方法表与 networkports.RoutePlanCatalogueRead、
// ParcelRouteStandingRead 逐一对上。
// 独立成形的理由同 unwiredPricingEvaluations。
type unwiredRoutePlans struct{}

func (unwiredRoutePlans) ListInitialRoutes(
	context.Context,
	networkdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.InitialRouteCatalogueRow], error) {
	return cataloguepage.Result[networkports.InitialRouteCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredRoutePlans) ListRouteReassessments(
	context.Context,
	networkdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.RouteReassessmentCatalogueRow], error) {
	return cataloguepage.Result[networkports.RouteReassessmentCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredRoutePlans) ListParcelRouteStandings(
	context.Context,
	networkdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[networkports.ParcelRouteStandingRow], error) {
	return cataloguepage.Result[networkports.ParcelRouteStandingRow]{}, errOrchestrationNotWired
}

// unwiredGovernanceRegisters 是治理登记册读口的占位，方法表与
// govports.GovernanceRegistryRead 逐一对上（票 admin-skeleton-closure-batch/02）。
// 方法无租户参不是漏写：治理登记册以对象范围四维为身份，无租户维（ADR-0083）。
type unwiredGovernanceRegisters struct{}

func (unwiredGovernanceRegisters) ListAuthorityIntervals(
	context.Context,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[govports.AuthorityIntervalRegistryRow], error) {
	return cataloguepage.Result[govports.AuthorityIntervalRegistryRow]{}, errOrchestrationNotWired
}

func (unwiredGovernanceRegisters) ListSuspensions(
	context.Context,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[govports.SuspensionRegistryRow], error) {
	return cataloguepage.Result[govports.SuspensionRegistryRow]{}, errOrchestrationNotWired
}

func (unwiredGovernanceRegisters) ListResumptions(
	context.Context,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[govports.ResumptionRegistryRow], error) {
	return cataloguepage.Result[govports.ResumptionRegistryRow]{}, errOrchestrationNotWired
}

func (unwiredGovernanceRegisters) ListTakeovers(
	context.Context,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[govports.TakeoverRegistryRow], error) {
	return cataloguepage.Result[govports.TakeoverRegistryRow]{}, errOrchestrationNotWired
}

func (unwiredGovernanceRegisters) ListStageReviews(
	context.Context,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[govports.StageReviewRegistryRow], error) {
	return cataloguepage.Result[govports.StageReviewRegistryRow]{}, errOrchestrationNotWired
}

type unwiredComplianceRules struct{}

func (unwiredComplianceRules) ListCaseRequirementRules(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.CaseRequirementRuleEntry], error) {
	return cataloguepage.Result[customsports.CaseRequirementRuleEntry]{}, errOrchestrationNotWired
}

func (unwiredComplianceRules) ListInterpretationRules(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.InterpretationRuleEntry], error) {
	return cataloguepage.Result[customsports.InterpretationRuleEntry]{}, errOrchestrationNotWired
}

// unwiredCaseRegisters 是案件配置三册列表读口的占位，方法表与
// customsports.CaseRegisterCatalogueRead 逐一对上（票 admin-web-page-wiring-frontier/05）。
type unwiredCaseRegisters struct{}

func (unwiredCaseRegisters) ListReadinessJudgments(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsdomain.ReadinessJudgment], error) {
	return cataloguepage.Result[customsdomain.ReadinessJudgment]{}, errOrchestrationNotWired
}

func (unwiredCaseRegisters) ListSubmissionAuthorities(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsdomain.SubmissionAuthorization], error) {
	return cataloguepage.Result[customsdomain.SubmissionAuthorization]{}, errOrchestrationNotWired
}

func (unwiredCaseRegisters) ListClosureObligations(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.ClosureObligationCatalogueEntry], error) {
	return cataloguepage.Result[customsports.ClosureObligationCatalogueEntry]{}, errOrchestrationNotWired
}

// unwiredGateConditions 是门禁条件目录列表读口的占位，方法表与
// customsports.GateConditionCatalogueRead 逐一对上（票 admin-web-page-wiring-frontier/06）。
type unwiredGateConditions struct{}

func (unwiredGateConditions) ListGateConditions(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.GateConditionCatalogueEntry], error) {
	return cataloguepage.Result[customsports.GateConditionCatalogueEntry]{}, errOrchestrationNotWired
}

// unwiredPortsPaths 是口岸与申报路径两册列表读口的占位，方法表与
// customsports.PortsPathsCatalogueRead 逐一对上（票 admin-remainder-mechanism-batch/03）。
type unwiredPortsPaths struct{}

func (unwiredPortsPaths) ListCandidatePorts(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.CandidatePortEntry], error) {
	return cataloguepage.Result[customsports.CandidatePortEntry]{}, errOrchestrationNotWired
}

func (unwiredPortsPaths) ListDeclarationPaths(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.DeclarationPathEntry], error) {
	return cataloguepage.Result[customsports.DeclarationPathEntry]{}, errOrchestrationNotWired
}

// unwiredCredentialCatalogue 是监管凭证册列表读口的占位，方法表与
// customsports.CredentialCatalogueRead 逐一对上（票 sa-cc/10）。
type unwiredCredentialCatalogue struct{}

func (unwiredCredentialCatalogue) ListCredentials(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.CredentialCatalogueEntry], error) {
	return cataloguepage.Result[customsports.CredentialCatalogueEntry]{}, errOrchestrationNotWired
}

// unwiredDutyReconciliationCatalogue 是税费付款协作事项与税费付款核对两册列表读口的
// 占位，方法表与 customsports.DutyCollaborationCatalogueRead 及
// customsports.DutyVerificationCatalogueRead 逐一对上（票 sa-cc/10）；一个桩接两个读口
// 参数，与生产装配里两口共用一个读适配器同形。
type unwiredDutyReconciliationCatalogue struct{}

func (unwiredDutyReconciliationCatalogue) ListDutyCollaborations(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsdomain.DutyPaymentCollaboration], error) {
	return cataloguepage.Result[customsdomain.DutyPaymentCollaboration]{}, errOrchestrationNotWired
}

func (unwiredDutyReconciliationCatalogue) ListDutyVerifications(
	context.Context,
	customsdomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.DutyVerificationRecord], error) {
	return cataloguepage.Result[customsports.DutyVerificationRecord]{}, errOrchestrationNotWired
}

// unwiredPublicationDraftRead 是待批准发布载体读回口的占位：读到的一律是「没接线」，不装成空列表。
type unwiredPublicationDraftRead struct{}

func (unwiredPublicationDraftRead) LoadDraft(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectKind,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialdomain.PublicationDraft, bool, error) {
	return commercialdomain.PublicationDraft{}, false, errOrchestrationNotWired
}

func (unwiredPublicationDraftRead) ListOpenDrafts(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.OpenPublicationDraft], error) {
	return cataloguepage.Result[commercialports.OpenPublicationDraft]{}, errOrchestrationNotWired
}

// unwiredLabelNames 是范围叫法与服务产品名称两册读写口的占位。
type unwiredLabelNames struct{}

func (unwiredLabelNames) ListScopeNames(context.Context, commercialdomain.TenantID) ([]commercialports.CommercialScopeName, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredLabelNames) SaveScopeName(context.Context, commercialdomain.TenantID, string, string, string) (commercialports.LabelSaveOutcome, error) {
	return "", errOrchestrationNotWired
}

func (unwiredLabelNames) SaveDisplayName(context.Context, commercialdomain.TenantID, string, string, string) (commercialports.LabelSaveOutcome, error) {
	return "", errOrchestrationNotWired
}

type unwiredCommercialCatalogue struct{}

func (unwiredCommercialCatalogue) ListServiceProducts(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.ServiceProductCatalogueRow], error) {
	return cataloguepage.Result[commercialports.ServiceProductCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListAcceptanceRulePackages(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.AcceptanceRulePackageRow], error) {
	return cataloguepage.Result[commercialports.AcceptanceRulePackageRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListPreAcceptanceControls(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.PreAcceptanceControlRow], error) {
	return cataloguepage.Result[commercialports.PreAcceptanceControlRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListPricePolicies(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.PricePolicyRow], error) {
	return cataloguepage.Result[commercialports.PricePolicyRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListSettlementPolicies(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.SettlementPolicyRow], error) {
	return cataloguepage.Result[commercialports.SettlementPolicyRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListAsOfPolicyDeclarations(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.AsOfPolicyRow], error) {
	return cataloguepage.Result[commercialports.AsOfPolicyRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListAuthorizationRules(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.AuthorizationRuleRow], error) {
	return cataloguepage.Result[commercialports.AuthorizationRuleRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListCreditPolicies(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.CreditPolicyRow], error) {
	return cataloguepage.Result[commercialports.CreditPolicyRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListCustomerServiceRules(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.CustomerServiceRuleRow], error) {
	return cataloguepage.Result[commercialports.CustomerServiceRuleRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListPreAcceptanceFinancialControlPolicies(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.PreAcceptanceFinancialControlPolicyRow], error) {
	return cataloguepage.Result[commercialports.PreAcceptanceFinancialControlPolicyRow]{}, errOrchestrationNotWired
}

// 货主客户账户册（票 admin-write-faces/04）：方法表与 commercialhttp.CustomerAccountCatalogueReader
// 对上。它与身份另两册同挂在本占位上，因为生产装配交入的也是同一只商业目录适配器。
func (unwiredCommercialCatalogue) ListCustomerAccounts(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.CustomerAccountRow], error) {
	return cataloguepage.Result[commercialports.CustomerAccountRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListCustomerContracts(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.CustomerContractCatalogueRow], error) {
	return cataloguepage.Result[commercialports.CustomerContractCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListSupplierAgreements(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.SupplierAgreementCatalogueRow], error) {
	return cataloguepage.Result[commercialports.SupplierAgreementCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindServiceProduct(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.ServiceProductCatalogueRow, bool, error) {
	return commercialports.ServiceProductCatalogueRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindCustomerContract(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.CustomerContractCatalogueRow, bool, error) {
	return commercialports.CustomerContractCatalogueRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) CommercialVersionLabels(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectKind,
	commercialdomain.CommercialObjectID,
) (commercialports.CommercialVersionLabels, error) {
	return commercialports.CommercialVersionLabels{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindSupplierAgreement(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.SupplierAgreementCatalogueRow, bool, error) {
	return commercialports.SupplierAgreementCatalogueRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindAcceptanceRulePackage(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.AcceptanceRulePackageRow, bool, error) {
	return commercialports.AcceptanceRulePackageRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindPricePolicy(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.PricePolicyRow, bool, error) {
	return commercialports.PricePolicyRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindSettlementPolicy(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.SettlementPolicyRow, bool, error) {
	return commercialports.SettlementPolicyRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindAuthorizationRule(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.AuthorizationRuleRow, bool, error) {
	return commercialports.AuthorizationRuleRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindCreditPolicy(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.CreditPolicyRow, bool, error) {
	return commercialports.CreditPolicyRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindCustomerServiceRule(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.CustomerServiceRuleRow, bool, error) {
	return commercialports.CustomerServiceRuleRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) FindPreAcceptanceFinancialControlPolicy(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.CommercialObjectID,
	commercialdomain.CommercialVersionLabel,
) (commercialports.PreAcceptanceFinancialControlPolicyRow, bool, error) {
	return commercialports.PreAcceptanceFinancialControlPolicyRow{}, false, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListBusinessParties(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.BusinessPartyRow], error) {
	return cataloguepage.Result[commercialports.BusinessPartyRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListGroupLegalEntities(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.GroupLegalEntityRow], error) {
	return cataloguepage.Result[commercialports.GroupLegalEntityRow]{}, errOrchestrationNotWired
}

// 两册的修订历史（法人册票 admin-web-group-legal-entities/03，参与方册票 12）随 PartyIdentityCatalogueReader
// 嵌入进来，生产装配交入的仍是同一只商业目录适配器，占位因此也挂在本类型上。
func (unwiredCommercialCatalogue) ListLegalEntityRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.LegalEntityReference,
) ([]commercialports.LegalEntityRevisionRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListBusinessPartyRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.PartyID,
) ([]commercialports.BusinessPartyRevisionRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListPartyRelationships(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.PartyRelationshipRow], error) {
	return cataloguepage.Result[commercialports.PartyRelationshipRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListProductChannelMappingRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.ProductChannelMappingID,
) ([]commercialports.ProductChannelMappingRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListChannelProducts(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.ChannelProductRow], error) {
	return cataloguepage.Result[commercialports.ChannelProductRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListChannelProductRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.ChannelProductReference,
) ([]commercialports.ChannelProductRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListChannelAccountUses(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.ChannelAccountUseRow], error) {
	return cataloguepage.Result[commercialports.ChannelAccountUseRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListChannelAccountUseRevisions(
	context.Context,
	commercialdomain.TenantID,
	commercialdomain.ChannelAccountUseAuthorizationID,
) ([]commercialports.ChannelAccountUseRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListProductChannelMappings(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.ProductChannelMappingRow], error) {
	return cataloguepage.Result[commercialports.ProductChannelMappingRow]{}, errOrchestrationNotWired
}

func (unwiredCommercialCatalogue) ListRegistrationNumberTypes(
	context.Context,
	commercialdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[commercialports.RegistrationNumberTypeRow], error) {
	return cataloguepage.Result[commercialports.RegistrationNumberTypeRow]{}, errOrchestrationNotWired
}

// unwiredVisibilityCatalogue 是 VE 六类目录列表读口的占位，方法表与
// visibilityports.CatalogueListRead 逐一对上（票 admin-web-page-wiring-frontier/02）。
type unwiredVisibilityCatalogue struct{}

func (unwiredVisibilityCatalogue) ListMilestoneMappings(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.MilestoneMappingCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.MilestoneMappingCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListTriageRules(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.TriageRuleCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.TriageRuleCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListNotificationPolicies(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.NotificationPolicyCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.NotificationPolicyCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListClaimEligibilities(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ClaimEligibilityCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ClaimEligibilityCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListClaimAuthorizations(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ClaimAuthorizationCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ClaimAuthorizationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListDisclosurePolicies(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.DisclosurePolicyCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.DisclosurePolicyCatalogueRow]{}, errOrchestrationNotWired
}

// 异常披露规则与冲突信号规则两册随票 ve-disclosure-policy-view/03 进同一读口：占位随端口
// 方法表补齐两法，端点表那一行不变（同一端点多两个 kind）。
func (unwiredVisibilityCatalogue) ListExceptionDisclosureRules(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ExceptionDisclosureRuleCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ExceptionDisclosureRuleCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListConflictSignalRules(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ConflictSignalRuleCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ConflictSignalRuleCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredVisibilityCatalogue) ListDepartureGateSignalRules(
	context.Context,
	visibilitydomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.DepartureGateSignalRuleCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.DepartureGateSignalRuleCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredCaseReview 是 VE 案件侧三读口（分诊两册、案件单册、理赔追偿三册）的占位，
// 方法表与 visibilityports 的 TriageReviewRead/CaseReviewRead/ClaimsRecoveryReviewRead
// 逐一对上（票 admin-skeleton-closure-batch/06）。一型三用不违「盖住接错适配器」：
// 生产装配点上三口本就共用一个 CaseReview 适配器，占位与生产同形。
type unwiredCaseReview struct{}

func (unwiredCaseReview) ListSignalEpisodes(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.SignalEpisodeCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.SignalEpisodeCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCaseReview) ListDispositionRequests(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.DispositionRequestCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.DispositionRequestCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCaseReview) ListExceptionCases(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ExceptionCaseCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ExceptionCaseCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCaseReview) ListCaseEvidence(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	visibilitydomain.CaseID,
) ([]visibilityports.CaseEvidenceRow, bool, error) {
	return nil, false, errOrchestrationNotWired
}

func (unwiredCaseReview) ListCustomerNotifications(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.CustomerNotificationCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.CustomerNotificationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCaseReview) ListClaimItems(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.ClaimItemCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.ClaimItemCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredCaseReview) ListRecoveryMatters(
	context.Context,
	visibilitydomain.TenantID, customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[visibilityports.RecoveryMatterCatalogueRow], error) {
	return cataloguepage.Result[visibilityports.RecoveryMatterCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredCodSubledgers 是代收分户账册列表读口的占位，方法表与
// collectionports.CodSubledgerCatalogueRead 逐一对上（票 admin-remainder-mechanism-batch/04）。
type unwiredCodSubledgers struct{}

func (unwiredCodSubledgers) ListCodSubledgers(
	context.Context,
	collectiondomain.TenantID,
	collectiondomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[collectionports.CodSubledgerCatalogueRow], error) {
	return cataloguepage.Result[collectionports.CodSubledgerCatalogueRow]{}, errOrchestrationNotWired
}

// 结算与核算四页的读口占位（票 admin-skeleton-closure-batch/04）。四个类型而不是一个：
// 生产装配点上它们也是四个各自成形的读适配器，占位并成一个会让装配测试盖不住「某一本
// 册接错了适配器」这一格。

// unwiredSettlementCharges 的方法表与 settlementports.ChargeCatalogueRead 逐一对上。
type unwiredSettlementCharges struct{}

func (unwiredSettlementCharges) ListCustomerCharges(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.CustomerChargeCatalogueRow], error) {
	return cataloguepage.Result[settlementports.CustomerChargeCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementCharges) ListSupplierExpectedCosts(
	context.Context,
	settlementdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.SupplierExpectedCostCatalogueRow], error) {
	return cataloguepage.Result[settlementports.SupplierExpectedCostCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementCharges) ListSupplierCosts(
	context.Context,
	settlementdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.SupplierCostRow], error) {
	return cataloguepage.Result[settlementports.SupplierCostRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementCharges) ListUnbilledSuppliers(
	context.Context,
	settlementdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.UnbilledSupplierRow], error) {
	return cataloguepage.Result[settlementports.UnbilledSupplierRow]{}, errOrchestrationNotWired
}

// unwiredSettlementStatements 的方法表与 settlementports.StatementCatalogueRead、DisputedStatementRead、StatementLineRead、
// SupplierBillLineRead、AuditedPayableCatalogueRead 逐一对上。
type unwiredSettlementStatements struct{}

func (unwiredSettlementStatements) ListCustomerStatements(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.CustomerStatementCatalogueRow], error) {
	return cataloguepage.Result[settlementports.CustomerStatementCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementStatements) ListSupplierBillReceptions(
	context.Context,
	settlementdomain.TenantID,
	settlementports.SupplierBillReceptionFilter,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.SupplierBillReceptionCatalogueRow], error) {
	return cataloguepage.Result[settlementports.SupplierBillReceptionCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementStatements) ListUnbilledAccounts(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.UnbilledAccountRow], error) {
	return cataloguepage.Result[settlementports.UnbilledAccountRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementStatements) FindStatementLines(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	string,
) (settlementports.StatementLines, bool, error) {
	return settlementports.StatementLines{}, false, errOrchestrationNotWired
}

// unwiredPreAcceptanceEstimates 的方法表与 settlementports.PreAcceptanceEstimateRead 对上。不并进 unwiredSettlementStatements：生产上
// 它接的是留痕册的适配器，不是对账单册的。
type unwiredPreAcceptanceEstimates struct{}

func (unwiredPreAcceptanceEstimates) ListPreAcceptanceEstimates(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	string,
) ([]settlementports.PreAcceptanceEstimateEntry, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredSettlementStatements) ListDisputedCustomerStatements(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (settlementports.DisputedCustomerStatements, error) {
	return settlementports.DisputedCustomerStatements{}, errOrchestrationNotWired
}

func (unwiredSettlementStatements) FindSupplierBillLines(
	context.Context,
	settlementdomain.TenantID,
	string,
	string,
) (settlementports.SupplierBillLines, bool, error) {
	return settlementports.SupplierBillLines{}, false, errOrchestrationNotWired
}

func (unwiredSettlementStatements) SupplierBillVersions(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.SupplierPartyReference,
	settlementdomain.SupplierBillNumber,
) (settlementports.SupplierBillVersions, error) {
	return settlementports.SupplierBillVersions{}, errOrchestrationNotWired
}

func (unwiredSettlementStatements) ListAuditedPayables(
	context.Context,
	settlementdomain.TenantID,
	settlementports.AuditedPayableFilter,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.AuditedPayableCatalogueRow], error) {
	return cataloguepage.Result[settlementports.AuditedPayableCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredSettlementFundsApplications 的方法表与 settlementports.FundsApplicationCatalogueRead
// 逐一对上。
type unwiredSettlementFundsApplications struct{}

func (unwiredSettlementFundsApplications) ListExternalFundsFacts(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.ExternalFundsFactCatalogueRow], error) {
	return cataloguepage.Result[settlementports.ExternalFundsFactCatalogueRow]{}, errOrchestrationNotWired
}

// unwiredSettlementOperatingResults 的方法表与 settlementports.OperatingCatalogueRead
// 逐一对上。
// unwiredSettlementParameters 同上各格：结算参数页的读口与登记口在测试里没接库时如实答未接。
type unwiredSettlementParameters struct{}

func (unwiredSettlementParameters) ListSettlementParameters(context.Context, settlementdomain.TenantID, settlementdomain.CustomerVisibility) ([]settlementports.SettlementParameterRow, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredSettlementParameters) RegisterParameter(context.Context, settlementhttp.ParameterRegistration) (settlementhttp.ParameterAnswer, error) {
	return settlementhttp.ParameterAnswer{}, errOrchestrationNotWired
}

func (unwiredSettlementParameters) ListFeeItems(context.Context, settlementdomain.TenantID) ([]settlementports.FeeItemEntry, error) {
	return nil, errOrchestrationNotWired
}

type unwiredSettlementOperatingResults struct{}

func (unwiredSettlementOperatingResults) ListOperatingResults(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.OperatingResultCatalogueRow], error) {
	return cataloguepage.Result[settlementports.OperatingResultCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementOperatingResults) ListCostAllocations(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[settlementports.CostAllocationCatalogueRow], error) {
	return cataloguepage.Result[settlementports.CostAllocationCatalogueRow]{}, errOrchestrationNotWired
}

func (unwiredSettlementOperatingResults) OperatingBasisAdoption(
	context.Context,
	settlementdomain.TenantID,
) (settlementports.OperatingBasisAdoptionAnswer, error) {
	return settlementports.OperatingBasisAdoptionAnswer{}, errOrchestrationNotWired
}

func (unwiredSettlementOperatingResults) ListDirectOperatingDispositions(
	context.Context,
	settlementdomain.TenantID,
	settlementdomain.CustomerVisibility,
	settlementports.DirectOperatingDispositionFilter,
) ([]settlementports.DirectOperatingDispositionRecord, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredSettlementOperatingResults) PendingDirectOperatingRederive(
	context.Context,
	settlementdomain.TenantID,
) (settlementports.DirectOperatingRederiveStanding, bool, error) {
	return settlementports.DirectOperatingRederiveStanding{}, false, errOrchestrationNotWired
}

// 外部资金事实采用 / 更正两口的命令占位（票 sa-cc/31）。两个类型而不是一个：生产上两口是同一只编排的两个方法，
// 端点表仍各收一参，占位并成一个会让装配测试盖不住「采用口接了更正编排」这一格。
type unwiredExternalFundsFactRegistration struct{}

func (unwiredExternalFundsFactRegistration) AdoptFact(
	context.Context,
	settlementapp.AdoptFundsFactCommand,
) (settlementapp.FundsResult, error) {
	return settlementapp.FundsResult{}, errOrchestrationNotWired
}

type unwiredExternalFundsFactCorrectionRegistration struct{}

func (unwiredExternalFundsFactCorrectionRegistration) CorrectFact(
	context.Context,
	settlementapp.CorrectFundsFactCommand,
) (settlementapp.FundsResult, error) {
	return settlementapp.FundsResult{}, errOrchestrationNotWired
}

type unwiredCancellation struct{}

func (unwiredCancellation) Handle(
	context.Context,
	shipmentapp.CancelParcelCommand,
) (shipmentapp.CancelParcelResult, error) {
	return shipmentapp.CancelParcelResult{}, errOrchestrationNotWired
}

// unwiredContinuedAttemptDecisions 是关闭 / 重开决定写面的占位（票 label-channel/30）：两条命令同一只，装配测试
// 用它证端点表两行都接到了处理器、且未配置 Intake 拒在编排之前。
type unwiredContinuedAttemptDecisions struct{}

func (unwiredContinuedAttemptDecisions) FormControlledClosure(
	context.Context,
	shipmentapp.FormControlledClosureCommand,
) (shipmentapp.ContinuedAttemptDecisionResult, error) {
	return shipmentapp.ContinuedAttemptDecisionResult{}, errOrchestrationNotWired
}

func (unwiredContinuedAttemptDecisions) FormReopening(
	context.Context,
	shipmentapp.FormReopeningCommand,
) (shipmentapp.ContinuedAttemptDecisionResult, error) {
	return shipmentapp.ContinuedAttemptDecisionResult{}, errOrchestrationNotWired
}

// unwiredLabelTransactionOperations 是面单交易写链六个运营口的占位：装配测试用它证六行都接到了处理器、且未配置 Intake
// 拒在编排之前。
type unwiredLabelTransactionOperations struct{}

func (unwiredLabelTransactionOperations) EstablishManually(
	context.Context,
	shipmentapp.EstablishLabelTransactionManuallyCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) EstablishSelected(
	context.Context,
	shipmentapp.EstablishSelectedLabelTransactionCommand,
) (shipmentapp.SelectedLabelTransactionResult, error) {
	return shipmentapp.SelectedLabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) SubmitToChannel(
	context.Context,
	shipmentapp.SubmitLabelTransactionCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) MarkResultUncertain(
	context.Context,
	shipmentapp.MarkLabelResultUncertainCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) RecordChannelResultManually(
	context.Context,
	shipmentapp.RecordLabelChannelResultManuallyCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) AppendFollowUpAction(
	context.Context,
	shipmentapp.AppendLabelFollowUpActionCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

func (unwiredLabelTransactionOperations) AttachLabelDocument(
	context.Context,
	shipmentapp.AttachLabelDocumentCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return shipmentapp.LabelTransactionResult{}, errOrchestrationNotWired
}

// unwiredLabelChannelOperations 是连接器那条路各写口的占位：装配测试用它证每一行都接到了处理器、且未配置 Intake 拒在编排之前。
type unwiredLabelChannelOperations struct{}

func (unwiredLabelChannelOperations) Dispatch(
	context.Context,
	shipmentapp.DispatchLabelToChannelCommand,
) (shipmentapp.LabelDispatchResult, error) {
	return shipmentapp.LabelDispatchResult{}, errOrchestrationNotWired
}

func (unwiredLabelChannelOperations) Settle(
	context.Context,
	shipmentapp.SettleLabelSubmissionCommand,
) (shipmentapp.LabelSettlementResult, error) {
	return shipmentapp.LabelSettlementResult{}, errOrchestrationNotWired
}

func (unwiredLabelChannelOperations) Void(
	context.Context,
	shipmentapp.VoidLabelAtChannelCommand,
) (shipmentapp.LabelVoidResult, error) {
	return shipmentapp.LabelVoidResult{}, errOrchestrationNotWired
}

func (unwiredLabelChannelOperations) RegisterEndpoint(
	context.Context,
	shipmenthttp.LabelChannelEndpointRegistrationCommand,
) (shipmentports.LabelChannelEndpointRecord, error) {
	return shipmentports.LabelChannelEndpointRecord{}, errOrchestrationNotWired
}

// unwiredLabelChannelEndpoints 是渠道端点查看口的读占位；读不回交回稳定错误而不是空册，理由同 unwiredLabelTransactions。
type unwiredLabelChannelEndpoints struct{}

func (unwiredLabelChannelEndpoints) ListCurrent(context.Context, shipmentdomain.TenantID) ([]shipmentports.LabelChannelEndpointRecord, error) {
	return nil, errOrchestrationNotWired
}

// unwiredLabelDocuments 是面单文件下载口的读占位；读不回交回稳定错误而不是「不在册」，理由同 unwiredLabelTransactions。
type unwiredLabelDocuments struct{}

func (unwiredLabelDocuments) FindLabelDocument(
	context.Context,
	shipmentdomain.TenantID,
	shipmentdomain.LabelDocumentDigest,
) (shipmentports.LabelDocumentBody, bool, error) {
	return shipmentports.LabelDocumentBody{}, false, errOrchestrationNotWired
}

type unwiredClaims struct{}

func (unwiredClaims) ReceiveClaim(
	context.Context,
	visibilityapp.ReceiveClaimCommand,
) (visibilityapp.HandleClaimResult, error) {
	return visibilityapp.HandleClaimResult{}, errOrchestrationNotWired
}

type unwiredResults struct{}

func (unwiredResults) Handle(
	context.Context,
	customsapp.ReceiveExternalResultCommand,
) (customsapp.ReceiveExternalResultResult, error) {
	return customsapp.ReceiveExternalResultResult{}, errOrchestrationNotWired
}

type unwiredManifests struct{}

func (unwiredManifests) Receive(
	context.Context,
	customsapp.ReceiveManifestCommand,
) (customsapp.ManifestResult, error) {
	return customsapp.ManifestResult{}, errOrchestrationNotWired
}

func (unwiredManifests) Revise(
	context.Context,
	customsapp.ReviseManifestCommand,
) (customsapp.ManifestResult, error) {
	return customsapp.ManifestResult{}, errOrchestrationNotWired
}

type unwiredRegulatoryRestrictions struct{}

func (unwiredRegulatoryRestrictions) EstablishOnResult(
	context.Context,
	customsapp.EstablishRestrictionOnResultCommand,
) (customsapp.RestrictionResult, error) {
	return customsapp.RestrictionResult{}, errOrchestrationNotWired
}

func (unwiredRegulatoryRestrictions) ReleaseOnResult(
	context.Context,
	customsapp.ReleaseRestrictionOnResultCommand,
) (customsapp.RestrictionResult, error) {
	return customsapp.RestrictionResult{}, errOrchestrationNotWired
}

type unwiredExceptionCases struct{}

func (unwiredExceptionCases) TakeUp(context.Context, visibilityapp.TakeUpCaseCommand) (visibilityapp.ManageCaseResult, error) {
	return visibilityapp.ManageCaseResult{}, errOrchestrationNotWired
}

func (unwiredExceptionCases) Close(context.Context, visibilityapp.CloseCaseCommand) (visibilityapp.ManageCaseResult, error) {
	return visibilityapp.ManageCaseResult{}, errOrchestrationNotWired
}

func (unwiredExceptionCases) Merge(context.Context, visibilityapp.MergeCaseCommand) (visibilityapp.ManageCaseResult, error) {
	return visibilityapp.ManageCaseResult{}, errOrchestrationNotWired
}

type unwiredEvidence struct{}

func (unwiredEvidence) SubmitEvidence(context.Context, visibilityapp.SubmitEvidenceCommand) (visibilityapp.ManageEvidenceResult, error) {
	return visibilityapp.ManageEvidenceResult{}, errOrchestrationNotWired
}

func (unwiredEvidence) Appraise(context.Context, visibilityapp.AppraiseEvidenceCommand) (visibilityapp.ManageEvidenceResult, error) {
	return visibilityapp.ManageEvidenceResult{}, errOrchestrationNotWired
}

func (unwiredEvidence) PrepareDisclosure(context.Context, visibilityapp.PrepareEvidenceDisclosureCommand) (visibilityapp.ManageEvidenceResult, error) {
	return visibilityapp.ManageEvidenceResult{}, errOrchestrationNotWired
}

type unwiredChargeConfirmation struct{}

func (unwiredChargeConfirmation) Confirm(
	context.Context,
	settlementapp.ConfirmChargeCommand,
) (settlementapp.SettlementMomentOutcome, settlementapp.ConfirmChargeResult, error) {
	return 0, settlementapp.ConfirmChargeResult{}, errOrchestrationNotWired
}

type unwiredStatementPublication struct{}

func (unwiredStatementPublication) CutOff(
	context.Context,
	settlementapp.PublishStatementCommand,
) (settlementapp.SettlementMomentOutcome, settlementapp.StatementResult, error) {
	return 0, settlementapp.StatementResult{}, errOrchestrationNotWired
}

type unwiredSupplierBill struct{}

func (unwiredSupplierBill) Handle(
	context.Context,
	settlementapp.ReceiveSupplierBillCommand,
) (settlementapp.ReceiveSupplierBillResult, error) {
	return settlementapp.ReceiveSupplierBillResult{}, errOrchestrationNotWired
}

func (unwiredSupplierBill) Audit(
	context.Context,
	settlementapp.AuditBillLineCommand,
) (settlementapp.AuditResult, error) {
	return settlementapp.AuditResult{}, errOrchestrationNotWired
}

type unwiredStatementDisputes struct{}

func (unwiredStatementDisputes) OpenDispute(
	context.Context,
	settlementapp.OpenDisputeCommand,
) (settlementapp.StatementResult, error) {
	return settlementapp.StatementResult{}, errOrchestrationNotWired
}

func (unwiredStatementDisputes) ResolveDispute(
	context.Context,
	settlementapp.ResolveDisputeCommand,
) (settlementapp.StatementResult, error) {
	return settlementapp.StatementResult{}, errOrchestrationNotWired
}

type unwiredTechnicalReceipts struct{}

func (unwiredTechnicalReceipts) Handle(
	context.Context, customsapp.ReceiveTechnicalReceiptCommand,
) (customsapp.TechnicalReceiptResult, error) {
	return customsapp.TechnicalReceiptResult{}, errOrchestrationNotWired
}

type unwiredCustomerDisclosure struct{}

func (unwiredCustomerDisclosure) Handle(context.Context, visibilityapp.DecideDisclosureCommand) (visibilityapp.DecideDisclosureResult, error) {
	return visibilityapp.DecideDisclosureResult{}, errOrchestrationNotWired
}

func (unwiredCustomerDisclosure) Authorize(context.Context, visibilityapp.AuthorizeDisclosureCommand) (visibilityapp.DecideDisclosureResult, error) {
	return visibilityapp.DecideDisclosureResult{}, errOrchestrationNotWired
}

type unwiredCustomerExceptionNotification struct{}

func (unwiredCustomerExceptionNotification) HandleSignal(context.Context, visibilityapp.NotifySignalCommand) (visibilityapp.NotifyCustomerResult, error) {
	return visibilityapp.NotifyCustomerResult{}, errOrchestrationNotWired
}

type unwiredSettlementFollowUp struct{}

func (unwiredSettlementFollowUp) RecordAdjustment(context.Context, settlementapp.RecordChargeAdjustmentCommand) (settlementapp.RecordChargeAdjustmentResult, error) {
	return settlementapp.RecordChargeAdjustmentResult{}, errOrchestrationNotWired
}

func (unwiredSettlementFollowUp) VoidStatement(context.Context, settlementapp.VoidStatementCommand) (settlementapp.StatementResult, error) {
	return settlementapp.StatementResult{}, errOrchestrationNotWired
}

func (unwiredSettlementFollowUp) IncludeLateCharge(context.Context, settlementapp.IncludeLateChargeCommand) (settlementapp.StatementResult, error) {
	return settlementapp.StatementResult{}, errOrchestrationNotWired
}

func (unwiredSettlementFollowUp) IncludeAdjustment(context.Context, settlementapp.IncludeAdjustmentCommand) (settlementapp.StatementResult, error) {
	return settlementapp.StatementResult{}, errOrchestrationNotWired
}

type unwiredTrackingAdopter struct{}

func (unwiredTrackingAdopter) Adopt(context.Context, tfports.TrackingMaterial) (tfapp.AdoptTrackingMaterialResult, error) {
	return tfapp.AdoptTrackingMaterialResult{}, errOrchestrationNotWired
}

type unwiredManualLodgement struct{}

func (unwiredManualLodgement) Record(context.Context, customsapp.RecordManualLodgementCommand) (customsapp.RecordManualLodgementResult, error) {
	return customsapp.RecordManualLodgementResult{}, errOrchestrationNotWired
}

type unwiredETAFormer struct{}

func (unwiredETAFormer) FormETA(context.Context, visibilityapp.FormETACommand) (visibilityapp.FormETAResult, error) {
	return visibilityapp.FormETAResult{}, errOrchestrationNotWired
}

type unwiredCommissionWorkbench struct{}

func (unwiredCommissionWorkbench) ReadCommissionWorkbench(
	context.Context,
	tfdomain.TenantID, customerscope.Visibility, tfports.CommissionWorkbenchLook,
) (tfports.CommissionWorkbench, error) {
	return tfports.CommissionWorkbench{}, errOrchestrationNotWired
}

type unwiredFundsDecisions struct{}

func (unwiredFundsDecisions) Map(context.Context, settlementapp.MapFundsCommand) (settlementapp.FundsResult, error) {
	return settlementapp.FundsResult{}, errOrchestrationNotWired
}

func (unwiredFundsDecisions) Apply(context.Context, settlementapp.ApplySettlementCommand) (settlementapp.FundsResult, error) {
	return settlementapp.FundsResult{}, errOrchestrationNotWired
}

func (unwiredFundsDecisions) Reverse(context.Context, settlementapp.ReverseApplicationCommand) (settlementapp.FundsResult, error) {
	return settlementapp.FundsResult{}, errOrchestrationNotWired
}
