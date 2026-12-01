package commercialhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 范围叫法与服务产品名称。不进发布摘要。同内容再写答已登记，换叫法不覆盖。
//
// 读口挂主数据与运营查阅读；两个写口挂登记册配置写，各认各的授予——写口若也拿查阅读的 Intake 认证，只持查阅授予的人
// 就改得了叫法，而持写授予、没有查阅授予的人反被拒。租户只取认证结果，载荷里自报的任何别的格即拒。

type LabelNameStore interface {
	ListScopeNames(ctx context.Context, tenant domain.TenantID) ([]ports.CommercialScopeName, error)
	SaveScopeName(ctx context.Context, tenant domain.TenantID, scope, name string) (ports.LabelSaveOutcome, error)
	SaveDisplayName(ctx context.Context, tenant domain.TenantID, objectID, version, name string) (ports.LabelSaveOutcome, error)
}

func NewQueryScopeNamesEndpoint(intake CommercialCatalogueIntake, store LabelNameStore) http.Handler {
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
		names, err := store.ListScopeNames(request.Context(), query.Scope.Tenant())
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

// LabelNameRegistrationIntake 认证一次叫法登记（登记册配置写），交回操作者绑定的租户。先认证、后读载荷。
type LabelNameRegistrationIntake interface {
	IntakeLabelNameRegistration(ctx context.Context, request *http.Request) (domain.TenantID, error)
}

var _ LabelNameRegistrationIntake = (*OperatorRegistryIntake)(nil)

// IntakeLabelNameRegistration 只认证、不读载荷：叫法两口的载荷各不相同，由各口自己封闭解码。
func (intake *OperatorRegistryIntake) IntakeLabelNameRegistration(ctx context.Context, request *http.Request) (domain.TenantID, error) {
	operator, err := intake.authenticate(ctx, request)
	if err != nil {
		return domain.TenantID{}, err
	}
	return operator.Tenant, nil
}

func NewRegisterScopeNameEndpoint(intake LabelNameRegistrationIntake, store LabelNameStore) http.Handler {
	return newLabelEndpoint(intake, store, func(ctx context.Context, store LabelNameStore, tenant domain.TenantID, raw json.RawMessage) (ports.LabelSaveOutcome, error) {
		var body scopeNameBody
		if err := decodeLabelBody(raw, &body); err != nil {
			return "", err
		}
		if strings.TrimSpace(body.Scope) == "" || strings.TrimSpace(body.Name) == "" {
			return "", errMalformed{detail: "范围编号和叫法都不能留空"}
		}
		return store.SaveScopeName(ctx, tenant, strings.TrimSpace(body.Scope), strings.TrimSpace(body.Name))
	})
}

func NewRegisterDisplayNameEndpoint(intake LabelNameRegistrationIntake, store LabelNameStore) http.Handler {
	return newLabelEndpoint(intake, store, func(ctx context.Context, store LabelNameStore, tenant domain.TenantID, raw json.RawMessage) (ports.LabelSaveOutcome, error) {
		var body displayNameBody
		if err := decodeLabelBody(raw, &body); err != nil {
			return "", err
		}
		if strings.TrimSpace(body.ObjectID) == "" || strings.TrimSpace(body.Version) == "" || strings.TrimSpace(body.Name) == "" {
			return "", errMalformed{detail: "产品、版本和名称都不能留空"}
		}
		return store.SaveDisplayName(ctx, tenant, strings.TrimSpace(body.ObjectID), strings.TrimSpace(body.Version), strings.TrimSpace(body.Name))
	})
}

type scopeNameBody struct {
	Scope string `json:"scope"`
	Name  string `json:"name"`
}

type scopeNameListResponse struct {
	Outcome string          `json:"outcome"`
	Scopes  []scopeNameBody `json:"scopes"`
}

type displayNameBody struct {
	ObjectID string `json:"objectId"`
	Version  string `json:"version"`
	Name     string `json:"name"`
}

type errMalformed struct{ detail string }

func (err errMalformed) Error() string { return err.detail }

// decodeLabelBody 封闭解码：多带任何一格即拒——自报的租户就是这一类，它只取自认证结果。
func decodeLabelBody(raw json.RawMessage, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return errMalformed{detail: "不是这一口的载荷：只收它自己的那几格"}
	}
	return nil
}

type labelSave func(ctx context.Context, store LabelNameStore, tenant domain.TenantID, raw json.RawMessage) (ports.LabelSaveOutcome, error)

func newLabelEndpoint(intake LabelNameRegistrationIntake, store LabelNameStore, save labelSave) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, err := intake.IntakeLabelNameRegistration(request.Context(), request)
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		var raw json.RawMessage
		if err := json.NewDecoder(request.Body).Decode(&raw); err != nil {
			writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, "不是合法 JSON")
			return
		}
		outcome, err := save(request.Context(), store, tenant, raw)
		if malformed, ok := err.(errMalformed); ok {
			writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, malformed.detail)
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, map[string]string{"outcome": string(outcome)})
	})
}
