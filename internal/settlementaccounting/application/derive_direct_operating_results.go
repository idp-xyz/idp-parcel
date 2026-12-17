package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"sort"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// DirectOperatingDisposition 是答不出毛利时写下的当前答案。它不是另一条派生公式。
type DirectOperatingDisposition uint8

const (
	DirectOperatingDispositionInvalid DirectOperatingDisposition = iota
	DirectOperatingIndeterminate
	DirectOperatingIncompleteCost
	DirectOperatingPendingJudgment
)

// DirectOperatingReason 说答不出毛利的那一行为什么答不出。封闭的几个词，读口原样交出、页面译成话；同是成本不全，
// 财务要做的事各不相同。
type DirectOperatingReason string

const (
	// 成本不全
	DirectReasonServiceFormUnobserved DirectOperatingReason = "SERVICE_FORM_UNOBSERVED"
	DirectReasonNotFinal              DirectOperatingReason = "NOT_FINAL"
	DirectReasonSupplierCostUnformed  DirectOperatingReason = "SUPPLIER_COST_UNFORMED"
	DirectReasonSupplierCostUnaudited DirectOperatingReason = "SUPPLIER_COST_UNAUDITED"
	// 已放行的一批还没写由谁报关；写了委托哪家，但放行那一刻那家的协议算不出报关怎么收费。
	DirectReasonCustomsHandlerUnstated  DirectOperatingReason = "CUSTOMS_HANDLER_UNSTATED"
	DirectReasonCustomsChargeUnresolved DirectOperatingReason = "CUSTOMS_CHARGE_UNRESOLVED"
	// 判不出
	DirectReasonCustomerSideMissing DirectOperatingReason = "CUSTOMER_SIDE_MISSING"
	DirectReasonSupplierSideMissing DirectOperatingReason = "SUPPLIER_SIDE_MISSING"
	// 待判断
	DirectReasonCurrencyMixed          DirectOperatingReason = "CURRENCY_MIXED"
	DirectReasonConversionUnregistered DirectOperatingReason = "CONVERSION_UNREGISTERED"
	DirectReasonRateUnavailable        DirectOperatingReason = "RATE_UNAVAILABLE"
)

func (disposition DirectOperatingDisposition) String() string {
	switch disposition {
	case DirectOperatingIndeterminate:
		return "INDETERMINATE"
	case DirectOperatingIncompleteCost:
		return "INCOMPLETE_COST"
	case DirectOperatingPendingJudgment:
		return "PENDING_JUDGMENT"
	default:
		return ""
	}
}

// DirectOperatingNotifier 是四个事实编排在成功之后通知的那一步。没装上就不通知：
// 单测里的编排保持原来的答案；生产装配必须装上。
type DirectOperatingNotifier interface {
	AfterParcel(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) error
	AfterOccurrence(
		ctx context.Context,
		tenant domain.TenantID,
		occurrence domain.ChargeOccurrenceID,
		version domain.OccurrenceVersion,
	) error
	AfterCharge(ctx context.Context, tenant domain.TenantID, charge domain.CustomerChargeID) error
	AfterPayable(ctx context.Context, tenant domain.TenantID, payable domain.PayableID) error
	RederiveParcels(ctx context.Context, tenant domain.TenantID, parcels []domain.ParcelReference) error
}

// DeriveDirectOperatingResultsHandler 在已采用的口径上选料，然后调既有的 Derive 或 Rederive。
// 没采用就不调。读口不走这里。
type DeriveDirectOperatingResultsHandler struct {
	conversions  ports.OperatingConversionStore
	rates        ports.OperatingRateView
	sharedRules  ports.SharedAllocationRuleView
	weights      ports.ParcelWeightView
	segments     ports.ParcelSegmentsView
	adoptions    ports.OperatingBasisAdoptionStore
	facts        ports.ParcelDirectFactsView
	dispositions ports.DirectOperatingDispositionStore
	results      ports.OperatingResultStore
	allocate     *AllocateCostsHandler
	clock        ports.Clock
}

func NewDeriveDirectOperatingResultsHandler(deps DeriveDirectOperatingResultsDeps) (*DeriveDirectOperatingResultsHandler, error) {
	if deps.Adoptions == nil || deps.Facts == nil || deps.Dispositions == nil || deps.Results == nil || deps.Allocate == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: direct operating results", ErrNilDependency)
	}
	return &DeriveDirectOperatingResultsHandler{
		adoptions: deps.Adoptions, facts: deps.Facts, dispositions: deps.Dispositions,
		results: deps.Results, allocate: deps.Allocate, clock: deps.Clock,
	}, nil
}

// DeriveDirectOperatingResultsDeps 六件都必备。Allocate 是既有的派生编排，本类型不另写净额。
type DeriveDirectOperatingResultsDeps struct {
	Adoptions    ports.OperatingBasisAdoptionStore
	Facts        ports.ParcelDirectFactsView
	Dispositions ports.DirectOperatingDispositionStore
	Results      ports.OperatingResultStore
	Allocate     *AllocateCostsHandler
	Clock        ports.Clock
}

var _ DirectOperatingNotifier = (*DeriveDirectOperatingResultsHandler)(nil)

// WithConversion 装上经营核算按本位币换算：换算册与汇率读口。生产装配必须装上；不装就照旧只在同币种时出毛利。
func (handler *DeriveDirectOperatingResultsHandler) WithConversion(
	conversions ports.OperatingConversionStore,
	rates ports.OperatingRateView,
) *DeriveDirectOperatingResultsHandler {
	handler.conversions, handler.rates = conversions, rates
	return handler
}

// conversionPlan 是这一户此刻的换算登记：本位币与各外币的汇率序列。reporting 空即没登记。
type conversionPlan struct {
	reporting string
	series    map[string]string
}

func (handler *DeriveDirectOperatingResultsHandler) conversionPlanOf(ctx context.Context, tenant domain.TenantID) (conversionPlan, error) {
	plan := conversionPlan{series: map[string]string{}}
	if handler.conversions == nil || handler.rates == nil {
		return plan, nil
	}
	rows, err := handler.conversions.ListOperatingConversions(ctx, tenant)
	if err != nil {
		return plan, fmt.Errorf("direct operating results: conversions: %w", err)
	}
	for _, row := range rows {
		plan.reporting = row.Reporting()
		plan.series[row.From()] = row.Series()
	}
	return plan, nil
}

func (handler *DeriveDirectOperatingResultsHandler) AfterParcel(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) error {
	return handler.derive(ctx, tenant, []domain.ParcelReference{parcel}, true)
}

func (handler *DeriveDirectOperatingResultsHandler) AfterOccurrence(
	ctx context.Context,
	tenant domain.TenantID,
	occurrence domain.ChargeOccurrenceID,
	version domain.OccurrenceVersion,
) error {
	parcels, err := handler.facts.ParcelsOfOccurrence(ctx, tenant, occurrence, version)
	if err != nil {
		return fmt.Errorf("direct operating results: occurrence parcels: %w", err)
	}
	return handler.derive(ctx, tenant, parcels, true)
}

func (handler *DeriveDirectOperatingResultsHandler) AfterCharge(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
) error {
	parcels, err := handler.facts.ParcelsOfCharge(ctx, tenant, charge)
	if err != nil {
		return fmt.Errorf("direct operating results: charge parcels: %w", err)
	}
	return handler.derive(ctx, tenant, parcels, true)
}

// RederiveParcels 按当前判据重算点名的这几件，不带出兄弟件：重算请求分批推进时每一件都会轮到。同内容重算不写新快照，
// 重跑无害；没采用口径就一件不算。
func (handler *DeriveDirectOperatingResultsHandler) RederiveParcels(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []domain.ParcelReference,
) error {
	return handler.derive(ctx, tenant, parcels, false)
}

func (handler *DeriveDirectOperatingResultsHandler) AfterPayable(
	ctx context.Context,
	tenant domain.TenantID,
	payable domain.PayableID,
) error {
	parcels, err := handler.facts.ParcelsOfPayable(ctx, tenant, payable)
	if err != nil {
		return fmt.Errorf("direct operating results: payable parcels: %w", err)
	}
	return handler.derive(ctx, tenant, parcels, true)
}

// derive 逐件派生这次触达的包裹，每件只算一次。withSiblings 为真时，再带出与它们同在一笔共享金额上的其他包裹：一件的重量或
// 收入变了，同一笔上其他几件分到的份额跟着变，不等它们各自的下一件事实。兄弟件只带一层，不再往外扩。
func (handler *DeriveDirectOperatingResultsHandler) derive(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []domain.ParcelReference,
	withSiblings bool,
) error {
	if len(parcels) == 0 {
		return nil
	}
	adoption, found, err := handler.adoptions.FindOperatingBasisAdoption(ctx, tenant)
	if err != nil {
		return fmt.Errorf("direct operating results: adoption: %w", err)
	}
	if !found {
		return nil
	}
	plan, err := handler.conversionPlanOf(ctx, tenant)
	if err != nil {
		return err
	}
	cache := sharedCache{}
	seen := map[string]bool{}
	siblings := []domain.ParcelReference{}
	once := func(parcel domain.ParcelReference, collect bool) error {
		facts, err := handler.facts.LoadParcelDirectFacts(ctx, tenant, parcel)
		if err != nil {
			return fmt.Errorf("direct operating results: facts: %w", err)
		}
		coverage, err := handler.segmentCoverageOf(ctx, tenant, parcel, facts)
		if err != nil {
			return err
		}
		for _, basis := range []domain.OperatingBasis{domain.EstimatedBasis, domain.ConfirmedBasis} {
			if !adoption.Adopts(basis) {
				continue
			}
			if err := handler.one(ctx, tenant, parcel, basis, facts, coverage, plan, cache); err != nil {
				return err
			}
		}
		if !collect {
			return nil
		}
		for _, shared := range facts.Shared {
			for _, member := range shared.Members {
				if seen[member] {
					continue
				}
				sibling, err := domain.NewParcelReference(member)
				if err != nil {
					return fmt.Errorf("direct operating results: sibling %q: %w", member, err)
				}
				seen[member] = true
				siblings = append(siblings, sibling)
			}
		}
		return nil
	}
	for _, parcel := range parcels {
		seen[parcel.String()] = true
	}
	for _, parcel := range parcels {
		if err := once(parcel, withSiblings); err != nil {
			return err
		}
	}
	for _, sibling := range siblings {
		if err := once(sibling, false); err != nil {
			return err
		}
	}
	return nil
}

func (handler *DeriveDirectOperatingResultsHandler) one(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	basis domain.OperatingBasis,
	facts ports.ParcelDirectFacts,
	coverage segmentCoverage,
	plan conversionPlan,
	cache sharedCache,
) error {
	// 形态读不到：不出毛利。
	if facts.ServiceForm != ports.ServiceFormLabelChannel && facts.ServiceForm != ports.ServiceFormNetworkService {
		return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIncompleteCost, DirectReasonServiceFormUnobserved)
	}
	customer, supplier, credits := sidesOf(basis, facts)
	shared := sidesSharedOf(basis, facts.Shared)
	if len(customer) == 0 && len(supplier) == 0 && len(credits) == 0 && len(shared) == 0 {
		return handler.dispositions.ForgetDirectOperatingAnswer(ctx, tenant, parcel.String(), basis)
	}
	// 网络服务的一件包裹要走几段，终局之前说不准：后面的段还没发生，就还没有那一段的发生项，只减已到的几段会把毛利算高。
	// 先于「缺一侧」判断，免得半路上供应商成本还没到时答成判不出。面单渠道只有一段承运，不等终局。
	if facts.ServiceForm == ports.ServiceFormNetworkService && !facts.Finalized {
		return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIncompleteCost, DirectReasonNotFinal)
	}
	// 指到不止这一件的金额（一车拉多票、集运单元、订舱、按票计的客户费用）按费用项目登的分法分到这一件，份额并进各侧。
	if len(shared) > 0 {
		sharedCustomer, sharedSupplier, sharedCredits, reason, err := handler.sharedPortions(ctx, tenant, parcel, basis, shared, plan, cache)
		if err != nil {
			return err
		}
		if reason != "" {
			return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIncompleteCost, reason)
		}
		customer = append(append([]ports.DirectAmount{}, customer...), sharedCustomer...)
		supplier = append(append([]ports.DirectAmount{}, supplier...), sharedSupplier...)
		credits = append(append([]ports.DirectAmount{}, credits...), sharedCredits...)
	}
	if len(customer) == 0 {
		return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIndeterminate, DirectReasonCustomerSideMissing)
	}
	// 网络服务包裹走过的每一段，这一件的成本都要到得了：只认已有发生项的段，没采用委托、还没离段、离了段运费还没有确定答复的那一段就
	// 静默算成零成本。走过哪几段问运输履约的段册，不从发生项倒推。
	if len(coverage.gaps) > 0 {
		return handler.segmentDisposition(ctx, tenant, parcel, basis, coverage.gaps)
	}
	// 报过关的包裹，报关费也要说得清：没写由谁报关、或报关行的协议算不出怎么收费时，那一笔不会有发生项，不点名就静默当零。
	if len(facts.UnsettledCustomsCharges) > 0 {
		return handler.customsDisposition(ctx, tenant, parcel, basis, facts.UnsettledCustomsCharges)
	}
	// 已知的每一段都要到齐：有一段的评价停着或还在算，预估少减了那一段；已确认口径还要每一段都审出应付，
	// 否则只减了先到的那几张账单。先于「缺一侧」判断：供应商侧一笔都还没到、却知道成本在路上（评价已发起、
	// 预期成本已形成）时，财务要做的是等评价或审账单，答判不出会让人以为没有供应商成本。
	// 点名停着的是哪几项发生项、各计哪一段：停在哪一步（例如价卡没声明金额取整）由结算参数的「待处理」那一行说，财务按名字找过去。
	if len(facts.UnformedSupplierCosts) > 0 {
		gaps := make([]ports.SegmentGap, 0, len(facts.UnformedSupplierCosts))
		for _, unformed := range facts.UnformedSupplierCosts {
			gaps = append(gaps, ports.SegmentGap{Segment: unformed.Segment, Reason: string(DirectReasonSupplierCostUnformed), Occurrence: unformed.Occurrence, Declaration: unformed.Declaration})
		}
		return handler.dispositions.SaveDirectOperatingDisposition(ctx, tenant, parcel.String(), basis,
			DirectOperatingIncompleteCost.String(), string(DirectReasonSupplierCostUnformed), gaps, handler.clock.Now())
	}
	if basis == domain.ConfirmedBasis && facts.UnauditedSupplierCost {
		return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIncompleteCost, DirectReasonSupplierCostUnaudited)
	}
	// 段段自营的网络服务包裹没有供应商一侧：直接毛利不含租户自营作业的成本，毛利就是客户一侧，不答判不出。
	if len(supplier) == 0 && !coverage.selfPerformedOnly {
		return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingIndeterminate, DirectReasonSupplierSideMissing)
	}
	// 已确认口径把这一件上的审核应付与贷项逐笔各计一次、相加：基础运费、承运商事后的调整、分段通过的各段都是真认下的
	// 钱，落在哪一期账单上与按件毛利无关。同一版预期成本被重复通过由审核口按那一版的金额挡，不在这里挑。
	// 按包裹的直接成本不占对账单账期，键上固定用产品词，同一包裹同一口径一行。预估与已确认都用它。
	currency := plan.reporting
	if currency == "" {
		// 没登换算：照旧只在同币种时出数，不替租户挑本位币。
		single, ok := oneCurrency(customer, supplier, credits)
		if !ok {
			return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingPendingJudgment, DirectReasonCurrencyMixed)
		}
		currency = single
	} else {
		var reason DirectOperatingReason
		var err error
		if customer, supplier, credits, reason, err = handler.toReporting(ctx, tenant, plan, customer, supplier, credits); err != nil {
			return err
		}
		if reason != "" {
			return handler.disposition(ctx, tenant, parcel, basis, DirectOperatingPendingJudgment, reason)
		}
	}
	directives := componentsOf(basis, customer, supplier, credits)
	return handler.persist(ctx, tenant, parcel.String(), directOperatingPeriod, basis, currency, directives)
}

// directOperatingPeriod 是按包裹直接成本经营结果的账期词。它不是对账单账期，也不是费用归属日。
const directOperatingPeriod = "DIRECT"

func sidesOf(basis domain.OperatingBasis, facts ports.ParcelDirectFacts) (customer, supplier, credits []ports.DirectAmount) {
	switch basis {
	case domain.EstimatedBasis:
		return facts.Estimates, facts.ExpectedCosts, nil
	case domain.ConfirmedBasis:
		return facts.Receivables, facts.Payables, facts.Credits
	default:
		return nil, nil, nil
	}
}

// toReporting 把三组金额都折成本位币：同是本位币的原样，别的币照它的时刻取在用汇率、按两种币的最小单位位数折算，
// 四舍五入到本位币的最小单位（逢半远离零），每一项留下原币金额与所用汇率版本。哪一种币没登序列、哪一刻取不到汇率，
// 整件答待判断并说是哪一种，不拿别的时刻的汇率顶。
func (handler *DeriveDirectOperatingResultsHandler) toReporting(
	ctx context.Context,
	tenant domain.TenantID,
	plan conversionPlan,
	groups ...[]ports.DirectAmount,
) (customer, supplier, credits []ports.DirectAmount, reason DirectOperatingReason, err error) {
	converted := make([][]ports.DirectAmount, len(groups))
	reportingScale, ok := handler.rates.MinorScale(plan.reporting)
	if !ok {
		return nil, nil, nil, DirectReasonConversionUnregistered, nil
	}
	for index, group := range groups {
		for _, amount := range group {
			if amount.Currency == plan.reporting {
				converted[index] = append(converted[index], amount)
				continue
			}
			series, registered := plan.series[amount.Currency]
			fromScale, known := handler.rates.MinorScale(amount.Currency)
			if !registered || !known {
				return nil, nil, nil, DirectReasonConversionUnregistered, nil
			}
			rate, found, err := handler.rates.RateAt(ctx, tenant, series, amount.At)
			if err != nil {
				return nil, nil, nil, "", fmt.Errorf("direct operating results: rate %s at %s: %w", series, amount.At, err)
			}
			if !found {
				return nil, nil, nil, DirectReasonRateUnavailable, nil
			}
			minor, ok := convertMinor(amount.AmountMinor, rate.Rate, fromScale, reportingScale)
			if !ok {
				return nil, nil, nil, DirectReasonRateUnavailable, nil
			}
			converted[index] = append(converted[index], ports.DirectAmount{
				Source: amount.Source, Currency: plan.reporting, AmountMinor: minor, At: amount.At, Allocation: amount.Allocation,
				Conversion: &domain.ComponentConversion{
					OriginalCurrency: amount.Currency, OriginalMinor: amount.AmountMinor,
					Series: rate.Series, SeriesVersion: rate.SeriesVersion, Rate: rate.Rate, At: amount.At,
				},
			})
		}
	}
	return converted[0], converted[1], converted[2], "", nil
}

// convertMinor 按「1 单位外币折 rate 本位币」把外币最小单位折成本位币最小单位，逢半远离零。汇率读不成数答假。
func convertMinor(amount int64, rate string, fromScale, toScale int) (int64, bool) {
	value, ok := new(big.Rat).SetString(rate)
	if !ok || value.Sign() <= 0 {
		return 0, false
	}
	value.Mul(value, new(big.Rat).SetInt64(amount))
	shift := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(abs(toScale-fromScale))), nil)
	if toScale >= fromScale {
		value.Mul(value, new(big.Rat).SetInt(shift))
	} else {
		value.Quo(value, new(big.Rat).SetInt(shift))
	}
	negative := value.Sign() < 0
	value.Abs(value)
	quotient, remainder := new(big.Int).QuoRem(value.Num(), value.Denom(), new(big.Int))
	if new(big.Int).Mul(remainder, big.NewInt(2)).Cmp(value.Denom()) >= 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	if !quotient.IsInt64() {
		return 0, false
	}
	if negative {
		return -quotient.Int64(), true
	}
	return quotient.Int64(), true
}

func abs(value int) int {
	if value < 0 {
		return -value
	}
	return value
}

func oneCurrency(groups ...[]ports.DirectAmount) (string, bool) {
	currency := ""
	for _, group := range groups {
		for _, amount := range group {
			if amount.Currency == "" {
				return "", false
			}
			if currency == "" {
				currency = amount.Currency
				continue
			}
			if amount.Currency != currency {
				return "", false
			}
		}
	}
	return currency, currency != ""
}

func componentsOf(basis domain.OperatingBasis, customer, supplier, credits []ports.DirectAmount) []ComponentDirective {
	directives := make([]ComponentDirective, 0, len(customer)+len(supplier)+len(credits))
	customerRole, supplierRole := domain.CustomerEstimateRole, domain.SupplierExpectedCostRole
	if basis == domain.ConfirmedBasis {
		customerRole, supplierRole = domain.CustomerOperatingReceivableRole, domain.AuditedPayableRole
	}
	for _, amount := range customer {
		directives = append(directives, ComponentDirective{
			Source: amount.Source, Role: customerRole, Effect: domain.IncreasesResult, AmountMinor: amount.AmountMinor,
			Conversion: amount.Conversion, Allocation: amount.Allocation,
		})
	}
	for _, amount := range supplier {
		directives = append(directives, ComponentDirective{
			Source: amount.Source, Role: supplierRole, Effect: domain.DecreasesResult, AmountMinor: amount.AmountMinor,
			Conversion: amount.Conversion, Allocation: amount.Allocation,
		})
	}
	for _, amount := range credits {
		directives = append(directives, ComponentDirective{
			Source: amount.Source, Role: domain.SupplierCreditNoteRole, Effect: domain.IncreasesResult, AmountMinor: amount.AmountMinor,
			Conversion: amount.Conversion, Allocation: amount.Allocation,
		})
	}
	sort.Slice(directives, func(i, j int) bool {
		if directives[i].Role != directives[j].Role {
			return directives[i].Role < directives[j].Role
		}
		return directives[i].Source < directives[j].Source
	})
	return directives
}

func (handler *DeriveDirectOperatingResultsHandler) persist(
	ctx context.Context,
	tenant domain.TenantID,
	scope, period string,
	basis domain.OperatingBasis,
	currency string,
	directives []ComponentDirective,
) error {
	version := directVersion(directives)
	key, bad := handler.allocate.resultKey(tenant, scope, period, basis)
	if bad != nil {
		return fmt.Errorf("direct operating results: scope %s is not a result key", scope)
	}
	existing, found, err := handler.results.FindByKey(ctx, key)
	if err != nil {
		return fmt.Errorf("direct operating results: find: %w", err)
	}
	if found {
		got, _ := existing.Result.Margin()
		// 重派生沿用原快照的币种，不能借它换币：登了本位币之后、或整对换成另一种币，撤下旧快照，按此刻的币种重新派生一份。
		if got.String() != currency {
			if err := handler.dispositions.ForgetDirectOperatingAnswer(ctx, tenant, scope, basis); err != nil {
				return err
			}
			found = false
		}
	}
	if found {
		if componentsMatch(existing.Result.Components(), directives) {
			return handler.dispositions.ClearDirectOperatingDisposition(ctx, tenant, scope, basis)
		}
		rederived, err := handler.allocate.Rederive(ctx, RederiveResultCommand{
			TenantID: tenant, Scope: scope, Period: period, Basis: basis,
			Components: directives, NewVersion: version, AsOf: existing.Result.AsOf(),
		})
		if err != nil {
			return err
		}
		if rederived.Outcome() != ResultRederived {
			return fmt.Errorf("direct operating results: rederive %s", rederived.Outcome())
		}
		return handler.dispositions.ClearDirectOperatingDisposition(ctx, tenant, scope, basis)
	}
	derived, err := handler.allocate.Derive(ctx, DeriveResultCommand{
		TenantID: tenant, Scope: scope, Period: period, Basis: basis, Currency: currency,
		Components: directives, Version: version, AsOf: handler.clock.Now(),
	})
	if err != nil {
		return err
	}
	switch derived.Outcome() {
	case ResultDerived, ResultExistingResult:
		return handler.dispositions.ClearDirectOperatingDisposition(ctx, tenant, scope, basis)
	default:
		return fmt.Errorf("direct operating results: derive %s", derived.Outcome())
	}
}

func mustParcel(scope string) domain.ParcelReference {
	parcel, err := domain.NewParcelReference(scope)
	if err != nil {
		return domain.ParcelReference{}
	}
	return parcel
}

func (handler *DeriveDirectOperatingResultsHandler) disposition(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	basis domain.OperatingBasis,
	disposition DirectOperatingDisposition,
	reason DirectOperatingReason,
) error {
	if parcel.String() == "" {
		return fmt.Errorf("direct operating results: blank scope")
	}
	return handler.dispositions.SaveDirectOperatingDisposition(ctx, tenant, parcel.String(), basis, disposition.String(), string(reason), nil, handler.clock.Now())
}

func componentsMatch(stored []domain.ResultComponent, directives []ComponentDirective) bool {
	if len(stored) != len(directives) {
		return false
	}
	left := append([]domain.ResultComponent(nil), stored...)
	sort.Slice(left, func(i, j int) bool {
		if left[i].Role != left[j].Role {
			return left[i].Role < left[j].Role
		}
		return left[i].Source.String() < left[j].Source.String()
	})
	for i := range left {
		if left[i].Source.String() != directives[i].Source || left[i].Role != directives[i].Role ||
			left[i].Effect != directives[i].Effect || left[i].AmountMinor != directives[i].AmountMinor ||
			!left[i].Conversion.Equal(directives[i].Conversion) || !left[i].Allocation.Equal(directives[i].Allocation) {
			return false
		}
	}
	return true
}

func directVersion(directives []ComponentDirective) string {
	var raw string
	for _, directive := range directives {
		raw += directive.Source + "\x1f" + directive.Role.String() + "\x1f" + directive.Effect.String() + "\x1f" + fmt.Sprint(directive.AmountMinor)
		if conversion := directive.Conversion; conversion != nil {
			raw += "\x1f" + conversion.OriginalCurrency + "\x1f" + fmt.Sprint(conversion.OriginalMinor) + "\x1f" + conversion.Series +
				"\x1f" + conversion.SeriesVersion + "\x1f" + conversion.Rate + "\x1f" + conversion.At.UTC().Format("2006-01-02T15:04:05.999999Z")
		}
		if allocation := directive.Allocation; allocation != nil {
			raw += "\x1e" + allocation.Allocation + "\x1f" + allocation.AllocationVersion + "\x1f" + fmt.Sprint(allocation.SourceMinor) +
				"\x1f" + allocation.Currency + "\x1f" + allocation.Rule + "\x1f" + allocation.Form + "\x1f" + allocation.Weight +
				"\x1f" + allocation.TotalWeight + "\x1f" + allocation.Unit
		}
		raw += "\n"
	}
	sum := sha256.Sum256([]byte(raw))
	return "direct-" + hex.EncodeToString(sum[:8])
}

func (handler *FormEstimatedCustomerChargeHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	if handler != nil {
		handler.direct = notifier
	}
}

func (handler *FormSupplierExpectedCostHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	if handler != nil {
		handler.direct = notifier
	}
}

func (handler *ConfirmChargeHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	if handler != nil {
		handler.direct = notifier
	}
}

func (handler *ReceiveSupplierBillHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	if handler != nil {
		handler.direct = notifier
	}
}

func (handler *WithdrawSupplierExpectedCostHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	if handler != nil {
		handler.direct = notifier
	}
}
