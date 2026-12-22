package identityhttp

import (
	"context"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// OperatorGrantsPath 是「本会话的操作者此刻持有哪几格授予」自查的路径。parcel-api 端点表挂这一行。
const OperatorGrantsPath = "/operator-grants"

// outcomeOperatorGrantsResolved 是本端点唯一的业务成格。
const outcomeOperatorGrantsResolved = "OPERATOR_GRANTS_RESOLVED"

// OperatorGrantsHeld 是认证件交回的：信封上铸造那一刻生效的能力面与运营决定种类。
type OperatorGrantsHeld struct {
	TenantID  string
	Faces     []accessidentity.CapabilityFace
	Decisions []accessidentity.DecisionKind
	// AllCustomers 与 CustomerAccounts 是信封上的客户可见范围（CustomerVisibility）：管理台替客户录单时只列看得见的客户账户，
	// 不先摆出一个选了也只会答不可见的客户。
	AllCustomers     bool
	CustomerAccounts []string
}

// OperatorEntryGate 是一个写口要的那一格授予：parcel-api 端点表上那一行声明的能力面，运营决定一族再带这一口认的决定种类（持其中
// 任一种即过授予那一格）。管理台拿它与本会话持有的授予比，明确过不了的写入口不摆、改说谁能用；端点表是这份对照唯一的来处，
// 管理台不另抄一份「哪一口要哪一种」——抄的那份会在端点表改授予时无声地变旧，持授予的人看不到按钮，或没授予的人照摆不误。
type OperatorEntryGate struct {
	Approval  accessidentity.CapabilityFace
	Path      string
	Face      accessidentity.CapabilityFace
	Decisions []accessidentity.DecisionKind
}

// OperatorGrantsAuthenticator 认证一次授予自查出示，交回信封上的授予。
type OperatorGrantsAuthenticator interface {
	AuthenticateGrantsRead(ctx context.Context, bearerToken string) (OperatorGrantsHeld, error)
}

// grantsAuthenticator 以主数据与运营查阅读铸信封，不带准入要求：自查不形成作业事实。
type grantsAuthenticator struct {
	minter operatorMinter
}

// NewOperatorGrantsAuthenticator 的 minter 不许缺。
func NewOperatorGrantsAuthenticator(minter operatorMinter) (OperatorGrantsAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("access identity http: operator grants authenticator needs a minter")
	}
	return grantsAuthenticator{minter: minter}, nil
}

// AuthenticateGrantsRead 不把请求里的租户交进铸造：租户只取自操作者册上的绑定，授予集也只取自信封。
func (authenticator grantsAuthenticator) AuthenticateGrantsRead(ctx context.Context, bearerToken string) (OperatorGrantsHeld, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, accessidentity.NewOperatorCredential(bearerToken),
		accessidentity.OperatorRequest{Face: accessidentity.CapabilityMasterDataAndOperationsRead})
	if err != nil {
		return OperatorGrantsHeld{}, err
	}
	if !envelope.Minted() {
		return OperatorGrantsHeld{}, errors.New("access identity http: minted envelope is not minted")
	}
	allCustomers, customerAccounts := envelope.CustomerVisibility()
	return OperatorGrantsHeld{
		TenantID: envelope.TenantID(), Faces: envelope.Grants(), Decisions: envelope.Decisions(),
		AllCustomers: allCustomers, CustomerAccounts: customerAccounts,
	}, nil
}

// OperatorGrantsHandler 把已装好的处理器交回端点表；没装时答未配置，同 OperatorBindingHandler。
func OperatorGrantsHandler(wired http.Handler) http.Handler {
	if wired == nil {
		return UnconfiguredOperatorGrants()
	}
	return wired
}

// UnconfiguredOperatorGrants 在这一口还没接上操作者铸造器时答未配置。
func UnconfiguredOperatorGrants() http.Handler {
	return unconfiguredOperatorRead()
}

// NewQueryOperatorGrantsEndpoint 交回授予自查的 HTTP 入口：答这个会话的操作者此刻持有哪几格能力面授予与哪几种运营决定授予
// （ADR-0315）。管理台据此不摆这个操作者做不了的写入口；摆不摆只是呈现，每个写口照旧在服务端判授予，拒绝仍是服务端的答案。
//
// 只答自己：授予集取自令牌所证明的那个主体在操作者册上的行，没有按别的主体查询的参数，也不回绑定租户（那是
// /operator-binding 的事）。只用主数据与运营查阅读这一面守口。没有这一面授予的人与不在册、不绑
// 这个租户的人同答 OPERATOR_NOT_GRANTED（ADR-0100 决定四），不借自查口把「我持有什么」说给一个只证明了自己持有令牌的人。
// 管理台那一侧据此只认定读不了册：先读册的页与页上的写入口都不摆，操作者接入管理当作不知道、照摆。
//
// gates 是端点表上各写口要的授予，随每次答复原样带回（entries）：它不随人变，只随部署的端点表变。
func NewQueryOperatorGrantsEndpoint(authenticator OperatorGrantsAuthenticator, gates ...OperatorEntryGate) (http.Handler, error) {
	return QueryOperatorGrantsWithRules(authenticator, nil, gates...)
}

type ApprovalLookup func(context.Context, string) (map[accessidentity.CapabilityFace]bool, error)

func QueryOperatorGrantsWithRules(authenticator OperatorGrantsAuthenticator, lookup ApprovalLookup, gates ...OperatorEntryGate) (http.Handler, error) {
	if authenticator == nil {
		return nil, errors.New("access identity http: operator grants endpoint needs an authenticator")
	}
	entries := make([]operatorEntryGateResponse, 0, len(gates))
	for _, gate := range gates {
		entry := operatorEntryGateResponse{Path: gate.Path, Grant: string(gate.Face), Decisions: make([]string, 0, len(gate.Decisions))}
		for _, kind := range gate.Decisions {
			entry.Decisions = append(entry.Decisions, string(kind))
		}
		entries = append(entries, entry)
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		held, err := authenticator.AuthenticateGrantsRead(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeCatalogueProblem(response, err)
			return
		}
		body := operatorGrantsResponse{
			Outcome:   outcomeOperatorGrantsResolved,
			Grants:    make([]string, 0, len(held.Faces)),
			Decisions: make([]string, 0, len(held.Decisions)),
			Entries:   entries,
			CustomerVisibility: customerVisibilityResponse{
				All: held.AllCustomers, Accounts: append(make([]string, 0, len(held.CustomerAccounts)), held.CustomerAccounts...),
			},
		}
		for _, face := range held.Faces {
			body.Grants = append(body.Grants, string(face))
		}
		for _, kind := range held.Decisions {
			body.Decisions = append(body.Decisions, string(kind))
		}
		if lookup != nil {
			dedicated, err := lookup(request.Context(), held.TenantID)
			if err != nil {
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
				return
			}
			body.Entries = append([]operatorEntryGateResponse{}, entries...)
			for i, gate := range gates {
				if dedicated[gate.Approval] {
					body.Entries[i].Grant = gate.Approval.String()
				}
			}
		}
		writeJSON(response, http.StatusOK, body)
	}), nil
}

type operatorGrantsResponse struct {
	Outcome   string                      `json:"outcome"`
	Grants    []string                    `json:"grants"`
	Decisions []string                    `json:"decisions"`
	Entries   []operatorEntryGateResponse `json:"entries"`
	// CustomerVisibility 只说看得见哪些客户账户；all 为真时 accounts 是空数组。一笔都没授答 all 假、accounts 空：什么都看不见。
	CustomerVisibility customerVisibilityResponse `json:"customerVisibility"`
}

type customerVisibilityResponse struct {
	All      bool     `json:"all"`
	Accounts []string `json:"accounts"`
}

type operatorEntryGateResponse struct {
	Path      string   `json:"path"`
	Grant     string   `json:"grant"`
	Decisions []string `json:"decisions"`
}
