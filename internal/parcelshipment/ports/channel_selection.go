package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件是渠道择优编排要用的出向口（票 `label-channel/12` 接线那一步）。
//
// 装配与取成本是两个口而不是一个：装配回答「有哪些渠道可选」，取成本回答「各自要花多少」，两问的失败方式
// 完全不同——前者答不上来时一个候选都没有，后者答不上来只坏那一个候选（`parcel-pricing`
// 的四种非完成结果各自成格）。并成一个口会逼调用方从一份混合结果里再把两类分开。

// ChannelSelectionQuery 是一次渠道择优的输入：在哪个租户的哪个商业范围下、按哪笔产品—渠道
// 映射、对准哪个时点，以及这次择优对着哪一份已接受委托的哪个成员。
//
// 时点由调用方给而不是由实现取当下时钟：同一份委托重算两次必须得到同一批候选，读时钟会让
// 它随调用时刻漂移，而漂移出来的差别在结果上看不出来。
//
// Shipment 与 Parcel 只用来找到接受决定上固定的那一次商业解析（ADR-0159）。解析标识不放在
// 查询上：调用方自报一个号就是另一套解析。两格为空，回指答不上来。
type ChannelSelectionQuery struct {
	Tenant   domain.TenantID
	Scope    domain.CommercialScopeReference
	Mapping  domain.ProductChannelMappingReference
	At       time.Time
	Shipment domain.SourceIdentity
	Parcel   domain.DeclaredParcelID
}

// ChannelCandidateAssembly 交回该时点可参与择优的渠道候选。
//
// 空列表与错误是两回事：空列表是「映射如实作过答，此刻没有可用渠道」（到期、或被客户约束
// 收窄到空），错误是「装配没能进行」。两者续办不同，实现不得互相顶替。
type ChannelCandidateAssembly interface {
	AssembleChannelCandidates(
		ctx context.Context,
		query ChannelSelectionQuery,
	) ([]domain.ChannelCandidateID, error)
}

// ChannelCandidateUsability 说这批候选里哪几个在择优那一刻本就不能用：渠道已停用、账号使用授权已撤销或不在有效期、供应商协议
// 没有在用的版本。编排在取成本之前问它，交回的候选带着因由出局，不参加比价——不先问的话，最便宜的那一个恰好停用了，整次择优
// 会在译依据时停下，而别的渠道都还能用。
//
// 只答「此刻不在用」这一类事实。登记配错（授权盖的是别的渠道、协议的供应商不是服务方、指着一个不在册的东西、协议两版同时在用）
// 不在这里答：那要人去改登记，悄悄换一个渠道会把错藏起来，所以留给译依据那一步停下点名。没登取数的候选也不在这里，它没有价卡，
// 取成本时自然带着`待判断`出局。
type ChannelCandidateUsability interface {
	UnusableChannelCandidates(
		ctx context.Context,
		query ChannelSelectionQuery,
		candidates []domain.ChannelCandidateID,
	) (map[domain.ChannelCandidateID]domain.ChannelCostUnavailability, error)
}

// ChannelCandidateCostSource 为一批候选逐个取回成本单维取值。
//
// 交回的是 ChannelCandidateCost 而不是金额：算不出的候选必须带着它的出局格回来，而不是
// 从结果里消失——消失与「成本为零」在下游都表现为「它没赢」，而它俩一个是没资格参选、
// 一个是参选了没赢。
//
// **交回的条数必须与入参候选数相等且一一对应**，逐格作答。少一条即调用方无从知道是哪个
// 候选被漏掉了。
type ChannelCandidateCostSource interface {
	ChannelCandidateCosts(
		ctx context.Context,
		query ChannelSelectionQuery,
		candidates []domain.ChannelCandidateID,
	) ([]domain.ChannelCandidateCost, error)
}
