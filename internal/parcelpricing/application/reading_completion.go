// reading_completion.go 是形成评价前按价卡绑定补齐输入快照读数的那两步：序列取值（ADR-0099 决定四）与目录读数
// （ADR-0109 决定三、四）。正式评价（EvaluatePricingHandler）与试算（FormEstimateEvaluationsHandler、
// FormPlanGivenEstimateEvaluationsHandler）共用这一份——各写一份会在下一次改复核门时分叉，试算与正式评价在同一形成时刻、
// 同一版本清单下就不再给同一结果（ADR-0152 决定三）。只读：这几口全是解析与读取，没有写口。
package application

import (
	"context"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// readingCompletion 装补齐读数要的时钟与两对解析口。两对各自成对可选：都缺时输入自带读数或缺读数如实落待判断，
// 只给一个是装配错误（halfWired）。
type readingCompletion struct {
	clock            ports.Clock
	inForce          ports.ReferenceSeriesInForceResolver
	seriesVersions   ports.ReferenceSeriesRegister
	catalogueInForce ports.ReferenceCatalogueInForceResolver
	catalogues       ports.ReferenceCatalogueRegister
	// catalogueVersions 只有试算两条编排装（随 EstimateReferenceCatalogues 一并交来）：输入完备性门要读在用
	// 分区目录版本的始发维度声明（originPostalRequired）。正式评价不装，它不设这道门。
	catalogueVersions ports.ReferenceCatalogueVersionLoader
}

// halfWired 报出只装了一半的那一对；序列那一对先查，与构造期拒法的先后一致。
func (completion readingCompletion) halfWired() error {
	if (completion.inForce == nil) != (completion.seriesVersions == nil) {
		return ErrSeriesResolutionHalfWired
	}
	if (completion.catalogueInForce == nil) != (completion.catalogues == nil) {
		return ErrCatalogueResolutionHalfWired
	}
	return nil
}

// complete 先补序列、再补目录，两步留下的说明按先后并在一起交回。依赖故障返回 error。
func (completion readingCompletion) complete(
	ctx context.Context,
	request domain.EvaluationRequest,
) (domain.EvaluationRequest, []string, error) {
	request, notes, err := completion.completeSeriesReadings(ctx, request)
	if err != nil {
		return domain.EvaluationRequest{}, nil, err
	}
	request, catalogueNotes, err := completion.completeCatalogueReadings(ctx, request)
	if err != nil {
		return domain.EvaluationRequest{}, nil, err
	}
	return request, append(notes, catalogueNotes...), nil
}

// originPostalRequired 判这份试算声明要不要点名缺始发邮编（ADR-0381 决定二）：卡绑的分区目录按始发邮编前缀分表，
// 路线给了而始发邮编没报。按始发分表与否是目录版本上的声明（CatalogueOrigin），所以先按评价形成时刻解在用版本——
// 时刻语义与补齐读数那一步同一条——再读整版的始发维度。没有在用版本不点名：该名哪一格说不准，照旧走解不出那一路；
// 报了始发而目录不覆盖同理不归这里（ADR-0381 决定二「报了但解不出照旧」），这道门只问「没报」。依赖故障返回 error，
// 调用方按补齐读数读不回同一格处置——「要不要点名」未知时点下去或放过去都在替权威作答。
func (completion readingCompletion) originPostalRequired(
	ctx context.Context,
	command FormEstimateEvaluationsCommand,
	plan domain.PricingPlanVersion,
) (bool, error) {
	if command.Route == nil || command.Route.Origin() != "" {
		return false, nil
	}
	if completion.catalogueInForce == nil || completion.catalogueVersions == nil {
		return false, nil
	}
	formedAt := completion.clock.Now()
	for _, link := range plan.Structures().ReferenceCatalogues() {
		if link.Kind() != domain.CatalogueKindZone {
			continue
		}
		reference, outcome, err := completion.catalogueInForce.ResolveInForce(ctx, command.Tenant, link.Kind(), link.CatalogueID(), formedAt)
		if err != nil {
			return false, fmt.Errorf("resolve in-force catalogue version: %w", err)
		}
		if outcome != ports.CatalogueVersionInForce {
			continue
		}
		registration, found, err := completion.catalogueVersions.LoadVersion(ctx, command.Tenant, reference.ID(), reference.Version())
		if err != nil {
			return false, fmt.Errorf("load catalogue version: %w", err)
		}
		if found && registration.Origin().Scope() == domain.CatalogueOriginPostalPrefixes {
			return true, nil
		}
	}
	return false, nil
}

// completeSeriesReadings 在形成评价前补齐输入快照里缺席的序列取值（ADR-0099 决定四）：
// 按（租户、种类、序列标识、评价形成时刻）解析在用版本，再按计价基准时点在该版本内解析
// 期次。两个时点分开是要点——形成时刻定版本，基准时点定期次。解析不到不编造：留一条
// 说明进解释，让缺取值照旧在纯函数里落待判断；说明按恢复动作分格，登记侧据以续办。
// 依赖故障返回 error——在用与否未知时形成评价会把一次故障记成一次待判断。
func (completion readingCompletion) completeSeriesReadings(
	ctx context.Context,
	request domain.EvaluationRequest,
) (domain.EvaluationRequest, []string, error) {
	if completion.inForce == nil {
		return request, nil, nil
	}
	missing := missingSeriesBindings(request)
	if len(missing) == 0 {
		return request, nil, nil
	}
	tenant := request.Input().TenantID()
	formedAt := completion.clock.Now()
	basisAt := request.Input().BusinessAt()

	readings := make([]domain.ReferenceSeriesValue, 0, len(missing))
	notes := make([]string, 0)
	for _, binding := range missing {
		reference, outcome, err := completion.inForce.ResolveInForce(ctx, tenant, binding.Kind(), binding.SeriesID(), formedAt)
		if err != nil {
			return domain.EvaluationRequest{}, nil, fmt.Errorf("resolve in-force series version: %w", err)
		}
		switch outcome {
		case ports.SeriesVersionInForce:
			reading, found, err := completion.seriesVersions.ResolveAt(ctx, tenant, reference, basisAt)
			if err != nil {
				return domain.EvaluationRequest{}, nil, fmt.Errorf("resolve series period: %w", err)
			}
			if !found {
				notes = append(notes, fmt.Sprintf("参考序列 %s（%s）在用版本 %s 没有覆盖计价时间 %s 的一期",
					binding.SeriesID(), binding.Kind().Word(), reference.Version(), basisAt.UTC().Format(time.RFC3339)))
				// 金额序列的「窗外无期次」是卡声明过的那一格（ADR-0110 Decision 三），不是缺证据：把「查过这一版、
				// 无期次」冻结进输入，纯函数按卡上的窗外行为分流；费率序列没有窗外，缺期次照旧只留说明。
				if binding.Kind() == domain.ReferenceSeriesPublishedAmount {
					absent, err := domain.NewAbsentSeriesReading(binding.Kind(), reference)
					if err != nil {
						return domain.EvaluationRequest{}, nil, fmt.Errorf("freeze absent series reading: %w", err)
					}
					readings = append(readings, absent)
				}
				continue
			}
			readings = append(readings, reading.Value())
		case ports.SeriesHasNoRegisteredVersion:
			notes = append(notes, fmt.Sprintf("参考序列 %s（%s）还没有登记任何版本", binding.SeriesID(), binding.Kind().Word()))
		case ports.SeriesHasNoApprovedVersion:
			notes = append(notes, fmt.Sprintf("参考序列 %s（%s）有登记的版本，但 %s 之前没有一版复核通过",
				binding.SeriesID(), binding.Kind().Word(), formedAt.UTC().Format(time.RFC3339)))
		case ports.SeriesKindDisagrees:
			notes = append(notes, fmt.Sprintf("参考序列 %s 登记的种类与价卡绑定的%s不同",
				binding.SeriesID(), binding.Kind().Word()))
		default:
			return domain.EvaluationRequest{}, nil, fmt.Errorf("%w: in-force outcome %d", ErrUnexpectedInForceOutcome, outcome)
		}
	}
	completed, err := withSeriesReadings(request, readings)
	if err != nil {
		return domain.EvaluationRequest{}, nil, fmt.Errorf("attach resolved series readings: %w", err)
	}
	return completed.WithSeriesResolutionNotes(notes...), notes, nil
}

// completeCatalogueReadings 在形成评价前补齐输入快照里缺席的目录读数（ADR-0109 Decision 三、四）：按
// （租户、种类、目录标识、评价形成时刻）解析在用版本——复核门照序列那一条（ADR-0099）——再按计价基准
// 时点与输入的邮编路线在该版本内解读数；这一版在基准时点不生效同样是「没查到」。查过没查到的读数照样
// 冻结进输入（值缺席、版本在），纯函数据以落 ZONE_UNRESOLVED / REMOTE_TIER_UNRESOLVED；没有在用版本时留
// 说明，不编造。输入既没带路线、也没带各件路线的请求解不了，留说明交给纯函数按缺分区处置。
func (completion readingCompletion) completeCatalogueReadings(
	ctx context.Context,
	request domain.EvaluationRequest,
) (domain.EvaluationRequest, []string, error) {
	if completion.catalogueInForce == nil {
		return request, nil, nil
	}
	missing := missingCatalogueLinks(request)
	if len(missing) == 0 {
		return request, nil, nil
	}
	tenant := request.Input().TenantID()
	formedAt := completion.clock.Now()
	basisAt := request.Input().BusinessAt()
	route, hasRoute := request.Input().PostalRoute()
	memberRoutes := request.Input().MemberRoutes()

	readings := make([]domain.ResolvedCatalogueValue, 0, len(missing))
	notes := make([]string, 0)
	for _, link := range missing {
		if !hasRoute && len(memberRoutes) == 0 {
			notes = append(notes, fmt.Sprintf("%s %s 查不了：输入没带邮编", link.Kind().Word(), link.CatalogueID()))
			continue
		}
		reference, outcome, err := completion.catalogueInForce.ResolveInForce(ctx, tenant, link.Kind(), link.CatalogueID(), formedAt)
		if err != nil {
			return domain.EvaluationRequest{}, nil, fmt.Errorf("resolve in-force catalogue version: %w", err)
		}
		switch outcome {
		case ports.CatalogueVersionInForce:
			var reading domain.ResolvedCatalogueValue
			var applicable bool
			var disagreement string
			if hasRoute {
				reading, applicable, err = completion.catalogues.ResolveAt(ctx, tenant, reference, basisAt, route)
			} else {
				reading, applicable, disagreement, err = completion.memberReading(ctx, tenant, link, reference, basisAt, memberRoutes)
			}
			if err != nil {
				return domain.EvaluationRequest{}, nil, fmt.Errorf("resolve catalogue reading: %w", err)
			}
			if disagreement != "" {
				notes = append(notes, disagreement)
			}
			if !applicable {
				notes = append(notes, fmt.Sprintf("%s %s 在用版本 %s 在计价时间 %s 不生效",
					link.Kind().Word(), link.CatalogueID(), reference.Version(), basisAt.UTC().Format(time.RFC3339)))
				continue
			}
			readings = append(readings, reading)
		case ports.CatalogueHasNoRegisteredVersion:
			notes = append(notes, fmt.Sprintf("%s %s 还没有登记任何版本", link.Kind().Word(), link.CatalogueID()))
		case ports.CatalogueHasNoApprovedVersion:
			notes = append(notes, fmt.Sprintf("%s %s 有登记的版本，但 %s 之前没有一版复核通过",
				link.Kind().Word(), link.CatalogueID(), formedAt.UTC().Format(time.RFC3339)))
		case ports.CatalogueKindDisagrees:
			notes = append(notes, fmt.Sprintf("目录 %s 登记的种类与价卡绑定的%s不同",
				link.CatalogueID(), link.Kind().Word()))
		default:
			return domain.EvaluationRequest{}, nil, fmt.Errorf("%w: catalogue in-force outcome %d", ErrUnexpectedInForceOutcome, outcome)
		}
	}
	completed := request
	if len(readings) > 0 {
		values := append(request.Input().CatalogueReadings(), readings...)
		input, err := request.Input().WithReferenceCatalogues(values...)
		if err != nil {
			return domain.EvaluationRequest{}, nil, fmt.Errorf("attach resolved catalogue readings: %w", err)
		}
		// 与 withSeriesReadings 同一手法：只换输入一格，回指与序列那一步留下的说明都原样保留。
		completed, err = request.WithInput(input)
		if err != nil {
			return domain.EvaluationRequest{}, nil, fmt.Errorf("attach resolved catalogue readings: %w", err)
		}
	}
	return completed.WithSeriesResolutionNotes(notes...), notes, nil
}

// memberReading 为各件路线不重合的输入解一本目录：同一个在用版本逐条解，各条都解出、且值相同才是这一份的读数。
// 寄件人与收件邮编各不相同的几件落在同一个分区里是拼袋的常态，计价看的是分区，不是邮编字面。有一条查不到，交回
// 那一条「查过没查到」的读数；几条解出的值不同，交回同一版「没查到」的读数并留一条说明写出各条分到了什么——两样
// 评价都照旧落待判断，不挑一件代表整袋。这一版在基准时点不适用时整份不适用，与单条路线同办。
func (completion readingCompletion) memberReading(
	ctx context.Context,
	tenant domain.TenantID,
	link domain.ReferenceCatalogueLink,
	reference domain.VersionReference,
	basisAt time.Time,
	routes []domain.PostalRoute,
) (domain.ResolvedCatalogueValue, bool, string, error) {
	var agreed domain.ResolvedCatalogueValue
	readings := make([]string, 0, len(routes))
	differ := false
	for index, route := range routes {
		reading, applicable, err := completion.catalogues.ResolveAt(ctx, tenant, reference, basisAt, route)
		if err != nil || !applicable {
			return domain.ResolvedCatalogueValue{}, false, "", err
		}
		value, resolved := reading.Value()
		if !resolved {
			return reading, true, "", nil
		}
		readings = append(readings, fmt.Sprintf("%s 分到 %s", routeText(route), value))
		if index == 0 {
			agreed = reading
			continue
		}
		if first, _ := agreed.Value(); first != value {
			differ = true
		}
	}
	if !differ {
		return agreed, true, "", nil
	}
	consulted, err := domain.NewUnresolvedCatalogueReading(link.Kind(), reference)
	if err != nil {
		return domain.ResolvedCatalogueValue{}, false, "", err
	}
	return consulted, true, fmt.Sprintf("%s %s 各件分到的不同：%s", link.Kind().Word(), link.CatalogueID(), strings.Join(readings, "；")), nil
}

func routeText(route domain.PostalRoute) string {
	if route.Origin() == "" {
		return route.Destination()
	}
	return route.Origin() + "→" + route.Destination()
}
