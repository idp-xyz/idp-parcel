package settlementhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// oneCustomer 是只看得见 SYN-ACCOUNT-01 的查阅方。
var oneCustomer = domain.NewCustomerVisibility(false, []string{"SYN-ACCOUNT-01"})

type narrowedAuthenticator struct{ visible domain.CustomerVisibility }

func (fake narrowedAuthenticator) AuthenticateOperatorDecision(ctx context.Context, bearerToken string, decision settlementhttp.OperatorDecision) (settlementhttp.OperatorIdentity, error) {
	operator, err := decisionAuthenticator{}.AuthenticateOperatorDecision(ctx, bearerToken, decision)
	operator.Customers = fake.visible
	return operator, err
}

type customerObjectsDouble struct {
	visible bool
	err     error
	asked   []ports.CustomerObject
}

func (double *customerObjectsDouble) CustomerObjectsVisible(_ context.Context, _ domain.TenantID, _ domain.CustomerVisibility, objects []ports.CustomerObject) (bool, error) {
	double.asked = objects
	return double.visible, double.err
}

// Covers: 只看得见一部分客户的人办客户一侧的账——命令指名的每个对象都拿去问归属；看不见答 404 一个码，归属读不出不放行；没装归属
// 读口也不放行；看得见全部客户的不问。
func TestDecisionsOnCustomerObjectsAskWhoseTheyAre(t *testing.T) {
	object := func(kind ports.CustomerObjectKind, reference string) ports.CustomerObject {
		return ports.CustomerObject{Kind: kind, Reference: reference}
	}
	proposed := func(kind ports.CustomerObjectKind, reference string) ports.CustomerObject {
		return ports.CustomerObject{Kind: kind, Reference: reference, Proposed: true}
	}
	cases := []struct {
		name, body string
		intake     func(*settlementhttp.OperatorDecisionIntake, *http.Request) error
		want       []ports.CustomerObject
	}{
		{"确认费用", `{"charge":"SYN-CHG-01"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeChargeConfirmation(context.Background(), request)
				return err
			}, []ports.CustomerObject{object(ports.CustomerObjectCharge, "SYN-CHG-01")}},
		{"作废对账单", `{"statement":"SYN-STMT-01","basis":"SYN-BASIS"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeStatementVoid(context.Background(), request)
				return err
			}, []ports.CustomerObject{object(ports.CustomerObjectStatement, "SYN-STMT-01")}},
		{"后到费用", `{"inclusion":"SYN-INC-01","statement":"SYN-STMT-01","charge":"SYN-CHG-01"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeLateChargeInclusion(context.Background(), request)
				return err
			}, []ports.CustomerObject{proposed(ports.CustomerObjectInclusion, "SYN-INC-01"), object(ports.CustomerObjectStatement, "SYN-STMT-01"), object(ports.CustomerObjectCharge, "SYN-CHG-01")}},
		{"调整纳入", `{"inclusion":"SYN-INC-01","statement":"SYN-STMT-01","adjustment":"SYN-ADJ-01"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeAdjustmentInclusion(context.Background(), request)
				return err
			}, []ports.CustomerObject{proposed(ports.CustomerObjectInclusion, "SYN-INC-01"), object(ports.CustomerObjectStatement, "SYN-STMT-01"), object(ports.CustomerObjectAdjustment, "SYN-ADJ-01")}},
		{"资金映射", `{"mappingRef":"SYN-MAP-01","factRef":"SYN-FACT-01","targetKind":"STATEMENT","targetRef":"SYN-STMT-01","basis":"SYN-SLIP","mappedAt":"2026-12-09T10:00:00+08:00"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeFundsMapping(context.Background(), request)
				return err
			}, []ports.CustomerObject{proposed(ports.CustomerObjectFundsMapping, "SYN-MAP-01"), object(ports.CustomerObjectFundsFact, "SYN-FACT-01"), object(ports.CustomerObjectStatement, "SYN-STMT-01")}},
		{"映射到应付", `{"mappingRef":"SYN-MAP-01","factRef":"SYN-FACT-01","targetKind":"PAYABLE","targetRef":"SYN-PAY-01","basis":"SYN-SLIP","mappedAt":"2026-12-09T10:00:00+08:00"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeFundsMapping(context.Background(), request)
				return err
			}, []ports.CustomerObject{proposed(ports.CustomerObjectFundsMapping, "SYN-MAP-01"), object(ports.CustomerObjectFundsFact, "SYN-FACT-01")}},
		{"核销", `{"applicationRef":"SYN-APP-01","factRef":"SYN-FACT-01","targetCurrency":"CNY","mappingRefs":["SYN-MAP-01"],"allocations":[{"mappingRef":"SYN-MAP-01","targetKind":"STATEMENT","targetRef":"SYN-STMT-01","direction":"DEBIT","amountMinor":18200}],"basis":"SYN-SLIP","appliedAt":"2026-12-09T10:05:00+08:00"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeFundsApplication(context.Background(), request)
				return err
			}, []ports.CustomerObject{proposed(ports.CustomerObjectFundsApplication, "SYN-APP-01"), object(ports.CustomerObjectFundsFact, "SYN-FACT-01"), object(ports.CustomerObjectFundsMapping, "SYN-MAP-01"), object(ports.CustomerObjectStatement, "SYN-STMT-01")}},
		{"撤销核销", `{"applicationRef":"SYN-APP-01","basis":"SYN-NOTE","reversedAt":"2026-12-09T11:00:00+08:00"}`,
			func(intake *settlementhttp.OperatorDecisionIntake, request *http.Request) error {
				_, err := intake.IntakeFundsApplicationReversal(context.Background(), request)
				return err
			}, []ports.CustomerObject{object(ports.CustomerObjectFundsApplication, "SYN-APP-01")}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			narrowed := operatorDecisionIntakeForTest(t, narrowedAuthenticator{visible: oneCustomer})
			double := &customerObjectsDouble{visible: true}
			if err := testCase.intake(narrowed.WithCustomerObjects(double), commandRequest(testCase.body)); err != nil {
				t.Fatalf("看得见的：%v", err)
			}
			if !slices.Equal(double.asked, testCase.want) {
				t.Fatalf("问的对象 = %+v，要 %+v", double.asked, testCase.want)
			}
			double.visible = false
			if err := testCase.intake(narrowed.WithCustomerObjects(double), commandRequest(testCase.body)); !errors.Is(err, settlementhttp.ErrCustomerObjectNotVisible) {
				t.Fatalf("看不见的：%v", err)
			}
			double.visible, double.err = true, errors.New("库读不动")
			if err := testCase.intake(narrowed.WithCustomerObjects(double), commandRequest(testCase.body)); err == nil || errors.Is(err, settlementhttp.ErrCustomerObjectNotVisible) {
				t.Fatalf("归属读不出：%v", err)
			}
			if err := testCase.intake(narrowed, commandRequest(testCase.body)); err == nil {
				t.Fatal("没装归属读口却放行了")
			}
			if err := testCase.intake(operatorDecisionIntakeForTest(t, decisionAuthenticator{}), commandRequest(testCase.body)); err != nil {
				t.Fatalf("看得见全部客户的：%v", err)
			}
		})
	}
}

// Covers: 看不见的对象在口上答 404 `CUSTOMER_OBJECT_NOT_VISIBLE`；记账凭证切不开客户，看不全的人读与办都答 403
// `EVERY_CUSTOMER_REQUIRED`，不答空表。
func TestWhatANarrowedOperatorIsTold(t *testing.T) {
	narrowed := operatorDecisionIntakeForTest(t, narrowedAuthenticator{visible: oneCustomer})
	desk := syntheticVoucherDesk(t)
	expect := func(what string, response *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if response.Code != status || problemCode(t, response) != code {
			t.Errorf("%s = %d %s，要 %d %s", what, response.Code, response.Body.String(), status, code)
		}
	}
	post := func(endpoint http.Handler, body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, commandRequest(body))
		return response
	}

	expect("作废看不见的单", post(settlementhttp.NewVoidStatementEndpoint(narrowed.WithCustomerObjects(&customerObjectsDouble{}), struct {
		settlementhttp.StatementFollowUp
	}{}), `{"statement":"SYN-STMT-02","basis":"SYN-BASIS"}`),
		http.StatusNotFound, "CUSTOMER_OBJECT_NOT_VISIBLE")
	expect("生成凭证", post(settlementhttp.NewGenerateVouchersEndpoint(narrowed, desk), `{"legalEntity":"SYN-LE-01","period":"2026-12","firstNumber":3,"digest":"SYN-DIGEST"}`),
		http.StatusForbidden, "EVERY_CUSTOMER_REQUIRED")
	expect("登记已入账", post(settlementhttp.NewDecideVoucherBatchEndpoint(narrowed, settlementhttp.OperatorDecisionVoucherPostingConfirmation, desk.ConfirmPosting), `{"batch":"SYN-LE-01/2026-12/1"}`),
		http.StatusForbidden, "EVERY_CUSTOMER_REQUIRED")
	if desk.did != "" {
		t.Errorf("看不全客户的人办到了 %s", desk.did)
	}

	reading := grantedIntake()
	reading.visible = &oneCustomer
	for path, endpoint := range map[string]http.Handler{
		"/settlement-voucher-preview?legalEntity=SYN-LE-01&period=2026-12": settlementhttp.NewPreviewVouchersEndpoint(reading, desk),
		"/settlement-voucher-batches?legalEntity=SYN-LE-01":                settlementhttp.NewQueryVoucherBatchesEndpoint(reading, desk),
		"/settlement-voucher-sources?reference=SYN":                        settlementhttp.NewQueryVoucherSourcesEndpoint(reading, desk),
		"/settlement-vouchers?batch=SYN-LE-01/2026-12/1":                   settlementhttp.NewQueryVouchersEndpoint(reading, desk),
		"/settlement-voucher-file?batch=SYN-LE-01/2026-12/1":               settlementhttp.NewDownloadVouchersEndpoint(reading, desk),
	} {
		expect(path, serveGet(endpoint, path), http.StatusForbidden, "EVERY_CUSTOMER_REQUIRED")
	}
}

// Covers: 续办点名一件包裹要看得见那家客户；点名发生项的是供应商一侧，不问。
func TestResumingAParcelsEvaluationNeedsItsCustomerVisible(t *testing.T) {
	registry, err := settlementhttp.NewOperatorRegistryIntake(registryAuthenticator{narrowed: true})
	if err != nil {
		t.Fatal(err)
	}
	double := &customerObjectsDouble{}
	if _, err := registry.WithCustomerObjects(double).IntakeEvaluationResume(t.Context(), commandRequest(sellResume)); !errors.Is(err, settlementhttp.ErrCustomerObjectNotVisible) {
		t.Fatalf("看不见的包裹：%v", err)
	}
	if want := []ports.CustomerObject{{Kind: ports.CustomerObjectParcel, Reference: "SYN-PARCEL-01"}}; !slices.Equal(double.asked, want) {
		t.Fatalf("问的 = %+v", double.asked)
	}
	double.visible = true
	if _, err := registry.WithCustomerObjects(double).IntakeEvaluationResume(t.Context(), commandRequest(sellResume)); err != nil {
		t.Fatalf("看得见的包裹：%v", err)
	}
	if _, err := registry.IntakeEvaluationResume(t.Context(), commandRequest(sellResume)); err == nil {
		t.Fatal("没装归属读口却放行了")
	}
	if _, err := registry.IntakeEvaluationResume(t.Context(), commandRequest(`{"direction":"BUY","occurrence":"SYN-OCC-01","occurrenceVersion":"V1","resumeReference":"SYN-R"}`)); err != nil {
		t.Fatalf("供应商一侧：%v", err)
	}
}

// Covers: 按收入分摊的那一项，看不全客户的人读不到来源金额与权重之和（减去本件就是别家的收入）；按重的照给，看得见全部的照给。
func TestRevenueSharesDoNotRevealOtherCustomersIncome(t *testing.T) {
	share := func(form string) ports.OperatingComponentEntry {
		return ports.OperatingComponentEntry{Source: "SYN-" + form, AmountMinor: 120, Allocation: &domain.ComponentAllocation{
			Allocation: "SYN-ALLOC", SourceMinor: 1000, Currency: "CNY", Form: form, Weight: "10000", TotalWeight: "83000", Unit: "CNY",
		}}
	}
	reader := &stubOperatingCatalogue{parcels: parcelsOf(ports.OperatingResultCatalogueRow{
		Scope: "SYN-PARCEL-A", Components: []ports.OperatingComponentEntry{share("BY_REVENUE"), share("BY_WEIGHT")},
	})}
	for _, narrowed := range []bool{true, false} {
		reading := grantedIntake()
		if narrowed {
			reading.visible = &oneCustomer
		}
		body := serveGet(settlementhttp.NewQuerySettlementOperatingResultsEndpoint(reading, reader), "/settlement-operating-results?registry=operating-result").Body.String()
		want := 2
		if narrowed {
			want = 1
		}
		if strings.Count(body, `"totalWeight":"83000"`) != want || strings.Count(body, `"sourceAmount":"1000"`) != want {
			t.Errorf("看不全客户 %v：%s", narrowed, body)
		}
	}
}
