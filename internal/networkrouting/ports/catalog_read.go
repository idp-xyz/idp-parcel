package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// NetworkCatalogSnapshot 是一次取回：七类定义在 asOf 的适用行与它们共同来自的目录修订锚。事实与修订同版由
// 适配器的单条语句担保（ADR-0068 决定五），不靠调用方两次取回再对号。
type NetworkCatalogSnapshot struct {
	Nodes        []NodeDefinitionVersion
	Connections  []ConnectionDefinitionVersion
	Lines        []LineDefinitionVersion
	ServiceAreas []ServiceAreaDefinitionVersion
	Calendars    []ServiceCalendarDefinitionVersion
	Adjustments  []AvailabilityAdjustmentStatement
	Strategies   []RouteStrategyDefinitionVersion
	Revision     domain.NetworkViewRevision
}

// NetworkCatalogRead 是版本化网络目录的选版读口：证据视图的目录折叠从这里取判断时点的快照（ADR-0148
// 决定一「目录折叠」一路）。三格与证据视图同形（ADR-0052）：快照在场即定义；第二格 false 即这个租户从未登记过
// 任何网络定义（目录修订锚不存在）；error 只表示依赖故障或目录数据坏了（两版同时适用）。登记过而判断时点无
// 适用版本答 true 带空族——那是业务事实不是空册。
//
// 读口只按区间选版、拒歧义，不评估、不折叠：候选生成与事实折叠是产品策略（ADR-0146 决定七），落在应用层，
// 适配器只翻译不判断。
type NetworkCatalogRead interface {
	LoadDefinitionsAt(ctx context.Context, tenant domain.TenantID, asOf time.Time) (NetworkCatalogSnapshot, bool, error)
}

// NodeBusinessTimezoneRead 按节点身份答它在 at 生效的那一版业务时区（CONTEXT「每个节点……必须明确业务时区」）。给按网点出
// 日期的别的上下文用——node-operations 的送站预报、送站交接单按开立网点的业务时区出单据号里的日期（ADR-0355 决定七）。
//
// 只答时区一格：问的是「这个网点此刻按哪个时区过日子」，不是一次判断，所以不取目录修订、不折叠、不交版本行的其余内容；
// 整份快照（NetworkCatalogRead）要读目录的全部定义族，开立一张单据只为一格时区去读整份目录是浪费。选版口径与 LoadDefinitionsAt 的节点族同一：
// [effective_from, effective_to) 含 at，生效当刻属新版。found=false 即这个租户没有这个节点在 at 生效的版本（没登记、还没
// 生效或已闭）——调用方据此退到自己的来路，本口不拿别的版本或默认时区顶；两版同时适用是目录坏了，答 error，不挑一版。
type NodeBusinessTimezoneRead interface {
	FindNodeBusinessTimezoneAt(ctx context.Context, tenant domain.TenantID, node string, at time.Time) (string, bool, error)
}

// OperationsCatalogRead 是版本化网络目录的运营查阅上列读面(ADR-0077 Decision 一):
// 给管理台网络目录与服务区域两页供数,按族列版本行原文——含已闭区间的历史版本与
// 尚未生效的未来版本,临时调整族列整条历史链。查阅不触发判断、决定或披露,所以它
// 接存储读面,不接应用编排(分界句沿 /shipment-request-views 先例)。
//
// 它与 NetworkCatalogRead 的选版快照是两个读法:上列不按 asOf 选版、不折叠、形不成
// 判断依据,证据视图的目录折叠只从选版读口取数,不从本端口取。
// 「登记过与否」的分辨器(修订行)属证据端口语义(ADR-0052);目录上列这一格,空表
// 本身就是内容(ADR-0077 Decision 四)——所以本端口没有 configured 布尔,空族如实
// 答空列表,「未配置」属接入渠道,住在 Intake 缝里。
//
// 七个方法与 0008 的七张版本表一一对应,不并进 NetworkCatalogRegistry 写口——
// 扩写侧接口会拆全部写侧测试替身,伴生读端口另立(ADR-0077 Decision 五)。
// 租户维在方法签名上(同 Decision 五,仓储派);行类型透出的是库里已有的列,不多不少——
// 服务区域的覆盖与节点角色、路由策略的排序形态已有列并随行列出,日历内容与策略其余规则
// 正文的列还不存在。
//
// Limit 必须为正;每页多大由接入面按渠道契约裁决,读口只拒绝无意义的取值。
//
// 翻页、排序与筛选照 ADR-0144 决定六:query 是端点经 cataloguepage 按本族声明
// (catalog_query.go)解出的查询对象,各方法答本页行、下一游标与同一组条件下的总数。
type OperationsCatalogRead interface {
	ListNodeVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[NodeDefinitionVersion], error)
	ListConnectionVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ConnectionDefinitionVersion], error)
	ListLineVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[LineDefinitionVersion], error)
	ListServiceAreaVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ServiceAreaDefinitionVersion], error)
	ListServiceCalendarVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ServiceCalendarDefinitionVersion], error)
	ListAvailabilityAdjustments(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AvailabilityAdjustmentStatement], error)
	ListRouteStrategyVersions(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[RouteStrategyDefinitionVersion], error)
	// LoadLineLegs 交回一页线路版本各自的逐段成本依据与段计价区域（ADR-0189）。两样都另表登记、不随版本行走，查阅页
	// 不并进来，人就看不到一段挂没挂成本、登没登计价区域，也就看不出计价会卡在哪一段。keys 里每一个都交回一格，
	// 没登过的是空的那一格。
	LoadLineLegs(ctx context.Context, tenant domain.TenantID, keys []LineVersionKey) (map[LineVersionKey]LineLegs, error)
}

// LineVersionKey 是一条线路的一个版本。
type LineVersionKey struct {
	Code    string
	Version int32
}

// LineLegs 是一条线路版本另表登记的逐段明细，各按段号升序。
type LineLegs struct {
	CostBases []LineSegmentCostBasis
	Zones     []LegPricingZone
}
