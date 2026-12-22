package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// 版本化网络目录（ADR-0068）的登记用例。它站在写入口之前，只作一件事：**把不完整的
// 登记挡在库外，并把缺处指名**。目录内容属实例半边（PAR-NET-01..15 待提供），所以
// 本用例一个默认值都不补——缺身份就拒，缺版本号就拒，缺业务时区就拒；补一个占位值
// 会把「还没人登记」变成一份能进判断的网络定义。
//
// 受理门与迁移 0008 的 CHECK 逐条同格：库上约束是第二道网不是唯一一道，且撞 CHECK
// 的 INSERT 会把整个环境事务打进中止态（与 VE 登记用例拒撞键同一条理由），登记方
// 得到的只是一段约束名，不是一个说得清补什么的答案。
//
// 各族各一个方法、独立成败：一次登记只登一行，一族被拒不牵连别族——目录修订按笔
// 推进（ADR-0068 Decision 五），批量原子性由进程级入口决定把几笔包进同一个事务。
//
// 事务不由本层开：与本上下文其余用例一致，环境事务由进程级入口给出（先例：
// register_case_configuration.go 与 RegisterPriceCardHandler / RegisterReferenceSeriesHandler），
// 版本行与目录修订因此必然同一笔落地或同一笔回滚。
//
// 写入口的错误原样上抛不折格，例外两样都是写入口在写之前就核出来、一行没写的：这一版已在册（同身份同版本号），答
// `已在册`——同一份再交是重放，在线口与登记 CLI 同一个答案；段计价区域落在没挂成本依据的段上，折成拒因，补什么是确定的
// （ADR-0189 决定二）。其余错误只表示依赖故障或撞上了未闭区间并存那道库上防线，登记与否未知，不是本用例能替登记方决定的事。

// RegisterCatalogOutcome 是一次目录登记的应用处理结果。
//
// 没有`未决`：登记是租户的管理动作，依赖调不通时没有一个如实的中间答案可记——重试即可，所以那一路交回错误（与 VE 目录
// 登记用例同形）。`已在册`是这一版早已登上、这一笔什么都没动：同一份再交是重放，内容要变得另起版本号。
type RegisterCatalogOutcome uint8

const (
	RegisterCatalogOutcomeInvalid RegisterCatalogOutcome = iota
	CatalogRegistered
	CatalogRegistrationRefused
	CatalogAlreadyRegistered
)

func (outcome RegisterCatalogOutcome) String() string {
	switch outcome {
	case CatalogRegistered:
		return "REGISTERED"
	case CatalogRegistrationRefused:
		return "REFUSED"
	case CatalogAlreadyRegistered:
		return "ALREADY_REGISTERED"
	default:
		return ""
	}
}

// CatalogRefusalReason 指名这一笔登记差在哪一格。逐格分开是因为恢复动作各不相同：
// 缺租户要补管辖，缺身份码要指出登的是哪个对象，缺版本号要登记方给一个，缺业务时区
// 违背「每个节点、网络连接和适用线路必须明确业务时区」要补时区，两端相同违背「相邻
// 节点之间的明确方向」要改端点，零段违背「线路由一个或多个网络连接按明确顺序组成」
// 要给段链，区间倒序要改时间，类别或种类不在封闭集要改词，缺来源违背「调整必须记录
// 来源」要补出处。折成一格会让人去补错东西。
type CatalogRefusalReason uint8

const (
	CatalogRefusalReasonNone CatalogRefusalReason = iota
	CatalogTenantMissing
	CatalogIdentityMissing
	CatalogVersionMissing
	CatalogTimezoneMissing
	CatalogEndpointMissing
	CatalogEndpointsNotDistinct
	CatalogSegmentsMissing
	CatalogSegmentBlank
	CatalogApplicableScopeMissing
	CatalogEffectiveTimeMissing
	CatalogEffectiveRangeReversed
	CatalogTargetKindUnknown
	CatalogAdjustmentKindUnknown
	CatalogSourceMissing
	// CatalogRankingFormUnknown 是路由策略版本声明了族外的排序形态。没声明不在此列——那是
	// 租户还没选，照旧登得进（ADR-0146）。
	CatalogRankingFormUnknown
	// 覆盖与节点角色四格：覆盖不成形（国家码、前缀，或没登覆盖国家却带前缀）要改覆盖；节点身份空白要补节点；
	// 同一角色里一个节点登两次要删重；没登覆盖却登了节点角色，这版区域解析不了任何地址，节点角色无从生效——先登覆盖。
	CatalogCoverageMalformed
	CatalogNodeRoleBlank
	CatalogNodeRoleDuplicated
	CatalogNodeRolesWithoutCoverage
	// CatalogCalendarContentOutOfRange 是日历三格越出迁移 0015 的 CHECK：截单不在本地当日分钟内，或处理时长、
	// 衔接缓冲为负。要改的是那个数。
	CatalogCalendarContentOutOfRange
	// CatalogCostBasisMalformed 是线路的逐段成本依据不成形：段号不在段链内、同一段登两条、种类不在封闭两类，
	// 或引用空白。要改的是依据那一行，版本行本身没毛病。
	CatalogCostBasisMalformed
	// CatalogLegZoneMalformed 是段计价区域不成形：没给一段、段号为负、同一段登两次、区域或依据空白。要改的是那一行。
	CatalogLegZoneMalformed
	// CatalogLegZoneWithoutCostBasis 是要登区域的段没挂成本依据（或这条线路版本根本不在册）：先给那一段挂依据，区域
	// 才有卡可依（ADR-0189 决定二）。
	CatalogLegZoneWithoutCostBasis
	// CatalogConnectionCodeCarriesBasisSeparator 是连接代码里带了窗口依据的分隔符 `+`：计划段窗口依据写作
	// `CONNECTION/<代码>@<版本>`，TF 按 `+` 切格认连接（ADR-0201 决定二）。带 `+` 的代码读不回，准备那一路每封初始
	// 路由信封都失败；或者读成另一条连接——`X@1+Y` 被读成 `X`，准备照 `X` 作答，静默答错。要换的是代码；身份不缺，
	// 所以不并进缺身份码那一格。
	CatalogConnectionCodeCarriesBasisSeparator
	// CatalogCoverageCountryNotInCatalogue 是覆盖国家形状对、却不在产品内置的国家 / 地区目录里（ADR-0345 决定五）：
	// 要改的是那个国家码。与覆盖不成形分开，因为恢复动作不同——前者是码写错了形状，后者是码合法而目录不认。
	CatalogCoverageCountryNotInCatalogue
	// CatalogSoleNodeWithSegments 是线路既给了段链又指名了唯一节点：两种形态互斥——带连接的线路两端由连接定，
	// 再指一个节点就有两处说起讫。要删的是其中一格，与零段（两格都没给）分开。
	CatalogSoleNodeWithSegments
	// CatalogCoverageCountryNotEnabled 是覆盖国家在目录里、租户此刻却没有启用它（没登记过或已停用，见 ports.EnabledCountries）。
	// 与目录不认分开：码没错，要做的是先去启用这个国家 / 地区，再登这一版区域。
	CatalogCoverageCountryNotEnabled
	// CatalogLegZoneAlreadyRegistered 是要登区域的段已经登过区：册只增不改，要换区得另起线路版本、在新版上登。与不成形
	// 分开，因为那一行本身没毛病。
	CatalogLegZoneAlreadyRegistered
	// CatalogApplicableScopeDuplicated 是适用范围里同一项登了两次：要删重。与缺范围分开——范围在，只是多写了一遍。
	CatalogApplicableScopeDuplicated
	// 服务日历三格按适用对象分（排路线只读这几格，见 calendar_projection）：网点登截单、处理时长、派送时长与派送出车时刻，
	// 连接只登运输时长（衔接缓冲一格），线路没有自己的时刻。三格分开，因为恢复动作不同——删掉放错的格、补上缺的那一格、
	// 改登到网点或连接上。照收放错的格，排路线时那一格不起作用、该有的那一格又是空的，那一段就悄悄按缺席排。
	CatalogCalendarFieldNotForTarget
	CatalogCalendarRequiredFieldMissing
	CatalogCalendarTargetNotTimed
)

func (reason CatalogRefusalReason) String() string {
	switch reason {
	case CatalogTenantMissing:
		return "TENANT_MISSING"
	case CatalogIdentityMissing:
		return "IDENTITY_MISSING"
	case CatalogVersionMissing:
		return "VERSION_MISSING"
	case CatalogTimezoneMissing:
		return "TIMEZONE_MISSING"
	case CatalogEndpointMissing:
		return "ENDPOINT_MISSING"
	case CatalogEndpointsNotDistinct:
		return "ENDPOINTS_NOT_DISTINCT"
	case CatalogSegmentsMissing:
		return "SEGMENTS_MISSING"
	case CatalogSegmentBlank:
		return "SEGMENT_BLANK"
	case CatalogApplicableScopeMissing:
		return "APPLICABLE_SCOPE_MISSING"
	case CatalogEffectiveTimeMissing:
		return "EFFECTIVE_TIME_MISSING"
	case CatalogEffectiveRangeReversed:
		return "EFFECTIVE_RANGE_REVERSED"
	case CatalogTargetKindUnknown:
		return "TARGET_KIND_UNKNOWN"
	case CatalogAdjustmentKindUnknown:
		return "ADJUSTMENT_KIND_UNKNOWN"
	case CatalogSourceMissing:
		return "SOURCE_MISSING"
	case CatalogRankingFormUnknown:
		return "RANKING_FORM_UNKNOWN"
	case CatalogCoverageMalformed:
		return "COVERAGE_MALFORMED"
	case CatalogCoverageCountryNotInCatalogue:
		return "COVERAGE_COUNTRY_NOT_IN_CATALOGUE"
	case CatalogNodeRoleBlank:
		return "NODE_ROLE_BLANK"
	case CatalogNodeRoleDuplicated:
		return "NODE_ROLE_DUPLICATED"
	case CatalogNodeRolesWithoutCoverage:
		return "NODE_ROLES_WITHOUT_COVERAGE"
	case CatalogCalendarContentOutOfRange:
		return "CALENDAR_CONTENT_OUT_OF_RANGE"
	case CatalogCostBasisMalformed:
		return "COST_BASIS_MALFORMED"
	case CatalogLegZoneMalformed:
		return "LEG_ZONE_MALFORMED"
	case CatalogLegZoneWithoutCostBasis:
		return "LEG_ZONE_WITHOUT_COST_BASIS"
	case CatalogConnectionCodeCarriesBasisSeparator:
		return "CONNECTION_CODE_CARRIES_BASIS_SEPARATOR"
	case CatalogSoleNodeWithSegments:
		return "SOLE_NODE_WITH_SEGMENTS"
	case CatalogCoverageCountryNotEnabled:
		return "COVERAGE_COUNTRY_NOT_ENABLED"
	case CatalogLegZoneAlreadyRegistered:
		return "LEG_ZONE_ALREADY_REGISTERED"
	case CatalogApplicableScopeDuplicated:
		return "APPLICABLE_SCOPE_DUPLICATED"
	case CatalogCalendarFieldNotForTarget:
		return "CALENDAR_FIELD_NOT_FOR_TARGET"
	case CatalogCalendarRequiredFieldMissing:
		return "CALENDAR_REQUIRED_FIELD_MISSING"
	case CatalogCalendarTargetNotTimed:
		return "CALENDAR_TARGET_NOT_TIMED"
	default:
		return ""
	}
}

type RegisterCatalogResult struct {
	outcome RegisterCatalogOutcome
	refusal CatalogRefusalReason
}

func (result RegisterCatalogResult) Outcome() RegisterCatalogOutcome {
	return result.outcome
}

// RefusalReason 只在被拒时有值。
func (result RegisterCatalogResult) RefusalReason() CatalogRefusalReason {
	return result.refusal
}

func catalogRegistered() RegisterCatalogResult {
	return RegisterCatalogResult{outcome: CatalogRegistered}
}

func catalogRefused(reason CatalogRefusalReason) RegisterCatalogResult {
	return RegisterCatalogResult{outcome: CatalogRegistrationRefused, refusal: reason}
}

// alreadyRegisteredOr 把写入口核出的「这一版已在册」折成`已在册`，其余错误原样上抛。
func alreadyRegisteredOr(err error, operation string) (RegisterCatalogResult, error) {
	if errors.Is(err, ports.ErrCatalogVersionAlreadyRegistered) {
		return RegisterCatalogResult{outcome: CatalogAlreadyRegistered}, nil
	}
	return RegisterCatalogResult{}, fmt.Errorf("%s: %w", operation, err)
}

// 各族命令各携带一行登记。租户显式随命令到达（ADR-0003）：目录行只在租户内唯一，
// 跨越租户边界必须在签名上看得见。

type RegisterNodeVersionCommand struct {
	TenantID domain.TenantID
	Node     ports.NodeDefinitionVersion
}

type RegisterConnectionVersionCommand struct {
	TenantID   domain.TenantID
	Connection ports.ConnectionDefinitionVersion
}

// RegisterLineVersionCommand 带一行线路版本与它的逐段成本依据。依据可缺、可只挂部分段：没挂依据的段在取数时
// 如实答待判断（ADR-0148 决定四），登记口不补。
type RegisterLineVersionCommand struct {
	TenantID  domain.TenantID
	Line      ports.LineDefinitionVersion
	CostBases []ports.LineSegmentCostBasis
}

// RegisterLegPricingZonesCommand 给一条已在册的线路版本若干段登段计价区域（ADR-0189 决定二）。它不随线路版本行走：
// 已采用而未闭区间的版本改不了内容，区域另行登记才登得上。
type RegisterLegPricingZonesCommand struct {
	TenantID    domain.TenantID
	LineCode    string
	LineVersion int32
	Zones       []ports.LegPricingZone
}

type RegisterServiceAreaVersionCommand struct {
	TenantID domain.TenantID
	Area     ports.ServiceAreaDefinitionVersion
}

type RegisterServiceCalendarVersionCommand struct {
	TenantID domain.TenantID
	Calendar ports.ServiceCalendarDefinitionVersion
}

type RegisterRouteStrategyVersionCommand struct {
	TenantID domain.TenantID
	Strategy ports.RouteStrategyDefinitionVersion
}

type RegisterAvailabilityAdjustmentCommand struct {
	TenantID   domain.TenantID
	Adjustment ports.AvailabilityAdjustmentStatement
}

// NetworkCatalogRegistration 是版本化网络目录各类定义原语的登记用例。
type NetworkCatalogRegistration struct {
	registry ports.NetworkCatalogRegistry
	// enabledCountries 接上之后，新登记的服务区域覆盖才过启用范围这道门。生产装配与受控登记口都接；没接就不判。
	enabledCountries ports.EnabledCountries
	// registered 接上之后，稳定六族每登成一版就在同一事务里交一封「网络定义已登记」。生产装配与受控登记口都接；没接就
	// 不交——只给只验受理门与写行的用例用，那些用例没有 Outbox。
	registered ports.NetworkDefinitionRegisteredHandoff
}

func NewNetworkCatalogRegistration(
	registry ports.NetworkCatalogRegistry,
) (*NetworkCatalogRegistration, error) {
	if registry == nil {
		return nil, fmt.Errorf("network routing application: catalog registry is required")
	}
	return &NetworkCatalogRegistration{registry: registry}, nil
}

// WithEnabledCountries 给登记用例接上启用范围的门（见 ports.EnabledCountries）。
func (service *NetworkCatalogRegistration) WithEnabledCountries(enabled ports.EnabledCountries) *NetworkCatalogRegistration {
	service.enabledCountries = enabled
	return service
}

// WithRegisteredHandoff 给登记用例接上「网络定义已登记」交接口（见 ports.NetworkDefinitionRegisteredHandoff）。
func (service *NetworkCatalogRegistration) WithRegisteredHandoff(
	handoff ports.NetworkDefinitionRegisteredHandoff,
) *NetworkCatalogRegistration {
	service.registered = handoff
	return service
}

// announce 在版本行落库之后、同一事务里交「网络定义已登记」。排在写行之后：行没写成就没有可报的登记；交接失败整笔
// 上抛，版本行随之回滚——行登了信没发，等着这封信的委托就没人去推（ADR-0094 决定四）。
func (service *NetworkCatalogRegistration) announce(
	ctx context.Context,
	tenant domain.TenantID,
	family ports.NetworkDefinitionFamily,
	identity string,
	version int32,
) (RegisterCatalogResult, error) {
	if service.registered != nil {
		if err := service.registered.HandOffNetworkDefinitionRegistered(ctx, ports.NetworkDefinitionRegisteredIntent{
			Tenant:   tenant,
			Family:   family,
			Identity: identity,
			Version:  version,
		}); err != nil {
			return RegisterCatalogResult{}, fmt.Errorf("hand off %s registered: %w", family, err)
		}
	}
	return catalogRegistered(), nil
}

func (service *NetworkCatalogRegistration) RegisterNodeVersion(
	ctx context.Context,
	command RegisterNodeVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Node
	if reason := checkVersionRow(command.TenantID, row.Code, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	if !catalogPresent(row.BusinessTimezone) {
		return catalogRefused(CatalogTimezoneMissing), nil
	}

	if err := service.registry.RegisterNodeVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register node version")
	}
	return service.announce(ctx, command.TenantID, ports.NodeDefinitionFamily, row.Code, row.Version)
}

func (service *NetworkCatalogRegistration) RegisterConnectionVersion(
	ctx context.Context,
	command RegisterConnectionVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Connection
	if reason := checkVersionRow(command.TenantID, row.Code, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	switch {
	// 连接代码原样拼进计划段窗口依据那一格，TF 按 `+` 切格：带它的代码被切开，读不回，或读成另一条连接。`@` 与 `/`
	// 不在此列——TF 在最后一个 `@` 处切版本（版本号只由数字组成）、按前缀认格，带它们的代码照样读回原样。
	// 与迁移 0028 的 CHECK 同格。
	case strings.Contains(row.Code, windowBasisSeparator):
		return catalogRefused(CatalogConnectionCodeCarriesBasisSeparator), nil
	case !catalogPresent(row.FromNode), !catalogPresent(row.ToNode):
		return catalogRefused(CatalogEndpointMissing), nil
	// 「网络连接必须表达相邻节点之间的明确方向」——两端相同没有方向可言，
	// 与迁移 0008 的 directed_between_two_nodes 同格。
	case strings.TrimSpace(row.FromNode) == strings.TrimSpace(row.ToNode):
		return catalogRefused(CatalogEndpointsNotDistinct), nil
	case !catalogPresent(row.BusinessTimezone):
		return catalogRefused(CatalogTimezoneMissing), nil
	}

	if err := service.registry.RegisterConnectionVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register connection version")
	}
	return service.announce(ctx, command.TenantID, ports.ConnectionDefinitionFamily, row.Code, row.Version)
}

func (service *NetworkCatalogRegistration) RegisterLineVersion(
	ctx context.Context,
	command RegisterLineVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Line
	if reason := checkVersionRow(command.TenantID, row.Code, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	// 线路两种形态：带连接的段链，或不带连接只指名唯一节点（只做尾程的租户用一个派送站开网）。
	// 两格都空是零段；两格都给是两处说起讫。
	// 唯一节点按去掉首尾空白的身份落库：候选生成拿它对节点与区域的节点角色逐字比，带空白的会对不上任何节点。
	row.SoleNode = strings.TrimSpace(row.SoleNode)
	soleNode := row.SoleNode != ""
	switch {
	case len(row.Segments) == 0 && !soleNode:
		return catalogRefused(CatalogSegmentsMissing), nil
	case len(row.Segments) > 0 && soleNode:
		return catalogRefused(CatalogSoleNodeWithSegments), nil
	}
	// 段链里的空身份是登记方漏填，不是一段「无名连接」——序即语义，缺一环链就断。
	for _, segment := range row.Segments {
		if !catalogPresent(segment) {
			return catalogRefused(CatalogSegmentBlank), nil
		}
	}
	if !catalogPresent(row.BusinessTimezone) {
		return catalogRefused(CatalogTimezoneMissing), nil
	}
	if reason := checkApplicableScopes(row.ApplicableScopes); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	// 段号对段链数组下标；段链之后再多一格给交付段——它在计划里排在全部节点间段之后，序位正是段链长度。
	if !costBasesWellFormed(command.CostBases, len(row.Segments)+1) {
		return catalogRefused(CatalogCostBasisMalformed), nil
	}

	if err := service.registry.RegisterLineVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register line version")
	}
	// 依据行外键指向版本行，所以排在它后面；两者同在进程级入口给出的那个事务里。
	if len(command.CostBases) > 0 {
		if err := service.registry.RegisterLineCostBases(ctx, command.TenantID, row.Code, row.Version, command.CostBases); err != nil {
			return RegisterCatalogResult{}, fmt.Errorf("register line cost bases: %w", err)
		}
	}
	return service.announce(ctx, command.TenantID, ports.LineDefinitionFamily, row.Code, row.Version)
}

// costBasesWellFormed 与迁移 0016 的 CHECK 与主键同格：段号落在可挂依据的序位内（段链各段加末尾的交付段）、
// 一段至多一条依据、种类在封闭两类里、引用非空白。撞库上约束会把整个环境事务打进中止态，登记方只拿到一段约束名。
func costBasesWellFormed(bases []ports.LineSegmentCostBasis, positions int) bool {
	seen := make(map[int]struct{}, len(bases))
	for _, basis := range bases {
		if basis.SegmentIndex < 0 || basis.SegmentIndex >= positions {
			return false
		}
		if _, duplicated := seen[basis.SegmentIndex]; duplicated {
			return false
		}
		seen[basis.SegmentIndex] = struct{}{}
		if basis.Kind.String() == "" || !catalogPresent(basis.Reference) {
			return false
		}
	}
	return true
}

// RegisterLegPricingZones 登段计价区域。区域词归 parcel-pricing，这里不核它在不在卡上——区不在卡上由计价答待判断；
// 本用例只守形状，并把「段没挂依据」与「段已登过」从写入口的错误各译成一格拒因。
func (service *NetworkCatalogRegistration) RegisterLegPricingZones(
	ctx context.Context,
	command RegisterLegPricingZonesCommand,
) (RegisterCatalogResult, error) {
	switch {
	case !catalogPresent(command.TenantID.String()):
		return catalogRefused(CatalogTenantMissing), nil
	case !catalogPresent(command.LineCode):
		return catalogRefused(CatalogIdentityMissing), nil
	case command.LineVersion < 1:
		return catalogRefused(CatalogVersionMissing), nil
	}
	if !legZonesWellFormed(command.Zones) {
		return catalogRefused(CatalogLegZoneMalformed), nil
	}
	err := service.registry.RegisterLegPricingZones(ctx, command.TenantID, command.LineCode, command.LineVersion, command.Zones)
	if errors.Is(err, ports.ErrLegPricingZoneWithoutCostBasis) {
		return catalogRefused(CatalogLegZoneWithoutCostBasis), nil
	}
	if errors.Is(err, ports.ErrLegPricingZoneAlreadyRegistered) {
		return catalogRefused(CatalogLegZoneAlreadyRegistered), nil
	}
	if err != nil {
		return RegisterCatalogResult{}, fmt.Errorf("register leg pricing zones: %w", err)
	}
	return catalogRegistered(), nil
}

// legZonesWellFormed 不比迁移 0019 的 CHECK 与主键宽（区域词还多挡制表、换行一类首尾空白）：撞库上约束会把整个环境事务
// 打进中止态。
func legZonesWellFormed(zones []ports.LegPricingZone) bool {
	if len(zones) == 0 {
		return false
	}
	seen := make(map[int]struct{}, len(zones))
	for _, zone := range zones {
		if zone.SegmentIndex < 0 || !legZoneWord(zone.Zone) || !catalogPresent(zone.Basis) {
			return false
		}
		if _, duplicated := seen[zone.SegmentIndex]; duplicated {
			return false
		}
		seen[zone.SegmentIndex] = struct{}{}
	}
	return true
}

// legZoneWord 比其余各格多要求首尾无空白：区域原样交给 parcel-pricing，PP 的计价输入把带首尾空白的区当输入不成形，
// 整次候选成本取数报错（不是这一段待判断），连同一次判断里已出价的候选一起停下。册只增不改，登进去就只能另起线路版本。
func legZoneWord(zone string) bool {
	return catalogPresent(zone) && strings.TrimSpace(zone) == zone
}

func (service *NetworkCatalogRegistration) RegisterServiceAreaVersion(
	ctx context.Context,
	command RegisterServiceAreaVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Area
	if reason := checkVersionRow(command.TenantID, row.Code, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	row, reason := normalizeServiceAreaCoverage(row)
	if reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	// 目录里有还不够，租户此刻得启用着它。排在形状与目录两道门之后：写错的码先答各自的格。没登覆盖的版本不带国家，不问。
	if row.HasCoverage && service.enabledCountries != nil {
		refusal, err := service.enabledCountries.CountryRefusal(ctx, command.TenantID, row.CoverageCountry)
		if err != nil {
			return RegisterCatalogResult{}, fmt.Errorf("register service area version: %w", err)
		}
		if refusal != "" {
			return catalogRefused(CatalogCoverageCountryNotEnabled), nil
		}
	}

	if err := service.registry.RegisterServiceAreaVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register service area version")
	}
	return service.announce(ctx, command.TenantID, ports.ServiceAreaDefinitionFamily, row.Code, row.Version)
}

func (service *NetworkCatalogRegistration) RegisterServiceCalendarVersion(
	ctx context.Context,
	command RegisterServiceCalendarVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Calendar
	if row.TargetKind.String() == "" {
		return catalogRefused(CatalogTargetKindUnknown), nil
	}
	if reason := checkVersionRow(command.TenantID, row.TargetCode, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	// 与迁移 0015、0020、0039 的 CHECK 同格。没登的格是 nil，不在这里补 0（ADR-0175 决定一、ADR-0217）。
	switch {
	case row.CutoffLocalMinute != nil && (*row.CutoffLocalMinute < 0 || *row.CutoffLocalMinute > 1439),
		row.ProcessingMinutes != nil && *row.ProcessingMinutes < 0,
		row.BufferMinutes != nil && *row.BufferMinutes < 0,
		row.DeliveryMinutes != nil && *row.DeliveryMinutes < 0,
		row.DeliveryDepartureLocalMinute != nil && (*row.DeliveryDepartureLocalMinute < 0 || *row.DeliveryDepartureLocalMinute > 1439):
		return catalogRefused(CatalogCalendarContentOutOfRange), nil
	}
	if reason := calendarFitsTarget(row); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}

	if err := service.registry.RegisterServiceCalendarVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register service calendar version")
	}
	return service.announce(ctx, command.TenantID, ports.ServiceCalendarDefinitionFamily,
		row.TargetKind.String()+"/"+row.TargetCode, row.Version)
}

// calendarFitsTarget 判一版日历的格放没放对对象：网点不登运输时长、必登处理时长（没有它节点排不出离开时刻）；连接只登、
// 也必登运输时长；线路的时刻由它经过的网点与连接决定，自己不登日历。
func calendarFitsTarget(row ports.ServiceCalendarDefinitionVersion) CatalogRefusalReason {
	switch row.TargetKind {
	case ports.TargetNode:
		if row.BufferMinutes != nil {
			return CatalogCalendarFieldNotForTarget
		}
		if row.ProcessingMinutes == nil {
			return CatalogCalendarRequiredFieldMissing
		}
	case ports.TargetConnection:
		if row.CutoffLocalMinute != nil || row.ProcessingMinutes != nil || row.DeliveryMinutes != nil || row.DeliveryDepartureLocalMinute != nil {
			return CatalogCalendarFieldNotForTarget
		}
		if row.BufferMinutes == nil {
			return CatalogCalendarRequiredFieldMissing
		}
	case ports.TargetLine:
		return CatalogCalendarTargetNotTimed
	}
	return CatalogRefusalReasonNone
}

func (service *NetworkCatalogRegistration) RegisterRouteStrategyVersion(
	ctx context.Context,
	command RegisterRouteStrategyVersionCommand,
) (RegisterCatalogResult, error) {
	row := command.Strategy
	if reason := checkVersionRow(command.TenantID, row.Code, row.Version,
		row.EffectiveFrom, row.EffectiveTo, row.HasEffectiveTo); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	if reason := checkApplicableScopes(row.ApplicableScopes); reason != CatalogRefusalReasonNone {
		return catalogRefused(reason), nil
	}
	if row.RankingForm != domain.RankingFormUndeclared && row.RankingForm.String() == "" {
		return catalogRefused(CatalogRankingFormUnknown), nil
	}

	if err := service.registry.RegisterRouteStrategyVersion(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register route strategy version")
	}
	return service.announce(ctx, command.TenantID, ports.RouteStrategyDefinitionFamily, row.Code, row.Version)
}

// RegisterAvailabilityAdjustment 登记一条临时可用性调整陈述。调整族的门与稳定六族
// 分开写：它没有生效区间只有生效窗口（EffectiveAt/LiftedAt），选版走历史链不走区间
// ——「稳定网络定义和临时网络可用性调整必须分离」在受理门上的那一半。
func (service *NetworkCatalogRegistration) RegisterAvailabilityAdjustment(
	ctx context.Context,
	command RegisterAvailabilityAdjustmentCommand,
) (RegisterCatalogResult, error) {
	row := command.Adjustment
	switch {
	case !catalogPresent(command.TenantID.String()):
		return catalogRefused(CatalogTenantMissing), nil
	case !catalogPresent(row.Code):
		return catalogRefused(CatalogIdentityMissing), nil
	case row.Version < 1:
		return catalogRefused(CatalogVersionMissing), nil
	case row.TargetKind.String() == "":
		return catalogRefused(CatalogTargetKindUnknown), nil
	case !catalogPresent(row.TargetCode):
		return catalogRefused(CatalogIdentityMissing), nil
	case row.Kind.String() == "":
		return catalogRefused(CatalogAdjustmentKindUnknown), nil
	// 「调整必须记录来源、范围、生效时间和解除时间」——来源缺了，这条陈述就
	// 说不出自己凭什么。
	case !catalogPresent(row.Source):
		return catalogRefused(CatalogSourceMissing), nil
	case row.EffectiveAt.IsZero():
		return catalogRefused(CatalogEffectiveTimeMissing), nil
	case row.HasLiftedAt && !row.LiftedAt.After(row.EffectiveAt):
		return catalogRefused(CatalogEffectiveRangeReversed), nil
	}

	if err := service.registry.RegisterAvailabilityAdjustment(ctx, command.TenantID, row); err != nil {
		return alreadyRegisteredOr(err, "register availability adjustment")
	}
	return catalogRegistered(), nil
}

// checkVersionRow 核稳定六族共用的抬头五件：租户、身份码、版本号、生效时间与区间
// 顺序。生效时间零值即登记方没给——绝对时刻的零值不是一个能用的生效边界，拿它登记
// 等于让这一版从公元元年起就适用（与 VE 目录抬头门同一条理由）。
func checkVersionRow(
	tenant domain.TenantID,
	code string,
	version int32,
	effectiveFrom time.Time,
	effectiveTo time.Time,
	hasEffectiveTo bool,
) CatalogRefusalReason {
	switch {
	case !catalogPresent(tenant.String()):
		return CatalogTenantMissing
	case !catalogPresent(code):
		return CatalogIdentityMissing
	case version < 1:
		return CatalogVersionMissing
	case effectiveFrom.IsZero():
		return CatalogEffectiveTimeMissing
	// [effective_from, effective_to) 是半开区间，两端相等即空区间，与倒序同格拒：
	// 一个不覆盖任何时点的版本不是登记方想登的东西。
	case hasEffectiveTo && !effectiveTo.After(effectiveFrom):
		return CatalogEffectiveRangeReversed
	default:
		return CatalogRefusalReasonNone
	}
}

func catalogPresent(value string) bool {
	return strings.TrimSpace(value) != ""
}

// checkApplicableScopes 核线路与路由策略版本的适用范围：「新线路版本和路由策略版本必须具有明确生效时间和适用范围」——范围
// 是版本自带的声明，一项都没有、或有一项空白，这一版就没说清自己管哪里。同一项登两次在库面的 CHECK 也会拒，这里先拒，
// 不让它在事务里撞成中止态。项是服务目的还是服务产品身份，登记口不分辨：产品归 party-commercial，本上下文不持有产品清单，
// 登了一个没人用的项，判断时它只是不覆盖任何委托。
func checkApplicableScopes(scopes []string) CatalogRefusalReason {
	if len(scopes) == 0 {
		return CatalogApplicableScopeMissing
	}
	seen := make(map[string]struct{}, len(scopes))
	for _, scope := range scopes {
		if !catalogPresent(scope) {
			return CatalogApplicableScopeMissing
		}
		if _, dup := seen[scope]; dup {
			return CatalogApplicableScopeDuplicated
		}
		seen[scope] = struct{}{}
	}
	return CatalogRefusalReasonNone
}

// windowBasisSeparator 是窗口依据里各格之间的分隔符：候选投影把各格以它连成一串（joinSortedUnique），TF 的
// connectionOf 按它切格。窗口依据的拼写归 NR（ADR-0201 决定二）；连接代码要进计划段那一格，就不能带它。
const windowBasisSeparator = "+"

// normalizeServiceAreaCoverage 是服务区域覆盖与节点角色的受理门。覆盖经领域构造门收（形态与规整归
// domain.ServiceAreaCoverage，本用例不另写一套），前缀按领域规整后的次序落库；节点身份逐个不得空白，同一角色里
// 不得重复。没登覆盖的版本不收覆盖内容：带前缀是覆盖不成形，带节点角色是角色无从生效——它解析不了任何地址。
// 节点是否已在目录里登记不在此判：节点可以后登，匹配不上的角色在折叠时自然不起作用。
func normalizeServiceAreaCoverage(row ports.ServiceAreaDefinitionVersion) (ports.ServiceAreaDefinitionVersion, CatalogRefusalReason) {
	if !row.HasCoverage {
		switch {
		case len(row.PostalPrefixes) > 0:
			return row, CatalogCoverageMalformed
		case len(row.OriginNodes) > 0 || len(row.DestinationNodes) > 0:
			return row, CatalogNodeRolesWithoutCoverage
		}
		row.CoverageCountry = ""
		return row, CatalogRefusalReasonNone
	}
	coverage, err := domain.NewServiceAreaCoverage(row.CoverageCountry, row.PostalPrefixes)
	if err != nil {
		return row, CatalogCoverageMalformed
	}
	// 新登记的覆盖只收产品内置国家 / 地区目录里的码（ADR-0345 决定五）。门只在登记口：领域构造函数与读回
	// （areasByNodeRole）不查目录，册上已有的目录外覆盖照样读得回、照样参与解析。
	if err := refdata.CheckCountry(coverage.Country()); err != nil {
		return row, CatalogCoverageCountryNotInCatalogue
	}
	for _, role := range [][]string{row.OriginNodes, row.DestinationNodes} {
		if reason := checkNodeRole(role); reason != CatalogRefusalReasonNone {
			return row, reason
		}
	}
	row.CoverageCountry = coverage.Country()
	row.PostalPrefixes = coverage.PostalPrefixes()
	return row, CatalogRefusalReasonNone
}

func checkNodeRole(nodes []string) CatalogRefusalReason {
	seen := make(map[string]struct{}, len(nodes))
	for _, node := range nodes {
		if !catalogPresent(node) {
			return CatalogNodeRoleBlank
		}
		if _, duplicated := seen[node]; duplicated {
			return CatalogNodeRoleDuplicated
		}
		seen[node] = struct{}{}
	}
	return CatalogRefusalReasonNone
}
