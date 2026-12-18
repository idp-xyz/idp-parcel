package identityhttp

import (
	"context"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// OperatorBindingPath 是「本会话的操作者绑在哪个租户」查阅的路径。parcel-api 端点表挂这一行。
const OperatorBindingPath = "/operator-binding"

// outcomeOperatorBindingResolved 是本端点唯一的业务成格。
const outcomeOperatorBindingResolved = "OPERATOR_BINDING_RESOLVED"

// OperatorBindingHandler 把已装好的处理器交回端点表；没装时答未配置，同 WorkDeviceCatalogueHandler。
func OperatorBindingHandler(wired http.Handler) http.Handler {
	if wired == nil {
		return UnconfiguredOperatorBinding()
	}
	return wired
}

// UnconfiguredOperatorBinding 在这一口还没接上操作者铸造器时答未配置。
func UnconfiguredOperatorBinding() http.Handler {
	return unconfiguredOperatorRead()
}

type OperatorBindingResolver interface {
	ResolveOperatorBinding(context.Context, accessidentity.OperatorCredential) (string, error)
}

// NewQueryOperatorBindingEndpoint 只查登录人的绑定。管理台顶栏从操作者册取公司编码，令牌里没有这一格。
func NewQueryOperatorBindingEndpoint(resolver OperatorBindingResolver) (http.Handler, error) {
	if resolver == nil {
		return nil, errors.New("access identity http: operator binding endpoint needs a resolver")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, err := resolver.ResolveOperatorBinding(request.Context(), accessidentity.NewOperatorCredential(httpapi.BearerToken(request)))
		if err != nil {
			writeCatalogueProblem(response, err)
			return
		}
		writeJSON(response, http.StatusOK, operatorBindingResponse{
			Outcome:  outcomeOperatorBindingResolved,
			TenantID: tenant,
		})
	}), nil
}

type operatorBindingResponse struct {
	Outcome  string `json:"outcome"`
	TenantID string `json:"tenantId"`
}
