package main

import (
	ccinbox "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/inbox"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
)

// 报关费这条线的四路：
//   - CC 外部结果已收 → CC 自己判报关费（是放行才有可判的）。与 VE 投影消费同一类信封，各记各的账。
//   - CC 报关收费发生项已形成 → SA 发起采购评价；同一封另投 SA 撤下失效那一版的预期成本，名次与运输收费那两路同一个排法。
//   - CC 报关费判断换了答案 → SA 重算那几件的直接成本毛利。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		judge, err := customsChargeOnResultConsumer(sources.db, sources.outbox, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		buy, err := buyEvaluationOnCustomsChargeConsumer(sources.db, sources.outbox, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		withdrawals, err := supplierCostWithdrawalOnCustomsChargeConsumer(sources.db, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		rederive, err := directOperatingOnCustomsChargeJudgedConsumer(sources.db, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		return []routeLeg{
			{
				event: ccinbox.ExternalResultReceivedEventType, position: positionPrimary, consumer: judge,
				sentinels: customsChargeOnResultUndecidedSentinels, label: "customs charge on external result",
			},
			{
				event: sainbox.CustomsChargeFormedEventType, position: positionBilling, consumer: buy,
				sentinels: customsChargeSettlementUndecidedSentinels, label: "buy evaluation on customs charge formed",
			},
			{
				event: sainbox.CustomsChargeFormedEventType, position: positionBilling + 10, consumer: withdrawals,
				sentinels: customsChargeSettlementUndecidedSentinels, label: "supplier cost withdrawal on customs charge invalidated",
			},
			{
				event: sainbox.CustomsChargeJudgedEventType, position: positionBilling, consumer: rederive,
				sentinels: customsChargeSettlementUndecidedSentinels, label: "direct operating on customs charge judged",
			},
		}, nil
	})
}
