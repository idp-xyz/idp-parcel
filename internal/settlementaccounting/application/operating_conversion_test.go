package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	conversionEarly = time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	conversionLate  = time.Date(2026, 12, 5, 8, 0, 0, 0, time.UTC)
)

func TestDirectMarginConvertsEachAmountAtItsOwnMoment(t *testing.T) {
	tenant, parcel := directTenant(t), directParcel(t, "SYN-PARCEL-FX-1")
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
		parcel.String(): {
			ServiceForm: ports.ServiceFormNetworkService, Finalized: true,
			Estimates: []ports.DirectAmount{{Source: "charge", Currency: "CNY", AmountMinor: 9100, At: conversionEarly}},
			ExpectedCosts: []ports.DirectAmount{
				{Source: "trunk", Currency: "CNY", AmountMinor: 2700, At: conversionEarly},
				{Source: "last-mile", Currency: "SGD", AmountMinor: 460, At: conversionEarly},
			},
			Receivables: []ports.DirectAmount{{Source: "charge", Currency: "CNY", AmountMinor: 9100, At: conversionLate}},
			Payables: []ports.DirectAmount{
				{Source: "pay-trunk", Currency: "CNY", AmountMinor: 2700, At: conversionLate},
				{Source: "pay-last-mile", Currency: "SGD", AmountMinor: 460, At: conversionLate},
			},
		},
	}}
	handler, results, dispositions := directHandler(t, facts, true, true)
	rates := syntheticRates()
	handler.WithConversion(&conversionBook{rows: conversionRows(t, "CNY", map[string]string{"SGD": "SYN-FX-SGD-CNY"})}, rates)
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatal(err)
	}
	estimated := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis)
	confirmed := directStored(t, results, tenant, parcel.String(), domain.ConfirmedBasis)
	currency, estimatedMargin := estimated.Result.Margin()
	_, confirmedMargin := confirmed.Result.Margin()
	// 预估：4.60 SGD × 5.30 = 24.38 CNY；已确认：4.60 SGD × 5.35 = 24.61 CNY。各按自己那一刻的汇率。
	if currency.String() != "CNY" || estimatedMargin != 9100-2700-2438 || confirmedMargin != 9100-2700-2461 {
		t.Fatalf("应按本位币出毛利：%s 预估 %d 已确认 %d，reasons=%v", currency, estimatedMargin, confirmedMargin, dispositions.reasons)
	}
	var trail *domain.ComponentConversion
	for _, component := range confirmed.Result.Components() {
		if component.Source.String() == "pay-last-mile" {
			trail = component.Conversion
		}
	}
	if trail == nil || trail.OriginalCurrency != "SGD" || trail.OriginalMinor != 460 || trail.Series != "SYN-FX-SGD-CNY" ||
		trail.SeriesVersion != "v2" || trail.Rate != "5.35" || !trail.At.Equal(conversionLate) {
		t.Fatalf("换算过的一项应留原币金额与所用汇率版本：%+v", trail)
	}
}

func TestDirectMarginDoesNotGuessAMissingConversion(t *testing.T) {
	tenant, parcel := directTenant(t), directParcel(t, "SYN-PARCEL-FX-2")
	cases := []struct {
		name     string
		currency string
		at       time.Time
		want     application.DirectOperatingReason
	}{
		{name: "这一种外币没登汇率序列", currency: "USD", at: conversionEarly, want: application.DirectReasonConversionUnregistered},
		{name: "那一刻没有在用汇率", currency: "SGD", at: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), want: application.DirectReasonRateUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
				parcel.String(): {
					ServiceForm:   ports.ServiceFormLabelChannel,
					Estimates:     []ports.DirectAmount{{Source: "charge", Currency: "CNY", AmountMinor: 9100, At: tc.at}},
					ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: tc.currency, AmountMinor: 700, At: tc.at}},
				},
			}}
			handler, results, dispositions := directHandler(t, facts, true, false)
			handler.WithConversion(&conversionBook{rows: conversionRows(t, "CNY", map[string]string{"SGD": "SYN-FX-SGD-CNY"})}, syntheticRates())
			if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
				t.Fatal(err)
			}
			if results.saves != 0 || dispositions.reasons[domain.EstimatedBasis] != string(tc.want) {
				t.Fatalf("应答待判断 %s，saves=%d reasons=%v", tc.want, results.saves, dispositions.reasons)
			}
		})
	}
}

func TestDirectMarginRoundsHalfAwayFromZeroAcrossMinorScales(t *testing.T) {
	tenant, parcel := directTenant(t), directParcel(t, "SYN-PARCEL-FX-3")
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
		parcel.String(): {
			ServiceForm: ports.ServiceFormLabelChannel,
			Estimates:   []ports.DirectAmount{{Source: "charge", Currency: "CNY", AmountMinor: 10000, At: conversionEarly}},
			// JPY 没有小数位：1035 日元 × 0.0483 = 49.9905 CNY，折成 4999 分（49.99 半位之下）。
			ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "JPY", AmountMinor: 1035, At: conversionEarly}},
		},
	}}
	handler, results, _ := directHandler(t, facts, true, false)
	handler.WithConversion(&conversionBook{rows: conversionRows(t, "CNY", map[string]string{"JPY": "SYN-FX-JPY-CNY"})}, syntheticRates())
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatal(err)
	}
	if _, margin := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis).Result.Margin(); margin != 10000-4999 {
		t.Fatalf("JPY 折 CNY 应按两边的最小单位位数：毛利 %d", margin)
	}

	// 逢半远离零：3 分 SGD × 0.5 = 1.5 分，进到 2。
	half := directParcel(t, "SYN-PARCEL-FX-4")
	facts.byParcel[half.String()] = ports.ParcelDirectFacts{
		ServiceForm:   ports.ServiceFormLabelChannel,
		Estimates:     []ports.DirectAmount{{Source: "charge", Currency: "CNY", AmountMinor: 100, At: conversionEarly}},
		ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "EUR", AmountMinor: 3, At: conversionEarly}},
	}
	handler.WithConversion(&conversionBook{rows: conversionRows(t, "CNY", map[string]string{"EUR": "SYN-FX-HALF"})}, syntheticRates())
	if err := handler.AfterParcel(context.Background(), tenant, half); err != nil {
		t.Fatal(err)
	}
	if _, margin := directStored(t, results, tenant, half.String(), domain.EstimatedBasis).Result.Margin(); margin != 98 {
		t.Fatalf("1.5 分应进到 2：毛利 %d", margin)
	}
}

func TestRegisteringAReportingCurrencyReplacesTheEarlierSnapshot(t *testing.T) {
	tenant, parcel := directTenant(t), directParcel(t, "SYN-PARCEL-FX-5")
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
		parcel.String(): {
			ServiceForm:   ports.ServiceFormLabelChannel,
			Estimates:     []ports.DirectAmount{{Source: "charge", Currency: "SGD", AmountMinor: 2000, At: conversionEarly}},
			ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "SGD", AmountMinor: 500, At: conversionEarly}},
		},
	}}
	handler, results, _ := directHandler(t, facts, true, false)
	dispositions := &forgettingDispositions{results: results}
	handler, err := application.NewDeriveDirectOperatingResultsHandler(application.DeriveDirectOperatingResultsDeps{
		Adoptions: directAdoptionOf(t, true, false), Facts: facts, Dispositions: dispositions, Results: results,
		Allocate: application.NewAllocateCostsHandler(application.AllocateCostsDeps{
			Results: results, Downstream: &operatingHandoffDouble{}, Clock: directClock{at: operatingAsOf},
		}),
		Clock: directClock{at: operatingAsOf},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatal(err)
	}
	if currency, _ := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis).Result.Margin(); currency.String() != "SGD" {
		t.Fatalf("没登换算时同币种照出原币毛利：%s", currency)
	}
	handler.WithConversion(&conversionBook{rows: conversionRows(t, "CNY", map[string]string{"SGD": "SYN-FX-SGD-CNY"})}, syntheticRates())
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatal(err)
	}
	currency, margin := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis).Result.Margin()
	// 20.00 × 5.30 = 106.00；5.00 × 5.30 = 26.50。
	if currency.String() != "CNY" || margin != 10600-2650 || dispositions.forgotten != 1 {
		t.Fatalf("登了本位币之后应撤下原币快照、按本位币重出：%s %d forgotten=%d", currency, margin, dispositions.forgotten)
	}
}

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——登了换算或费用项目的分摊规则，登记口不同笔重算整户，
// 只记下这一户的一份重算请求，时刻是登记那一刻；重放不再记。
func TestRegisteringAConversionOrAFeeItemRuleLeavesOneRederiveRequest(t *testing.T) {
	tenant := directTenant(t)
	conversion, err := domain.NewOperatingConversion("SGD", "CNY", "SYN-FX-SGD-CNY")
	if err != nil {
		t.Fatal(err)
	}
	requests := &recordingRederiveRequests{}
	handler, err := application.NewRegisterOperatingConversionHandler(&conversionBook{}, requests, directClock{at: operatingAsOf})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := handler.Register(context.Background(), tenant, conversion); err != nil {
			t.Fatal(err)
		}
	}
	if len(requests.at) != 1 || !requests.at[0].Equal(operatingAsOf) || requests.tenants[0] != tenant.String() {
		t.Fatalf("只有新登的那一次记请求，重放不记：%v %v", requests.tenants, requests.at)
	}
	if _, err := domain.NewOperatingConversion("CNY", "CNY", "SYN-FX"); err == nil {
		t.Fatal("外币与本位币是同一种应拒")
	}

	rule, err := domain.NewAllocationRuleVersionReference("SYN-ALLOC-RULE-01@1")
	if err != nil {
		t.Fatal(err)
	}
	ruleRequests := &recordingRederiveRequests{}
	rules, err := application.NewRegisterAllocationFeeItemRuleHandler(&feeItemRuleBook{}, cataloguedFeeItems{"SYN-FEE-LINEHAUL"}, ruleRequests, directClock{at: operatingAsOf})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := rules.Register(context.Background(), tenant, "SYN-FEE-LINEHAUL", rule); err != nil {
			t.Fatal(err)
		}
	}
	if len(ruleRequests.at) != 1 || !ruleRequests.at[0].Equal(operatingAsOf) {
		t.Fatalf("分摊规则只有新登的那一次记请求：%v", ruleRequests.at)
	}
}

type feeItemRuleBook struct{ saved map[string]bool }

func (book *feeItemRuleBook) SaveAllocationFeeItemRule(
	_ context.Context, _ domain.TenantID, feeItem string, rule domain.AllocationRuleVersionReference, _ time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	if book.saved == nil {
		book.saved = map[string]bool{}
	}
	key := feeItem + "|" + rule.String()
	if book.saved[key] {
		return ports.CatalogueReplay, nil
	}
	book.saved[key] = true
	return ports.CatalogueRegistered, nil
}

type conversionBook struct {
	rows []domain.OperatingConversion
}

func (book *conversionBook) ListOperatingConversions(context.Context, domain.TenantID) ([]domain.OperatingConversion, error) {
	return book.rows, nil
}

func (book *conversionBook) SaveOperatingConversion(_ context.Context, _ domain.TenantID, conversion domain.OperatingConversion, _ time.Time) (ports.CatalogueRegistrationEffect, error) {
	for _, row := range book.rows {
		if row == conversion {
			return ports.CatalogueReplay, nil
		}
	}
	book.rows = append(book.rows, conversion)
	return ports.CatalogueRegistered, nil
}

func conversionRows(t *testing.T, reporting string, series map[string]string) []domain.OperatingConversion {
	t.Helper()
	rows := []domain.OperatingConversion{}
	for from, id := range series {
		row, err := domain.NewOperatingConversion(from, reporting, id)
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, row)
	}
	return rows
}

type syntheticRate struct {
	from    time.Time
	version string
	rate    string
}

type rateBook struct {
	series map[string][]syntheticRate
}

// syntheticRates 是合成汇率：SGD 那条 12 月 1 日起换了一版。
func syntheticRates() *rateBook {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	return &rateBook{series: map[string][]syntheticRate{
		"SYN-FX-SGD-CNY": {{from: start, version: "v1", rate: "5.30"}, {from: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), version: "v2", rate: "5.35"}},
		"SYN-FX-JPY-CNY": {{from: start, version: "v1", rate: "0.0483"}},
		"SYN-FX-HALF":    {{from: start, version: "v1", rate: "0.5"}},
	}}
}

func (book *rateBook) RateAt(_ context.Context, _ domain.TenantID, series string, at time.Time) (ports.OperatingRate, bool, error) {
	var found *syntheticRate
	for index := range book.series[series] {
		if candidate := book.series[series][index]; !candidate.from.After(at) {
			found = &book.series[series][index]
		}
	}
	if found == nil {
		return ports.OperatingRate{}, false, nil
	}
	return ports.OperatingRate{Series: series, SeriesVersion: found.version, Rate: found.rate}, true, nil
}

func (book *rateBook) MinorScale(currency string) (int, bool) {
	scale, known := map[string]int{"CNY": 2, "SGD": 2, "USD": 2, "EUR": 2, "JPY": 0}[currency]
	return scale, known
}

type forgettingDispositions struct {
	rememberingDispositions
	results *resultStoreDouble
}

// ForgetDirectOperatingAnswer 同真册一样连快照一起撤。
func (book *forgettingDispositions) ForgetDirectOperatingAnswer(_ context.Context, tenant domain.TenantID, scope string, basis domain.OperatingBasis) error {
	book.forgotten++
	for key, record := range book.results.records {
		if record.Key.TenantID == tenant && record.Key.Scope.String() == scope && record.Key.Basis == basis {
			delete(book.results.records, key)
		}
	}
	return nil
}

type recordingRederiveRequests struct {
	tenants []string
	at      []time.Time
}

func (requests *recordingRederiveRequests) RequestDirectOperatingRederive(_ context.Context, tenant domain.TenantID, at time.Time) error {
	requests.tenants = append(requests.tenants, tenant.String())
	requests.at = append(requests.at, at)
	return nil
}

func directAdoptionOf(t *testing.T, estimated, confirmed bool) directAdoption {
	t.Helper()
	adopted, err := domain.NewOperatingBasisAdoption(estimated, confirmed)
	if err != nil {
		t.Fatal(err)
	}
	return directAdoption{adoption: adopted, found: true}
}
