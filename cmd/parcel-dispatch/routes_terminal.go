package main

import "go.idp.xyz/idp-bento-go/eventing"

// 终局事实：本产品发出、而产品里没有哪个上下文消费的事件类型（规则在 dox/decisions.md「事件派发」）。
//
// 派发把这几类送到零个订阅者算送到：发件箱落 PUBLISHED，不停放，「事件投递」页上看不见它们。dispatch.no_subscriber 只留给
// 既没有路、也没登在这里的类型——那才是装配缺口，重新投递没用，要改装配。
//
// 每一行写为什么没有消费方：要么下游在同一笔里已经做完、或按状态直接读库，要么下游的编排产品里还没有（各上下文 dox 的
// 「旧文档写了、代码里还没有的」）。哪天给其中一类接上消费方，从这里删掉那一行、在特性文件里登路由；两处都有时
// dispatch.NewDirectPublisher 拒绝装配。新发出一类事件而两处都没登，路由覆盖用例（TestEveryEmittedEventTypeIsRoutedOrDeclaredTerminal）
// 就红。
var terminalEvents = map[eventing.EventType]string{
	// customs-compliance
	"customs-compliance.case-closure.recorded":             "关闭决定只留痕：客户追踪的放行取自关务外部结果，案件视图直接读关闭记录",
	"customs-compliance.disposition-verification.recorded": "处置执行核对没有生产入口，核对结论只在关务库里读",
	"customs-compliance.follow-up.recorded":                "后续动作目标在关务库里按目标键读；关务执行协作事项产品里还没有",
	"customs-compliance.follow-up.replacement-proposed":    "后续动作目标在关务库里按目标键读；关务执行协作事项产品里还没有",
	"customs-compliance.follow-up.replacement-effective":   "后续动作目标在关务库里按目标键读；关务执行协作事项产品里还没有",
	"customs-compliance.gate-verification.recorded":        "运输在出发、交出、交付落册时向关务同步拉门禁读数，不靠这封信",
	"customs-compliance.manifest.recorded":                 "舱单引用只在关务案件视图里读；运输舱单产品里还没有",
	"customs-compliance.regulatory-restriction.changed":    "运输在出发、交出、交付落册时向关务同步拉门禁读数；关务异常信号没有接到信号编排上",

	// network-routing
	"network-routing.reachability-judgment.formed": "委托接受链在进程内同步调可达性判断，结果当场拿到",

	// node-operations
	"node-operations.collaboration-acceptance.decided": "关务执行协作事项产品里还没有，承接决定只在节点库里读",
	"node-operations.execution-fact.recorded":          "处置执行核对没有生产入口，执行事实只在节点库里读",
	"node-operations.sealed-snapshot.recorded":         "运输出发时向节点同步展开集运单元成员，不靠这封信",

	// pilot-governance
	"pilot-governance.suspension.recorded": "准入直接读权威区间与暂停，治理意图没有订阅方",
	"pilot-governance.resumption.recorded": "准入直接读权威区间与暂停，治理意图没有订阅方",
	"pilot-governance.takeover.recorded":   "准入直接读权威区间与暂停，治理意图没有订阅方",

	// settlement-accounting
	"settlement-accounting.advance-recovery.formed":          "对账单纳入与追偿链没有消费它的编排，回收记录在结算库里读",
	"settlement-accounting.recovery-adjustment.formed":       "对账单纳入与追偿链没有消费它的编排，回收记录在结算库里读",
	"settlement-accounting.claim-amount.formed":              "对账单纳入与追偿链没有消费它的编排，赔付记录在结算库里读",
	"settlement-accounting.claim-adjustment.formed":          "对账单纳入与追偿链没有消费它的编排，赔付记录在结算库里读",
	"settlement-accounting.recovery-receivable.formed":       "对账单纳入与追偿链没有消费它的编排，赔付记录在结算库里读",
	"settlement-accounting.recovery-acknowledgement.formed":  "对账单纳入与追偿链没有消费它的编排，赔付记录在结算库里读",
	"settlement-accounting.charge-confirmation.formed":       "截单按状态在库里选已确认费用；直接毛利在确认的同一笔里重派生",
	"settlement-accounting.cost-allocation.formed":           "经营结果读口直接读库，产品里没有分析消费方",
	"settlement-accounting.operating-result.derived":         "经营结果读口直接读库，产品里没有分析消费方",
	"settlement-accounting.settlement-application.applied":   "核销与撤销在读口按核销记录读，产品里没有消费它的编排",
	"settlement-accounting.settlement-application.reversed":  "核销与撤销在读口按核销记录读，产品里没有消费它的编排",
	"settlement-accounting.statement.published":              "对账单在读口与门户直接读，产品里没有对账单通知",
	"settlement-accounting.statement.voided":                 "对账单在读口与门户直接读，产品里没有对账单通知",
	"settlement-accounting.statement.included":               "对账单在读口与门户直接读，产品里没有对账单通知",
	"settlement-accounting.supplier-bill.received":           "直接毛利在接收与审核的同一笔里重派生，账单与应付读口直接读库",
	"settlement-accounting.supplier-bill.payable-audited":    "直接毛利在接收与审核的同一笔里重派生，账单与应付读口直接读库",
	"settlement-accounting.supplier-bill.credit-note-formed": "直接毛利在接收与审核的同一笔里重派生，账单与应付读口直接读库",

	// transport-fulfillment
	"transport-fulfillment.capacity-consumption.recorded":  "装载分配链产品里还没有，容量消耗在运输库里读",
	"transport-fulfillment.disposition-execution.recorded": "处置执行核对没有生产入口；同一段旅程经异常旅程那一封交给可见性",
	"transport-fulfillment.offsite-pickup.formed":          "尝试级揽收结果；采用逐对象走揽收登记那一封，挂上会让同一份揽收被采用两次",
	"transport-fulfillment.regulatory-acceptance.recorded": "关务执行协作事项产品里还没有，承接回执只在运输库里读",
	"transport-fulfillment.transport-commission.submitted": "供应商成本的来源是运输收费发生项，不是委托（ADR-0202 决定六）",

	// visibility-exception
	"visibility-exception.claim-liability.concluded":    "结算还没有登记赔付金额的入口，责任结论只在索赔读口读",
	"visibility-exception.customer-notification.formed": "通知只记到已提交渠道，义务台账与升级判断产品里还没有",
	"visibility-exception.customer-view.published":      "门户与客户读口按租户、客户、包裹直接读当前视图；客户通知由操作员逐条发起",
	"visibility-exception.disposition-request.sent":     "处置请求没有装配，产品里不发",
	"visibility-exception.signal-triage.concluded":      "建案与分诊在同一笔里做完，结论已落在发作期与案件上",
	"visibility-exception.visibility-gap.formed":        "缺口没有接到信号编排上，缺口在读口直接读",
}

// warehouseFulfillmentOnlyEvents 是只有仓配履约消费的、别的上下文发出的类型。仓配开关关着时（registerWarehouseFulfillmentRoutes
// 不登仓配的路）它们没有订阅方而照常发出，那是部署形态，不是装配缺口，同样算送到。仓配自己发出的类型不在这里：开关关着时
// 它们不该再发出，真出现了就照 no_subscriber 停下，那是开关与数据对不上。
var warehouseFulfillmentOnlyEvents = map[eventing.EventType]string{
	"parcel-shipment.source-data-version.formed": "资料版本只交给仓配；开关关着时没有订阅方",
}

// terminalEventTypes 是交给发布通道的终局事实：恒登的那一张，加上开关关着时只有仓配消费的那几类。
func (settings dispatchSettings) terminalEventTypes() []eventing.EventType {
	types := make([]eventing.EventType, 0, len(terminalEvents)+len(warehouseFulfillmentOnlyEvents))
	for eventType := range terminalEvents {
		types = append(types, eventType)
	}
	if !settings.warehouseFulfillment {
		for eventType := range warehouseFulfillmentOnlyEvents {
			types = append(types, eventType)
		}
	}
	return types
}
