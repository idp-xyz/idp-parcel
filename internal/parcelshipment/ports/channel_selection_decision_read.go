package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是「渠道择优决定」登记册的伴生运营查阅读端口（票 `label-channel/23`，读面形状照 ADR-0077
// 通例）：管理台「渠道择优决定」页的供数面。不拓宽写口 ChannelSelectionDecisionRegistry——扩写侧
// 接口会拆全部写侧测试替身，伴生读端口另立（理由与 parcelpricing 的 EvaluationCatalogueRead 同句）。
//
// 读面不给动作：并列的裁决在面单交易那一组写口上。它带出并列决定之后的事实（已有的裁决、有没有更新的决定、有没有
// 建成面单交易），去向由领域判（domain.JudgeChannelTieStanding）。不按时间隐式截断：留痕要求待提供，「近期」之类窄口
// 由调用方显式给，读口只按租户、对象与还等不等人裁过滤，按 limit 截页。
//
// 两口读回的都是整条决定（头行 + 逐候选结果），逐字段过领域构造函数再进重建门——列面就是权威内容，
// 与 ChannelSelectionDecisionRegistry.ListBySubject 同一条装载纪律，不另造一套「只读列面」的行类型。

// TiedChannelSelectionFilter 是并列冲突列表的可选收窄：零值不收窄，带对象即只列该（商业范围 + 产品—渠道
// 映射）下的并列冲突，AwaitingOnly 只留还等人裁的。租户在方法签名上，结论已被这一口钉成 TIED。
type TiedChannelSelectionFilter struct {
	subject    domain.ChannelSelectionSubject
	hasSubject bool
	awaiting   bool
	unselected bool
}

// EveryTiedChannelSelection 不收窄：租户下全部并列冲突。
func EveryTiedChannelSelection() TiedChannelSelectionFilter { return TiedChannelSelectionFilter{} }

// TiedChannelSelectionsOf 只列该对象下的并列冲突。
func TiedChannelSelectionsOf(subject domain.ChannelSelectionSubject) TiedChannelSelectionFilter {
	return TiedChannelSelectionFilter{subject: subject, hasSubject: true}
}

// AwaitingOnly 在原有收窄之上只留还等人裁的：去向是等人裁或判不出的那些（domain.ChannelTieStanding 的 StillAwaited）。
func (filter TiedChannelSelectionFilter) AwaitingOnly() TiedChannelSelectionFilter {
	filter.awaiting = true
	return filter
}

// Awaiting 说是不是只留还等人裁的。
func (filter TiedChannelSelectionFilter) Awaiting() bool { return filter.awaiting }

// Unselected 把这一口从并列换成没选出（结论 NONE_QUALIFIED：每个候选都出局）。出面单答「没有合格的候选」之后，操作员要在
// 这里看见是哪件包裹、哪条映射、每个候选为什么出局；与 AwaitingOnly 叠用只留此后既没再比过、也没建成交易的那些。
func (filter TiedChannelSelectionFilter) Unselected() TiedChannelSelectionFilter {
	filter.unselected = true
	return filter
}

// Conclusion 是这一口列的结论：缺省并列，Unselected 之后是没选出。
func (filter TiedChannelSelectionFilter) Conclusion() domain.ChannelSelectionConclusion {
	if filter.unselected {
		return domain.ChannelSelectionConcludedNoneQualified
	}
	return domain.ChannelSelectionConcludedTied
}

// ChannelTieFollowUp 是一条并列或没选出的决定之后的两样登记册事实，判去向用。Superseded 是同一对象、同一件包裹有没有
// 更新的决定；Established 是这条决定之后有没有建成覆盖这件包裹的面单交易，有则 Transaction 是其中最早的那一笔。
// ShipmentRequest 与 DocumentNumber 是那件包裹所属的委托与它的运单号，让查阅面说得出是哪一票；包裹不在任何委托上即都为空，
// 委托开立时没取到运单号则 DocumentNumber 为空。
type ChannelTieFollowUp struct {
	Decision        domain.ChannelSelectionDecisionID
	Superseded      bool
	Established     bool
	Transaction     domain.LabelTransactionID
	ShipmentRequest string
	DocumentNumber  string
}

// Subject 交出收窄对象，第二个返回值为 false 即不收窄。
func (filter TiedChannelSelectionFilter) Subject() (domain.ChannelSelectionSubject, bool) {
	return filter.subject, filter.hasSubject
}

// ChannelSelectionDecisionRead 是「渠道择优决定」登记册的伴生运营查阅读端口。
type ChannelSelectionDecisionRead interface {
	// ListTiedChannelSelectionDecisions 按租户列结论为并列冲突（TIED）的决定——`PAR-NET-16`「并列且无法
	// 选出唯一一条时为冲突，交人工裁决」那一格的待办面。缺省按决定时刻倒序、同刻按标识倒序：最近一次冲突在
	// 最上面；照 ADR-0144 翻页，查询对象由端点按 TiedChannelSelectionPages 解出。limit 必须为正；从未择优过或
	// 没有冲突如实答空页，不是错误。
	ListTiedChannelSelectionDecisions(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		filter TiedChannelSelectionFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.ChannelSelectionDecision], error)
	// FindChannelSelectionDecision 按（租户 + 决定标识）取一条决定连逐候选结果。第二个返回值为 false 即
	// 该租户下没有这条记录——不区分「不存在」与「属别的租户」（ADR-0029 探针纪律）。
	FindChannelSelectionDecision(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		id domain.ChannelSelectionDecisionID,
	) (domain.ChannelSelectionDecision, bool, error)
	// ListChannelSelectionDecisionsOfParcel 列比的是这件包裹的各条决定，不论结论，最近的在前，至多 limit 条：面单页在一张面单旁边
	// 说得出当时比过哪几家、为什么是这一家。一笔交易覆盖几件时比的只有头一件，问别的件得不到。看不见这件包裹即空。
	ListChannelSelectionDecisionsOfParcel(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		parcel domain.DeclaredParcelID,
		limit int,
	) ([]domain.ChannelSelectionDecision, error)
	// ListChannelTieRulings 取这几条决定上已有的并列裁决。没裁过的决定不在交回里；交回的次序不作约定，调用方按决定标识
	// 对回去。查阅面拿它在并列的决定上标出「裁给了谁、谁裁的、凭什么」。
	ListChannelTieRulings(
		ctx context.Context,
		tenant domain.TenantID,
		decisions []domain.ChannelSelectionDecisionID,
	) ([]domain.ChannelTieRuling, error)
	// ListChannelTieFollowUps 取这几条决定之后的事实。只交回记了包裹的决定——没记的对不出之后发生了什么，不在交回里；
	// 次序不作约定，调用方按决定标识对回去。
	ListChannelTieFollowUps(
		ctx context.Context,
		tenant domain.TenantID,
		decisions []domain.ChannelSelectionDecisionID,
	) ([]ChannelTieFollowUp, error)
}
