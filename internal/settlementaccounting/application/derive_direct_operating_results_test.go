package application_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func TestDirectOperatingResultsUseTheExistingDerive(t *testing.T) {
	tenant := directTenant(t)
	parcel := directParcel(t, "parcel-1")
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
		parcel.String(): {
			ServiceForm: ports.ServiceFormLabelChannel,
			Estimates: []ports.DirectAmount{
				{Source: "charge-1", Currency: "CNY", AmountMinor: 10000},
			},
			ExpectedCosts: []ports.DirectAmount{
				{Source: "cost-v1", Currency: "CNY", AmountMinor: 4000},
			},
			Receivables: []ports.DirectAmount{
				{Source: "charge-1", Currency: "CNY", AmountMinor: 10000},
			},
			Payables: []ports.DirectAmount{
				{Source: "payable-1", Currency: "CNY", AmountMinor: 4500},
			},
			Credits: []ports.DirectAmount{
				{Source: "credit-1@v1", Currency: "CNY", AmountMinor: 500},
			},
		},
	}}
	handler, results, dispositions := directHandler(t, facts, true, true)

	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatalf("派生：%v", err)
	}
	if results.saves != 2 {
		t.Fatalf("两种口径应各派生一次，saves=%d", results.saves)
	}
	estimated := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis)
	_, margin := estimated.Result.Margin()
	if margin != 6000 || len(estimated.Result.Components()) != 2 {
		t.Fatalf("预估毛利或组成 = %d / %d", margin, len(estimated.Result.Components()))
	}
	confirmed := directStored(t, results, tenant, parcel.String(), domain.ConfirmedBasis)
	_, margin = confirmed.Result.Margin()
	if margin != 6000 || len(confirmed.Result.Components()) != 3 {
		t.Fatalf("已确认毛利应是应收减应付再加贷项，margin=%d components=%d", margin, len(confirmed.Result.Components()))
	}
	if dispositions.cleared != 2 {
		t.Fatalf("派生成功应撤下答不出的答案，cleared=%d", dispositions.cleared)
	}

	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatalf("同内容再来：%v", err)
	}
	if results.saves != 2 {
		t.Fatalf("同内容不应再写一份快照，saves=%d", results.saves)
	}

	facts.byParcel[parcel.String()].ExpectedCosts[0].AmountMinor = 7000
	facts.byParcel[parcel.String()].ExpectedCosts[0].Source = "cost-v2"
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatalf("重派生：%v", err)
	}
	revised := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis)
	corrects, ok := revised.Result.Corrects()
	_, margin = revised.Result.Margin()
	if !ok || corrects != estimated.Result.Version() || margin != 3000 || revised.Result.AsOf() != estimated.Result.AsOf() {
		t.Fatalf("新版本应回指原截点且原截至时点还在：corrects=%s ok=%v margin=%d asOf=%s", corrects, ok, margin, revised.Result.AsOf())
	}
}

func TestDirectOperatingResultsDoNotInventAMargin(t *testing.T) {
	tenant := directTenant(t)
	parcel := directParcel(t, "parcel-1")
	customer := []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 10000}}

	t.Run("没采用", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {ServiceForm: ports.ServiceFormLabelChannel, Estimates: customer, ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "CNY", AmountMinor: 1}}},
		}}
		handler, results, dispositions := directHandler(t, facts, false, false)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.saved != "" {
			t.Fatalf("没采用仍写了答案 saves=%d disposition=%s", results.saves, dispositions.saved)
		}
	})

	t.Run("只有客户侧", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {ServiceForm: ports.ServiceFormLabelChannel, Estimates: customer, Receivables: customer},
		}}
		handler, results, dispositions := directHandler(t, facts, true, true)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.saved != application.DirectOperatingIndeterminate.String() {
			t.Fatalf("只有客户侧应判不出且不出毛利，saves=%d disposition=%s", results.saves, dispositions.saved)
		}
	})

	t.Run("网络服务包裹还没终局", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm:   ports.ServiceFormNetworkService,
				Estimates:     customer,
				ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "CNY", AmountMinor: 1000}},
				Receivables:   customer,
				Payables:      []ports.DirectAmount{{Source: "payable", Currency: "CNY", AmountMinor: 1000}},
			},
		}}
		handler, results, dispositions := directHandler(t, facts, true, true)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.saved != application.DirectOperatingIncompleteCost.String() ||
			dispositions.reasons[domain.EstimatedBasis] != string(application.DirectReasonNotFinal) {
			t.Fatalf("没终局的网络服务包裹应成本不全、原因是没终局，saves=%d disposition=%s reasons=%v", results.saves, dispositions.saved, dispositions.reasons)
		}
	})

	t.Run("网络服务包裹终局了、各段都到齐", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm: ports.ServiceFormNetworkService, Finalized: true,
				Estimates: customer,
				ExpectedCosts: []ports.DirectAmount{
					{Source: "trunk", Currency: "CNY", AmountMinor: 2700}, {Source: "last-mile", Currency: "CNY", AmountMinor: 3000},
				},
				Receivables: customer,
				Payables: []ports.DirectAmount{
					{Source: "pay-trunk", Currency: "CNY", AmountMinor: 2700}, {Source: "pay-last-mile", Currency: "CNY", AmountMinor: 3100},
				},
			},
		}}
		handler, results, _ := directHandler(t, facts, true, true)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		_, estimated := directStored(t, results, tenant, parcel.String(), domain.EstimatedBasis).Result.Margin()
		_, confirmed := directStored(t, results, tenant, parcel.String(), domain.ConfirmedBasis).Result.Margin()
		if estimated != 4300 || confirmed != 4200 {
			t.Fatalf("网络服务包裹应减各段之和：预估 %d 已确认 %d", estimated, confirmed)
		}
	})

	t.Run("有一段的评价还停着", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm: ports.ServiceFormLabelChannel,
				UnformedSupplierCosts: []ports.UnformedOccurrence{
					{Occurrence: "SYN-TCO-01", Version: "V1", Segment: "SYN-SEG-LH"},
					{Occurrence: "SYN-TCO-02", Version: "V1"},
				},
				Estimates: customer, ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "CNY", AmountMinor: 1000}},
			},
		}}
		handler, results, dispositions := directHandler(t, facts, true, false)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.reasons[domain.EstimatedBasis] != string(application.DirectReasonSupplierCostUnformed) {
			t.Fatalf("有一段成本没形成应成本不全，saves=%d reasons=%v", results.saves, dispositions.reasons)
		}
		// 点名停着的发生项与它计的段，页面照名字指去「待处理」；订舱一类的发生项没有段。
		want := []ports.SegmentGap{
			{Segment: "SYN-SEG-LH", Reason: string(application.DirectReasonSupplierCostUnformed), Occurrence: "SYN-TCO-01"},
			{Reason: string(application.DirectReasonSupplierCostUnformed), Occurrence: "SYN-TCO-02"},
		}
		if !reflect.DeepEqual(dispositions.segments, want) {
			t.Fatalf("点名 = %+v\nwant %+v", dispositions.segments, want)
		}
	})

	t.Run("有一段还没审出应付", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm: ports.ServiceFormLabelChannel, UnauditedSupplierCost: true,
				Estimates: customer, ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "CNY", AmountMinor: 1000}},
				Receivables: customer, Payables: []ports.DirectAmount{{Source: "payable", Currency: "CNY", AmountMinor: 1000}},
			},
		}}
		handler, results, dispositions := directHandler(t, facts, true, true)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 1 || dispositions.reasons[domain.ConfirmedBasis] != string(application.DirectReasonSupplierCostUnaudited) {
			t.Fatalf("预估照出、已确认等账单，saves=%d reasons=%v", results.saves, dispositions.reasons)
		}
	})

	// 已确认口径一笔审核应付都还没有、预期成本已形成：是等账单，答成本不全，不答判不出（租户验收 14.18）。
	t.Run("一笔应付都还没审出", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm: ports.ServiceFormLabelChannel, UnauditedSupplierCost: true,
				Estimates: customer, ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "CNY", AmountMinor: 1000}},
				Receivables: customer,
			},
		}}
		handler, results, dispositions := directHandler(t, facts, true, true)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 1 || dispositions.reasons[domain.ConfirmedBasis] != string(application.DirectReasonSupplierCostUnaudited) {
			t.Fatalf("预估照出、已确认应成本不全等账单，saves=%d reasons=%v", results.saves, dispositions.reasons)
		}
	})

	// 预估口径评价已发起、一笔预期成本都还没形成：是等评价，答成本不全。
	t.Run("一笔预期成本都还没形成", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {ServiceForm: ports.ServiceFormLabelChannel, UnformedSupplierCosts: []ports.UnformedOccurrence{{Occurrence: "SYN-TCO-01", Version: "V1"}}, Estimates: customer},
		}}
		handler, results, dispositions := directHandler(t, facts, true, false)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.reasons[domain.EstimatedBasis] != string(application.DirectReasonSupplierCostUnformed) {
			t.Fatalf("评价已发起还没成本应成本不全，saves=%d reasons=%v", results.saves, dispositions.reasons)
		}
	})

	t.Run("币种不同", func(t *testing.T) {
		facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
			parcel.String(): {
				ServiceForm:   ports.ServiceFormLabelChannel,
				Estimates:     customer,
				ExpectedCosts: []ports.DirectAmount{{Source: "cost", Currency: "USD", AmountMinor: 1000}},
			},
		}}
		handler, results, dispositions := directHandler(t, facts, true, false)
		if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
			t.Fatal(err)
		}
		if results.saves != 0 || dispositions.saved != application.DirectOperatingPendingJudgment.String() {
			t.Fatalf("币种不同应待判断，saves=%d disposition=%s", results.saves, dispositions.saved)
		}
	})
}

func TestDirectOperatingResultsStayIncompleteWhenCostCannotBeAttributed(t *testing.T) {
	tenant := directTenant(t)
	parcel := directParcel(t, "parcel-1")
	paired := ports.ParcelDirectFacts{
		ServiceForm: ports.ServiceFormLabelChannel,
		Estimates: []ports.DirectAmount{
			{Source: "charge-1", Currency: "CNY", AmountMinor: 10000},
		},
		ExpectedCosts: []ports.DirectAmount{
			{Source: "cost-v1", Currency: "CNY", AmountMinor: 4000},
		},
		Receivables: []ports.DirectAmount{
			{Source: "charge-1", Currency: "CNY", AmountMinor: 10000},
		},
		Payables: []ports.DirectAmount{
			{Source: "payable-1", Currency: "CNY", AmountMinor: 4500},
		},
	}
	for _, tc := range []struct {
		name  string
		alter func(*ports.ParcelDirectFacts)
	}{
		{name: "共享成本没装分摊", alter: func(facts *ports.ParcelDirectFacts) {
			members := []string{"parcel-1", "parcel-2"}
			facts.Shared = []ports.SharedAmount{
				{Side: ports.SharedExpectedCost, Source: "cost-shared", Currency: "CNY", AmountMinor: 3000, FeeItem: "SYN-FEE-FREIGHT", Members: members},
				{Side: ports.SharedPayable, Source: "payable-shared", Currency: "CNY", AmountMinor: 3000, FeeItem: "SYN-FEE-FREIGHT", Members: members},
			}
		}},
		{name: "服务形态不可观察", alter: func(facts *ports.ParcelDirectFacts) { facts.ServiceForm = "" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			facts := paired
			tc.alter(&facts)
			handler, results, dispositions := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
				parcel.String(): facts,
			}}, true, true)
			if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
				t.Fatal(err)
			}
			if results.saves != 0 || len(results.records) != 0 || dispositions.saved != application.DirectOperatingIncompleteCost.String() {
				t.Fatalf("%s 应成本不全且不出毛利，saves=%d records=%d disposition=%s", tc.name, results.saves, len(results.records), dispositions.saved)
			}
		})
	}
}

func TestDirectOperatingResultsDoNotTreatSupplierAloneAsAMargin(t *testing.T) {
	tenant := directTenant(t)
	parcel := directParcel(t, "parcel-1")
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
		parcel.String(): {
			ServiceForm:   ports.ServiceFormLabelChannel,
			ExpectedCosts: []ports.DirectAmount{{Source: "cost-v1", Currency: "CNY", AmountMinor: 4000}},
			Payables:      []ports.DirectAmount{{Source: "payable-1", Currency: "CNY", AmountMinor: 4500}},
		},
	}}
	handler, results, dispositions := directHandler(t, facts, true, true)
	if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
		t.Fatal(err)
	}
	if results.saves != 0 || len(results.records) != 0 || dispositions.saved != application.DirectOperatingIndeterminate.String() {
		t.Fatalf("只有供应商侧应判不出且不出毛利，saves=%d records=%d disposition=%s", results.saves, len(results.records), dispositions.saved)
	}
}

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——已确认口径把一件上的审核应付与贷项逐笔各计一次、
// 相加，不因多于一笔答待判断：基础运费与承运商事后调整各成一笔应付时毛利减去两笔之和，多笔贷项各加回一次。
func TestConfirmedBasisSumsEveryPayableAndCreditOnTheParcel(t *testing.T) {
	tenant := directTenant(t)
	parcel := directParcel(t, "parcel-1")
	receivable := []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 10000}}
	for _, tc := range []struct {
		name       string
		payables   []ports.DirectAmount
		credits    []ports.DirectAmount
		margin     int64
		components int
	}{
		{
			name: "基础运费与承运商调整各一笔应付",
			payables: []ports.DirectAmount{
				{Source: "payable-1", Currency: "CNY", AmountMinor: 4500},
				{Source: "payable-2", Currency: "CNY", AmountMinor: 1500},
			},
			margin: 4000, components: 3,
		},
		{
			name: "两笔贷项",
			payables: []ports.DirectAmount{
				{Source: "payable-1", Currency: "CNY", AmountMinor: 4500},
			},
			credits: []ports.DirectAmount{
				{Source: "credit-1@v1", Currency: "CNY", AmountMinor: 500},
				{Source: "credit-2@v1", Currency: "CNY", AmountMinor: 200},
			},
			margin: 6200, components: 4,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler, results, dispositions := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{
				parcel.String(): {
					ServiceForm: ports.ServiceFormLabelChannel,
					Receivables: receivable,
					Payables:    tc.payables,
					Credits:     tc.credits,
				},
			}}, false, true)
			if err := handler.AfterParcel(context.Background(), tenant, parcel); err != nil {
				t.Fatalf("%s 派生失败：%v", tc.name, err)
			}
			if results.saves != 1 || dispositions.saved != "" {
				t.Fatalf("%s 应出一份已确认结果，saves=%d disposition=%s", tc.name, results.saves, dispositions.saved)
			}
			stored := directStored(t, results, tenant, parcel.String(), domain.ConfirmedBasis)
			_, margin := stored.Result.Margin()
			if stored.Result.Period().String() != "DIRECT" || margin != tc.margin || len(stored.Result.Components()) != tc.components {
				t.Fatalf("%s：period=%s margin=%d components=%d", tc.name, stored.Result.Period(), margin, len(stored.Result.Components()))
			}
		})
	}
}

func TestDirectOperatingDispositionNamesEveryNonZeroValue(t *testing.T) {
	for _, disposition := range []application.DirectOperatingDisposition{
		application.DirectOperatingIndeterminate,
		application.DirectOperatingIncompleteCost,
		application.DirectOperatingPendingJudgment,
	} {
		if disposition.String() == "" {
			t.Fatalf("%d 没有词", disposition)
		}
	}
	if application.DirectOperatingDispositionInvalid.String() != "" {
		t.Fatal("零值应没有词")
	}
}

type directClock struct{ at time.Time }

func (clock directClock) Now() time.Time { return clock.at }

type directAdoption struct {
	adoption domain.OperatingBasisAdoption
	found    bool
}

func (book directAdoption) FindOperatingBasisAdoption(context.Context, domain.TenantID) (domain.OperatingBasisAdoption, bool, error) {
	return book.adoption, book.found, nil
}

func (book directAdoption) SaveOperatingBasisAdoption(context.Context, domain.TenantID, domain.OperatingBasisAdoption, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return 0, nil
}

type directFacts struct {
	byParcel map[string]ports.ParcelDirectFacts
}

func (facts *directFacts) LoadParcelDirectFacts(_ context.Context, _ domain.TenantID, parcel domain.ParcelReference) (ports.ParcelDirectFacts, error) {
	return facts.byParcel[parcel.String()], nil
}

func (facts *directFacts) CustomerAmounts(_ context.Context, _ domain.TenantID, parcel domain.ParcelReference, confirmed bool) ([]ports.DirectAmount, error) {
	if confirmed {
		return facts.byParcel[parcel.String()].Receivables, nil
	}
	return facts.byParcel[parcel.String()].Estimates, nil
}

func (facts *directFacts) ParcelsOfCharge(context.Context, domain.TenantID, domain.CustomerChargeID) ([]domain.ParcelReference, error) {
	return nil, nil
}

func (facts *directFacts) ParcelsOfOccurrence(context.Context, domain.TenantID, domain.ChargeOccurrenceID, domain.OccurrenceVersion) ([]domain.ParcelReference, error) {
	return nil, nil
}

func (facts *directFacts) ParcelsOfPayable(context.Context, domain.TenantID, domain.PayableID) ([]domain.ParcelReference, error) {
	return nil, nil
}

type directDispositions struct {
	saved     string
	reasons   map[domain.OperatingBasis]string
	cleared   int
	forgotten int
}

func (book *directDispositions) SaveDirectOperatingDisposition(context.Context, domain.TenantID, string, domain.OperatingBasis, string, string, []ports.SegmentGap, time.Time) error {
	book.saved = book.saved + " " // keep last below
	return nil
}

func (book *directDispositions) SaveDirectOperatingDispositionLast(disposition string) {
	book.saved = disposition
}

func (book *directDispositions) ClearDirectOperatingDisposition(context.Context, domain.TenantID, string, domain.OperatingBasis) error {
	book.cleared++
	return nil
}

func (book *directDispositions) ForgetDirectOperatingAnswer(context.Context, domain.TenantID, string, domain.OperatingBasis) error {
	book.forgotten++
	return nil
}

type rememberingDispositions struct {
	directDispositions
	segments []ports.SegmentGap
}

func (book *rememberingDispositions) SaveDirectOperatingDisposition(_ context.Context, _ domain.TenantID, _ string, basis domain.OperatingBasis, disposition, reason string, segments []ports.SegmentGap, _ time.Time) error {
	book.saved = disposition
	book.segments = segments
	if book.reasons == nil {
		book.reasons = map[domain.OperatingBasis]string{}
	}
	book.reasons[basis] = reason
	return nil
}

func directHandler(t *testing.T, facts *directFacts, estimated, confirmed bool) (*application.DeriveDirectOperatingResultsHandler, *resultStoreDouble, *rememberingDispositions) {
	t.Helper()
	adoption := directAdoption{}
	if estimated || confirmed {
		adopted, err := domain.NewOperatingBasisAdoption(estimated, confirmed)
		if err != nil {
			t.Fatal(err)
		}
		adoption = directAdoption{adoption: adopted, found: true}
	}
	results := newResultStore()
	dispositions := &rememberingDispositions{}
	handler, err := application.NewDeriveDirectOperatingResultsHandler(application.DeriveDirectOperatingResultsDeps{
		Adoptions:    adoption,
		Facts:        facts,
		Dispositions: dispositions,
		Results:      results,
		Allocate: application.NewAllocateCostsHandler(application.AllocateCostsDeps{
			Allocations: newAllocationStore(), Results: results, Downstream: &operatingHandoffDouble{}, Clock: directClock{at: operatingAsOf},
		}),
		Clock: directClock{at: operatingAsOf},
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler, results, dispositions
}

func directTenant(t *testing.T) domain.TenantID {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-direct")
	if err != nil {
		t.Fatal(err)
	}
	return tenant
}

func directParcel(t *testing.T, value string) domain.ParcelReference {
	t.Helper()
	parcel, err := domain.NewParcelReference(value)
	if err != nil {
		t.Fatal(err)
	}
	return parcel
}

func directStored(t *testing.T, results *resultStoreDouble, tenant domain.TenantID, scope string, basis domain.OperatingBasis) ports.OperatingResultRecord {
	t.Helper()
	scopeRef, err := domain.NewOperatingScopeReference(scope)
	if err != nil {
		t.Fatal(err)
	}
	period, err := domain.NewBillingPeriodReference("DIRECT")
	if err != nil {
		t.Fatal(err)
	}
	record, found := results.records[resultStoreKey(ports.OperatingResultKey{TenantID: tenant, Scope: scopeRef, Period: period, Basis: basis})]
	if !found {
		t.Fatalf("没有 %s 的快照", basis)
	}
	return record
}
