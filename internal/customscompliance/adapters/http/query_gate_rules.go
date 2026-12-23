package customshttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// GateRuleCatalogueReader 是本端点消费的读口：「税费付款」与「毛重差异」两张规则表，和税费付款核对要不要写明付款人那一张的列表读面。查阅不触发判断、决定或
// 披露——接存储读面，不接应用编排（ADR-0077 Decision 一）。
type GateRuleCatalogueReader interface {
	ListDutyPaymentGateRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.DutyPaymentGateRuleEntry], error)
	ListWeightDiscrepancyGateRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry], error)
	ListPayerRequirements(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.PayerRequirementEntry], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ GateRuleCatalogueReader = ports.GateRuleCatalogueRead(nil)

// 业务结果的封闭集合：三本规则册各占一格。空册如实答空列表走 2xx 成格。
const (
	outcomeDutyPaymentGateRulesListed       = "DUTY_PAYMENT_GATE_RULES_LISTED"
	outcomeWeightDiscrepancyGateRulesListed = "WEIGHT_DISCREPANCY_GATE_RULES_LISTED"
	outcomePayerRequirementsListed          = "PAYER_REQUIREMENTS_LISTED"
)

// registry 查询参数的封闭集（未知值坏请求）：三本规则册，词取登记口的事物词去掉 gate-rule 尾巴。
const (
	registryDutyPaymentGateRule       = "duty-payment"
	registryWeightDiscrepancyGateRule = "weight-discrepancy"
	registryPayerRequirement          = "payer-requirement"
)

var gateRulePages = map[string]*cataloguepage.Catalogue{
	registryDutyPaymentGateRule:       ports.DutyPaymentGateRulePages,
	registryWeightDiscrepancyGateRule: ports.WeightDiscrepancyGateRulePages,
	registryPayerRequirement:          ports.PayerRequirementPages,
}

// NewQueryGateRulesEndpoint 交回门禁规则册查阅的 HTTP 入口（GET /customs-gate-rules）。
//
// 不并进 /customs-gate-conditions：那一册只有一本、端点不设 registry 分派，规则两册各有各的行形状；也不在门禁目录的行上
// 挂规则——规则要按自己的键翻页、按自己的登记时刻排，挂在目录行上就得跟着目录翻。三册共用本端点按 registry
// 分派，判据同 /customs-ports-paths。
//
// 每把键至多一行、不分版本：同键换规则答内容冲突，读面不为它造版本列。规则原样上列，不做批次顶替程序的那道选择——
// 哪一份管哪一批次是门禁编排的判断（GateConditionView 点读口）。
func NewQueryGateRulesEndpoint(
	intake CatalogueQueryIntake,
	reader GateRuleCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		registry := values.Get("registry")
		catalogue, known := gateRulePages[registry]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := catalogue.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		tenant := query.Scope.Tenant()

		switch registry {
		case registryDutyPaymentGateRule:
			serveDutyPaymentGateRules(response, request, reader, tenant, query.Limit, pageQuery)
		case registryWeightDiscrepancyGateRule:
			serveWeightDiscrepancyGateRules(response, request, reader, tenant, query.Limit, pageQuery)
		case registryPayerRequirement:
			servePayerRequirements(response, request, reader, tenant, query.Limit, pageQuery)
		}
	})
}

func gateRuleKeyBody(
	scope domain.DecisionScopeReference,
	action domain.GuardedAction,
	boundary domain.CustomsProcedureReference,
	registeredAt time.Time,
	registeredBy string,
) gateRuleKey {
	return gateRuleKey{
		Scope:        scope.String(),
		Action:       action.String(),
		Boundary:     boundary.String(),
		RegisteredAt: registeredAt.UTC().Format(time.RFC3339Nano),
		RegisteredBy: registeredBy,
	}
}

func serveDutyPaymentGateRules(
	response http.ResponseWriter,
	request *http.Request,
	reader GateRuleCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListDutyPaymentGateRules(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]dutyPaymentGateRuleBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		body := dutyPaymentGateRuleBody{
			gateRuleKey:      gateRuleKeyBody(entry.Scope, entry.Action, entry.Boundary, entry.RegisteredAt, entry.RegisteredBy),
			NotAPrecondition: entry.Rule.NotAPrecondition(),
			AcceptCoverage:   []string{},
			AcceptDelta:      []string{},
			AcceptValidity:   []string{},
		}
		if !body.NotAPrecondition {
			coverage, delta, validity := entry.Rule.Accepts()
			body.AcceptCoverage = wordsOf(coverage)
			body.AcceptDelta = wordsOf(delta)
			body.AcceptValidity = wordsOf(validity)
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, dutyPaymentGateRuleListResponse{
		Outcome: outcomeDutyPaymentGateRulesListed,
		Rules:   bodies,
		Page:    page.Page(limit),
	})
}

func serveWeightDiscrepancyGateRules(
	response http.ResponseWriter,
	request *http.Request,
	reader GateRuleCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListWeightDiscrepancyGateRules(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]weightDiscrepancyGateRuleBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		body := weightDiscrepancyGateRuleBody{
			gateRuleKey:      gateRuleKeyBody(entry.Scope, entry.Action, entry.Boundary, entry.RegisteredAt, entry.RegisteredBy),
			NotAPrecondition: entry.Rule.NotAPrecondition(),
		}
		if maxDelta, unit, ok := entry.Rule.MaxDelta(); ok {
			body.MaxDelta, body.Unit = maxDelta, unit
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, weightDiscrepancyGateRuleListResponse{
		Outcome: outcomeWeightDiscrepancyGateRulesListed,
		Rules:   bodies,
		Page:    page.Page(limit),
	})
}

func servePayerRequirements(
	response http.ResponseWriter,
	request *http.Request,
	reader GateRuleCatalogueReader,
	tenant domain.TenantID,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListPayerRequirements(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]payerRequirementBody, 0, len(page.Rows))
	for _, entry := range page.Rows {
		bodies = append(bodies, payerRequirementBody{
			Procedure:     entry.Procedure.String(),
			PayerRequired: entry.Requirement == domain.PayerRequired,
			RegisteredAt:  entry.RegisteredAt.UTC().Format(time.RFC3339Nano),
		})
	}
	writeJSON(response, http.StatusOK, payerRequirementListResponse{
		Outcome: outcomePayerRequirementsListed,
		Rules:   bodies,
		Page:    page.Page(limit),
	})
}

type payerRequirementListResponse struct {
	Outcome string                 `json:"outcome"`
	Rules   []payerRequirementBody `json:"rules"`
	Page    cataloguepage.Page     `json:"page"`
}

type payerRequirementBody struct {
	Procedure     string `json:"procedure"`
	PayerRequired bool   `json:"payerRequired"`
	RegisteredAt  string `json:"registeredAt"`
}

// wordsOf 把一个接受集合写成它的封闭词，次序照领域交回的（已去重排序）。
func wordsOf[T fmt.Stringer](members []T) []string {
	words := make([]string, 0, len(members))
	for _, member := range members {
		words = append(words, member.String())
	}
	return words
}

type dutyPaymentGateRuleListResponse struct {
	Outcome string                    `json:"outcome"`
	Rules   []dutyPaymentGateRuleBody `json:"rules"`
	Page    cataloguepage.Page        `json:"page"`
}

type weightDiscrepancyGateRuleListResponse struct {
	Outcome string                          `json:"outcome"`
	Rules   []weightDiscrepancyGateRuleBody `json:"rules"`
	Page    cataloguepage.Page              `json:"page"`
}

// gateRuleKey 是两册共有的几格：门禁三维键、登记时刻与登记人。scope 为 * 的是随监管程序登的一份。registeredBy 缺席即受控
// 命令登的或迁移 0044 之前登的，没记是谁，不补成任何人。
type gateRuleKey struct {
	Scope        string `json:"scope"`
	Action       string `json:"action"`
	Boundary     string `json:"boundary"`
	RegisteredAt string `json:"registeredAt"`
	RegisteredBy string `json:"registeredBy,omitempty"`
}

// dutyPaymentGateRuleBody 是一条「税费付款」规则：notAPrecondition 为真即这一步不看付款核对，三个集合都是空数组；否则三个
// 集合是各轴可接受的取值，各非空。
type dutyPaymentGateRuleBody struct {
	gateRuleKey
	NotAPrecondition bool     `json:"notAPrecondition"`
	AcceptCoverage   []string `json:"acceptCoverage"`
	AcceptDelta      []string `json:"acceptDelta"`
	AcceptValidity   []string `json:"acceptValidity"`
}

// weightDiscrepancyGateRuleBody 是一条「毛重差异」规则：notAPrecondition 为真即这一步不比毛重，容差与单位缺席；否则容差与
// 单位都在，容差是领域规整过的十进制写法（登 0.50 读回 0.5）。
type weightDiscrepancyGateRuleBody struct {
	gateRuleKey
	NotAPrecondition bool   `json:"notAPrecondition"`
	MaxDelta         string `json:"maxDelta,omitempty"`
	Unit             string `json:"unit,omitempty"`
}
