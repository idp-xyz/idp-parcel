package main

import (
	"fmt"

	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	nrparcelshipment "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/parcelshipment"
)

// NR 网络定义已登记、PP 计价参数已登记、CC 关务目录已登记 → 「没定出路线」的重驱：把停在登记推得动那几格的初始路由按受理那
// 一拍原样再跑一次。几类信封 PS 的登记续办门都在主业务名次上收（routes_acceptance_chain.go），计价那一类 SA 的评价续办也收；本路与它们互不
// 依赖——PS 续办的是还没接受的委托，这里推的是已接受、还没定出路线的包裹——名次取主业务加一个偏移，只为同一事件上名次不
// 重复，先后没有业务含义。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		decisions, requests, routes, err := routeOnAcceptance(sources.db, sources.outbox, sources.settings, sources.clock)
		if err != nil {
			return nil, err
		}
		redriver, err := nrparcelshipment.NewNotFormedRedriveAdapter(requests, requests, decisions)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: initial route not formed redriver: %w", err)
		}
		network, err := nrinbox.NewNetworkDefinitionRedriveConsumer(
			sources.db.Transactor(), sources.inbox, routes, redriver, operatorRegistrationRedrivePageSize)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: initial route redrive on network definition: %w", err)
		}
		pricing, err := nrinbox.NewPricingParameterRedriveConsumer(
			sources.db.Transactor(), sources.inbox, routes, redriver, operatorRegistrationRedrivePageSize)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: initial route redrive on pricing parameter: %w", err)
		}
		customs, err := nrinbox.NewCustomsCatalogueRedriveConsumer(
			sources.db.Transactor(), sources.inbox, routes, redriver, operatorRegistrationRedrivePageSize)
		if err != nil {
			return nil, fmt.Errorf("parcel-dispatch: initial route redrive on customs catalogue: %w", err)
		}
		// 未决哨兵在路由条目处翻译，理由同接受决定那一路（routes_accepted_decision.go）。
		sentinels := []error{nrinbox.ErrNotFormedRedriveUndecided}
		return []routeLeg{
			{
				event: nrinbox.NetworkDefinitionRegisteredEventType, position: positionPrimary + 10, consumer: network,
				sentinels: sentinels, label: "initial route redrive on network definition",
			},
			{
				event: nrinbox.PricingParameterRegisteredEventType, position: positionPrimary + 10, consumer: pricing,
				sentinels: sentinels, label: "initial route redrive on pricing parameter",
			},
			{
				event: nrinbox.CustomsCatalogueRegisteredEventType, position: positionPrimary + 10, consumer: customs,
				sentinels: sentinels, label: "initial route redrive on customs catalogue",
			},
		}, nil
	})
}
