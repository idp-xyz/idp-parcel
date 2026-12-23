// Package networkhttp 是 network-routing 的 HTTP 入站适配器，按 ADR-0022 把结果映射
// 成响应：状态码只回答服务端有没有形成答案，业务判别一律进响应体的 `outcome`。
//
// 包名与目录名不一致与 shipmenthttp 同理：目录按 ADR-0018 叫 `adapters/http`，包名
// 叫 `http` 会遮住标准库。
package networkhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ErrMalformedRequest 表示这次请求构造不出查询，且重发同样的内容不会改变结果。
// 4xx/5xx 的分法决定调用侧的动作——4xx 出队交给人，5xx 留队重试。
var ErrMalformedRequest = errors.New("network routing http: malformed request")

const (
	codeMethodNotAllowed = "METHOD_NOT_ALLOWED"
	codeMalformedRequest = "MALFORMED_REQUEST"
	codeIntakeFailed     = "INTAKE_FAILED"
	codeNoAnswerFormed   = "NO_ANSWER_FORMED"
)

// NetworkCatalogQuery 是一次已授权的网络目录运营查阅（ADR-0077）。作用域来自认证与
// 授权结果，授权边界只有租户——没有客户维；页大小由接入面按渠道契约裁决——两样都
// 不采信调用方自报。
type NetworkCatalogQuery struct {
	Scope domain.OperationsQueryScope
	Limit int
}

// CatalogueQueryIntake 把一次已认证的运营查阅请求翻译成查询。
//
// 它是接口而非解析代码：请求方身份与租户必须同时核对，运营接入面的认证归
// 操作者渠道（ADR-0100），其真 Intake 未就位；采信自报租户会穿透 ADR-0003 的隔离边界。未决期间本包不带
// 任何实现，包括「开发用」的采信头部版本。
type CatalogueQueryIntake interface {
	IntakeCatalogueQuery(ctx context.Context, request *http.Request) (NetworkCatalogQuery, error)
}

// OperationsCatalogReader 是本端点消费的读口。查阅不触发判断、决定或披露——所以这里
// 接存储读面，不接应用编排（ADR-0077 Decision 一）；三个证据视图与解析层的护栏
// （ADR-0068 Decision 六）不因本端点松动——上列按族透版本行原文，不选版不折叠，
// 形不成判断依据。
type OperationsCatalogReader interface {
	ListNodeVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.NodeDefinitionVersion], error)
	ListConnectionVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ConnectionDefinitionVersion], error)
	ListLineVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.LineDefinitionVersion], error)
	ListServiceAreaVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ServiceAreaDefinitionVersion], error)
	ListServiceCalendarVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ServiceCalendarDefinitionVersion], error)
	ListAvailabilityAdjustments(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.AvailabilityAdjustmentStatement], error)
	ListRouteStrategyVersions(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.RouteStrategyDefinitionVersion], error)
	LoadLineLegs(ctx context.Context, tenant domain.TenantID, keys []ports.LineVersionKey) (map[ports.LineVersionKey]ports.LineLegs, error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义，只消费 ADR-0077
// 钉住的那一个读面。
var _ OperationsCatalogReader = ports.OperationsCatalogRead(nil)

// 业务结果的封闭集合：七族各占一格。空族如实答空列表走 2xx 成格，不折成未配置
// （ADR-0077 Decision 四：空目录的续办是操作员去登记口登记，未配置的续办是接入方去
// 配置渠道——恢复动作不同，判据同 ADR-0029）。
const (
	outcomeNodeVersionsListed            = "NODE_VERSIONS_LISTED"
	outcomeConnectionVersionsListed      = "CONNECTION_VERSIONS_LISTED"
	outcomeLineVersionsListed            = "LINE_VERSIONS_LISTED"
	outcomeServiceAreaVersionsListed     = "SERVICE_AREA_VERSIONS_LISTED"
	outcomeServiceCalendarVersionsListed = "SERVICE_CALENDAR_VERSIONS_LISTED"
	outcomeAvailabilityAdjustmentsListed = "AVAILABILITY_ADJUSTMENTS_LISTED"
	outcomeRouteStrategyVersionsListed   = "ROUTE_STRATEGY_VERSIONS_LISTED"
)

// family 查询参数的封闭七族，词取 `cmd/parcel-network-register` 的 kind 封闭集原文
// ——登记口与查阅口对同一族用同一个词，页面与种子脚本不必维护第二套对照表。
const (
	familyNode                   = "node"
	familyConnection             = "connection"
	familyLine                   = "line"
	familyServiceArea            = "service-area"
	familyServiceCalendar        = "service-calendar"
	familyAvailabilityAdjustment = "availability-adjustment"
	familyRouteStrategy          = "route-strategy"
)

// familyCatalogues 是各族的查询声明（ADR-0144）：family 选中哪一族，就按哪一族的声明解码其余参数。
var familyCatalogues = map[string]*cataloguepage.Catalogue{
	familyNode:                   ports.NodeVersionCatalogue,
	familyConnection:             ports.ConnectionVersionCatalogue,
	familyLine:                   ports.LineVersionCatalogue,
	familyServiceArea:            ports.ServiceAreaVersionCatalogue,
	familyServiceCalendar:        ports.ServiceCalendarVersionCatalogue,
	familyAvailabilityAdjustment: ports.AvailabilityAdjustmentCatalogue,
	familyRouteStrategy:          ports.RouteStrategyVersionCatalogue,
}

// NewQueryNetworkCatalogEndpoint 交回网络目录运营查阅的 HTTP 入口
// （GET /network-catalog，ADR-0077）。
//
// 七族共用一个端点，按 `family` 查询参数分派（先例：tracking 端点一口三分派）。缺席按坏
// 请求拒：替调用方默认一族就是替它猜。
//
// family 与其余查询参数（after、sort、筛选维与 q）都在 Intake 之后读：渠道未配置时答复不随查询参数变，
// 一律 403，缺 family、族名不在七族内、其余参数写错都与写对的一问逐字节相同（ADR-0055 决定三；
// 七族名公开也不例外），没有凭据的调用方探不出任何查询面。七族共用一个 Intake，分派不必先于它。
// 配置了的渠道上 family 不成立答 400；其余参数按所选族的声明解码（ADR-0144 决定六），不成立即
// 400，理由散文放进 detail。
func NewQueryNetworkCatalogEndpoint(
	intake CatalogueQueryIntake,
	reader OperationsCatalogReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		family := values.Get("family")
		catalogue, known := familyCatalogues[family]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := catalogue.Decode(values)
		if err != nil {
			var malformed *cataloguepage.MalformedQuery
			if errors.As(err, &malformed) {
				writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, malformed.Reason)
				return
			}
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		ctx := request.Context()
		tenant := query.Scope.Tenant()
		limit := query.Limit

		switch family {
		case familyNode:
			serveVersionPage(response, outcomeNodeVersionsListed, limit, nodeVersionBodyOf,
				func() (cataloguepage.Result[ports.NodeDefinitionVersion], error) {
					return reader.ListNodeVersions(ctx, tenant, limit, pageQuery)
				})
		case familyConnection:
			serveVersionPage(response, outcomeConnectionVersionsListed, limit, connectionVersionBodyOf,
				func() (cataloguepage.Result[ports.ConnectionDefinitionVersion], error) {
					return reader.ListConnectionVersions(ctx, tenant, limit, pageQuery)
				})
		case familyLine:
			// 线路行另并这一页各版本的逐段成本依据与段计价区域：两样另表登记，不并进来人就看不到一段登了没有。
			// 并读读不动与列表读不动同格，答案未形成。
			var legs map[ports.LineVersionKey]ports.LineLegs
			serveVersionPage(response, outcomeLineVersionsListed, limit,
				func(row ports.LineDefinitionVersion) lineVersionBody {
					return lineVersionBodyOf(row, legs[ports.LineVersionKey{Code: row.Code, Version: row.Version}])
				},
				func() (cataloguepage.Result[ports.LineDefinitionVersion], error) {
					page, err := reader.ListLineVersions(ctx, tenant, limit, pageQuery)
					if err != nil {
						return page, err
					}
					keys := make([]ports.LineVersionKey, 0, len(page.Rows))
					for _, row := range page.Rows {
						keys = append(keys, ports.LineVersionKey{Code: row.Code, Version: row.Version})
					}
					legs, err = reader.LoadLineLegs(ctx, tenant, keys)
					return page, err
				})
		case familyServiceArea:
			serveVersionPage(response, outcomeServiceAreaVersionsListed, limit, serviceAreaVersionBodyOf,
				func() (cataloguepage.Result[ports.ServiceAreaDefinitionVersion], error) {
					return reader.ListServiceAreaVersions(ctx, tenant, limit, pageQuery)
				})
		case familyServiceCalendar:
			serveVersionPage(response, outcomeServiceCalendarVersionsListed, limit, serviceCalendarVersionBodyOf,
				func() (cataloguepage.Result[ports.ServiceCalendarDefinitionVersion], error) {
					return reader.ListServiceCalendarVersions(ctx, tenant, limit, pageQuery)
				})
		case familyAvailabilityAdjustment:
			serveVersionPage(response, outcomeAvailabilityAdjustmentsListed, limit, adjustmentBodyOf,
				func() (cataloguepage.Result[ports.AvailabilityAdjustmentStatement], error) {
					return reader.ListAvailabilityAdjustments(ctx, tenant, limit, pageQuery)
				})
		case familyRouteStrategy:
			serveVersionPage(response, outcomeRouteStrategyVersionsListed, limit, routeStrategyVersionBodyOf,
				func() (cataloguepage.Result[ports.RouteStrategyDefinitionVersion], error) {
					return reader.ListRouteStrategyVersions(ctx, tenant, limit, pageQuery)
				})
		}
	})
}

// serveVersionPage 是七族共用的转写：读回、逐行转体、带上 page、2xx 成格。读不回是答案
// 未形成（5xx），不伪装成空族——前者该重试，后者是终局答案。
func serveVersionPage[Entry any, Body any](
	response http.ResponseWriter,
	outcome string,
	limit int,
	bodyOf func(Entry) Body,
	list func() (cataloguepage.Result[Entry], error),
) {
	page, err := list()
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	// 空列表交回空数组而不是 null：调用方判「没有行」不该先判「有没有字段」。
	bodies := make([]Body, 0, len(page.Rows))
	for _, entry := range page.Rows {
		bodies = append(bodies, bodyOf(entry))
	}
	writeJSON(response, http.StatusOK, versionListResponse[Body]{
		Outcome:  outcome,
		Versions: bodies,
		Page:     cataloguepage.NewPage(limit, page.Next, page.Total),
	})
}

func writeCatalogueIntakeProblem(response http.ResponseWriter, err error) {
	if errors.Is(err, ErrAccessChannelNotConfigured) {
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
		return
	}
	if errors.Is(err, ErrOperatorCredentialRejected) {
		writeProblem(response, http.StatusUnauthorized, codeOperatorCredentialRejected)
		return
	}
	if errors.Is(err, ErrOperatorNotGranted) {
		writeProblem(response, http.StatusForbidden, codeOperatorNotGranted)
		return
	}
	if errors.Is(err, ErrIdentityDependencyUnavailable) {
		writeProblem(response, http.StatusServiceUnavailable, codeIdentityDependencyUnavailable)
		return
	}
	if errors.Is(err, ErrMalformedRequest) {
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		return
	}
	writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
}

type versionListResponse[Body any] struct {
	Outcome  string             `json:"outcome"`
	Versions []Body             `json:"versions"`
	Page     cataloguepage.Page `json:"page"`
}

// 各族行体逐字段透出版本行原文，不经披露删减（运营查阅在租户内，无跨账户存在性可泄）。
// effectiveTo / liftedAt 缺席即未闭区间（当前版）或未解除——缺席是真话不是缺陷，
// 不为区间完整补一个编造的「无限远」时刻。字段词取 CONTEXT 原词的既有英文转写
// （ports 行类型同名字段），内容列（地理覆盖、日历、策略正文）今天不存在（PAR-NET-14），
// 不发明。
//
// 节点行的 displayName 缺席即这一版没登名称（ADR-0353 决定二）：读者照旧以 code 称呼它，不答空串、不拿 code 顶。
type nodeVersionBody struct {
	Code             string `json:"code"`
	Version          int32  `json:"version"`
	DisplayName      string `json:"displayName,omitempty"`
	BusinessTimezone string `json:"businessTimezone"`
	EffectiveFrom    string `json:"effectiveFrom"`
	EffectiveTo      string `json:"effectiveTo,omitempty"`
}

func nodeVersionBodyOf(row ports.NodeDefinitionVersion) nodeVersionBody {
	return nodeVersionBody{
		Code:             row.Code,
		Version:          row.Version,
		DisplayName:      row.DisplayName.String(),
		BusinessTimezone: row.BusinessTimezone,
		EffectiveFrom:    utcText(row.EffectiveFrom),
		EffectiveTo:      optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
	}
}

type connectionVersionBody struct {
	Code             string `json:"code"`
	Version          int32  `json:"version"`
	FromNode         string `json:"fromNode"`
	ToNode           string `json:"toNode"`
	BusinessTimezone string `json:"businessTimezone"`
	EffectiveFrom    string `json:"effectiveFrom"`
	EffectiveTo      string `json:"effectiveTo,omitempty"`
}

func connectionVersionBodyOf(row ports.ConnectionDefinitionVersion) connectionVersionBody {
	return connectionVersionBody{
		Code:             row.Code,
		Version:          row.Version,
		FromNode:         row.FromNode,
		ToNode:           row.ToNode,
		BusinessTimezone: row.BusinessTimezone,
		EffectiveFrom:    utcText(row.EffectiveFrom),
		EffectiveTo:      optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
	}
}

// lineVersionBody 的 costBases 与 legPricingZones 恒在场、没登是空数组：段号是 segments 的下标，同 ADR-0189 的口径。
type lineVersionBody struct {
	Code             string               `json:"code"`
	Version          int32                `json:"version"`
	Segments         []string             `json:"segments"`
	SoleNode         string               `json:"soleNode,omitempty"`
	BusinessTimezone string               `json:"businessTimezone"`
	ApplicableScopes []string             `json:"applicableScopes"`
	EffectiveFrom    string               `json:"effectiveFrom"`
	EffectiveTo      string               `json:"effectiveTo,omitempty"`
	CostBases        []lineCostBasisBody  `json:"costBases"`
	LegPricingZones  []legPricingZoneBody `json:"legPricingZones"`
}

type lineCostBasisBody struct {
	SegmentIndex int    `json:"segmentIndex"`
	Kind         string `json:"kind"`
	Reference    string `json:"reference"`
}

type legPricingZoneBody struct {
	SegmentIndex int    `json:"segmentIndex"`
	Zone         string `json:"zone"`
	Basis        string `json:"basis"`
}

func lineVersionBodyOf(row ports.LineDefinitionVersion, legs ports.LineLegs) lineVersionBody {
	bases := make([]lineCostBasisBody, 0, len(legs.CostBases))
	for _, basis := range legs.CostBases {
		bases = append(bases, lineCostBasisBody{SegmentIndex: basis.SegmentIndex, Kind: basis.Kind.String(), Reference: basis.Reference})
	}
	zones := make([]legPricingZoneBody, 0, len(legs.Zones))
	for _, zone := range legs.Zones {
		zones = append(zones, legPricingZoneBody{SegmentIndex: zone.SegmentIndex, Zone: zone.Zone, Basis: zone.Basis})
	}
	return lineVersionBody{
		Code:             row.Code,
		Version:          row.Version,
		Segments:         row.Segments,
		SoleNode:         row.SoleNode,
		BusinessTimezone: row.BusinessTimezone,
		ApplicableScopes: row.ApplicableScopes,
		EffectiveFrom:    utcText(row.EffectiveFrom),
		EffectiveTo:      optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
		CostBases:        bases,
		LegPricingZones:  zones,
	}
}

// serviceAreaVersionBody 的 Coverage 在这版没登覆盖时整格缺席：「覆盖整个国家」（只有 country）与
// 「还没登覆盖」各是一种答案，给一份空覆盖会让后者看起来像前者。
type serviceAreaVersionBody struct {
	Code          string                   `json:"code"`
	Version       int32                    `json:"version"`
	EffectiveFrom string                   `json:"effectiveFrom"`
	EffectiveTo   string                   `json:"effectiveTo,omitempty"`
	Coverage      *serviceAreaCoverageBody `json:"coverage,omitempty"`
}

type serviceAreaCoverageBody struct {
	Country          string   `json:"country"`
	PostalPrefixes   []string `json:"postalPrefixes,omitempty"`
	OriginNodes      []string `json:"originNodes,omitempty"`
	DestinationNodes []string `json:"destinationNodes,omitempty"`
}

func serviceAreaVersionBodyOf(row ports.ServiceAreaDefinitionVersion) serviceAreaVersionBody {
	body := serviceAreaVersionBody{
		Code:          row.Code,
		Version:       row.Version,
		EffectiveFrom: utcText(row.EffectiveFrom),
		EffectiveTo:   optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
	}
	if row.HasCoverage {
		body.Coverage = &serviceAreaCoverageBody{
			Country:          row.CoverageCountry,
			PostalPrefixes:   row.PostalPrefixes,
			OriginNodes:      row.OriginNodes,
			DestinationNodes: row.DestinationNodes,
		}
	}
	return body
}

// serviceCalendarVersionBody 带这一版日历的内容格：没登的格缺席，登了 0 照出 0。
type serviceCalendarVersionBody struct {
	TargetKind                   string `json:"targetKind"`
	TargetCode                   string `json:"targetCode"`
	Version                      int32  `json:"version"`
	EffectiveFrom                string `json:"effectiveFrom"`
	EffectiveTo                  string `json:"effectiveTo,omitempty"`
	CutoffLocalMinute            *int   `json:"cutoffLocalMinute,omitempty"`
	ProcessingMinutes            *int   `json:"processingMinutes,omitempty"`
	BufferMinutes                *int   `json:"bufferMinutes,omitempty"`
	DeliveryMinutes              *int   `json:"deliveryMinutes,omitempty"`
	DeliveryDepartureLocalMinute *int   `json:"deliveryDepartureLocalMinute,omitempty"`
}

func serviceCalendarVersionBodyOf(row ports.ServiceCalendarDefinitionVersion) serviceCalendarVersionBody {
	return serviceCalendarVersionBody{
		TargetKind:                   row.TargetKind.String(),
		TargetCode:                   row.TargetCode,
		Version:                      row.Version,
		EffectiveFrom:                utcText(row.EffectiveFrom),
		EffectiveTo:                  optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
		CutoffLocalMinute:            row.CutoffLocalMinute,
		ProcessingMinutes:            row.ProcessingMinutes,
		BufferMinutes:                row.BufferMinutes,
		DeliveryMinutes:              row.DeliveryMinutes,
		DeliveryDepartureLocalMinute: row.DeliveryDepartureLocalMinute,
	}
}

type adjustmentBody struct {
	Code        string `json:"code"`
	Version     int32  `json:"version"`
	TargetKind  string `json:"targetKind"`
	TargetCode  string `json:"targetCode"`
	Kind        string `json:"kind"`
	Source      string `json:"source"`
	EffectiveAt string `json:"effectiveAt"`
	LiftedAt    string `json:"liftedAt,omitempty"`
}

func adjustmentBodyOf(row ports.AvailabilityAdjustmentStatement) adjustmentBody {
	return adjustmentBody{
		Code:        row.Code,
		Version:     row.Version,
		TargetKind:  row.TargetKind.String(),
		TargetCode:  row.TargetCode,
		Kind:        row.Kind.String(),
		Source:      row.Source,
		EffectiveAt: utcText(row.EffectiveAt),
		LiftedAt:    optionalUTCText(row.LiftedAt, row.HasLiftedAt),
	}
}

// routeStrategyVersionBody 的 RankingForm 未声明时整格缺席：「还没选」与「选了哪一种」各是一种
// 答案，给个空串会让前者看起来像选了一种叫空的形态。比较币种没登同样整格缺席。
type routeStrategyVersionBody struct {
	Code             string   `json:"code"`
	Version          int32    `json:"version"`
	ApplicableScopes []string `json:"applicableScopes"`
	RankingForm      string   `json:"rankingForm,omitempty"`
	// 冻结方式与剩余段数同在同缺；缺席即没登，这份策略适用的包裹复核时都停在未判。
	FreezeForm              string `json:"freezeForm,omitempty"`
	FreezeRemainingSegments *int   `json:"freezeRemainingSegments,omitempty"`
	// 自动改路的方式与门槛（比较币种的最小单位）同在同缺；缺席即没声明。照这一版改出新版的人要看得到它，否则新版会把它丢掉。
	AutoRerouteForm                      string `json:"autoRerouteForm,omitempty"`
	AutoRerouteImprovementThresholdMinor *int   `json:"autoRerouteImprovementThresholdMinor,omitempty"`
	// ComparisonCurrency 是各段币种不齐时换算到哪一种再比；缺席时取数侧停下不比。
	ComparisonCurrency string `json:"comparisonCurrency,omitempty"`
	EffectiveFrom      string `json:"effectiveFrom"`
	EffectiveTo        string `json:"effectiveTo,omitempty"`
}

func routeStrategyVersionBodyOf(row ports.RouteStrategyDefinitionVersion) routeStrategyVersionBody {
	return routeStrategyVersionBody{
		Code:                    row.Code,
		Version:                 row.Version,
		ApplicableScopes:        row.ApplicableScopes,
		RankingForm:             row.RankingForm.String(),
		FreezeForm:              row.FreezeForm.String(),
		FreezeRemainingSegments: row.FreezeRemainingSegmentLimit,

		AutoRerouteForm:                      row.AutoRerouteForm.String(),
		AutoRerouteImprovementThresholdMinor: row.AutoRerouteImprovementThresholdMinor,

		ComparisonCurrency: func() string {
			if !row.HasComparisonCurrency {
				return ""
			}
			return row.ComparisonCurrency
		}(),
		EffectiveFrom: utcText(row.EffectiveFrom),
		EffectiveTo:   optionalUTCText(row.EffectiveTo, row.HasEffectiveTo),
	}
}

func utcText(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func optionalUTCText(value time.Time, present bool) string {
	if !present {
		return ""
	}
	return utcText(value)
}

type problemResponse struct {
	Error problemDetail `json:"error"`
}

type problemDetail struct {
	Code string `json:"code"`
	// Detail 是给操作者看的散文，只随「改请求才会好」的 4xx 在场，前端原样示出、不据此分支
	// （同 party-commercial 的同名一格）。
	Detail string `json:"detail,omitempty"`
}

func writeProblem(response http.ResponseWriter, status int, code string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code}})
}

func writeProblemWithDetail(response http.ResponseWriter, status int, code string, detail string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code, Detail: detail}})
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}
