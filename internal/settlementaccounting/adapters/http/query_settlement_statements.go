package settlementhttp

import (
	"context"
	"net/http"
	"net/url"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// StatementCatalogueReader 是本端点消费的读口：客户对账单册（UC-SA-003）、还没出账的应收账户与供应商
// 账单接收册（UC-SA-004）的列表读面。
type StatementCatalogueReader interface {
	ListCustomerStatements(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CustomerStatementCatalogueRow], error)
	ListSupplierBillReceptions(
		ctx context.Context,
		tenant domain.TenantID,
		filter ports.SupplierBillReceptionFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SupplierBillReceptionCatalogueRow], error)
	ListUnbilledAccounts(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.UnbilledAccountRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ StatementCatalogueReader = ports.StatementCatalogueRead(nil)

const (
	outcomeCustomerStatementsListed     = "CUSTOMER_STATEMENTS_LISTED"
	outcomeSupplierBillReceptionsListed = "SUPPLIER_BILL_RECEPTIONS_LISTED"
	outcomeUnbilledAccountsListed       = "UNBILLED_ACCOUNTS_LISTED"
)

const (
	registryCustomerStatement     = "customer-statement"
	registrySupplierBillReception = "supplier-bill-reception"
	registryUnbilledAccount       = "unbilled-account"
)

// NewQuerySettlementStatementsEndpoint 交回对账单页两本册子的 HTTP 入口
// （GET /settlement-statements，票 admin-skeleton-closure-batch/04）。
//
// 只上已发布对账单：草稿可以重新计算，发布后单号、费用范围与金额才不可覆盖——把
// 可变的草稿与冻结的已发布单摆进同一张目录，读者就无从知道手上这一行还会不会变。
//
// **不下推账期归集或裁定参数**：哪些费用进这一期由 UC-SA-003 按截单时刻归集，异议
// 如何裁定由裁定用例形成；查阅面收下这些参数就等于让目录读口长出第二种「处置」语义。
// 翻页、排序与 q 由端点按各册的声明（ports.CustomerStatementPages、ports.SupplierBillReceptionPages）
// 解码（ADR-0144 决定六）；按 registry 分派与解码都排在 Intake 之后（catalogue-read-pagination-rollout spec「端点先
// Intake、后解码查询参数」）。
func NewQuerySettlementStatementsEndpoint(
	intake CatalogueQueryIntake,
	reader StatementCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		tenant := query.Scope.Tenant()
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}

		switch values.Get("registry") {
		case registryCustomerStatement:
			serveCustomerStatements(response, request, values, reader, tenant, query.Scope.Customers(), query.Limit)
		case registrySupplierBillReception:
			serveSupplierBillReceptions(response, request, values, reader, tenant, query.Limit)
		case registryUnbilledAccount:
			serveUnbilledAccounts(response, request, values, reader, tenant, query.Scope.Customers(), query.Limit)
		default:
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		}
	})
}

func serveCustomerStatements(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader StatementCatalogueReader,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
) {
	pageQuery, err := ports.CustomerStatementPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListCustomerStatements(request.Context(), tenant, visible, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]customerStatementBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, customerStatementBodyOf(row))
	}
	writeJSON(response, http.StatusOK, customerStatementListResponse{
		Outcome:    outcomeCustomerStatementsListed,
		Statements: bodies,
		Page:       page.Page(limit),
		Facets:     page.Facets,
	})
}

func customerStatementBodyOf(row ports.CustomerStatementCatalogueRow) customerStatementBody {
	disputes := make([]statementDisputeBody, 0, len(row.Disputes))
	for _, dispute := range row.Disputes {
		disputes = append(disputes, statementDisputeBody{
			Dispute:               dispute.Dispute,
			DocumentNumber:        dispute.DocumentNumber,
			DocumentNumberAbsence: dispute.DocumentNumberAbsence,
			Charge:                dispute.Charge,
			DisputedAmount:        minorAmount(dispute.DisputedMinor),
			Reason:                dispute.Reason,
			OpenedAt:              rfc3339(dispute.OpenedAt),
			Resolution:            dispute.Resolution,
			ResolutionRef:         dispute.ResolutionRef,
			ResolvedAt:            optionalInstant(dispute.ResolvedAt),
		})
	}
	inclusions := make([]subsequentInclusionBody, 0, len(row.SubsequentInclusions))
	for _, inclusion := range row.SubsequentInclusions {
		inclusions = append(inclusions, subsequentInclusionBody{
			Inclusion:        inclusion.Inclusion,
			Kind:             inclusion.Kind,
			OriginalPeriod:   inclusion.OriginalPeriod,
			SubsequentPeriod: inclusion.SubsequentPeriod,
			Charge:           inclusion.Charge,
			Adjustment:       inclusion.Adjustment,
			IncludedAt:       rfc3339(inclusion.IncludedAt),
		})
	}
	return customerStatementBody{
		StatementNumber:      row.StatementNumber,
		Account:              row.Account,
		LegalEntity:          row.LegalEntity,
		Counterparty:         row.Counterparty,
		Period:               row.Period,
		Currency:             row.Currency,
		TotalAmount:          minorAmount(row.TotalMinor),
		ReceivedAmount:       minorAmount(row.ReceivedMinor),
		Settled:              row.VoidedAt != nil || row.ReceivedMinor == row.TotalMinor,
		Progress:             string(row.Progress),
		LineCount:            row.LineCount,
		AdjustmentCount:      row.AdjustmentCount,
		CompensationCount:    row.CompensationCount,
		PublishedAt:          rfc3339(row.PublishedAt),
		Voided:               row.VoidedAt != nil,
		VoidBasis:            row.VoidBasis,
		VoidedAt:             optionalInstant(row.VoidedAt),
		Disputes:             disputes,
		SubsequentInclusions: inclusions,
	}
}

func serveSupplierBillReceptions(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader StatementCatalogueReader,
	tenant domain.TenantID,
	limit int,
) {
	// claim、supplier、supplierBillNumber 三个可选检索维在全册里精确找（ports.SupplierBillReceptionFilter）；它们是查找，不是
	// 处置参数，在声明里登为选择器，取值进游标摘要。
	pageQuery, err := ports.SupplierBillReceptionPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	filter := ports.SupplierBillReceptionFilter{
		Claim: values.Get("claim"), Supplier: values.Get("supplier"), SupplierBillNumber: values.Get("supplierBillNumber"),
	}
	page, err := reader.ListSupplierBillReceptions(request.Context(), tenant, filter, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]supplierBillReceptionBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		classifications := make(map[string]int64, len(row.ClassificationCounts))
		for classification, lines := range row.ClassificationCounts {
			classifications[classification] = lines
		}
		bodies = append(bodies, supplierBillReceptionBody{
			Claim:                       row.Claim,
			ClaimVersion:                row.ClaimVersion,
			Supplier:                    row.Supplier,
			LegalEntity:                 row.LegalEntity,
			Period:                      row.Period,
			Currency:                    row.Currency,
			LineCount:                   row.LineCount,
			MatchCount:                  row.MatchCount,
			TotalClaimedAmount:          minorAmount(row.TotalClaimedMinor),
			ClassificationCounts:        classifications,
			PayableLineCount:            row.PayableLineCount,
			PayableAmount:               minorAmount(row.PayableMinor),
			MatchedWithoutPayableCount:  row.MatchedWithoutPayableCount,
			RejectedAmount:              minorAmount(row.RejectedMinor),
			OpenDisputeAmount:           minorAmount(row.OpenDisputeMinor),
			UndecidedAmount:             minorAmount(row.UndecidedMinor),
			SupplierBillNumber:          row.SupplierBillNumber,
			AuditAuthorityConfigured:    row.AuditAuthorityConfigured,
			AuditAuthorityConfiguredNow: row.AuditAuthorityConfiguredNow,
			Auditor:                     row.Auditor,
			EscalationApprover:          row.EscalationApprover,
			WaitsFor:                    row.WaitsFor,
			Progress:                    string(row.Progress),
			ReplacedBy:                  row.ReplacedBy,
			ReceivedAt:                  rfc3339(row.ReceivedAt),
			SupplementsClaim:            row.Supplements,
			OperationEvidence:           row.OperationEvidence,
			RecordedAt:                  rfc3339(row.RecordedAt),
		})
	}
	writeJSON(response, http.StatusOK, supplierBillReceptionListResponse{
		Outcome:    outcomeSupplierBillReceptionsListed,
		Truncated:  page.Next != "",
		Receptions: bodies,
		Page:       page.Page(limit),
		Facets:     page.Facets,
	})
}

type customerStatementListResponse struct {
	Outcome    string                  `json:"outcome"`
	Statements []customerStatementBody `json:"statements"`
	Page       cataloguepage.Page      `json:"page"`
	Facets     cataloguepage.Facets    `json:"facets,omitempty"`
}

// customerStatementBody 逐字段透出一张已发布对账单。
//
// lineCount、adjustmentCount 与 compensationCount 是费用行、调整行与赔付行的**行数**，不是金额：明细是详情面
// 的内容，但「这张单里有几行」与「一行都没有」得分得开。总额不由行数派生，两者各自
// 照实转写——CONTEXT 要求总额严格等于所含明细之和，那是写口的不变量，读口重算一遍
// 只会在两处各说一套。几个计数是行数不是金额，故用数不用串。
//
// voidBasis 与 voidedAt 成对缺席表示未作废。作废不删行不改总额，替代单用新单号，
// 所以「已作废」是这一行上的留痕而不是它的消失。voided 恒在场，与作废两格在场与否同说一件事：
// 它是两册状态维的名字（ports.CustomerStatementPages），筛选维名只取答复体的字段名（ADR-0144 决定四）。
//
// receivedAmount 是核到这张单上的净额，不改单的总额；settled 是两者相等或单已作废，同是筛选维。progress 见 ports.CustomerStatementProgress。legalEntity 与 counterparty 照结算账户册，
// 册上没有这个账户时缺席。
type customerStatementBody struct {
	StatementNumber      string                    `json:"statementNumber"`
	Account              string                    `json:"account"`
	LegalEntity          string                    `json:"legalEntity,omitempty"`
	Counterparty         string                    `json:"counterparty,omitempty"`
	Period               string                    `json:"period"`
	Currency             string                    `json:"currency"`
	TotalAmount          string                    `json:"totalAmount"`
	ReceivedAmount       string                    `json:"receivedAmount"`
	Settled              bool                      `json:"settled"`
	Progress             string                    `json:"progress"`
	LineCount            int64                     `json:"lineCount"`
	AdjustmentCount      int64                     `json:"adjustmentCount"`
	CompensationCount    int64                     `json:"compensationCount"`
	PublishedAt          string                    `json:"publishedAt"`
	Voided               bool                      `json:"voided"`
	VoidBasis            string                    `json:"voidBasis,omitempty"`
	VoidedAt             string                    `json:"voidedAt,omitempty"`
	Disputes             []statementDisputeBody    `json:"disputes"`
	SubsequentInclusions []subsequentInclusionBody `json:"subsequentInclusions"`
}

// statementDisputeBody 逐字段透出一项异议。裁定三件（结论、依据、时刻）同在或同缺；
// 未裁定时三键皆不出现，不代填「待处理」——那会把「还没人裁」写成一个看起来已经有人
// 处置过的结论。无争议部分继续确认、开票、付款或核销，故异议挂在单上而不改单的总额。
//
// documentNumber 是争议号；没有争议号的不出这一格（不答空串、不拿争议标识顶），改出 documentNumberAbsence：
// ISSUED_BEFORE_NUMBERING（上线前开立）或 NUMBERING_TIME_ZONE_NOT_CONFIGURED（开立时单据编号时区未配置），ADR-0355 决定十一。
type statementDisputeBody struct {
	Dispute               string `json:"dispute"`
	DocumentNumber        string `json:"documentNumber,omitempty"`
	DocumentNumberAbsence string `json:"documentNumberAbsence,omitempty"`
	Charge                string `json:"charge"`
	DisputedAmount        string `json:"disputedAmount"`
	Reason                string `json:"reason"`
	OpenedAt              string `json:"openedAt"`
	Resolution            string `json:"resolution,omitempty"`
	ResolutionRef         string `json:"resolutionRef,omitempty"`
	ResolvedAt            string `json:"resolvedAt,omitempty"`
}

// subsequentInclusionBody 逐字段透出一笔后续账期纳入。没有金额键——金额永远在费用或
// 调整本体上，纳入只拥有关系（`UC-SA-003` 不创建任何调整）。adjustment 缺席是
// LATE_CHARGE 的正面形状（迁移 0007：迟到费用不得指名调整），不是漏登。
type subsequentInclusionBody struct {
	Inclusion        string `json:"inclusion"`
	Kind             string `json:"kind"`
	OriginalPeriod   string `json:"originalPeriod"`
	SubsequentPeriod string `json:"subsequentPeriod"`
	Charge           string `json:"charge"`
	Adjustment       string `json:"adjustment,omitempty"`
	IncludedAt       string `json:"includedAt"`
}

// supplierBillReceptionListResponse 的 truncated 为真：本页之后还有，即 page.next 不为空。本册不带计数，truncated 照票
// catalogue-read-pagination-rollout spec「已带计数与 truncated 的待办队列保留这两格」对 truncated 的改法；缺省序不带条件的
// 第一页上，它与迁移前同义——还有更早收到的账单。
type supplierBillReceptionListResponse struct {
	Outcome    string                      `json:"outcome"`
	Truncated  bool                        `json:"truncated"`
	Receptions []supplierBillReceptionBody `json:"receptions"`
	Page       cataloguepage.Page          `json:"page"`
	// Facets 给出走到每一步的各有几张（progress）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// supplierBillReceptionBody 逐字段透出一份供应商账单主张。
//
// auditAuthorityConfigured 照实转写而不折成「可审核」：授权未配置时审核停在未决，
// 不默认放行也不虚构授权人（UC-SA-004）；把它译成一个动作可用性，就是在读面上替
// 审核步骤做了那个判断。它是接收那一刻的快照；auditAuthorityConfiguredNow 是读这一刻审核授权册上有没有这一组，审核步骤
// 读的是后者（ports.SupplierBillReceptionCatalogueRow）。
//
// 账单册的几样汇总（票 document-numbering/11）照 ports.SupplierBillReceptionCatalogueRow 转写：classificationCounts 以逐行匹配
// 分类原名作键，没有那一类就没有那个键；matchedWithoutPayableCount 说的是已匹配而还没有应付的行数，不说它们可审核。金额同
// 本包其余读口，是最小币单位的整数串。supplementsClaim 与 operationEvidence 缺席即没有被追加的原主张、这一份不记提交方。
//
// 按范围审核之后（ADR-0357）另带：rejectedAmount、openDisputeAmount、undecidedAmount 是已拒绝、仍在争议中、还没有任何结果的金额
// （payableAmount 即已通过的），只是求和；supplierBillNumber 是供应商账单号册上的号，缺席读作未记——页面对这种旧行照旧从主张
// 标识取号显示，读口不拆。
//
// auditor 是此刻登的审核人，没登缺席；progress 是走到哪（ports.SupplierBillProgress）；replacedBy 是同一份主张最新的那一版，这一版就是
// 最新的时缺席。
type supplierBillReceptionBody struct {
	Claim                       string           `json:"claim"`
	ClaimVersion                string           `json:"claimVersion"`
	Supplier                    string           `json:"supplier"`
	LegalEntity                 string           `json:"legalEntity"`
	Period                      string           `json:"period"`
	Currency                    string           `json:"currency"`
	LineCount                   int64            `json:"lineCount"`
	MatchCount                  int64            `json:"matchCount"`
	TotalClaimedAmount          string           `json:"totalClaimedAmount"`
	ClassificationCounts        map[string]int64 `json:"classificationCounts"`
	PayableLineCount            int64            `json:"payableLineCount"`
	PayableAmount               string           `json:"payableAmount"`
	MatchedWithoutPayableCount  int64            `json:"matchedWithoutPayableCount"`
	RejectedAmount              string           `json:"rejectedAmount"`
	OpenDisputeAmount           string           `json:"openDisputeAmount"`
	UndecidedAmount             string           `json:"undecidedAmount"`
	SupplierBillNumber          string           `json:"supplierBillNumber,omitempty"`
	AuditAuthorityConfigured    bool             `json:"auditAuthorityConfigured"`
	AuditAuthorityConfiguredNow bool             `json:"auditAuthorityConfiguredNow"`
	Auditor                     string           `json:"auditor,omitempty"`
	EscalationApprover          string           `json:"escalationApprover,omitempty"`
	WaitsFor                    []string         `json:"waitsFor,omitempty"`
	Progress                    string           `json:"progress"`
	ReplacedBy                  string           `json:"replacedBy,omitempty"`
	ReceivedAt                  string           `json:"receivedAt"`
	SupplementsClaim            string           `json:"supplementsClaim,omitempty"`
	OperationEvidence           string           `json:"operationEvidence,omitempty"`
	RecordedAt                  string           `json:"recordedAt"`
}

// —— 挂着未了结争议的客户对账单 ——

// DisputedStatementReader 是挂着未了结争议的对账单查阅消费的读口。
type DisputedStatementReader interface {
	ListDisputedCustomerStatements(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (ports.DisputedCustomerStatements, error)
}

var _ DisputedStatementReader = ports.DisputedStatementRead(nil)

// 空清单仍是 LISTED：「此刻没有挂着未了结争议的单」是如实答案，张数 0 只在读口真答了 0 时出现。
const outcomeDisputedCustomerStatementsListed = "DISPUTED_CUSTOMER_STATEMENTS_LISTED"

// disputedCustomerStatementsResponse 保留迁移前的张数与 truncated，外加 page（票 catalogue-read-pagination-rollout
// spec「已带计数与 truncated 的待办队列保留这两格」）：disputedCount 仍是整个队列的张数，不随 q 变；truncated 是本页之后还有，
// 即 page.next 不为空。
type disputedCustomerStatementsResponse struct {
	Outcome       string                  `json:"outcome"`
	DisputedCount int                     `json:"disputedCount"`
	Truncated     bool                    `json:"truncated"`
	Statements    []customerStatementBody `json:"statements"`
	Page          cataloguepage.Page      `json:"page"`
}

// NewQueryDisputedCustomerStatementsEndpoint 交回挂着未了结争议的客户对账单查阅的 HTTP 入口
// （GET /settlement-disputed-statements），连同全部张数与是否截断。何为未了结、为何不数相对方待确认，见
// ports.DisputedCustomerStatements。行形与对账单册同一份，对账单页按同一套列读它；翻页、排序与 q 按
// ports.DisputedCustomerStatementPages 在 Intake 之后解码。
//
// 不另立裁定参数，理由同 NewQuerySettlementStatementsEndpoint：争议怎样处理由裁定用例形成，查阅面只答哪些单还在等。
func NewQueryDisputedCustomerStatementsEndpoint(
	intake CatalogueQueryIntake,
	reader DisputedStatementReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		pageQuery, err := ports.DisputedCustomerStatementPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		listed, err := reader.ListDisputedCustomerStatements(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			// 读不回不伪装成 0 张：首页把 0 读成「没有待对账的」，等人裁的异议就没人看见了。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]customerStatementBody, 0, len(listed.Statements))
		for _, row := range listed.Statements {
			bodies = append(bodies, customerStatementBodyOf(row))
		}
		writeJSON(response, http.StatusOK, disputedCustomerStatementsResponse{
			Outcome:       outcomeDisputedCustomerStatementsListed,
			DisputedCount: listed.Count,
			Truncated:     listed.Next != "",
			Statements:    bodies,
			Page:          cataloguepage.NewPage(query.Limit, listed.Next, listed.Total),
		})
	})
}

// —— 一张对账单自己的费用行 ——

// StatementLineReader 是对账单费用行查阅消费的读口。
type StatementLineReader interface {
	FindStatementLines(ctx context.Context, tenant domain.TenantID, visible domain.CustomerVisibility, number string) (ports.StatementLines, bool, error)
}

var _ StatementLineReader = ports.StatementLineRead(nil)

const (
	outcomeStatementLinesListed = "STATEMENT_LINES_LISTED"
	// 单号不在本租户册上是如实答案（200），不是读口故障。
	outcomeStatementNotFound = "STATEMENT_NOT_FOUND"
)

type statementLinesResponse struct {
	Outcome     string              `json:"outcome"`
	Statement   string              `json:"statement,omitempty"`
	Currency    string              `json:"currency,omitempty"`
	PublishedAt string              `json:"publishedAt,omitempty"`
	VoidedAt    string              `json:"voidedAt,omitempty"`
	Lines       []statementLineBody `json:"lines,omitempty"`
	// Compensations 缺席就是这张单上没有赔付。
	Compensations []statementCompensationBody `json:"compensations,omitempty"`
	// Adjustments 是这张单带走的调整；LaterAdjustments 是单上各笔费用在这张单之外的调整。缺席就是没有。
	Adjustments      []statementAdjustmentBody `json:"adjustments,omitempty"`
	LaterAdjustments []statementAdjustmentBody `json:"laterAdjustments,omitempty"`
}

// statementAdjustmentBody 照 ports.StatementAdjustmentEntry 转写，空着的几格不出现。
type statementAdjustmentBody struct {
	Adjustment        string   `json:"adjustment"`
	Charge            string   `json:"charge"`
	Kind              string   `json:"kind"`
	Direction         string   `json:"direction"`
	Amount            string   `json:"amount"`
	FeeItem           string   `json:"feeItem,omitempty"`
	Parcels           []string `json:"parcels,omitempty"`
	OriginalStatement string   `json:"originalStatement,omitempty"`
	CarriedOn         string   `json:"carriedOn,omitempty"`
	SubsequentPeriod  string   `json:"subsequentPeriod,omitempty"`
	FormedAt          string   `json:"formedAt"`
}

func statementAdjustmentBodies(entries []ports.StatementAdjustmentEntry) []statementAdjustmentBody {
	bodies := make([]statementAdjustmentBody, 0, len(entries))
	for _, entry := range entries {
		bodies = append(bodies, statementAdjustmentBody{
			Adjustment: entry.Adjustment, Charge: entry.Charge, Kind: entry.Kind, Direction: entry.Direction, Amount: minorAmount(entry.AmountMinor),
			FeeItem: entry.FeeItem, Parcels: entry.Parcels, OriginalStatement: entry.OriginalStatement, CarriedOn: entry.CarriedOn,
			SubsequentPeriod: entry.SubsequentPeriod, FormedAt: rfc3339(entry.FormedAt),
		})
	}
	return bodies
}

// statementCompensationBody 是单上的一行赔付。amount 为正是抵给客户的，为负是改定之后收回的。
type statementCompensationBody struct {
	Compensation string `json:"compensation"`
	Claim        string `json:"claim"`
	Parcel       string `json:"parcel"`
	Amount       string `json:"amount"`
}

type statementLineBody struct {
	Charge string `json:"charge"`
	Amount string `json:"amount"`
	// 费用不在册上时三格缺席。
	FeeItem         string   `json:"feeItem,omitempty"`
	AttributionDate string   `json:"attributionDate,omitempty"`
	Parcels         []string `json:"parcels,omitempty"`
}

// NewQueryStatementLinesEndpoint 交回一张对账单费用行查阅的 HTTP 入口（GET /settlement-statement-lines?statement=）。对账单册的目录
// 行只带行数（明细归详情面）；登记争议要从这张单自己的行里选费用、核金额与提出时刻，从按页上列的费用册里反查会漏掉页外的费用，
// 也认不出作废单上的行（ADR-0354 决定一、三）。statement 缺即坏请求，在准入之后才判：渠道未配置时答复对一切请求内容一致
// （ADR-0055 决定三）。按一张单取行，不按 ADR-0144 翻页。
func NewQueryStatementLinesEndpoint(intake CatalogueQueryIntake, reader StatementLineReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		number := request.URL.Query().Get("statement")
		if number == "" {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		found, has, err := reader.FindStatementLines(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), number)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !has {
			writeJSON(response, http.StatusOK, statementLinesResponse{Outcome: outcomeStatementNotFound})
			return
		}
		body := statementLinesResponse{
			Outcome: outcomeStatementLinesListed, Statement: found.StatementNumber, Currency: found.Currency,
			PublishedAt: rfc3339(found.PublishedAt), VoidedAt: optionalInstant(found.VoidedAt),
			Lines:       make([]statementLineBody, 0, len(found.Lines)),
			Adjustments: statementAdjustmentBodies(found.Adjustments), LaterAdjustments: statementAdjustmentBodies(found.LaterAdjustments),
		}
		for _, line := range found.Lines {
			body.Lines = append(body.Lines, statementLineBody{
				Charge: line.Charge, Amount: minorAmount(line.AmountMinor), FeeItem: line.FeeItem, AttributionDate: line.AttributionDate, Parcels: line.Parcels,
			})
		}
		for _, line := range found.Compensations {
			body.Compensations = append(body.Compensations, statementCompensationBody{
				Compensation: line.Compensation, Claim: line.Claim, Parcel: line.Parcel, Amount: minorAmount(line.AmountMinor),
			})
		}
		writeJSON(response, http.StatusOK, body)
	})
}
