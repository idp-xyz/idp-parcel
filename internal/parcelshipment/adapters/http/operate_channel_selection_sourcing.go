package shipmenthttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是渠道择优取数登记的登记与查看口，以及并列裁决口。两种授予各自单独：登记取数等于定下每个渠道产品从哪个账号、
// 按哪版协议、用哪张价卡买面单；裁并列等于在比不出高下时替系统指定渠道。经办面单交易的人不因此能做这两件事。

const (
	// OperatorDecisionChannelSelectionSourcingRegistration 是登记渠道择优取数。
	OperatorDecisionChannelSelectionSourcingRegistration OperatorDecision = "CHANNEL_SELECTION_SOURCING_REGISTRATION"
	// OperatorDecisionLabelChannelTieRuling 是裁决渠道并列。
	OperatorDecisionLabelChannelTieRuling OperatorDecision = "LABEL_CHANNEL_TIE_RULING"
)

// channelCandidateSourcingPayload 是一个候选的三样指名：账号使用授权的登记标识，供应商协议的对象与版本，采购价卡的方案
// 标识与版本。
type channelCandidateSourcingPayload struct {
	Candidate        string `json:"candidate"`
	Authorization    string `json:"authorization"`
	Agreement        string `json:"agreement"`
	AgreementVersion string `json:"agreementVersion"`
	BuyPlan          string `json:"buyPlan"`
	BuyPlanVersion   string `json:"buyPlanVersion"`
}

// channelSelectionSourcingPayload 是登记口的线格式。constraint 取 UNCONSTRAINED（客户没有渠道约束）或 CONSTRAINED（只许
// allowedChannels 点名的那几个渠道）；pricingScope 是各候选的采购价卡所在的计价范围；grantee 是被授权人在商业登记里的
// 参与方标识。每一格都没有默认。
type channelSelectionSourcingPayload struct {
	Scope           string                            `json:"scope"`
	Constraint      string                            `json:"constraint"`
	AllowedChannels []string                          `json:"allowedChannels"`
	PricingScope    string                            `json:"pricingScope"`
	Grantee         string                            `json:"grantee"`
	Candidates      []channelCandidateSourcingPayload `json:"candidates"`
}

// ChannelSelectionSourcingRegistrationCommand 是译好的登记命令。
type ChannelSelectionSourcingRegistrationCommand struct {
	Sourcing     domain.ChannelSelectionSourcing
	RegisteredBy string
}

// ChannelSelectionSourcingIntake 译登记口的请求。
type ChannelSelectionSourcingIntake interface {
	IntakeChannelSelectionSourcingRegistration(ctx context.Context, request *http.Request) (ChannelSelectionSourcingRegistrationCommand, error)
}

// LabelTieRulingIntake 译并列裁决口的请求。
type LabelTieRulingIntake interface {
	IntakeLabelTieRuling(ctx context.Context, request *http.Request, now time.Time) (application.EstablishSelectedLabelTransactionCommand, error)
}

var (
	_ ChannelSelectionSourcingIntake = (*OperatorDecisionIntake)(nil)
	_ LabelTieRulingIntake           = (*OperatorDecisionIntake)(nil)
)

// ChannelSelectionSourcingRegistrar 是登记口转交的写口（事务壳在组合根）。
type ChannelSelectionSourcingRegistrar interface {
	RegisterChannelSelectionSourcing(ctx context.Context, command ChannelSelectionSourcingRegistrationCommand) (ports.ChannelSelectionSourcingRecord, error)
}

// ChannelSelectionSourcingsReader 是查看口读的窄面。
type ChannelSelectionSourcingsReader interface {
	ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ports.ChannelSelectionSourcingRecord, error)
}

// SelectedLabelTransactionEstablisher 是并列裁决口转交的编排：择优建立那一只，命令上带着裁决。
type SelectedLabelTransactionEstablisher interface {
	EstablishSelected(ctx context.Context, command application.EstablishSelectedLabelTransactionCommand) (application.SelectedLabelTransactionResult, error)
}

// IntakeChannelSelectionSourcingRegistration 译登记渠道择优取数（`/channel-selection-sourcing-registrations`）。租户取信封；
// 形状门在领域构造器。
func (intake *OperatorDecisionIntake) IntakeChannelSelectionSourcingRegistration(ctx context.Context, request *http.Request) (ChannelSelectionSourcingRegistrationCommand, error) {
	none := ChannelSelectionSourcingRegistrationCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionChannelSelectionSourcingRegistration)
	if err != nil {
		return none, err
	}
	var payload channelSelectionSourcingPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	spec := domain.ChannelSelectionSourcingSpec{
		Tenant: operator.Tenant, PricingScope: strings.TrimSpace(payload.PricingScope), Grantee: strings.TrimSpace(payload.Grantee),
	}
	if spec.Scope, err = domain.NewCommercialScopeReference(payload.Scope); err != nil {
		return none, fmt.Errorf("%w: scope: %v", ErrMalformedRequest, err)
	}
	if spec.Constraint, err = domain.ChannelConstraintKindFromName(payload.Constraint); err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	for index, raw := range payload.AllowedChannels {
		channel, err := domain.NewChannelCandidateID(strings.TrimSpace(raw))
		if err != nil {
			return none, fmt.Errorf("%w: allowedChannels[%d]: %v", ErrMalformedRequest, index, err)
		}
		spec.AllowedChannels = append(spec.AllowedChannels, channel)
	}
	for index, row := range payload.Candidates {
		candidate, err := domain.NewChannelCandidateID(strings.TrimSpace(row.Candidate))
		if err != nil {
			return none, fmt.Errorf("%w: candidates[%d].candidate: %v", ErrMalformedRequest, index, err)
		}
		spec.Candidates = append(spec.Candidates, domain.ChannelCandidateSourcing{
			Candidate: candidate, Authorization: strings.TrimSpace(row.Authorization), Agreement: strings.TrimSpace(row.Agreement),
			AgreementVersion: strings.TrimSpace(row.AgreementVersion), BuyPlan: strings.TrimSpace(row.BuyPlan),
			BuyPlanVersion: strings.TrimSpace(row.BuyPlanVersion),
		})
	}
	sourcing, err := domain.NewChannelSelectionSourcing(spec)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return ChannelSelectionSourcingRegistrationCommand{Sourcing: sourcing, RegisteredBy: operatorEvidence(operator)}, nil
}

// labelTieRulingPayload 是并列裁决的线格式：择优建立那几格，加点名的候选与依据。依据必带。
type labelTieRulingPayload struct {
	labelSelectedEstablishmentPayload
	Candidate string `json:"candidate"`
	Basis     string `json:"basis"`
}

// IntakeLabelTieRuling 译并列裁决（`/label-transactions/tie-rulings`）。按裁决渠道并列这一种决定认证；裁的人取认证结果。
func (intake *OperatorDecisionIntake) IntakeLabelTieRuling(ctx context.Context, request *http.Request, now time.Time) (application.EstablishSelectedLabelTransactionCommand, error) {
	none := application.EstablishSelectedLabelTransactionCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelChannelTieRuling)
	if err != nil {
		return none, err
	}
	var payload labelTieRulingPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	candidate, err := domain.NewChannelCandidateID(strings.TrimSpace(payload.Candidate))
	if err != nil {
		return none, fmt.Errorf("%w: candidate: %v", ErrMalformedRequest, err)
	}
	basis, err := optionalReferenceText("basis", payload.Basis)
	if err != nil {
		return none, err
	}
	if basis == "" {
		return none, fmt.Errorf("%w: basis is required for a tie ruling", ErrMalformedRequest)
	}
	command, err := intake.selectedEstablishmentOf(ctx, operator, payload.labelSelectedEstablishmentPayload, now)
	if err != nil {
		return none, err
	}
	command.Ruling = &application.ChannelTieRulingRequest{Candidate: candidate, Basis: basis, RuledBy: operatorEvidence(operator)}
	return command, nil
}

type channelCandidateSourcingBody struct {
	Candidate        string `json:"candidate"`
	Authorization    string `json:"authorization"`
	Agreement        string `json:"agreement"`
	AgreementVersion string `json:"agreementVersion"`
	BuyPlan          string `json:"buyPlan"`
	BuyPlanVersion   string `json:"buyPlanVersion"`
}

type channelSelectionSourcingBody struct {
	Scope           string                         `json:"scope"`
	Constraint      string                         `json:"constraint"`
	AllowedChannels []string                       `json:"allowedChannels"`
	PricingScope    string                         `json:"pricingScope"`
	Grantee         string                         `json:"grantee"`
	Candidates      []channelCandidateSourcingBody `json:"candidates"`
	Revision        int64                          `json:"revision"`
	RegisteredAt    string                         `json:"registeredAt"`
	RegisteredBy    string                         `json:"registeredBy"`
}

func channelSelectionSourcingBodyOf(record ports.ChannelSelectionSourcingRecord) channelSelectionSourcingBody {
	sourcing := record.Sourcing
	body := channelSelectionSourcingBody{
		Scope: sourcing.Scope().String(), Constraint: sourcing.Constraint().String(), AllowedChannels: []string{},
		PricingScope: sourcing.PricingScope(), Grantee: sourcing.Grantee(), Candidates: []channelCandidateSourcingBody{},
		Revision: record.Revision, RegisteredAt: record.RegisteredAt.UTC().Format(time.RFC3339Nano), RegisteredBy: record.RegisteredBy,
	}
	for _, channel := range sourcing.AllowedChannels() {
		body.AllowedChannels = append(body.AllowedChannels, channel.String())
	}
	for _, candidate := range sourcing.Candidates() {
		body.Candidates = append(body.Candidates, channelCandidateSourcingBody{
			Candidate: candidate.Candidate.String(), Authorization: candidate.Authorization, Agreement: candidate.Agreement,
			AgreementVersion: candidate.AgreementVersion, BuyPlan: candidate.BuyPlan, BuyPlanVersion: candidate.BuyPlanVersion,
		})
	}
	return body
}

type channelSelectionSourcingRegistrationResponse struct {
	Outcome  string                       `json:"outcome"`
	Sourcing channelSelectionSourcingBody `json:"sourcing"`
}

type channelSelectionSourcingsListResponse struct {
	Outcome string                         `json:"outcome"`
	Rows    []channelSelectionSourcingBody `json:"rows"`
}

const (
	outcomeChannelSelectionSourcingRegistered = "REGISTERED"
	outcomeChannelSelectionSourcingsListed    = "CHANNEL_SELECTION_SOURCINGS_LISTED"
)

// NewRegisterChannelSelectionSourcingEndpoint 交回登记口（POST /channel-selection-sourcing-registrations）。每次登记是该范围
// 的一条新修订。
func NewRegisterChannelSelectionSourcingEndpoint(intake ChannelSelectionSourcingIntake, registrar ChannelSelectionSourcingRegistrar) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeChannelSelectionSourcingRegistration(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		record, err := registrar.RegisterChannelSelectionSourcing(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusCreated, channelSelectionSourcingRegistrationResponse{
			Outcome: outcomeChannelSelectionSourcingRegistered, Sourcing: channelSelectionSourcingBodyOf(record),
		})
	})
}

// NewQueryChannelSelectionSourcingsEndpoint 交回查看口（GET /channel-selection-sourcings）：每个商业范围的最新修订。
func NewQueryChannelSelectionSourcingsEndpoint(intake LabelTransactionQueryIntake, reader ChannelSelectionSourcingsReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeLabelTransactionQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		// 择优取数登记按商业范围登，是租户这一层的配置，不挂客户账户：不按客户可见范围收窄。
		records, err := reader.ListCurrent(request.Context(), query.Scope.TenantID())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		rows := make([]channelSelectionSourcingBody, 0, len(records))
		for _, record := range records {
			rows = append(rows, channelSelectionSourcingBodyOf(record))
		}
		writeJSON(response, http.StatusOK, channelSelectionSourcingsListResponse{Outcome: outcomeChannelSelectionSourcingsListed, Rows: rows})
	})
}

// NewRuleLabelChannelTieEndpoint 交回并列裁决口（POST /label-transactions/tie-rulings）。它走择优建立同一只编排：重比一遍，
// 并列仍在且点名的在并列之中才按裁决译依据、建立交易；择优或翻译停下的答法与择优建立口相同。
func NewRuleLabelChannelTieEndpoint(intake LabelTieRulingIntake, establisher SelectedLabelTransactionEstablisher, now func() time.Time) http.Handler {
	return selectedEstablishmentEndpoint(
		func(ctx context.Context, request *http.Request) (application.EstablishSelectedLabelTransactionCommand, error) {
			return intake.IntakeLabelTieRuling(ctx, request, now())
		},
		establisher.EstablishSelected)
}
