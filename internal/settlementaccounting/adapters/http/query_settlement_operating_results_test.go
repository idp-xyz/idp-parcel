package settlementhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// stubOperatingCatalogue 是经营核算页两本册子的读口替身。
type stubOperatingCatalogue struct {
	parcels      []ports.OperatingParcelRow
	allocations  []ports.CostAllocationCatalogueRow
	facets       cataloguepage.Facets
	err          error
	unconfigured bool
	rederive     *ports.DirectOperatingRederiveStanding

	gotTenant string
	gotLimit  int
	gotQuery  cataloguepage.Query
}

func (stub *stubOperatingCatalogue) ListOperatingParcels(
	_ context.Context, tenant domain.TenantID, _ domain.CustomerVisibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.OperatingParcelRow], error) {
	stub.gotTenant, stub.gotLimit, stub.gotQuery = tenant.String(), limit, query
	return cataloguepage.Result[ports.OperatingParcelRow]{Rows: stub.parcels, Total: int64(len(stub.parcels)), Facets: stub.facets}, stub.err
}

func (stub *stubOperatingCatalogue) ListCostAllocations(
	_ context.Context, tenant domain.TenantID, _ domain.CustomerVisibility, limit int, _ cataloguepage.Query,
) (cataloguepage.Result[ports.CostAllocationCatalogueRow], error) {
	stub.gotTenant, stub.gotLimit = tenant.String(), limit
	return cataloguepage.Result[ports.CostAllocationCatalogueRow]{Rows: stub.allocations, Total: int64(len(stub.allocations))}, stub.err
}

func (stub *stubOperatingCatalogue) OperatingBasisAdoption(
	context.Context, domain.TenantID,
) (ports.OperatingBasisAdoptionAnswer, error) {
	if stub.unconfigured {
		return ports.OperatingBasisAdoptionAnswer{}, stub.err
	}
	return ports.OperatingBasisAdoptionAnswer{Configured: true, Estimated: true, Confirmed: true}, stub.err
}

func (stub *stubOperatingCatalogue) PendingDirectOperatingRederive(
	context.Context, domain.TenantID,
) (ports.DirectOperatingRederiveStanding, bool, error) {
	if stub.rederive == nil {
		return ports.DirectOperatingRederiveStanding{}, false, stub.err
	}
	return *stub.rederive, true, stub.err
}

// parcelsOf 把几份快照各装进一件包裹。
func parcelsOf(results ...ports.OperatingResultCatalogueRow) []ports.OperatingParcelRow {
	parcels := make([]ports.OperatingParcelRow, 0, len(results))
	for _, result := range results {
		parcels = append(parcels, ports.OperatingParcelRow{
			Scope: result.Scope, RecordedAt: result.RecordedAt, Progress: ports.OperatingParcelAnswered,
			Results: []ports.OperatingResultCatalogueRow{result},
		})
	}
	return parcels
}

func operatingEndpoint(register *stubOperatingCatalogue) http.Handler {
	return settlementhttp.NewQuerySettlementOperatingResultsEndpoint(grantedIntake(), register)
}

// Covers: 组成逐项在场不净额 — 增减两向的组成各占一行；毛利照册转写，读口不重算；
// 负毛利（经营损失）仍走同一个键。查询串里自报的租户是集外键，答 400 不带任何行（ADR-0144 决定四）。
func TestOperatingResultQueryTranscribesComponentsWithoutNetting(t *testing.T) {
	register := &stubOperatingCatalogue{
		parcels: parcelsOf(
			ports.OperatingResultCatalogueRow{
				Scope:       "SYN-SCOPE-01",
				Period:      "2026-07",
				Basis:       "CONFIRMED",
				Currency:    "SYN-CUR-01",
				MarginMinor: 30000,
				Version:     "V1",
				AsOf:        catalogueBaseAt,
				RecordedAt:  catalogueBaseAt,
				Components: []ports.OperatingComponentEntry{
					{Source: "SYN-RECEIVABLE-01", Role: "CUSTOMER_OPERATING_RECEIVABLE", Effect: "INCREASES", AmountMinor: 100000},
					{Source: "SYN-PAYABLE-01", Role: "AUDITED_PAYABLE", Effect: "DECREASES", AmountMinor: 80000},
					{Source: "SYN-CREDIT-NOTE-01", Role: "SUPPLIER_CREDIT_NOTE", Effect: "INCREASES", AmountMinor: 10000},
				},
			},
			ports.OperatingResultCatalogueRow{
				Scope:       "SYN-SCOPE-02",
				Period:      "2026-07",
				Basis:       "ESTIMATED",
				Currency:    "SYN-CUR-01",
				MarginMinor: -15000,
				Version:     "V1",
				AsOf:        catalogueBaseAt,
				Corrects:    "SYN-RESULT-PRIOR",
				RecordedAt:  catalogueBaseAt,
				Components: []ports.OperatingComponentEntry{
					{Source: "SYN-EXPECTED-COST-01", Role: "SUPPLIER_EXPECTED_COST", Effect: "DECREASES", AmountMinor: 15000},
				},
			},
		),
	}
	selfReported := serveGet(operatingEndpoint(register), "/settlement-operating-results?registry=operating-result&tenant=TENANT-9")
	assertPageQueryRefused(t, selfReported)
	assertNoOutcome(t, selfReported)
	if register.gotTenant != "" {
		t.Fatalf("自报租户的请求触到了读口：tenant=%q", register.gotTenant)
	}

	response := serveGet(operatingEndpoint(register), "/settlement-operating-results?registry=operating-result")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if register.gotTenant != "TENANT-1" || register.gotLimit != 25 {
		t.Fatalf("读口收到的键走样：tenant=%q limit=%d", register.gotTenant, register.gotLimit)
	}
	var body struct {
		Outcome string `json:"outcome"`
		Parcels []struct {
			Scope   string `json:"scope"`
			Results []struct {
				Scope      string          `json:"scope"`
				Period     string          `json:"period"`
				Basis      string          `json:"basis"`
				Currency   string          `json:"currency"`
				Margin     string          `json:"margin"`
				Version    string          `json:"version"`
				AsOf       string          `json:"asOf"`
				Corrects   string          `json:"corrects"`
				RecordedAt string          `json:"recordedAt"`
				Components json.RawMessage `json:"components"`
			} `json:"results"`
		} `json:"parcels"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "OPERATING_RESULTS_LISTED" || len(body.Parcels) != 2 || len(body.Parcels[0].Results) != 1 || len(body.Parcels[1].Results) != 1 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	result := body.Parcels[0].Results[0]
	if result.Scope != "SYN-SCOPE-01" || result.Period != "2026-07" ||
		result.Basis != "CONFIRMED" || result.Currency != "SYN-CUR-01" ||
		result.Margin != "30000" || result.Version != "V1" ||
		result.AsOf != catalogueBaseAt.Format(time.RFC3339Nano) {
		t.Fatalf("经营结果面转写走样：%+v", result)
	}
	var components []struct {
		Source string `json:"source"`
		Role   string `json:"role"`
		Effect string `json:"effect"`
		Amount string `json:"amount"`
	}
	if err := json.Unmarshal(result.Components, &components); err != nil {
		t.Fatalf("decode components %s: %v", result.Components, err)
	}
	// 三项分别在场：审核应付与贷项按各自方向各计一次，净额会把这条要求抹掉。
	if len(components) != 3 ||
		components[0].Source != "SYN-RECEIVABLE-01" || components[0].Effect != "INCREASES" ||
		components[0].Amount != "100000" ||
		components[1].Source != "SYN-PAYABLE-01" || components[1].Effect != "DECREASES" ||
		components[1].Amount != "80000" ||
		components[2].Source != "SYN-CREDIT-NOTE-01" || components[2].Effect != "INCREASES" ||
		components[2].Amount != "10000" {
		t.Fatalf("组成被净额化或走样：%+v", components)
	}
	// 角色照册透出（ADR-0087 决定三）：哪一项是审核应付、哪一项是贷项，页面从此读得出
	// 而不是按 source 猜——票 04 撤掉经营页四栏正是因为那时只能猜。
	if components[0].Role != "CUSTOMER_OPERATING_RECEIVABLE" ||
		components[1].Role != "AUDITED_PAYABLE" ||
		components[2].Role != "SUPPLIER_CREDIT_NOTE" {
		t.Fatalf("组成项角色透出走样：%+v", components)
	}

	// 负毛利即经营损失，走同一个键——按正负分两键会让「零」落进两键都不占的缝里。
	// 组成不测空数组：库上 operating_result_components_shaped 要求非空数组，这一册
	// 拿不出「零个组成」的行，测一个登记册长不出的状态只会让后来的人以为它能出现。
	loss := body.Parcels[1].Results[0]
	if loss.Margin != "-15000" || loss.Corrects != "SYN-RESULT-PRIOR" {
		t.Fatalf("经营损失行转写走样：%+v", loss)
	}
}

// Covers: 未分摊是第一类结果 — 份额与未分摊余额分别在场；全额未分摊时份额是空数组
// 而不是被凑平的一份。
func TestCostAllocationQueryTranscribesPortionsAndUnallocated(t *testing.T) {
	register := &stubOperatingCatalogue{
		allocations: []ports.CostAllocationCatalogueRow{
			{
				Allocation:       "SYN-ALLOC-SPLIT",
				Side:             ports.SharedPayable,
				Source:           "SYN-COST-01",
				SourceMinor:      90000,
				Currency:         "SYN-CUR-01",
				Rule:             "SYN-RULE-V1",
				UnallocatedMinor: 0,
				Version:          "V1",
				AllocatedAt:      catalogueBaseAt,
				RecordedAt:       catalogueBaseAt,
				Portions: []ports.AllocationPortionEntry{
					{Target: "SYN-TARGET-01", AmountMinor: 60000},
					{Target: "SYN-TARGET-02", AmountMinor: 30000},
				},
			},
			{
				Allocation:       "SYN-ALLOC-NONE",
				Source:           "SYN-COST-02",
				SourceMinor:      50000,
				Currency:         "SYN-CUR-01",
				Rule:             "SYN-RULE-V1",
				UnallocatedMinor: 50000,
				Version:          "V1",
				AllocatedAt:      catalogueBaseAt,
				RecordedAt:       catalogueBaseAt,
			},
		},
	}
	response := serveGet(operatingEndpoint(register), "/settlement-operating-results?registry=cost-allocation")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome     string                       `json:"outcome"`
		Allocations []map[string]json.RawMessage `json:"allocations"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "COST_ALLOCATIONS_LISTED" || len(body.Allocations) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}

	split := body.Allocations[0]
	if string(split["allocation"]) != `"SYN-ALLOC-SPLIT"` ||
		string(split["source"]) != `"SYN-COST-01"` ||
		string(split["side"]) != `"PAYABLE"` || body.Allocations[1]["side"] != nil ||
		string(split["sourceAmount"]) != `"90000"` ||
		string(split["rule"]) != `"SYN-RULE-V1"` ||
		string(split["unallocatedAmount"]) != `"0"` {
		t.Fatalf("分摊面转写走样：%s", response.Body.String())
	}
	var portions []struct {
		Target string `json:"target"`
		Amount string `json:"amount"`
	}
	if err := json.Unmarshal(split["portions"], &portions); err != nil {
		t.Fatalf("decode portions %s: %v", split["portions"], err)
	}
	if len(portions) != 2 ||
		portions[0].Target != "SYN-TARGET-01" || portions[0].Amount != "60000" ||
		portions[1].Target != "SYN-TARGET-02" || portions[1].Amount != "30000" {
		t.Fatalf("份额转写走样：%+v", portions)
	}

	// 全额未分摊：来源金额整笔留在未分摊余额上等新依据，份额是空数组，不折进份额凑平。
	none := body.Allocations[1]
	if string(none["unallocatedAmount"]) != `"50000"` ||
		string(none["sourceAmount"]) != `"50000"` ||
		string(none["portions"]) != "[]" {
		t.Fatalf("全额未分摊走样：%s", response.Body.String())
	}
}

// Covers: 没登记采用不是空的结果列表。已经采用但还没有快照仍是 LISTED 加空数组。
func TestMissingOperatingBasisAdoptionIsNotAnEmptyResultList(t *testing.T) {
	response := serveGet(operatingEndpoint(&stubOperatingCatalogue{unconfigured: true}), "/settlement-operating-results?registry=operating-result")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome string            `json:"outcome"`
		Parcels []json.RawMessage `json:"parcels"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "OPERATING_BASIS_UNCONFIGURED" || body.Parcels == nil || len(body.Parcels) != 0 {
		t.Fatalf("未配置走样：%s", response.Body.String())
	}
}

// Covers: ADR-0077 Decision 四 — 两本册子空册各自是 2xx + 空数组。经营口径的数字造
// 不得（见 spec 事实基线），空册就是空册。
func TestEmptyOperatingRegistersAnswerEmptyArrays(t *testing.T) {
	endpoint := operatingEndpoint(&stubOperatingCatalogue{})
	for registry, key := range map[string]string{
		"operating-result": "parcels",
		"cost-allocation":  "allocations",
	} {
		t.Run(registry, func(t *testing.T) {
			response := serveGet(endpoint, "/settlement-operating-results?registry="+registry)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
			if got := arrayAt(t, response, key); got != "[]" {
				t.Fatalf("空册没有以空数组在场：%s", got)
			}
		})
	}
}

// Covers: ADR-0022/ADR-0029 — 读不回是答案未形成（5xx），不伪装成空册。
func TestFailingOperatingReadsAreNoAnswerRatherThanEmptyRegisters(t *testing.T) {
	endpoint := operatingEndpoint(&stubOperatingCatalogue{err: errors.New("connection refused")})
	for _, registry := range []string{"operating-result", "cost-allocation"} {
		t.Run(registry, func(t *testing.T) {
			response := serveGet(endpoint, "/settlement-operating-results?registry="+registry)
			if response.Code != http.StatusInternalServerError {
				t.Fatalf("status = %d, want %d", response.Code, http.StatusInternalServerError)
			}
			if got := problemCode(t, response); got != "NO_ANSWER_FORMED" {
				t.Fatalf("code = %q, want NO_ANSWER_FORMED", got)
			}
			assertNoOutcome(t, response)
		})
	}
}

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——登了换算或分摊口径之后，重算请求没走完时读口带上
// 记下的时刻与已重算件数；没有请求时不带这一键，页面不出横幅。
func TestOperatingResultsCarryAPendingRederive(t *testing.T) {
	requested := time.Date(2026, 12, 10, 8, 30, 0, 0, time.UTC)
	response := serveGet(operatingEndpoint(&stubOperatingCatalogue{
		rederive: &ports.DirectOperatingRederiveStanding{RequestedAt: requested, Rederived: 37},
	}), "/settlement-operating-results?registry=operating-result")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Rederive *struct {
			RequestedAt string `json:"requestedAt"`
			Rederived   int    `json:"rederived"`
		} `json:"rederive"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Rederive == nil || body.Rederive.RequestedAt != "2026-12-10T08:30:00Z" || body.Rederive.Rederived != 37 {
		t.Fatalf("重算中没带上：%s", response.Body.String())
	}

	quiet := serveGet(operatingEndpoint(&stubOperatingCatalogue{}), "/settlement-operating-results?registry=operating-result")
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(quiet.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	if _, has := raw["rederive"]; has {
		t.Fatalf("没有重算请求不该带 rederive：%s", quiet.Body.String())
	}
}

// Covers: 一件包裹一行——出了的与答不出的在同一行上，没有的那一边是空数组不是缺席；走到哪、各维的件数照读口转写；各筛选维与检索词原样到
// 读口。
func TestOperatingParcelsCarryBothAnswersOnOneRow(t *testing.T) {
	register := &stubOperatingCatalogue{
		parcels: []ports.OperatingParcelRow{{
			Scope: "SYN-PARCEL-A", RecordedAt: catalogueBaseAt, Progress: ports.OperatingParcelToFix,
			Dispositions: []ports.DirectOperatingDispositionRecord{{
				Scope: "SYN-PARCEL-A", Basis: "CONFIRMED", Disposition: "INCOMPLETE_COST", Reason: "SEGMENT_UNCOMMISSIONED",
				Segments: []ports.SegmentGap{{Segment: "SYN-SEG-01", Reason: "SEGMENT_UNCOMMISSIONED"}}, RecordedAt: catalogueBaseAt,
			}},
		}},
		facets: cataloguepage.Facets{"progress": {{Value: "TO_FIX", Count: 1}}},
	}
	response := serveGet(operatingEndpoint(register),
		"/settlement-operating-results?registry=operating-result&scope=SYN-PARCEL-B&scope=SYN-PARCEL-A&progress=TO_FIX&loss=true&reason=NOT_FINAL&margin=false&customer=SYN-ACCT-01&q=SYN-PARCEL&sort=-scope")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Parcels []struct {
			Scope        string            `json:"scope"`
			RecordedAt   string            `json:"recordedAt"`
			Progress     string            `json:"progress"`
			Results      []json.RawMessage `json:"results"`
			Dispositions []struct {
				Basis    string `json:"basis"`
				Reason   string `json:"reason"`
				Segments []struct {
					Segment string `json:"segment"`
				} `json:"segments"`
			} `json:"dispositions"`
		} `json:"parcels"`
		Facets map[string][]cataloguepage.FacetCount `json:"facets"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Parcels) != 1 {
		t.Fatalf("包裹走样：%s", response.Body.String())
	}
	parcel := body.Parcels[0]
	if parcel.Scope != "SYN-PARCEL-A" || parcel.RecordedAt != catalogueBaseAt.Format(time.RFC3339Nano) || parcel.Progress != "TO_FIX" ||
		parcel.Results == nil || len(parcel.Results) != 0 || len(parcel.Dispositions) != 1 ||
		parcel.Dispositions[0].Basis != "CONFIRMED" || parcel.Dispositions[0].Reason != "SEGMENT_UNCOMMISSIONED" ||
		len(parcel.Dispositions[0].Segments) != 1 || parcel.Dispositions[0].Segments[0].Segment != "SYN-SEG-01" {
		t.Fatalf("包裹走样：%s", response.Body.String())
	}
	if counts := body.Facets["progress"]; len(counts) != 1 || counts[0].Value != "TO_FIX" || counts[0].Count != 1 {
		t.Fatalf("件数走样：%s", response.Body.String())
	}
	got := register.gotQuery
	for dimension, want := range map[string]string{
		"scope": "SYN-PARCEL-A,SYN-PARCEL-B", "progress": "TO_FIX", "loss": "true", "reason": "NOT_FINAL", "margin": "false", "customer": "SYN-ACCT-01",
	} {
		if strings.Join(got.Filters[dimension], ",") != want {
			t.Fatalf("筛选维 %s 到读口是 %v，要 %s", dimension, got.Filters[dimension], want)
		}
	}
	if got.Keyword != "SYN-PARCEL" || got.Sort != (cataloguepage.Sort{Field: "scope", Descending: true}) {
		t.Fatalf("检索词与排序走样：%+v", got)
	}
}

// 组成项上认它用的几格照读口转写；读口没查到的整键缺席，页面据此退回只显来源标识。
func TestOperatingComponentsCarryWhatTheyAreFor(t *testing.T) {
	register := &stubOperatingCatalogue{parcels: parcelsOf(ports.OperatingResultCatalogueRow{
		Scope: "SYN-SCOPE-01", Period: "2026-07", Basis: "ESTIMATED", Currency: "SYN-CUR-01", MarginMinor: 100,
		Version: "V1", AsOf: catalogueBaseAt, RecordedAt: catalogueBaseAt,
		Components: []ports.OperatingComponentEntry{
			{Source: "SYN-CHARGE-01", Role: "CUSTOMER_ESTIMATE", Effect: "INCREASES", AmountMinor: 300, FeeItem: "SYN-FEE-ITEM-FREIGHT"},
			{Source: "SYN-COST-01", Role: "SUPPLIER_EXPECTED_COST", Effect: "DECREASES", AmountMinor: 150,
				Supplier: "SYN-PARTY-CARRIER", FeeItem: "SYN-FEE-ITEM-TRUNK-COST", Segment: "SYN-SEG-01"},
			{Source: "SYN-COST-02", Role: "SUPPLIER_EXPECTED_COST", Effect: "DECREASES", AmountMinor: 50,
				Supplier: "SYN-PARTY-BROKER", Declaration: "SYN-DU-01"},
		},
	})}
	response := serveGet(operatingEndpoint(register), "/settlement-operating-results?registry=operating-result")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Parcels []struct {
			Results []struct {
				Components []map[string]any `json:"components"`
			} `json:"results"`
		} `json:"parcels"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	components := body.Parcels[0].Results[0].Components
	if components[0]["feeItem"] != "SYN-FEE-ITEM-FREIGHT" || components[0]["supplier"] != nil || components[0]["segment"] != nil {
		t.Fatalf("客户费用一项走样：%v", components[0])
	}
	if components[1]["supplier"] != "SYN-PARTY-CARRIER" || components[1]["feeItem"] != "SYN-FEE-ITEM-TRUNK-COST" ||
		components[1]["segment"] != "SYN-SEG-01" || components[1]["declaration"] != nil {
		t.Fatalf("运输成本一项走样：%v", components[1])
	}
	if components[2]["declaration"] != "SYN-DU-01" || components[2]["feeItem"] != nil {
		t.Fatalf("报关成本一项走样：%v", components[2])
	}
}
