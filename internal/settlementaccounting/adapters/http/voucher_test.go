package settlementhttp_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type voucherDeskDouble struct {
	preview   application.VoucherPreview
	export    application.VoucherExport
	rows      []ports.VouchedSourceRow
	generated application.GenerateVouchersResult
	moved     bool
	err       error
	plan      application.VoucherPlan
	command   application.GenerateVouchersCommand
	batch     application.VoucherBatchCommand
	did       string
	listed    cataloguepage.Query
	limit     int
}

func (desk *voucherDeskDouble) Preview(_ context.Context, plan application.VoucherPlan) (application.VoucherPreview, error) {
	desk.plan = plan
	return desk.preview, desk.err
}

func (desk *voucherDeskDouble) Export(context.Context, domain.TenantID, string) (application.VoucherExport, error) {
	return desk.export, desk.err
}

func (desk *voucherDeskDouble) ListLedgerBooks(context.Context, domain.TenantID) ([]ports.LedgerBookRevision, error) {
	return []ports.LedgerBookRevision{desk.preview.Book}, desk.err
}

func (desk *voucherDeskDouble) ListVoucherBatches(_ context.Context, _ domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.VoucherBatch], error) {
	desk.listed, desk.limit = query, limit
	return cataloguepage.Result[ports.VoucherBatch]{
		Rows: []ports.VoucherBatch{desk.export.Batch}, Total: 1,
		Facets: cataloguepage.Facets{"state": {{Value: "GENERATED", Count: 2}}},
	}, desk.err
}

func (desk *voucherDeskDouble) VoucherStandings(context.Context, domain.TenantID) ([]ports.VoucherEntityStanding, error) {
	return []ports.VoucherEntityStanding{{LegalEntity: "SYN-LE-01", LastPeriod: "2026-11", Waiting: 2}}, desk.err
}

func (desk *voucherDeskDouble) VoucherSources(_ context.Context, _ domain.TenantID, _ string, _, limit int) ([]ports.VouchedSourceRow, error) {
	return desk.rows[:min(limit, len(desk.rows))], desk.err
}

func (desk *voucherDeskDouble) Generate(_ context.Context, command application.GenerateVouchersCommand) (application.GenerateVouchersResult, error) {
	desk.command = command
	return desk.generated, desk.err
}

func (desk *voucherDeskDouble) decide(name string, command application.VoucherBatchCommand) (bool, error) {
	desk.did, desk.batch = name, command
	return desk.moved, desk.err
}

func (desk *voucherDeskDouble) Void(_ context.Context, command application.VoucherBatchCommand) (bool, error) {
	return desk.decide("void", command)
}

func (desk *voucherDeskDouble) ConfirmPosting(_ context.Context, command application.VoucherBatchCommand) (bool, error) {
	return desk.decide("post", command)
}

func (desk *voucherDeskDouble) WithdrawPosting(_ context.Context, command application.VoucherBatchCommand) (bool, error) {
	return desk.decide("withdraw", command)
}

func syntheticVoucherDesk(t *testing.T) *voucherDeskDouble {
	t.Helper()
	entity, err := domain.NewLegalEntityReference("SYN-LE-01")
	if err != nil {
		t.Fatal(err)
	}
	book, err := domain.NewLedgerBook(domain.LedgerBookSpec{
		LegalEntity: entity, Currency: "CNY", Timezone: "Asia/Shanghai", Word: "记",
		Kinds: []domain.VoucherCoverage{{Kind: domain.VoucherReceivable, From: "2026-12"}},
		Layouts: []domain.VoucherLayout{{
			Name: "SYN 版式", File: domain.LayoutCSV, Encoding: domain.LayoutUTF8, DateFormat: "YYYY-MM-DD",
			Columns: []domain.LayoutColumn{
				{Header: "日期", Field: domain.FieldVoucherDate}, {Header: "凭证号", Field: domain.FieldVoucherNumber},
				{Header: "摘要", Field: domain.FieldSummary}, {Header: "科目", Field: domain.FieldAccountCode},
				{Header: "借方", Field: domain.FieldDebit}, {Header: "贷方", Field: domain.FieldCredit},
			},
		}, {
			Name: "SYN 用友/U8", File: domain.LayoutText, Encoding: domain.LayoutUTF8, Separator: domain.LayoutTab, DateFormat: "YYYYMMDD", Headerless: true,
			Columns: []domain.LayoutColumn{
				{Field: domain.FieldVoucherDate}, {Field: domain.FieldVoucherNumber}, {Field: domain.FieldSummary},
				{Field: domain.FieldAccountCode}, {Field: domain.FieldDebit}, {Field: domain.FieldCredit},
			},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 20, 1, 0, 0, 0, time.UTC)
	vouchers := []domain.Voucher{{
		Number: 3, Kind: domain.VoucherReceivable, Date: "2026-12-31", Summary: "SYN 摘要", Party: "SYN-CUST", PartySide: domain.PartyCustomer, Currency: "CNY",
		Rate: "1", BookMinor: 1000, Entries: []domain.VoucherEntry{
			{Debit: true, Account: "1122", OriginalMinor: 1000, BookMinor: 1000}, {Account: "6001", OriginalMinor: 1000, BookMinor: 1000},
		},
	}}
	return &voucherDeskDouble{
		preview: application.VoucherPreview{
			Outcome: application.VoucherPreviewReady, Book: ports.LedgerBookRevision{Book: book, Revision: 2, RegisteredAt: at}, FirstNumber: 3,
			Closing: "2026-12-31", Digest: "SYN-DIGEST", Parties: map[string]domain.VoucherParty{"SYN-CUST": {Name: "SYN 客户"}},
			Composition: domain.VoucherComposition{
				Vouchers: vouchers, Blocked: 2,
				Sources: []domain.VouchedSource{{Source: domain.VoucherSource{Date: "2026-11-28"}}, {Source: domain.VoucherSource{Date: "2026-12-01"}}},
				Gaps:    []domain.VoucherGap{{Cause: domain.GapPartyCode, Subject: "SYN-CUST", Sources: 2, Samples: []string{"CHARGE/CH-1"}}},
			},
		},
		export: application.VoucherExport{
			Batch: ports.VoucherBatch{
				ID: "SYN-LE-01/2026-12/1", LegalEntity: "SYN-LE-01", Period: "2026-12", Sequence: 1, FirstNumber: 3, LastNumber: 3, Vouchers: 1, BookMinor: 1000,
				State: ports.VoucherBatchVoided, Events: []ports.VoucherBatchEvent{{Kind: ports.VoucherEventVoided, At: at, Operator: "OPERATOR/SYN", Reason: "科目选错"}},
			},
			Vouchers: vouchers, Book: book,
		},
		moved: true,
	}
}

// Covers: 看账套、预览、批次、凭证、来源——金额一律整数串；缺往来编码的缺口带上名称；来源过多说明还有；条件不成形答 400。
func TestVoucherReadsAnswerInMinorUnitStrings(t *testing.T) {
	desk := syntheticVoucherDesk(t)
	intake := grantedIntake()

	books := answerOf(t, serveGet(settlementhttp.NewQueryLedgerBooksEndpoint(intake, desk), "/settlement-ledger-books"))
	book := books["books"].([]any)[0].(map[string]any)
	if book["legalEntity"] != "SYN-LE-01" || book["revision"] != 2.0 || book["bookCurrency"] != "CNY" || book["layouts"].([]any)[0].(map[string]any)["file"] != "CSV" {
		t.Fatalf("账套 = %v", books)
	}

	previewing := settlementhttp.NewPreviewVouchersEndpoint(intake, desk)
	preview := answerOf(t, serveGet(previewing, "/settlement-voucher-preview?legalEntity=SYN-LE-01&period=2026-12&firstNumber=3"))
	gap := preview["gaps"].([]any)[0].(map[string]any)
	entry := preview["vouchers"].([]any)[0].(map[string]any)["entries"].([]any)[0].(map[string]any)
	if preview["outcome"] != "VOUCHERS_PREVIEWED" || preview["digest"] != "SYN-DIGEST" || preview["blocked"] != 2.0 || gap["subjectName"] != "SYN 客户" ||
		entry["bookMinor"] != "1000" || desk.plan.Period.String() != "2026-12" || desk.plan.FirstNumber != 3 ||
		preview["earlier"] != 1.0 || preview["earlierSince"] != "2026-11-28" {
		t.Fatalf("预览 = %v，问的 %+v", preview, desk.plan)
	}
	for _, broken := range []string{"", "?legalEntity=SYN-LE-01", "?legalEntity=SYN-LE-01&period=2026-13", "?legalEntity=SYN-LE-01&period=2026-12&firstNumber=0"} {
		if response := serveGet(previewing, "/settlement-voucher-preview"+broken); response.Code != http.StatusBadRequest {
			t.Errorf("预览 %q = %d，want 400", broken, response.Code)
		}
	}

	batches := answerOf(t, serveGet(settlementhttp.NewQueryVoucherBatchesEndpoint(intake, desk), "/settlement-voucher-batches?legalEntity=SYN-LE-01&state=GENERATED&pageSize=20"))
	standing := batches["standings"].([]any)[0].(map[string]any)
	if desk.limit != 20 || !slices.Equal(desk.listed.Filters["legalEntity"], []string{"SYN-LE-01"}) || !slices.Equal(desk.listed.Filters["state"], []string{"GENERATED"}) ||
		standing["lastPeriod"] != "2026-11" || standing["waiting"] != 2.0 || batches["facets"].(map[string]any)["state"].([]any)[0].(map[string]any)["count"] != 2.0 {
		t.Fatalf("批次 = %v，问的 %+v", batches, desk.listed)
	}
	if response := serveGet(settlementhttp.NewQueryVoucherBatchesEndpoint(intake, desk), "/settlement-voucher-batches?state=NOPE"); response.Code != http.StatusBadRequest {
		t.Errorf("认不出的状态 = %d，want 400", response.Code)
	}
	batch := batches["batches"].([]any)[0].(map[string]any)
	if batch["state"] != "VOIDED" || batch["bookMinor"] != "1000" || batch["events"].([]any)[0].(map[string]any)["reason"] != "科目选错" {
		t.Fatalf("批次 = %v", batches)
	}
	listed := answerOf(t, serveGet(settlementhttp.NewQueryVouchersEndpoint(intake, desk), "/settlement-vouchers?batch=SYN-LE-01%2F2026-12%2F1"))
	if len(listed["vouchers"].([]any)) != 1 || listed["batch"].(map[string]any)["period"] != "2026-12" {
		t.Fatalf("凭证 = %v", listed)
	}

	for index := range 501 {
		desk.rows = append(desk.rows, ports.VouchedSourceRow{Key: fmt.Sprintf("CHARGE/%d", index), Kind: domain.SourceCustomerCharge, Date: "2026-12-05", AmountMinor: 5})
	}
	sourcing := settlementhttp.NewQueryVoucherSourcesEndpoint(intake, desk)
	sources := answerOf(t, serveGet(sourcing, "/settlement-voucher-sources?batch=SYN&voucher=3"))
	if len(sources["sources"].([]any)) != 500 || sources["truncated"] != true {
		t.Fatalf("来源 %d 行 truncated %v", len(sources["sources"].([]any)), sources["truncated"])
	}
	if response := serveGet(sourcing, "/settlement-voucher-sources?batch=SYN"); response.Code != http.StatusBadRequest {
		t.Fatalf("没说哪一张 = %d", response.Code)
	}
}

// Covers: 下载导入文件——不点名照账套默认的版式，点名照那一套，账套里没有这一套答 404 不拿别的顶；文件名写明法人、期间、第几批与哪套
// 版式，作废的写明已作废；册上没有这一批答 404。
func TestTheVoucherFileNamesItsBatch(t *testing.T) {
	desk := syntheticVoucherDesk(t)
	endpoint := settlementhttp.NewDownloadVouchersEndpoint(grantedIntake(), desk)
	response := serveGet(endpoint, "/settlement-voucher-file?batch=SYN")
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/csv; charset=utf-8" ||
		!strings.Contains(response.Header().Get("Content-Disposition"), "SYN-LE-01-2026-12-1-%E5%B7%B2%E4%BD%9C%E5%BA%9F-SYN%20%E7%89%88%E5%BC%8F.csv") ||
		!strings.Contains(response.Body.String(), "2026-12-31,3,SYN 摘要,1122,10.00,0.00") {
		t.Fatalf("下载 = %d %v\n%s", response.Code, response.Header(), response.Body.String())
	}
	named := serveGet(endpoint, "/settlement-voucher-file?batch=SYN&layout=SYN+%E7%94%A8%E5%8F%8B%2FU8")
	if named.Code != http.StatusOK || !strings.Contains(named.Header().Get("Content-Disposition"), "-SYN%20%E7%94%A8%E5%8F%8B-U8.txt") ||
		!strings.Contains(named.Body.String(), "20261231\t3\tSYN 摘要\t1122\t10.00\t0.00") {
		t.Fatalf("点名版式 = %d %v\n%s", named.Code, named.Header(), named.Body.String())
	}
	if response := serveGet(endpoint, "/settlement-voucher-file?batch=SYN&layout=SYN"); response.Code != http.StatusNotFound || problemCode(t, response) != "VOUCHER_LAYOUT_NOT_FOUND" {
		t.Fatalf("没有这一套 = %d %s", response.Code, response.Body.String())
	}
	desk.err = application.ErrVoucherBatchNotFound
	if response := serveGet(endpoint, "/settlement-voucher-file?batch=SYN"); response.Code != http.StatusNotFound || problemCode(t, response) != "VOUCHER_BATCH_NOT_FOUND" {
		t.Fatalf("册上没有 = %d %s", response.Code, response.Body.String())
	}
}

// Covers: 生成、作废、登记已入账与撤回各认各的授予，人与租户取认证结果；生成了 201，没生成 200 带为什么；移不动的说状态已变。
func TestVoucherDecisionsEachAskTheirOwnGrant(t *testing.T) {
	var asked []settlementhttp.OperatorDecision
	desk := syntheticVoucherDesk(t)
	intake := operatorDecisionIntakeForTest(t, decisionAuthenticator{asked: &asked})
	post := func(endpoint http.Handler, body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, commandRequest(body))
		return response
	}
	const operator = "OPERATOR/https://id.syn.example/dex#SYN-FINANCE-01"
	generating := settlementhttp.NewGenerateVouchersEndpoint(intake, desk)
	const generation = `{"legalEntity":"SYN-LE-01","period":"2026-12","firstNumber":3,"digest":"SYN-DIGEST"}`
	desk.generated = application.GenerateVouchersResult{Outcome: application.VoucherBatchCreated, Batch: desk.export.Batch}
	response := post(generating, generation)
	if answer := answerOf(t, response); response.Code != http.StatusCreated || answer["batch"].(map[string]any)["sequence"] != 1.0 {
		t.Fatalf("生成 = %d %v", response.Code, answer)
	}
	if desk.command.Digest != "SYN-DIGEST" || desk.command.Plan.FirstNumber != 3 || desk.command.Operator != operator || desk.command.Plan.TenantID.String() != clientTenant {
		t.Fatalf("交给编排的 = %+v", desk.command)
	}
	if desk.command.Vouchers != nil {
		t.Fatalf("没点名该是全部，交的 = %v", desk.command.Vouchers)
	}
	picking := strings.Replace(generation, "}", `,"vouchers":[3,5]}`, 1)
	if response := post(generating, picking); response.Code != http.StatusCreated || !slices.Equal(desk.command.Vouchers, []int{3, 5}) {
		t.Fatalf("点名两张 = %d，交的 %v", response.Code, desk.command.Vouchers)
	}
	desk.err = application.ErrInvalidVoucherCommand
	if response := post(generating, picking); response.Code != http.StatusBadRequest {
		t.Fatalf("点了没有的 = %d", response.Code)
	}
	desk.err = nil
	desk.generated = application.GenerateVouchersResult{Outcome: application.VoucherPreviewStale}
	if response := post(generating, generation); response.Code != http.StatusOK || answerOf(t, response)["outcome"] != "VOUCHER_PREVIEW_STALE" {
		t.Fatalf("预览过期 = %d %s", response.Code, response.Body.String())
	}
	for _, broken := range []string{strings.Replace(generation, "SYN-DIGEST", "", 1), strings.Replace(generation, `:3`, `:0`, 1), strings.Replace(generation, "}", `,"operator":"SYN"}`, 1), strings.Replace(generation, "}", `,"vouchers":[]}`, 1)} {
		if response := post(generating, broken); response.Code != http.StatusBadRequest {
			t.Errorf("%s = %d，want 400", broken, response.Code)
		}
	}

	for _, step := range []struct {
		did      string
		decision settlementhttp.OperatorDecision
		decide   settlementhttp.VoucherBatchDecision
	}{
		{"void", settlementhttp.OperatorDecisionVoucherPreparation, desk.Void},
		{"post", settlementhttp.OperatorDecisionVoucherPostingConfirmation, desk.ConfirmPosting},
		{"withdraw", settlementhttp.OperatorDecisionVoucherPostingConfirmation, desk.WithdrawPosting},
	} {
		asked = nil
		response := post(settlementhttp.NewDecideVoucherBatchEndpoint(intake, step.decision, step.decide), `{"batch":"SYN-LE-01/2026-12/1","reason":" 科目选错 "}`)
		if response.Code != http.StatusOK || answerOf(t, response)["outcome"] != "VOUCHER_BATCH_MOVED" || desk.did != step.did || len(asked) != 1 ||
			asked[0] != step.decision || desk.batch.Reason != "科目选错" || desk.batch.Operator != operator {
			t.Fatalf("%s = %d %s，问的 %v 交的 %+v", step.did, response.Code, response.Body.String(), asked, desk.batch)
		}
	}
	voiding := settlementhttp.NewDecideVoucherBatchEndpoint(intake, settlementhttp.OperatorDecisionVoucherPreparation, desk.Void)
	desk.moved = false
	if answer := answerOf(t, post(voiding, `{"batch":"SYN","reason":"SYN"}`)); answer["outcome"] != "VOUCHER_BATCH_STATE_CHANGED" {
		t.Fatalf("移不动 = %v", answer)
	}
	for err, want := range map[error]int{
		application.ErrInvalidVoucherCommand: http.StatusBadRequest, application.ErrVoucherBatchNotFound: http.StatusNotFound,
		errors.New("库不通"): http.StatusInternalServerError,
	} {
		desk.err = err
		if response := post(voiding, `{"batch":"SYN"}`); response.Code != want {
			t.Errorf("%v = %d，want %d", err, response.Code, want)
		}
	}
}
