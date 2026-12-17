package tfhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 自动关段规则的登记口与上列。登记认的是「运段关闭」那一种运营决定：规则就是把逐段关的那个决定预先作出来，能关一段的人才能定它，
// 不另立一种授予。

// SegmentAutoClosureRuleIntake 把已认证的一次登记翻成命令。
type SegmentAutoClosureRuleIntake interface {
	IntakeSegmentAutoClosureRule(ctx context.Context, request *http.Request) (application.RegisterSegmentAutoClosureRuleCommand, error)
}

// SegmentAutoClosureRulePayload 是线格式：开没开、开着时货离段满多少小时、提交的人看着的那一版（还没有任何一版即 0）。版次由系统编，
// 登记人取认证结果，两样都不收。
type SegmentAutoClosureRulePayload struct {
	Enabled      bool `json:"enabled"`
	QuietHours   int  `json:"quietHours"`
	AfterVersion int  `json:"afterVersion"`
}

func (payload SegmentAutoClosureRulePayload) Command(operator OperatorIdentity) (application.RegisterSegmentAutoClosureRuleCommand, error) {
	if operator.Tenant.String() == "" {
		return application.RegisterSegmentAutoClosureRuleCommand{}, ErrOperatorIdentityMissing
	}
	return application.RegisterSegmentAutoClosureRuleCommand{
		TenantID: operator.Tenant, Enabled: payload.Enabled, QuietHours: payload.QuietHours,
		AfterVersion: payload.AfterVersion, Operator: operator.Operator,
	}, nil
}

// IntakeSegmentAutoClosureRule 译自动关段规则（`/transport-fulfillment-segment-auto-closure-rule-registrations`）。
func (intake *OperatorDecisionIntake) IntakeSegmentAutoClosureRule(
	ctx context.Context,
	request *http.Request,
) (application.RegisterSegmentAutoClosureRuleCommand, error) {
	operator, err := intake.identityFor(ctx, request, OperatorDecisionSegmentClosure)
	if err != nil {
		return application.RegisterSegmentAutoClosureRuleCommand{}, err
	}
	var payload SegmentAutoClosureRulePayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.RegisterSegmentAutoClosureRuleCommand{}, err
	}
	return payload.Command(operator)
}

func (UnconfiguredIntake) IntakeSegmentAutoClosureRule(context.Context, *http.Request) (application.RegisterSegmentAutoClosureRuleCommand, error) {
	return application.RegisterSegmentAutoClosureRuleCommand{}, ErrAccessChannelNotConfigured
}

var (
	_ SegmentAutoClosureRuleIntake = (*OperatorDecisionIntake)(nil)
	_ SegmentAutoClosureRuleIntake = UnconfiguredIntake{}
)

// SegmentAutoClosureRuleRegistrar 是本口转交的编排。
type SegmentAutoClosureRuleRegistrar interface {
	Register(
		ctx context.Context,
		command application.RegisterSegmentAutoClosureRuleCommand,
	) (application.RegisterSegmentAutoClosureRuleResult, error)
}

// NewRegisterSegmentAutoClosureRuleEndpoint 交回自动关段规则登记的 HTTP 入口。
func NewRegisterSegmentAutoClosureRuleEndpoint(intake SegmentAutoClosureRuleIntake, registrar SegmentAutoClosureRuleRegistrar) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.RegisterSegmentAutoClosureRuleResult, error, bool) {
		command, err := intake.IntakeSegmentAutoClosureRule(request.Context(), request)
		if err != nil {
			return application.RegisterSegmentAutoClosureRuleResult{}, err, false
		}
		result, err := registrar.Register(request.Context(), command)
		return result, err, true
	}, writeSegmentAutoClosureRuleOutcome)
}

// segmentAutoClosureRuleResponse 是封闭响应形状。rule 是在册的最近一版；cause 与 field 只随`未受理`。
type segmentAutoClosureRuleResponse struct {
	Outcome string                      `json:"outcome"`
	Rule    *segmentAutoClosureRuleBody `json:"rule,omitempty"`
	Cause   string                      `json:"cause,omitempty"`
	Field   string                      `json:"field,omitempty"`
}

// segmentAutoClosureRuleBody 是规则的一版；停用的那一版没有 quietHours。
type segmentAutoClosureRuleBody struct {
	Version      int    `json:"version"`
	Enabled      bool   `json:"enabled"`
	QuietHours   int    `json:"quietHours,omitempty"`
	RegisteredBy string `json:"registeredBy"`
	RecordedAt   string `json:"recordedAt"`
}

func segmentAutoClosureRuleBodyOf(rule domain.SegmentAutoClosureRule) segmentAutoClosureRuleBody {
	return segmentAutoClosureRuleBody{
		Version: rule.Version(), Enabled: rule.Enabled(), QuietHours: rule.QuietHours(),
		RegisteredBy: rule.RegisteredBy().String(), RecordedAt: rfc3339(rule.RecordedAt()),
	}
}

func writeSegmentAutoClosureRuleOutcome(response http.ResponseWriter, result application.RegisterSegmentAutoClosureRuleResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := segmentAutoClosureRuleResponse{Outcome: outcome, Cause: result.NotAcceptedCause(), Field: result.NotAcceptedField()}
	if rule, present := result.Rule(); present {
		version := segmentAutoClosureRuleBodyOf(rule)
		body.Rule = &version
	}
	// ADR-0022：只有新落了一版用 201，其余都是形成了的答案（200）。
	status := http.StatusOK
	if result.Outcome() == application.SegmentAutoClosureRuleRegistered {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

const outcomeSegmentAutoClosureRulesListed = "SEGMENT_AUTO_CLOSURE_RULES_LISTED"

type segmentAutoClosureRuleListResponse struct {
	Outcome string                       `json:"outcome"`
	Rules   []segmentAutoClosureRuleBody `json:"rules"`
	Page    cataloguepage.Page           `json:"page"`
}

// serveSegmentAutoClosureRules 上列登过的各版规则，第一行是此刻生效的那一版。空册答 []：没登过，段由运营逐段关。
func serveSegmentAutoClosureRules(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListSegmentAutoClosureRules(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]segmentAutoClosureRuleBody, 0, len(page.Rows))
	for _, rule := range page.Rows {
		bodies = append(bodies, segmentAutoClosureRuleBodyOf(rule))
	}
	writeJSON(response, http.StatusOK, segmentAutoClosureRuleListResponse{
		Outcome: outcomeSegmentAutoClosureRulesListed, Rules: bodies, Page: page.Page(limit),
	})
}
