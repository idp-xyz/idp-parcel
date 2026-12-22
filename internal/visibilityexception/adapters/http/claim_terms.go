package visibilityhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 租户自己的索赔类型与索赔材料目录：查阅挂运营查阅读，登记挂登记册配置写——它与可索赔范围、授权名单是同一类登记。

type ClaimTermReader interface {
	ListTerms(ctx context.Context, tenant domain.TenantID) ([]ports.ClaimTerm, error)
}

type ClaimTermRegistrar interface {
	Register(ctx context.Context, command application.RegisterClaimTermCommand) (ports.ClaimTerm, ports.ClaimTermSaveOutcome, error)
}

type ClaimTermRegistrationIntake interface {
	IntakeClaimTermRegistration(ctx context.Context, request *http.Request) (application.RegisterClaimTermCommand, error)
}

var _ ClaimTermRegistrationIntake = (*OperatorRegistryIntake)(nil)

type claimTermBody struct {
	Kind string `json:"kind"`
	Ref  string `json:"ref"`
	Name string `json:"name"`
}

type claimTermListResponse struct {
	Outcome string          `json:"outcome"`
	Terms   []claimTermBody `json:"terms"`
}

type claimTermSaveResponse struct {
	Outcome string         `json:"outcome"`
	Term    *claimTermBody `json:"term,omitempty"`
}

func NewQueryClaimTermsEndpoint(intake OperationsTrackingIntake, reader ClaimTermReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		terms, err := reader.ListTerms(request.Context(), scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]claimTermBody, 0, len(terms))
		for _, term := range terms {
			bodies = append(bodies, claimTermBody{Kind: string(term.Kind), Ref: term.Ref, Name: term.Name})
		}
		writeJSON(response, http.StatusOK, claimTermListResponse{Outcome: "CLAIM_TERMS_LISTED", Terms: bodies})
	})
}

func NewRegisterClaimTermEndpoint(intake ClaimTermRegistrationIntake, registrar ClaimTermRegistrar) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeClaimTermRegistration(request.Context(), request)
		if err != nil {
			writeCatalogRegistrationIntakeProblem(response, err)
			return
		}
		term, outcome, err := registrar.Register(request.Context(), command)
		if err != nil || outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := claimTermSaveResponse{Outcome: string(outcome)}
		status := http.StatusOK
		switch outcome {
		case ports.ClaimTermRegistered, ports.ClaimTermRenamed:
			status = http.StatusCreated
			body.Term = &claimTermBody{Kind: string(term.Kind), Ref: term.Ref, Name: term.Name}
		case ports.ClaimTermAlreadyRegistered:
			body.Term = &claimTermBody{Kind: string(term.Kind), Ref: term.Ref, Name: term.Name}
		}
		writeJSON(response, status, body)
	})
}

// claimTermDocument 的 ref 为空即新登；带 tenantId 即拒，与其余登记批文同一条。
type claimTermDocument struct {
	TenantID json.RawMessage `json:"tenantId"`
	Kind     string          `json:"kind"`
	Ref      string          `json:"ref"`
	Name     string          `json:"name"`
}

func (intake *OperatorRegistryIntake) IntakeClaimTermRegistration(ctx context.Context, request *http.Request) (application.RegisterClaimTermCommand, error) {
	none := application.RegisterClaimTermCommand{}
	tenant, err := intake.authenticator.AuthenticateRegistryWrite(ctx, httpapi.BearerToken(request))
	if err != nil {
		return none, err
	}
	var document claimTermDocument
	if err := decodeClosedDecision(request.Body, &document); err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRegistration, err)
	}
	if len(document.TenantID) > 0 {
		return none, fmt.Errorf("%w: 租户取登录身份，载荷里不带", ErrMalformedRegistration)
	}
	kind := ports.ClaimTermKind(document.Kind)
	if kind != ports.ClaimKindTerm && kind != ports.ClaimMaterialTerm {
		return none, fmt.Errorf("%w: 目录种类 %q", ErrMalformedRegistration, document.Kind)
	}
	name := strings.TrimSpace(document.Name)
	if name == "" {
		return none, fmt.Errorf("%w: 名称不能留空", ErrMalformedRegistration)
	}
	if utf8.RuneCountInString(name) > ports.MaxClaimTermName {
		return none, fmt.Errorf("%w: 名称超过 %d 个字符", ErrMalformedRegistration, ports.MaxClaimTermName)
	}
	return application.RegisterClaimTermCommand{TenantID: tenant, Kind: kind, Ref: document.Ref, Name: name}, nil
}
