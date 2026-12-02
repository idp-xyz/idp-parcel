package main

import (
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
)

// 面单交易定案或后续动作 → 运输履约把渠道给那件包裹签发的号登成外部承运凭证，号被作废或被替代时让凭证跟着落终态。
// 同一封信的主业务是 parcel-shipment 的面单服务终局判断，登在 routes_label_final_judgment.go，名次是 positionPrimary。
// 这里用 positionPrimary 加一个偏移，只为同一事件上名次不重复；FanOut 每一路都调、各记各的 inbox 账，先后没有业务含义。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		consumer, err := adoptIssuedCredentialsOnLabelBeatConsumer(sources.db, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		return []routeLeg{{
			event:     tfinbox.LabelTransactionBeatEventType,
			position:  positionPrimary + 10,
			consumer:  consumer,
			sentinels: issuedCredentialUndecidedSentinels,
			label:     "issued carrier credentials on label beat",
		}}, nil
	})
}
