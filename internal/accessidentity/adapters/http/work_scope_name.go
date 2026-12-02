package identityhttp

import (
	"context"
	"errors"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 作业范围显示名的两口。parcel-api 端点表按下面的路径常量各挂一行。
const (
	// WorkScopeNamesPath 登、改或删一个作业范围的显示名。守口是操作者接入管理这一格。
	WorkScopeNamesPath = "/work-scope-names"
	// WorkScopeNameListPath 列出本租户登了显示名的作业范围。守口是主数据与运营查阅读。
	WorkScopeNameListPath = "/work-scope-name-list"
)

const outcomeWorkScopeNamesListed = "WORK_SCOPE_NAMES_LISTED"

// WorkScopeNamesHandler 与 WorkScopeNameListHandler 把已装好的处理器交回端点表；没装时答未配置。
func WorkScopeNamesHandler(wired http.Handler) http.Handler {
	return writeHandlerOrUnconfigured(wired)
}

func WorkScopeNameListHandler(wired http.Handler) http.Handler {
	if wired == nil {
		return unconfiguredOperatorRead()
	}
	return wired
}

type workScopeNameDocument struct {
	Kind      string `json:"kind"`
	Reference string `json:"reference"`
	// Name 不带是删掉；带了就得是一个名字。
	Name *string `json:"name"`
}

// NewRecordWorkScopeNameEndpoint 交回登作业范围显示名的口。租户与登的人只取自信封。
// 种类不在封闭集、引用是空白、或带了写坏的名称，答 400。登上或换了答 201，删掉答 200。
func NewRecordWorkScopeNameEndpoint(
	authenticator OperatorAccessAdministrationAuthenticator,
	transactor bentoapp.Transactor,
	book accessidentity.WorkScopeNameBook,
) (http.Handler, error) {
	if authenticator == nil || transactor == nil || book == nil {
		return nil, errors.New("access identity http: work scope name endpoint needs an authenticator, a transactor and a name book")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allowMethod(response, request, http.MethodPost) {
			return
		}
		administrator, err := authenticator.AuthenticateAccessAdministration(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeCatalogueProblem(response, err)
			return
		}
		var payload workScopeNameDocument
		if err := decodeClosedDocument(request, &payload); err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		scope, err := accessidentity.NewWorkScope(accessidentity.WorkScopeKind(payload.Kind), payload.Reference)
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		name := ""
		if payload.Name != nil {
			name, err = accessidentity.NewWorkScopeName(*payload.Name)
			if err != nil {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
		}
		recordedBy := administrator.Subject.Issuer() + "#" + administrator.Subject.Subject()
		var outcome accessidentity.WorkScopeNameOutcome
		if err := transactor.WithinTransaction(request.Context(), func(txCtx context.Context) error {
			var saveErr error
			outcome, saveErr = book.SaveWorkScopeName(txCtx, administrator.TenantID, scope, name, recordedBy)
			return saveErr
		}); err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		status := http.StatusOK
		if outcome == accessidentity.WorkScopeNameRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, registrationResponse{Outcome: outcome.String()})
	}), nil
}

// NewQueryWorkScopeNamesEndpoint 交回作业范围显示名的查阅口。只答登了名称的范围。
func NewQueryWorkScopeNamesEndpoint(authenticator OperatorCatalogueAuthenticator, book accessidentity.WorkScopeNameBook) (http.Handler, error) {
	if authenticator == nil || book == nil {
		return nil, errors.New("access identity http: work scope name list endpoint needs an authenticator and a name book")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allowMethod(response, request, http.MethodGet) {
			return
		}
		tenant, err := authenticator.AuthenticateCatalogueRead(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeCatalogueProblem(response, err)
			return
		}
		rows, err := book.ListWorkScopeNames(request.Context(), tenant)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		names := make([]workScopeNameBody, 0, len(rows))
		for _, row := range rows {
			names = append(names, workScopeNameBody{Kind: row.Scope.Kind().String(), Reference: row.Scope.Reference(), Name: row.Name})
		}
		writeJSON(response, http.StatusOK, workScopeNamesResponse{Outcome: outcomeWorkScopeNamesListed, Names: names})
	}), nil
}

type workScopeNamesResponse struct {
	Outcome string              `json:"outcome"`
	Names   []workScopeNameBody `json:"names"`
}

type workScopeNameBody struct {
	Kind      string `json:"kind"`
	Reference string `json:"reference"`
	Name      string `json:"name"`
}
