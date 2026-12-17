package settlementhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件钉各结算口`未受理`时随答案带回的原因与那一格：光秃秃的 SOURCE_NOT_ACCEPTED 让录入的人猜该改哪一格。
// 编排用真的，依赖只给到那条路走得到的为止；没给的依赖一旦被碰就是空接口调用，用例会当场炸，说明那条路不再早停。

// refusedWith 断言答案是 200 未受理，原因与那一格逐字相等。
func refusedWith(t *testing.T, name string, endpoint http.Handler, body, wantCause, wantField string) {
	t.Helper()
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, decisionRequest(body))
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%s：译响应 %v（%s）", name, err, recorder.Body.String())
	}
	if recorder.Code != http.StatusOK || answer["outcome"] != "SOURCE_NOT_ACCEPTED" {
		t.Fatalf("%s = %d %s, want 200 SOURCE_NOT_ACCEPTED", name, recorder.Code, recorder.Body.String())
	}
	cause, _ := answer["cause"].(string)
	field, _ := answer["field"].(string)
	if cause != wantCause || field != wantField {
		t.Fatalf("%s 的原因与那一格 = %q / %q, want %q / %q", name, cause, field, wantCause, wantField)
	}
}

func intakeForCauses(t *testing.T) *settlementhttp.OperatorDecisionIntake {
	t.Helper()
	return operatorDecisionIntakeForTest(t, decisionAuthenticator{})
}

// absentCharges 是费用册的替身：谁也不在册上。
type absentCharges struct{ ports.CustomerChargeStore }

func (absentCharges) FindByID(context.Context, domain.TenantID, domain.CustomerChargeID) (domain.CustomerCharge, bool, error) {
	return domain.CustomerCharge{}, false, nil
}

type adjusterOf struct {
	handler *application.RecordChargeAdjustmentHandler
}

func (adjuster adjusterOf) RecordAdjustment(ctx context.Context, command application.RecordChargeAdjustmentCommand) (application.RecordChargeAdjustmentResult, error) {
	return adjuster.handler.Handle(ctx, command)
}

// Covers: 调整登记口未受理带原因与那一格——调整标识没填、费用没填、费用不在册各是一句。
func TestTheChargeAdjustmentFaceNamesWhatIsNotAccepted(t *testing.T) {
	endpoint := settlementhttp.NewRecordChargeAdjustmentEndpoint(intakeForCauses(t),
		adjusterOf{application.NewRecordChargeAdjustmentHandler(application.RecordChargeAdjustmentDeps{Charges: absentCharges{}})})
	body := func(adjustment, charge string) string {
		return `{"adjustment":"` + adjustment + `","charge":"` + charge + `","kind":"COMMERCIAL_CONCESSION","direction":"CREDIT",` +
			`"authorization":"SYN-AUTH-1","originalCurrency":"CNY","originalMinor":"100","settlementCurrency":"CNY","settlementMinor":"100"}`
	}
	refusedWith(t, "调整标识没填", endpoint, body("", "SYN-CHG-1"), "没填调整标识", "adjustment")
	refusedWith(t, "费用没填", endpoint, body("SYN-ADJ-1", ""), "没填要调整的费用", "charge")
	refusedWith(t, "费用不在册", endpoint, body("SYN-ADJ-1", "SYN-CHG-NOWHERE"), "册上没有这笔费用：SYN-CHG-NOWHERE", "charge")
}

// absentStatements 是对账单册的替身：哪张单都不在册上。
type absentStatements struct{ ports.PublishedStatementStore }

func (absentStatements) FindByKey(context.Context, ports.StatementKey) (ports.StatementRecord, bool, error) {
	return ports.StatementRecord{}, false, nil
}

// untouchedDates 是归属日期册的替身：未受理各路走不到它。
type untouchedDates struct {
	ports.ChargeAttributionDateRecorder
}

func statementFollowUpForCauses(t *testing.T) *application.CutOffPublishStatementHandler {
	t.Helper()
	handler, err := application.NewCutOffPublishStatementHandler(application.CutOffPublishStatementDeps{
		Statements:       absentStatements{},
		Charges:          struct{ ports.CustomerChargeStore }{},
		Billing:          struct{ ports.ChargeBillingLock }{},
		Attributions:     &application.JudgeChargeAttributionHandler{},
		AttributionDates: untouchedDates{},
		Adjustments:      struct{ ports.ChargeAdjustmentView }{},
		Compensations:    struct{ ports.UnbilledCompensations }{},
		Inclusions:       struct{ ports.SubsequentInclusionStore }{},
		Disputes:         struct{ ports.StatementDisputeStore }{},
		Numbers:          struct{ ports.DocumentNumberAssigner }{},
		Arrangements:     struct{ ports.StatementArrangementView }{},
		Downstream:       struct{ ports.StatementHandoff }{},
		Clock:            struct{ ports.Clock }{},
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler
}

type followUpOf struct {
	handler *application.CutOffPublishStatementHandler
}

func (followUp followUpOf) VoidStatement(ctx context.Context, command application.VoidStatementCommand) (application.StatementResult, error) {
	return followUp.handler.Void(ctx, command)
}

func (followUp followUpOf) IncludeLateCharge(ctx context.Context, command application.IncludeLateChargeCommand) (application.StatementResult, error) {
	return followUp.handler.IncludeLateCharge(ctx, command)
}

func (followUp followUpOf) IncludeAdjustment(ctx context.Context, command application.IncludeAdjustmentCommand) (application.StatementResult, error) {
	return followUp.handler.IncludeAdjustment(ctx, command)
}

// Covers: 作废口、两个纳入口与登记争议口未受理带原因与那一格（截单发布编排的后续各口）。
func TestTheStatementFollowUpFacesNameWhatIsNotAccepted(t *testing.T) {
	handler := statementFollowUpForCauses(t)
	intake := intakeForCauses(t)
	void := settlementhttp.NewVoidStatementEndpoint(intake, followUpOf{handler})
	refusedWith(t, "作废没带依据", void, `{"statement":"SYN-STMT-1","basis":""}`, "没填作废依据", "basis")
	refusedWith(t, "作废单号不在册", void, `{"statement":"SYN-STMT-NOWHERE","basis":"SYN-VOID-BASIS-1"}`,
		"册上没有这张对账单：SYN-STMT-NOWHERE", "statement")

	adjustment := settlementhttp.NewIncludeAdjustmentEndpoint(intake, followUpOf{handler})
	refusedWith(t, "纳入没带标识", adjustment, `{"inclusion":"","statement":"SYN-STMT-1","adjustment":"SYN-ADJ-1","subsequentPeriod":"SYN-PERIOD-2"}`,
		"没填纳入标识", "inclusion")
	refusedWith(t, "纳入没带后续账期", adjustment, `{"inclusion":"SYN-INC-1","statement":"SYN-STMT-1","adjustment":"SYN-ADJ-1","subsequentPeriod":""}`,
		"没填后续账期", "subsequentPeriod")

	late := settlementhttp.NewIncludeLateChargeEndpoint(intake, followUpOf{handler})
	refusedWith(t, "后到费用没填费用", late, `{"inclusion":"SYN-INC-1","statement":"SYN-STMT-1","charge":"","subsequentPeriod":"SYN-PERIOD-2"}`,
		"没填费用", "charge")

	dispute := settlementhttp.NewRegisterStatementDisputeEndpoint(intake, handler)
	refusedWith(t, "争议单号不在册", dispute, disputeBody, "册上没有这张对账单：SYN-STMT-1", "statement")
}

// openDecisions 是审核决定册的替身：排队即过，册上没有任何决定。
type openDecisions struct{ ports.AuditDecisionStore }

func (openDecisions) LockLine(context.Context, ports.AuditDecisionKey, domain.BillClaimID, domain.BillLineReference) error {
	return nil
}

func (openDecisions) FindByKey(context.Context, ports.AuditDecisionKey) (ports.AuditDecisionRecord, bool, error) {
	return ports.AuditDecisionRecord{}, false, nil
}

// receptionsKnowing 是账单接收册的替身：只认得 known 那一张，且它的接收里一行匹配也没有。
type receptionsKnowing struct {
	ports.BillReceptionStore
	known string
}

func (receptions receptionsKnowing) FindByKey(_ context.Context, key ports.BillReceptionKey) (ports.BillReceptionRecord, bool, error) {
	return ports.BillReceptionRecord{}, key.Claim.String() == receptions.known, nil
}

func (receptionsKnowing) LockBillNumber(context.Context, domain.TenantID, domain.SupplierPartyReference, domain.SupplierBillNumber, domain.BillClaimID) error {
	return nil
}

func (receptionsKnowing) FindClaimSupplier(context.Context, domain.TenantID, domain.BillClaimID) (domain.SupplierPartyReference, bool, error) {
	return domain.SupplierPartyReference{}, false, nil
}

// absentCosts 是预期成本册的替身：哪一版都不在册上。
type absentCosts struct{}

func (absentCosts) LoadExpectedCost(context.Context, domain.TenantID, domain.SupplierCostVersionID) (domain.SupplierExpectedCost, bool, error) {
	return domain.SupplierExpectedCost{}, false, nil
}

type fixedClock struct{}

func (fixedClock) Now() time.Time {
	return time.Date(2026, 10, 28, 3, 0, 0, 0, time.UTC)
}

// Covers: 账单接收口与审核口未受理带原因与那一格。审核载荷的形状在入口已判过（坏形答 400），编排里能答未受理的是
// 接收不在册与行不在这一版接收里这类提交矛盾。
func TestTheSupplierBillFacesNameWhatIsNotAccepted(t *testing.T) {
	bills := application.NewReceiveSupplierBillHandler(application.ReceiveSupplierBillDeps{
		Receptions:   receptionsKnowing{known: "SYN-BILL-1"},
		Costs:        absentCosts{},
		Clock:        fixedClock{},
		Numbers:      struct{ ports.DocumentNumberAssigner }{},
		Arrangements: struct{ ports.StatementArrangementView }{},
		Decisions:    openDecisions{},
	})
	intake := intakeForCauses(t)
	audit := settlementhttp.NewAuditSupplierBillEndpoint(intake, bills)
	refusedWith(t, "审核的接收不在册", audit, `{"claim":"SYN-BILL-NOWHERE","version":"v1","line":"L1","payable":"SYN-PAYABLE-1"}`,
		"册上没有这张账单这一版的接收：SYN-BILL-NOWHERE 第 v1 版", "")
	refusedWith(t, "审核的行不在这一版接收里", audit, `{"claim":"SYN-BILL-1","version":"v1","line":"L9","payable":"SYN-PAYABLE-1"}`,
		"这一版账单的接收里没有这一行：L9", "line")

	reception := settlementhttp.NewReceiveSupplierBillEndpoint(intake, bills)
	bill := func(supplements, expectedVersion string) string {
		return `{"claim":"SYN-BILL-2","version":"v1","supplier":"SYN-CARRIER-1","legalEntity":"SYN-LE-1","period":"SYN-PERIOD-1",` +
			`"currency":"CNY","lines":[{"line":"L1","feeItem":"SYN-FEE-1","claimed":"8500"}],"receivedAt":"2026-10-28T02:00:00Z",` +
			`"supplementsClaim":"` + supplements + `","directives":[{"line":"L1","classification":"MATCHED","expectedVersion":"` + expectedVersion + `"}]}`
	}
	refusedWith(t, "接收的主张补它自己", reception, bill("SYN-BILL-2", "SYN-COST-1"),
		"账单不全：供应商、法人、账期、币种、到达时刻与至少一行都要有；每行要有行号、费用项与正的主张金额，行号不重复；所补的主张不能是它自己", "")
	refusedWith(t, "接收点名的预期成本不在册", reception, bill("", "SYN-COST-NOWHERE"),
		"册上没有行 L1 点名的预期成本版本：SYN-COST-NOWHERE", "directives")
}
