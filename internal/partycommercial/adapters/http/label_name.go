package commercialhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 范围叫法与服务产品名称。不进发布摘要。同内容再写答已登记，换叫法不覆盖。
//
// 查阅行挂运营查阅读的 Intake；两个登记口挂操作者渠道的登记册 Intake（ADR-0100 决定四）：它们改的是租户给人看的
// 名册，提交方与授予同登记写面那一族，租户只从信封来、载荷里带 tenantId 即拒。

type LabelNameReader interface {
	ListScopeNames(ctx context.Context, tenant domain.TenantID) ([]ports.CommercialScopeName, error)
}

// LabelNameRegistrar 的两个写口在调用方的事务里跑：谁开事务由组合根定，这里只转交。
type LabelNameRegistrar interface {
	SaveScopeName(ctx context.Context, tenant domain.TenantID, scope, name, registrant string) (ports.LabelSaveOutcome, error)
	SaveDisplayName(ctx context.Context, tenant domain.TenantID, objectID, version, name string) (ports.LabelSaveOutcome, error)
}

// ScopeNameRegistration 与 DisplayNameRegistration 是两口译出的命令：租户是认证出的，其余三格已去首尾空白且非空。
type ScopeNameRegistration struct {
	Registrant string
	Tenant     domain.TenantID
	Scope      string
	Name       string
}

type DisplayNameRegistration struct {
	Tenant   domain.TenantID
	ObjectID string
	Version  string
	Name     string
}

type ScopeNameRegistrationIntake interface {
	IntakeScopeNameRegistration(ctx context.Context, request *http.Request) (ScopeNameRegistration, error)
}

type DisplayNameRegistrationIntake interface {
	IntakeDisplayNameRegistration(ctx context.Context, request *http.Request) (DisplayNameRegistration, error)
}

var (
	_ ScopeNameRegistrationIntake   = (*OperatorRegistryIntake)(nil)
	_ DisplayNameRegistrationIntake = (*OperatorRegistryIntake)(nil)
)

func NewQueryScopeNamesEndpoint(intake CommercialCatalogueIntake, reader LabelNameReader) http.Handler {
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
		names, err := reader.ListScopeNames(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := make([]scopeNameBody, 0, len(names))
		for _, name := range names {
			body = append(body, scopeNameBody{Scope: name.Scope, Name: name.Name})
		}
		writeJSON(response, http.StatusOK, scopeNameListResponse{Outcome: "SCOPE_NAMES_LISTED", Scopes: body})
	})
}

func NewRegisterScopeNameEndpoint(intake ScopeNameRegistrationIntake, registrar LabelNameRegistrar) http.Handler {
	return newRegistrationEndpoint(intake.IntakeScopeNameRegistration,
		func(ctx context.Context, registration ScopeNameRegistration) (ports.LabelSaveOutcome, error) {
			return registrar.SaveScopeName(ctx, registration.Tenant, registration.Scope, registration.Name, registration.Registrant)
		}, writeLabelSaveAnswer)
}

func NewRegisterDisplayNameEndpoint(intake DisplayNameRegistrationIntake, registrar LabelNameRegistrar) http.Handler {
	return newRegistrationEndpoint(intake.IntakeDisplayNameRegistration,
		func(ctx context.Context, registration DisplayNameRegistration) (ports.LabelSaveOutcome, error) {
			return registrar.SaveDisplayName(ctx, registration.Tenant, registration.ObjectID, registration.Version, registration.Name)
		}, writeLabelSaveAnswer)
}

// 四种结果都是业务答案、同一状态码：NOT_FOUND 说的是「这一版服务产品不存在」，是改载荷才会好的事，但它经由 outcome
// 而不是 4xx 交出——管理台按 outcome 分支，这里不另立一套码。
func writeLabelSaveAnswer(response http.ResponseWriter, outcome ports.LabelSaveOutcome) {
	writeJSON(response, http.StatusOK, map[string]string{"outcome": string(outcome)})
}

func (intake *OperatorRegistryIntake) IntakeScopeNameRegistration(ctx context.Context, request *http.Request) (ScopeNameRegistration, error) {
	operator, document, err := authenticateOperatorAndDecode[scopeNameDocument](ctx, intake, request, scopeNameTenant)
	if err != nil {
		return ScopeNameRegistration{}, err
	}
	scope, name := strings.TrimSpace(document.Scope), strings.TrimSpace(document.Name)
	if scope == "" || name == "" {
		return ScopeNameRegistration{}, fmt.Errorf("%w: 范围编号和叫法都不能留空", ErrMalformedRequest)
	}
	return ScopeNameRegistration{Tenant: operator.Tenant, Registrant: operator.Operator.Reference().String(), Scope: scope, Name: name}, nil
}

func (intake *OperatorRegistryIntake) IntakeDisplayNameRegistration(ctx context.Context, request *http.Request) (DisplayNameRegistration, error) {
	tenant, document, err := authenticateAndDecode[displayNameDocument](ctx, intake, request, displayNameTenant)
	if err != nil {
		return DisplayNameRegistration{}, err
	}
	objectID, version, name := strings.TrimSpace(document.ObjectID), strings.TrimSpace(document.Version), strings.TrimSpace(document.Name)
	if objectID == "" || version == "" || name == "" {
		return DisplayNameRegistration{}, fmt.Errorf("%w: 产品、版本和名称都不能留空", ErrMalformedRequest)
	}
	return DisplayNameRegistration{Tenant: tenant, ObjectID: objectID, Version: version, Name: name}, nil
}

type scopeNameBody struct {
	Scope string `json:"scope"`
	Name  string `json:"name"`
}

type scopeNameListResponse struct {
	Outcome string          `json:"outcome"`
	Scopes  []scopeNameBody `json:"scopes"`
}

type scopeNameDocument struct {
	TenantID json.RawMessage `json:"tenantId"`
	Scope    string          `json:"scope"`
	Name     string          `json:"name"`
}

type displayNameDocument struct {
	TenantID json.RawMessage `json:"tenantId"`
	ObjectID string          `json:"objectId"`
	Version  string          `json:"version"`
	Name     string          `json:"name"`
}

func scopeNameTenant(document scopeNameDocument) []byte { return document.TenantID }

func displayNameTenant(document displayNameDocument) []byte { return document.TenantID }
