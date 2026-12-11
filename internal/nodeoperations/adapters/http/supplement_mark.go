package nodeopshttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是补录货物上的号码命令口（node-operations「补录货物上的号码」）：复核页上由人指名一件待识别实物，写下货上的号与所凭依据，
// 服务端随即按补录的号再问一次 PS。补录是照货物写下观察，不是作判断，与手工登记收寄同一种运营决定（`MANUAL_RECEPTION_ENTRY`）：
// 能照收货单据录一次送站的人，也就能照货物把号补上；身份照旧由 PS 答。

// MarkSupplementIntake 把一次已认证的补录请求译成命令。租户与补录人只取认证结果，请求体指名判断版本、写号码与所凭依据。
type MarkSupplementIntake interface {
	IntakeMarkSupplement(ctx context.Context, request *http.Request) (application.SupplementMarkCommand, error)
}

// MarkSupplementHandler 是本口转交的补录编排，装配负责把它包进一笔事务。
type MarkSupplementHandler interface {
	Supplement(ctx context.Context, command application.SupplementMarkCommand) (application.SupplementMarkResult, error)
}

var (
	_ MarkSupplementIntake = (*OperatorDecisionIntake)(nil)
	_ MarkSupplementIntake = UnconfiguredIntake{}
)

// NewSupplementMarkEndpoint 交回补录口（`/node-operations/mark-supplements`）。按 ADR-0022 映射：追加了一版（关联收寄、冲突版，或仍
// 认不出而追加的「待识别 · 已核对」）答 201；已有结果、补录冲突与不补录的各格是形成了的答案，答 200 带 outcome。指名本租户册上
// 没有的版本答 404，与越权探针同答；号码、所凭依据缺件答 400。身份核对读不动、落册或意图入队失败答 5xx：册上什么也没追加，补录人
// 稍后重试。
func NewSupplementMarkEndpoint(intake MarkSupplementIntake, handler MarkSupplementHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeMarkSupplement(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := handler.Supplement(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrRecheckSubjectNotFound):
			writeProblem(response, http.StatusNotFound, codeJudgmentNotVisible)
			return
		case errors.Is(err, application.ErrSupplementCommandRejected):
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeSupplementOutcome(response, result)
	})
}

// markSupplementResponse 是本口的封闭响应形状。outcome 取补录结果枚举的原名。supplementedVersion 恒在场，是指名补录的那一版；
// judgmentVersion 只随追加了一版的各格出现；currentVersion 与 recordedOutcome 随已有结果与补录冲突出现，是答复所指的那一版与它的
// 判断种类。其余各格与重核口同名同义，说的是答复所指的那一版；markSupplement 是那一版来源里的补录（没有就整键缺席）——补录冲突
// 时它就是先补录的那个号。
type markSupplementResponse struct {
	Outcome               string              `json:"outcome"`
	SupplementedVersion   string              `json:"supplementedVersion"`
	JudgmentVersion       string              `json:"judgmentVersion,omitempty"`
	CurrentVersion        string              `json:"currentVersion,omitempty"`
	RecordedOutcome       string              `json:"recordedOutcome,omitempty"`
	Unit                  string              `json:"unit,omitempty"`
	Node                  string              `json:"node,omitempty"`
	Association           string              `json:"association,omitempty"`
	Candidates            []string            `json:"candidates,omitempty"`
	IdentityConflict      bool                `json:"identityConflict,omitempty"`
	IdentityConflictCause string              `json:"identityConflictCause,omitempty"`
	ServiceMarkers        []string            `json:"serviceMarkers,omitempty"`
	ServiceResultCheck    string              `json:"serviceResultCheck,omitempty"`
	IdentityCheck         string              `json:"identityCheck,omitempty"`
	MarkSupplement        *markSupplementBody `json:"markSupplement,omitempty"`
	deliveryScopeCheckFields
}

func writeSupplementOutcome(response http.ResponseWriter, result application.SupplementMarkResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := markSupplementResponse{Outcome: outcome, SupplementedVersion: result.Supplemented().String()}
	status := http.StatusOK
	if record, present := result.Record(); present {
		switch result.Outcome() {
		case application.SupplementIntakeFormed, application.SupplementIdentityConflict, application.SupplementStillPending:
			body.JudgmentVersion = record.JudgmentVersion.String()
			status = http.StatusCreated
		case application.SupplementExistingResult, application.SupplementConflict:
			body.CurrentVersion = record.JudgmentVersion.String()
			body.RecordedOutcome = record.Kind.String()
		}
		if record.Intake.Version().String() != "" {
			body.Unit = record.Intake.Unit().String()
			body.Node = record.Intake.Node().String()
			if association, associated := record.Intake.Association(); associated {
				body.Association = association.String()
			}
		}
		for _, candidate := range record.Candidates {
			body.Candidates = append(body.Candidates, candidate.String())
		}
		body.IdentityConflict = record.IdentityConflict
		body.IdentityConflictCause = record.IdentityConflictCause.String()
		body.ServiceMarkers = append(body.ServiceMarkers, record.ServiceMarkers...)
		body.ServiceResultCheck = record.ServiceResultCheck.String()
		body.IdentityCheck = record.IdentityCheck.String()
		body.deliveryScopeCheckFields = deliveryScopeCheckFieldsOf(record.DeliveryScopeCheck)
		if supplement := record.Source.Supplement; supplement.Present() {
			body.MarkSupplement = &markSupplementBody{Mark: supplement.Mark, RecordedBy: supplement.RecordedBy, Basis: supplement.Basis}
		}
	}
	writeJSON(response, status, body)
}

// markSupplementPayload 是补录的线格式：指名一版判断，写货上的号与所凭依据。
type markSupplementPayload struct {
	JudgmentVersion string `json:"judgmentVersion"`
	Mark            string `json:"mark"`
	Basis           string `json:"basis"`
}

// IntakeMarkSupplement 译补录（`/node-operations/mark-supplements`）。先认证、后解载荷：没有这一种决定的人看不到载荷校验的结果。
// 号码与所凭依据的缺件由编排判（ErrSupplementCommandRejected），这里只判指名的版本读得懂。
func (intake *OperatorDecisionIntake) IntakeMarkSupplement(ctx context.Context, request *http.Request) (application.SupplementMarkCommand, error) {
	none := application.SupplementMarkCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionManualReceptionEntry)
	if err != nil {
		return none, err
	}
	var payload markSupplementPayload
	if err := decodeClosedDocument(request, &payload); err != nil {
		return none, err
	}
	if strings.TrimSpace(payload.JudgmentVersion) == "" {
		return none, fmt.Errorf("%w: judgmentVersion is required", ErrMalformedRequest)
	}
	version, err := domain.NewIntakeResultVersion(payload.JudgmentVersion)
	if err != nil {
		return none, fmt.Errorf("%w: judgmentVersion: %v", ErrMalformedRequest, err)
	}
	return application.SupplementMarkCommand{
		TenantID:   operator.Tenant,
		Version:    version,
		Mark:       payload.Mark,
		RecordedBy: operator.Operator,
		Basis:      payload.Basis,
	}, nil
}

// IntakeMarkSupplement 同 IntakeReception：不读请求，只答未配置。
func (UnconfiguredIntake) IntakeMarkSupplement(context.Context, *http.Request) (application.SupplementMarkCommand, error) {
	return application.SupplementMarkCommand{}, ErrAccessChannelNotConfigured
}
