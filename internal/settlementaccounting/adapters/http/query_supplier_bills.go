package settlementhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 供应商账单与应付页的两个读口（UC-SA-004；票 document-numbering/11）：一份账单的各行连同匹配与审核去向，以及审核应付册。
// 账单的列表仍是 GET /settlement-statements?registry=supplier-bill-reception 那一本，这里不另立第二个列表口。两口同本包其余读口：
// 只读、租户只取自接入面、读不回答 NO_ANSWER_FORMED 而不答空。

// —— 一份供应商账单的各行 ——

// SupplierBillLineReader 是账单各行查阅消费的读口。
type SupplierBillLineReader interface {
	FindSupplierBillLines(ctx context.Context, tenant domain.TenantID, claim, version string) (ports.SupplierBillLines, bool, error)
}

var _ SupplierBillLineReader = ports.SupplierBillLineRead(nil)

const (
	outcomeSupplierBillLinesListed = "SUPPLIER_BILL_LINES_LISTED"
	// 主张与版本不在本租户册上是如实答案（200），不是读口故障。
	outcomeSupplierBillNotFound = "SUPPLIER_BILL_NOT_FOUND"
)

type supplierBillLinesResponse struct {
	Outcome                  string                 `json:"outcome"`
	Claim                    string                 `json:"claim,omitempty"`
	ClaimVersion             string                 `json:"claimVersion,omitempty"`
	Supplier                 string                 `json:"supplier,omitempty"`
	SupplierBillNumber       string                 `json:"supplierBillNumber,omitempty"`
	LegalEntity              string                 `json:"legalEntity,omitempty"`
	Period                   string                 `json:"period,omitempty"`
	Currency                 string                 `json:"currency,omitempty"`
	ReceivedAt               string                 `json:"receivedAt,omitempty"`
	SupplementsClaim         string                 `json:"supplementsClaim,omitempty"`
	AuditAuthorityConfigured *bool                  `json:"auditAuthorityConfigured,omitempty"`
	Auditor                  string                 `json:"auditor,omitempty"`
	EscalationApprover       string                 `json:"escalationApprover,omitempty"`
	EscalationCeiling        string                 `json:"escalationCeiling,omitempty"`
	ReplacedBy               string                 `json:"replacedBy,omitempty"`
	OperationEvidence        string                 `json:"operationEvidence,omitempty"`
	RecordedAt               string                 `json:"recordedAt,omitempty"`
	Lines                    []supplierBillLineBody `json:"lines,omitempty"`
}

// supplierBillLineBody 逐字段透出一行主张、它的匹配与审核去向。
//
// classification 是逐行匹配分类原名；缺席即接收记录上这一行没有匹配，不补「未匹配」。expectedVersion 缺席是「没有对应
// 发生项」的正面形状，那时也没有 expectedAmount 与 varianceAmount。varianceAmount 是主张减预期，正为供应商多收。
//
// matchedAmount 是这一行能通过的上限（已匹配金额，ADR-0357 决定二）；decisions 是这一行上的各份审核决定；passedAmount、
// rejectedAmount、openDisputeAmount、undecidedAmount 是它们按结果分开的四个和。这一行还能不能审、审哪一段由审核口答，读面不代填
// 「待审核」。mustEscalate 说这一行超过了此刻登的越权升级上限（escalationCeiling），通过它要由升级审批人来。
type supplierBillLineBody struct {
	Line              string                     `json:"line"`
	FeeItem           string                     `json:"feeItem"`
	ClaimedAmount     string                     `json:"claimedAmount"`
	Classification    string                     `json:"classification,omitempty"`
	ExpectedVersion   string                     `json:"expectedVersion,omitempty"`
	ExpectedAmount    string                     `json:"expectedAmount,omitempty"`
	VarianceAmount    string                     `json:"varianceAmount,omitempty"`
	Basis             string                     `json:"basis,omitempty"`
	MatchedAt         string                     `json:"matchedAt,omitempty"`
	MatchedAmount     string                     `json:"matchedAmount"`
	PassedAmount      string                     `json:"passedAmount"`
	RejectedAmount    string                     `json:"rejectedAmount"`
	OpenDisputeAmount string                     `json:"openDisputeAmount"`
	UndecidedAmount   string                     `json:"undecidedAmount"`
	MustEscalate      bool                       `json:"mustEscalate"`
	Decisions         []supplierBillDecisionBody `json:"decisions"`
	Cost              *supplierBillLineCostBody  `json:"cost,omitempty"`
}

// supplierBillLineCostBody 照 ports.SupplierBillLineCost 转写：所对那笔成本此刻的样子。没点名成本或那一版读不到时整格缺席；
// replacedBy 与 currentAmount 只在它后来被纠正了才有。
type supplierBillLineCostBody struct {
	Manual        bool     `json:"manual"`
	Reason        string   `json:"reason"`
	Scope         string   `json:"scope,omitempty"`
	OccurredAt    string   `json:"occurredAt"`
	Parcels       []string `json:"parcels"`
	Amount        string   `json:"amount"`
	ReplacedBy    string   `json:"replacedBy,omitempty"`
	CurrentAmount string   `json:"currentAmount,omitempty"`
	Withdrawn     bool     `json:"withdrawn"`
	PassedAmount  string   `json:"passedAmount"`
}

// supplierBillDecisionBody 是一行上的一份审核决定：verdict 是 PASSED / DISPUTED / REJECTED，rangeFrom、rangeTo 是这一行主张
// 金额上的那一段（最小币单位，左闭右开），resolvesDispute 是再审所解的争议。auditor 是审核授权册上的审核方，operationEvidence
// 是点下这一次的操作者，两者不是一回事（ADR-0340 决定三）。通过的那一份带 payable：它形成的审核应付。
type supplierBillDecisionBody struct {
	Decision          string                   `json:"decision"`
	Verdict           string                   `json:"verdict"`
	RangeFrom         string                   `json:"rangeFrom"`
	RangeTo           string                   `json:"rangeTo"`
	Amount            string                   `json:"amount"`
	Basis             string                   `json:"basis,omitempty"`
	ResolvesDispute   string                   `json:"resolvesDispute,omitempty"`
	ClaimVersion      string                   `json:"claimVersion,omitempty"`
	Auditor           string                   `json:"auditor"`
	OperationEvidence string                   `json:"operationEvidence,omitempty"`
	AuditedAt         string                   `json:"auditedAt"`
	Payable           *supplierBillPayableBody `json:"payable,omitempty"`
}

// supplierBillPayableBody 是一份通过的决定形成的审核应付。documentNumber 是应付单号，与 documentNumberAbsence 恰出其一（没有号的
// 不答空串、不拿应付标识顶，ADR-0355 决定十一）。
type supplierBillPayableBody struct {
	Payable               string `json:"payable"`
	DocumentNumber        string `json:"documentNumber,omitempty"`
	DocumentNumberAbsence string `json:"documentNumberAbsence,omitempty"`
	Amount                string `json:"amount"`
	Currency              string `json:"currency"`
}

// NewQuerySupplierBillLinesEndpoint 交回一份账单各行查阅的 HTTP 入口（GET /settlement-supplier-bill-lines?claim=&version=）。账单册
// 目录行只带计数（明细归详情面）；审核要从这份账单自己的行里挑已匹配、还没有应付的那一行。claim 或 version 缺即坏请求，在准入
// 之后才判：渠道未配置时答复对一切请求内容一致（ADR-0055 决定三）。按一份账单取行，不按 ADR-0144 翻页。
func NewQuerySupplierBillLinesEndpoint(intake CatalogueQueryIntake, reader SupplierBillLineReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		claim, version := request.URL.Query().Get("claim"), request.URL.Query().Get("version")
		if claim == "" || version == "" {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		found, has, err := reader.FindSupplierBillLines(request.Context(), query.Scope.Tenant(), claim, version)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !has {
			writeJSON(response, http.StatusOK, supplierBillLinesResponse{Outcome: outcomeSupplierBillNotFound})
			return
		}
		configured := found.AuditAuthorityConfigured
		body := supplierBillLinesResponse{
			Outcome: outcomeSupplierBillLinesListed, Claim: found.Claim, ClaimVersion: found.ClaimVersion,
			Supplier: found.Supplier, SupplierBillNumber: found.SupplierBillNumber, LegalEntity: found.LegalEntity, Period: found.Period, Currency: found.Currency,
			ReceivedAt: rfc3339(found.ReceivedAt), SupplementsClaim: found.Supplements, AuditAuthorityConfigured: &configured,
			Auditor: found.Auditor, EscalationApprover: found.EscalationApprover, ReplacedBy: found.ReplacedBy,
			OperationEvidence: found.OperationEvidence, RecordedAt: rfc3339(found.RecordedAt),
			Lines: make([]supplierBillLineBody, 0, len(found.Lines)),
		}
		if found.EscalationCeilingMinor != nil {
			body.EscalationCeiling = minorAmount(*found.EscalationCeilingMinor)
		}
		for _, line := range found.Lines {
			body.Lines = append(body.Lines, supplierBillLineBodyOf(line))
		}
		writeJSON(response, http.StatusOK, body)
	})
}

func supplierBillLineBodyOf(line ports.SupplierBillLineEntry) supplierBillLineBody {
	body := supplierBillLineBody{
		Line: line.Line, FeeItem: line.FeeItem, ClaimedAmount: minorAmount(line.ClaimedMinor),
		Classification: line.Classification, ExpectedVersion: line.ExpectedVersion, Basis: line.Basis,
		MatchedAt: optionalInstant(line.MatchedAt), MatchedAmount: minorAmount(line.MatchedMinor),
		PassedAmount: minorAmount(line.PassedMinor), RejectedAmount: minorAmount(line.RejectedMinor),
		OpenDisputeAmount: minorAmount(line.OpenDisputeMinor), UndecidedAmount: minorAmount(line.UndecidedMinor), MustEscalate: line.MustEscalate,
		Decisions: make([]supplierBillDecisionBody, 0, len(line.Decisions)),
	}
	if line.ExpectedVersion != "" {
		body.ExpectedAmount = minorAmount(line.ExpectedMinor)
		body.VarianceAmount = minorAmount(line.ClaimedMinor - line.ExpectedMinor)
	}
	if cost := line.Cost; cost != nil {
		body.Cost = &supplierBillLineCostBody{
			Manual: cost.Manual, Reason: cost.Reason, Scope: cost.Scope, OccurredAt: rfc3339(cost.OccurredAt), Parcels: textsOrEmpty(cost.Parcels),
			Amount: minorAmount(cost.AmountMinor), ReplacedBy: cost.ReplacedBy, Withdrawn: cost.Withdrawn, PassedAmount: minorAmount(cost.PassedMinor),
		}
		if cost.ReplacedBy != "" {
			body.Cost.CurrentAmount = minorAmount(cost.CurrentMinor)
		}
	}
	for _, decision := range line.Decisions {
		entry := supplierBillDecisionBody{
			Decision: decision.Decision, Verdict: decision.Verdict,
			RangeFrom: minorAmount(decision.RangeFromMinor), RangeTo: minorAmount(decision.RangeToMinor),
			Amount: minorAmount(decision.RangeToMinor - decision.RangeFromMinor), Basis: decision.Basis,
			ResolvesDispute: decision.ResolvesDispute, ClaimVersion: decision.ClaimVersion, Auditor: decision.AuditorRef,
			OperationEvidence: decision.OperationEvidence, AuditedAt: rfc3339(decision.AuditedAt),
		}
		if payable := decision.Payable; payable != nil {
			entry.Payable = &supplierBillPayableBody{
				Payable: payable.Payable, DocumentNumber: payable.DocumentNumber, DocumentNumberAbsence: payable.DocumentNumberAbsence,
				Amount: minorAmount(payable.AmountMinor), Currency: payable.Currency,
			}
		}
		body.Decisions = append(body.Decisions, entry)
	}
	return body
}

// —— 审核应付册 ——

// AuditedPayableCatalogueReader 是审核应付册查阅消费的读口。
type AuditedPayableCatalogueReader interface {
	ListAuditedPayables(
		ctx context.Context,
		tenant domain.TenantID,
		filter ports.AuditedPayableFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.AuditedPayableCatalogueRow], error)
}

var _ AuditedPayableCatalogueReader = ports.AuditedPayableCatalogueRead(nil)

// 空册仍是 LISTED：「还没有形成过审核应付」是如实答案。
const outcomeAuditedPayablesListed = "AUDITED_PAYABLES_LISTED"

// auditedPayableListResponse 的 truncated 为真：本页之后还有，即 page.next 不为空。本册不带计数，truncated 照票
// catalogue-read-pagination-rollout spec「已带计数与 truncated 的待办队列保留这两格」对 truncated 的改法。检索维在库里对全册筛，
// 不是在这一页里筛，所以按应付单号检索，页外的那一笔照样找得到。
type auditedPayableListResponse struct {
	Outcome   string               `json:"outcome"`
	Truncated bool                 `json:"truncated"`
	Payables  []auditedPayableBody `json:"payables"`
	Page      cataloguepage.Page   `json:"page"`
	// Facets 给出付清与没付清的各有几笔（settled）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// auditedPayableBody 逐字段透出一笔审核应付。documentNumber 与 documentNumberAbsence 恰出其一，理由同 supplierBillPayableBody；
// payable 是调用方生成的应付标识（幂等键，也是形成它的那份审核决定的标识），给技术详情，不当应付单号给人看。rangeFrom、rangeTo
// 是它通过的那一段，resolvesDispute 是它解的争议（ADR-0357）；读不到那份决定时两段都缺席。paidAmount 是真实付款核销到它上面的净额，
// settled 是付足了没有：它们说的是核销，不改 amount，贷项也不净入 amount（UC-SA-004 结果语义）。
type auditedPayableBody struct {
	Payable               string `json:"payable"`
	DocumentNumber        string `json:"documentNumber,omitempty"`
	DocumentNumberAbsence string `json:"documentNumberAbsence,omitempty"`
	Claim                 string `json:"claim"`
	Line                  string `json:"line"`
	ExpectedVersion       string `json:"expectedVersion"`
	Supplier              string `json:"supplier"`
	Period                string `json:"period"`
	LegalEntity           string `json:"legalEntity"`
	Account               string `json:"account"`
	Currency              string `json:"currency"`
	Amount                string `json:"amount"`
	PaidAmount            string `json:"paidAmount"`
	Settled               bool   `json:"settled"`
	Auditor               string `json:"auditor"`
	OperationEvidence     string `json:"operationEvidence,omitempty"`
	AuditedAt             string `json:"auditedAt"`
	RecordedAt            string `json:"recordedAt"`
	RangeFrom             string `json:"rangeFrom,omitempty"`
	RangeTo               string `json:"rangeTo,omitempty"`
	ResolvesDispute       string `json:"resolvesDispute,omitempty"`
	SupplierBillNumber    string `json:"supplierBillNumber,omitempty"`
	// feeItem 与 parcels 取自它凭的那笔成本，读不到时缺席与空。
	FeeItem string   `json:"feeItem,omitempty"`
	Parcels []string `json:"parcels"`
}

// NewQueryAuditedPayablesEndpoint 交回审核应付册的 HTTP 入口（GET /settlement-audited-payables）。可选检索维 documentNumber、
// claim、supplier 各自精确相等、同给取交集（ports.AuditedPayableFilter），在声明 ports.AuditedPayablePages 里登为选择器；翻页与
// q 按同一份声明在 Intake 之后解码。不收别的参数，理由同 NewQuerySettlementStatementsEndpoint。
func NewQueryAuditedPayablesEndpoint(intake CatalogueQueryIntake, reader AuditedPayableCatalogueReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		filter := ports.AuditedPayableFilter{
			DocumentNumber: values.Get("documentNumber"), Claim: values.Get("claim"), Supplier: values.Get("supplier"),
		}
		pageQuery, err := ports.AuditedPayablePages.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListAuditedPayables(request.Context(), query.Scope.Tenant(), filter, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]auditedPayableBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, auditedPayableBody{
				Payable: row.Payable, DocumentNumber: row.DocumentNumber, DocumentNumberAbsence: row.DocumentNumberAbsence,
				Claim: row.Claim, Line: row.Line, ExpectedVersion: row.ExpectedVersion, Supplier: row.Supplier, Period: row.Period,
				LegalEntity: row.LegalEntity, Account: row.Account, Currency: row.Currency, Amount: minorAmount(row.AmountMinor),
				PaidAmount: minorAmount(row.PaidMinor), Settled: row.PaidMinor >= row.AmountMinor,
				Auditor: row.AuditorRef, OperationEvidence: row.OperationEvidence,
				AuditedAt: rfc3339(row.AuditedAt), RecordedAt: rfc3339(row.RecordedAt),
				RangeFrom: optionalMinor(row.RangeFromMinor), RangeTo: optionalMinor(row.RangeToMinor),
				ResolvesDispute: row.ResolvesDispute, SupplierBillNumber: row.SupplierBillNumber,
				FeeItem: row.FeeItem, Parcels: textsOrEmpty(row.Parcels),
			})
		}
		writeJSON(response, http.StatusOK, auditedPayableListResponse{
			Outcome: outcomeAuditedPayablesListed, Truncated: page.Next != "", Payables: bodies, Page: page.Page(query.Limit),
			Facets: page.Facets,
		})
	})
}

// optionalMinor 转写一格可缺的金额：缺席不出这一格，不拿零顶。
func optionalMinor(value *int64) string {
	if value == nil {
		return ""
	}
	return minorAmount(*value)
}
