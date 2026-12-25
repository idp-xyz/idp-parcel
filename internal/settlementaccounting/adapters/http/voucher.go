package settlementhttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/ledgerbookjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/voucherfile"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件是记账凭证的运营入口：看账套设置、预览、生成、列批次与凭证、下载导入文件、作废、登记已入账与撤回。账套设置走参数登记口。

// 生成与作废是一种授予，登记已入账与撤回是另一种：出凭证的人与在财务系统里过账的人多半不是同一个。
const (
	OperatorDecisionVoucherPreparation         OperatorDecision = "VOUCHER_PREPARATION"
	OperatorDecisionVoucherPostingConfirmation OperatorDecision = "VOUCHER_POSTING_CONFIRMATION"
)

// LedgerBookReader 列一户的全部账套。
type LedgerBookReader interface {
	ListLedgerBooks(ctx context.Context, tenant domain.TenantID) ([]ports.LedgerBookRevision, error)
}

// VoucherDesk 是编排的只读那一半：预览与导出。
type VoucherDesk interface {
	Preview(ctx context.Context, plan application.VoucherPlan) (application.VoucherPreview, error)
	Export(ctx context.Context, tenant domain.TenantID, batch string) (application.VoucherExport, error)
}

// VoucherBatchReader 读批次册。
type VoucherBatchReader interface {
	ListVoucherBatches(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.VoucherBatch], error)
	VoucherStandings(ctx context.Context, tenant domain.TenantID) ([]ports.VoucherEntityStanding, error)
	VoucherSources(ctx context.Context, tenant domain.TenantID, batch string, voucher, limit int) ([]ports.VouchedSourceRow, error)
}

// VoucherDecider 是各个决定口转交的编排，事务壳在组合根。
type VoucherDecider interface {
	Generate(ctx context.Context, command application.GenerateVouchersCommand) (application.GenerateVouchersResult, error)
	Void(ctx context.Context, command application.VoucherBatchCommand) (bool, error)
	ConfirmPosting(ctx context.Context, command application.VoucherBatchCommand) (bool, error)
	WithdrawPosting(ctx context.Context, command application.VoucherBatchCommand) (bool, error)
}

const (
	outcomeLedgerBooksListed     = "LEDGER_BOOKS_LISTED"
	outcomeVoucherBatchesListed  = "VOUCHER_BATCHES_LISTED"
	outcomeVouchersListed        = "VOUCHERS_LISTED"
	outcomeVoucherSourcesListed  = "VOUCHER_SOURCES_LISTED"
	outcomeVoucherBatchMoved     = "VOUCHER_BATCH_MOVED"
	outcomeVoucherBatchStateElse = "VOUCHER_BATCH_STATE_CHANGED"
	codeVoucherBatchNotFound     = "VOUCHER_BATCH_NOT_FOUND"
	codeVoucherLayoutNotFound    = "VOUCHER_LAYOUT_NOT_FOUND"
	maxVoucherSourceRows         = 500
)

type ledgerBookBody struct {
	LegalEntity  string `json:"legalEntity"`
	Revision     int    `json:"revision"`
	RegisteredAt string `json:"registeredAt"`
	ledgerbookjson.Document
}

func ledgerBookBodyOf(book ports.LedgerBookRevision) ledgerBookBody {
	return ledgerBookBody{
		LegalEntity: book.Book.LegalEntity().String(), Revision: book.Revision, RegisteredAt: rfc3339(book.RegisteredAt),
		Document: ledgerbookjson.From(book.Book),
	}
}

// NewQueryLedgerBooksEndpoint 列账套设置（GET /settlement-ledger-books）。
func NewQueryLedgerBooksEndpoint(intake CatalogueQueryIntake, reader LedgerBookReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		books, err := reader.ListLedgerBooks(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := make([]ledgerBookBody, 0, len(books))
		for _, book := range books {
			body = append(body, ledgerBookBodyOf(book))
		}
		writeJSON(response, http.StatusOK, struct {
			Outcome string           `json:"outcome"`
			Books   []ledgerBookBody `json:"books"`
		}{outcomeLedgerBooksListed, body})
	})
}

type voucherEntryBody struct {
	Debit         bool   `json:"debit"`
	Account       string `json:"account"`
	AccountName   string `json:"accountName"`
	Party         string `json:"party,omitempty"`
	OriginalMinor string `json:"originalMinor"`
	BookMinor     string `json:"bookMinor"`
}

type voucherBody struct {
	Number        int                `json:"number"`
	Kind          string             `json:"kind"`
	Date          string             `json:"date"`
	Summary       string             `json:"summary"`
	Party         string             `json:"party"`
	PartyName     string             `json:"partyName"`
	PartyCode     string             `json:"partyCode"`
	PartySide     string             `json:"partySide"`
	Document      string             `json:"document,omitempty"`
	Currency      string             `json:"currency"`
	Rate          string             `json:"rate"`
	Series        string             `json:"series,omitempty"`
	SeriesVersion string             `json:"seriesVersion,omitempty"`
	Sources       int                `json:"sources"`
	BookMinor     string             `json:"bookMinor"`
	Entries       []voucherEntryBody `json:"entries"`
}

func voucherBodiesOf(vouchers []domain.Voucher) []voucherBody {
	bodies := make([]voucherBody, 0, len(vouchers))
	for _, voucher := range vouchers {
		body := voucherBody{
			Number: voucher.Number, Kind: string(voucher.Kind), Date: voucher.Date, Summary: voucher.Summary, Party: voucher.Party,
			PartyName: voucher.PartyName, PartyCode: voucher.PartyCode, PartySide: string(voucher.PartySide), Document: voucher.Document,
			Currency: voucher.Currency, Rate: voucher.Rate, Series: voucher.Series, SeriesVersion: voucher.SeriesVersion,
			Sources: voucher.Sources, BookMinor: minorAmount(voucher.BookMinor), Entries: make([]voucherEntryBody, 0, len(voucher.Entries)),
		}
		for _, entry := range voucher.Entries {
			body.Entries = append(body.Entries, voucherEntryBody{
				Debit: entry.Debit, Account: entry.Account, AccountName: entry.AccountName, Party: entry.Party,
				OriginalMinor: minorAmount(entry.OriginalMinor), BookMinor: minorAmount(entry.BookMinor),
			})
		}
		bodies = append(bodies, body)
	}
	return bodies
}

type voucherGapBody struct {
	Cause   string `json:"cause"`
	Subject string `json:"subject,omitempty"`
	// SubjectName 是缺的那一个是往来单位时它的名称。
	SubjectName string   `json:"subjectName,omitempty"`
	Sources     int      `json:"sources"`
	Samples     []string `json:"samples"`
}

type voucherPreviewResponse struct {
	Outcome      string `json:"outcome"`
	BookRevision int    `json:"bookRevision,omitempty"`
	BookCurrency string `json:"bookCurrency,omitempty"`
	FirstNumber  int    `json:"firstNumber,omitempty"`
	Closing      string `json:"closing,omitempty"`
	Digest       string `json:"digest,omitempty"`
	Sources      int    `json:"sources"`
	Blocked      int    `json:"blocked"`
	Deferred     int    `json:"deferred"`
	// Earlier 是业务日在期初之前、这次出就记进这一期的来源条数；EarlierSince 是其中最早的一天。
	Earlier      int              `json:"earlier"`
	EarlierSince string           `json:"earlierSince,omitempty"`
	Vouchers     []voucherBody    `json:"vouchers"`
	Gaps         []voucherGapBody `json:"gaps"`
}

// NewPreviewVouchersEndpoint 编出一期此刻能出的凭证与缺口（GET /settlement-voucher-preview?legalEntity=&period=，可带 firstNumber）。
// 只算不落。
func NewPreviewVouchersEndpoint(intake CatalogueQueryIntake, desk VoucherDesk) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeEveryCustomerQuery(response, request, intake)
		if !ok {
			return
		}
		values := request.URL.Query()
		plan, err := voucherPlanFrom(query.Scope.Tenant(), values.Get("legalEntity"), values.Get("period"), values.Get("firstNumber"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		preview, err := desk.Preview(request.Context(), plan)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := voucherPreviewResponse{
			Outcome: string(preview.Outcome), BookRevision: preview.Book.Revision, FirstNumber: preview.FirstNumber, Closing: preview.Closing,
			Digest: preview.Digest, Sources: len(preview.Composition.Sources), Blocked: preview.Composition.Blocked,
			Deferred: preview.Composition.Deferred, Vouchers: voucherBodiesOf(preview.Composition.Vouchers),
			Gaps: make([]voucherGapBody, 0, len(preview.Composition.Gaps)),
		}
		body.Earlier, body.EarlierSince = preview.Composition.Earlier(plan.Period)
		if preview.Outcome != application.VoucherBookNotConfigured {
			body.BookCurrency = preview.Book.Book.Currency()
		}
		for _, gap := range preview.Composition.Gaps {
			entry := voucherGapBody{Cause: string(gap.Cause), Subject: gap.Subject, Sources: gap.Sources, Samples: gap.Samples}
			if gap.Cause == domain.GapPartyCode {
				entry.SubjectName = preview.Parties[gap.Subject].Name
			}
			body.Gaps = append(body.Gaps, entry)
		}
		writeJSON(response, http.StatusOK, body)
	})
}

func voucherPlanFrom(tenant domain.TenantID, entityWord, periodWord, firstWord string) (application.VoucherPlan, error) {
	none := application.VoucherPlan{}
	entity, err := domain.NewLegalEntityReference(entityWord)
	if err != nil {
		return none, fmt.Errorf("%w: legalEntity: %v", ErrMalformedRequest, err)
	}
	period, err := domain.NewAccountingPeriod(periodWord)
	if err != nil {
		return none, fmt.Errorf("%w: period: %v", ErrMalformedRequest, err)
	}
	first := 0
	if firstWord != "" {
		if first, err = strconv.Atoi(firstWord); err != nil || first < 1 || first > maxVoucherNumber {
			return none, fmt.Errorf("%w: firstNumber", ErrMalformedRequest)
		}
	}
	return application.VoucherPlan{TenantID: tenant, LegalEntity: entity, Period: period, FirstNumber: first}, nil
}

const maxVoucherNumber = 9_999_999

type voucherBatchEventBody struct {
	Event    string `json:"event"`
	At       string `json:"at"`
	Operator string `json:"operator"`
	Reason   string `json:"reason,omitempty"`
}

type voucherBatchBody struct {
	Batch        string                  `json:"batch"`
	LegalEntity  string                  `json:"legalEntity"`
	Period       string                  `json:"period"`
	Sequence     int                     `json:"sequence"`
	BookRevision int                     `json:"bookRevision"`
	BookCurrency string                  `json:"bookCurrency"`
	FirstNumber  int                     `json:"firstNumber"`
	LastNumber   int                     `json:"lastNumber"`
	Vouchers     int                     `json:"vouchers"`
	Sources      int                     `json:"sources"`
	BookMinor    string                  `json:"bookMinor"`
	State        string                  `json:"state"`
	Events       []voucherBatchEventBody `json:"events"`
}

func voucherBatchBodyOf(batch ports.VoucherBatch) voucherBatchBody {
	body := voucherBatchBody{
		Batch: batch.ID, LegalEntity: batch.LegalEntity, Period: batch.Period, Sequence: batch.Sequence, BookRevision: batch.BookRevision,
		BookCurrency: batch.BookCurrency, FirstNumber: batch.FirstNumber, LastNumber: batch.LastNumber, Vouchers: batch.Vouchers,
		Sources: batch.Sources, BookMinor: minorAmount(batch.BookMinor), State: string(batch.State),
		Events: make([]voucherBatchEventBody, 0, len(batch.Events)),
	}
	for _, event := range batch.Events {
		body.Events = append(body.Events, voucherBatchEventBody{
			Event: string(event.Kind), At: rfc3339(event.At), Operator: event.Operator, Reason: event.Reason,
		})
	}
	return body
}

type voucherStandingBody struct {
	LegalEntity string `json:"legalEntity"`
	LastPeriod  string `json:"lastPeriod"`
	Waiting     int    `json:"waiting"`
}

// NewQueryVoucherBatchesEndpoint 翻凭证批次册，新的在前（GET /settlement-voucher-batches）；另答每家公司出到哪一期、几批等着登入账，不随
// 筛选变。
func NewQueryVoucherBatchesEndpoint(intake CatalogueQueryIntake, reader VoucherBatchReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeEveryCustomerQuery(response, request, intake)
		if !ok {
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		pageQuery, err := ports.VoucherBatchPages.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		limit := query.Limit
		if pageQuery.PageSize > 0 {
			limit = pageQuery.PageSize
		}
		page, err := reader.ListVoucherBatches(request.Context(), query.Scope.Tenant(), limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		standings, err := reader.VoucherStandings(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := struct {
			Outcome   string                `json:"outcome"`
			Batches   []voucherBatchBody    `json:"batches"`
			Standings []voucherStandingBody `json:"standings"`
			Page      cataloguepage.Page    `json:"page"`
			Facets    cataloguepage.Facets  `json:"facets,omitempty"`
		}{outcomeVoucherBatchesListed, make([]voucherBatchBody, 0, len(page.Rows)), make([]voucherStandingBody, 0, len(standings)), page.Page(limit), page.Facets}
		for _, batch := range page.Rows {
			body.Batches = append(body.Batches, voucherBatchBodyOf(batch))
		}
		for _, standing := range standings {
			body.Standings = append(body.Standings, voucherStandingBody(standing))
		}
		writeJSON(response, http.StatusOK, body)
	})
}

// NewQueryVouchersEndpoint 列一批里的凭证（GET /settlement-vouchers?batch=）。
func NewQueryVouchersEndpoint(intake CatalogueQueryIntake, desk VoucherDesk) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		export, ok := voucherExportFor(response, request, intake, desk)
		if !ok {
			return
		}
		writeJSON(response, http.StatusOK, struct {
			Outcome  string           `json:"outcome"`
			Batch    voucherBatchBody `json:"batch"`
			Vouchers []voucherBody    `json:"vouchers"`
		}{outcomeVouchersListed, voucherBatchBodyOf(export.Batch), voucherBodiesOf(export.Vouchers)})
	})
}

func voucherExportFor(response http.ResponseWriter, request *http.Request, intake CatalogueQueryIntake, desk VoucherDesk) (application.VoucherExport, bool) {
	if !guardGet(response, request) {
		return application.VoucherExport{}, false
	}
	query, ok := intakeEveryCustomerQuery(response, request, intake)
	if !ok {
		return application.VoucherExport{}, false
	}
	batch := request.URL.Query().Get("batch")
	if strings.TrimSpace(batch) == "" {
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		return application.VoucherExport{}, false
	}
	export, err := desk.Export(request.Context(), query.Scope.Tenant(), batch)
	switch {
	case errors.Is(err, application.ErrVoucherBatchNotFound):
		writeProblem(response, http.StatusNotFound, codeVoucherBatchNotFound)
		return application.VoucherExport{}, false
	case err != nil:
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return application.VoucherExport{}, false
	}
	return export, true
}

// fileNameUnsafe 把版式名里 Windows 文件名不收的字换掉。
var fileNameUnsafe = strings.NewReplacer(`\`, "-", "/", "-", ":", "-", "*", "-", "?", "-", `"`, "-", "<", "-", ">", "-", "|", "-")

// NewDownloadVouchersEndpoint 交出一批的导入文件（GET /settlement-voucher-file?batch=&layout=）。layout 点名用账套的哪一套版式，不带用
// 默认的。作废的批次照样能下：对账时要看当时出过什么，文件名上写明已作废。
func NewDownloadVouchersEndpoint(intake CatalogueQueryIntake, desk VoucherDesk) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		export, ok := voucherExportFor(response, request, intake, desk)
		if !ok {
			return
		}
		layout, known := export.Book.Layout(request.URL.Query().Get("layout"))
		if !known {
			writeProblem(response, http.StatusNotFound, codeVoucherLayoutNotFound)
			return
		}
		file, err := voucherfile.Render(export.Book, layout, export.Vouchers)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		name := fmt.Sprintf("记账凭证-%s-%s-%d", export.Batch.LegalEntity, export.Batch.Period, export.Batch.Sequence)
		if export.Batch.State == ports.VoucherBatchVoided {
			name += "-已作废"
		}
		name += "-" + fileNameUnsafe.Replace(layout.Name)
		response.Header().Set("Content-Type", file.MediaType)
		response.Header().Set("Content-Disposition", fmt.Sprintf(
			`attachment; filename="vouchers.%s"; filename*=UTF-8''%s`, file.Extension, url.PathEscape(name+"."+file.Extension)))
		response.WriteHeader(http.StatusOK)
		_, _ = response.Write(file.Body)
	})
}

type voucherSourceBody struct {
	Key         string `json:"key"`
	Kind        string `json:"kind"`
	Document    string `json:"document,omitempty"`
	Date        string `json:"date"`
	Currency    string `json:"currency"`
	AmountMinor string `json:"amountMinor"`
}

// NewQueryVoucherSourcesEndpoint 列一张凭证由哪些结算事实合成（GET /settlement-voucher-sources?batch=&voucher=），至多
// maxVoucherSourceRows 行，truncated 说还有没有更多。voucher 为 0 列互相抵掉、没有落成分录的那些。
func NewQueryVoucherSourcesEndpoint(intake CatalogueQueryIntake, reader VoucherBatchReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeEveryCustomerQuery(response, request, intake)
		if !ok {
			return
		}
		values := request.URL.Query()
		voucher, err := strconv.Atoi(values.Get("voucher"))
		if err != nil || voucher < 0 || strings.TrimSpace(values.Get("batch")) == "" {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		rows, err := reader.VoucherSources(request.Context(), query.Scope.Tenant(), values.Get("batch"), voucher, maxVoucherSourceRows+1)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		truncated := len(rows) > maxVoucherSourceRows
		if truncated {
			rows = rows[:maxVoucherSourceRows]
		}
		body := make([]voucherSourceBody, 0, len(rows))
		for _, row := range rows {
			body = append(body, voucherSourceBody{
				Key: row.Key, Kind: string(row.Kind), Document: row.Document, Date: row.Date, Currency: row.Currency,
				AmountMinor: minorAmount(row.AmountMinor),
			})
		}
		writeJSON(response, http.StatusOK, struct {
			Outcome   string              `json:"outcome"`
			Sources   []voucherSourceBody `json:"sources"`
			Truncated bool                `json:"truncated"`
		}{outcomeVoucherSourcesListed, body, truncated})
	})
}

// VoucherGenerationPayload 是生成口的线格式。firstNumber 与 digest 原样取自预览的答复；vouchers 是只出其中哪几张，写预览上的号，不带就是
// 全部。带了空的不当全部，拒收。
type VoucherGenerationPayload struct {
	LegalEntity string `json:"legalEntity"`
	Period      string `json:"period"`
	FirstNumber int    `json:"firstNumber"`
	Digest      string `json:"digest"`
	Vouchers    []int  `json:"vouchers"`
}

// VoucherBatchPayload 是作废与撤回入账的线格式，登记已入账不带 reason。
type VoucherBatchPayload struct {
	Batch  string `json:"batch"`
	Reason string `json:"reason"`
}

// VoucherIntake 译生成口与各个批次口的请求。
type VoucherIntake interface {
	IntakeVoucherGeneration(ctx context.Context, request *http.Request) (application.GenerateVouchersCommand, error)
	IntakeVoucherBatch(ctx context.Context, request *http.Request, decision OperatorDecision) (application.VoucherBatchCommand, error)
}

var _ VoucherIntake = (*OperatorDecisionIntake)(nil)

func (intake *OperatorDecisionIntake) IntakeVoucherGeneration(ctx context.Context, request *http.Request) (application.GenerateVouchersCommand, error) {
	none := application.GenerateVouchersCommand{}
	var payload VoucherGenerationPayload
	operator, err := intake.followUpPayload(ctx, request, OperatorDecisionVoucherPreparation, &payload)
	if err != nil {
		return none, err
	}
	if !operator.Customers.All() {
		return none, ErrEveryCustomerRequired
	}
	if payload.Digest == "" || payload.FirstNumber < 1 {
		return none, fmt.Errorf("%w: digest and firstNumber come from the preview", ErrMalformedRequest)
	}
	if payload.Vouchers != nil && len(payload.Vouchers) == 0 {
		return none, fmt.Errorf("%w: vouchers names none", ErrMalformedRequest)
	}
	plan, err := voucherPlanFrom(operator.Tenant, payload.LegalEntity, payload.Period, strconv.Itoa(payload.FirstNumber))
	if err != nil {
		return none, err
	}
	return application.GenerateVouchersCommand{Plan: plan, Digest: payload.Digest, Vouchers: payload.Vouchers, Operator: operatorEvidence(operator)}, nil
}

func (intake *OperatorDecisionIntake) IntakeVoucherBatch(
	ctx context.Context, request *http.Request, decision OperatorDecision,
) (application.VoucherBatchCommand, error) {
	var payload VoucherBatchPayload
	operator, err := intake.followUpPayload(ctx, request, decision, &payload)
	if err != nil {
		return application.VoucherBatchCommand{}, err
	}
	if !operator.Customers.All() {
		return application.VoucherBatchCommand{}, ErrEveryCustomerRequired
	}
	return application.VoucherBatchCommand{
		TenantID: operator.Tenant, Batch: strings.TrimSpace(payload.Batch), Reason: strings.TrimSpace(payload.Reason), Operator: operatorEvidence(operator),
	}, nil
}

func guardPost(response http.ResponseWriter, request *http.Request) bool {
	if request.Method == http.MethodPost {
		return true
	}
	response.Header().Set("Allow", http.MethodPost)
	writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
	return false
}

// NewGenerateVouchersEndpoint 照预览生成一批（POST /settlement-voucher-generations）。生成了 201，其余 200。
func NewGenerateVouchersEndpoint(intake VoucherIntake, decider VoucherDecider) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardPost(response, request) {
			return
		}
		command, err := intake.IntakeVoucherGeneration(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		result, err := decider.Generate(request.Context(), command)
		if errors.Is(err, application.ErrInvalidVoucherCommand) {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		answer := struct {
			Outcome string            `json:"outcome"`
			Refusal string            `json:"refusal,omitempty"`
			Batch   *voucherBatchBody `json:"batch,omitempty"`
		}{Outcome: string(result.Outcome), Refusal: string(result.Preview)}
		status := http.StatusOK
		if result.Outcome == application.VoucherBatchCreated {
			status = http.StatusCreated
			batch := voucherBatchBodyOf(result.Batch)
			answer.Batch = &batch
		}
		writeJSON(response, status, answer)
	})
}

// VoucherBatchDecision 是一个批次口办的那件事。
type VoucherBatchDecision func(ctx context.Context, command application.VoucherBatchCommand) (bool, error)

// NewDecideVoucherBatchEndpoint 是作废、登记已入账与撤回入账共用的口：三件事线格式相同，各认各的授予。
func NewDecideVoucherBatchEndpoint(intake VoucherIntake, decision OperatorDecision, decide VoucherBatchDecision) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardPost(response, request) {
			return
		}
		command, err := intake.IntakeVoucherBatch(request.Context(), request, decision)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		moved, err := decide(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrInvalidVoucherCommand):
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		case errors.Is(err, application.ErrVoucherBatchNotFound):
			writeProblem(response, http.StatusNotFound, codeVoucherBatchNotFound)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := outcomeVoucherBatchMoved
		if !moved {
			outcome = outcomeVoucherBatchStateElse
		}
		writeJSON(response, http.StatusOK, struct {
			Outcome string `json:"outcome"`
		}{outcome})
	})
}
