package settlementhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 结算参数的在线登记口（POST /settlement-parameter-registrations）：租户在管理台登计费时点、费用项目映射、确认条件、对账安排、
// 供应商应付账户、审核授权等结算参数。受控批量口 parcel-settlement-register 收的是同一份载荷、走同一个登记用例
// （ADR-0085 决定一），差别只在两处：租户取认证结果、载荷里带任何大小写的租户键即拒；一次请求点名一本册（kind，取 CLI 的
// 命令名，同一本册在两处不换词）。哪几本册开在线口、各自调哪个用例在组合根，这里只管认证、读载荷与答复。

// OperatorRegistryAuthenticator 认证一次登记册配置写出示，交回操作者绑定的租户。失败只交回本包的格。
type OperatorRegistryAuthenticator interface {
	AuthenticateRegistryWrite(ctx context.Context, bearerToken string) (domain.TenantID, domain.CustomerVisibility, error)
}

// ParameterRegistration 是一次已认证的结算参数登记：Document 是这本册的登记载荷，已注入认证出的租户，交给
// registrationjson 的同一份译装。
type ParameterRegistration struct {
	Tenant   domain.TenantID
	Kind     string
	Document []byte
}

// ParameterRegistrationIntake 把一次结算参数登记请求认证并读成 ParameterRegistration。
type ParameterRegistrationIntake interface {
	IntakeParameterRegistration(ctx context.Context, request *http.Request) (ParameterRegistration, error)
}

// OperatorRegistryIntake 是操作者渠道在结算参数登记口的 Intake。先认证、后读载荷：令牌不过的调用方看不到载荷校验的结果。
type OperatorRegistryIntake struct {
	authenticator OperatorRegistryAuthenticator
	customers     ports.CustomerObjectView
}

var _ ParameterRegistrationIntake = (*OperatorRegistryIntake)(nil)

func NewOperatorRegistryIntake(authenticator OperatorRegistryAuthenticator) (*OperatorRegistryIntake, error) {
	if authenticator == nil {
		return nil, errors.New("settlement accounting http: operator registry intake needs an authenticator")
	}
	return &OperatorRegistryIntake{authenticator: authenticator}, nil
}

// maxParameterBytes 给一份登记载荷设读取上限：一行参数不过几百字节，设限只为不让坏掉的调用方把整段请求读进内存。
const maxParameterBytes = 64 << 10

// RejectedInput 是「改报文才会好」的那一格，带给操作者看的一句（哪一格、为什么）。它归 ErrMalformedRequest。
type RejectedInput struct {
	Detail string
}

func (rejected RejectedInput) Error() string {
	return "settlement accounting http: rejected input: " + rejected.Detail
}

func (rejected RejectedInput) Is(target error) bool { return target == ErrMalformedRequest }

type parameterRegistrationBody struct {
	Kind     string          `json:"kind"`
	Document json.RawMessage `json:"document"`
}

func (intake *OperatorRegistryIntake) IntakeParameterRegistration(ctx context.Context, request *http.Request) (ParameterRegistration, error) {
	none := ParameterRegistration{}
	tenant, _, err := intake.authenticator.AuthenticateRegistryWrite(ctx, httpapi.BearerToken(request))
	if err != nil {
		return none, err
	}
	if request.Body == nil {
		return none, RejectedInput{Detail: "请求没有内容"}
	}
	raw, err := io.ReadAll(io.LimitReader(request.Body, maxParameterBytes+1))
	if err != nil || len(raw) > maxParameterBytes {
		return none, RejectedInput{Detail: "请求读不出来或超出大小"}
	}
	var body parameterRegistrationBody
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil {
		return none, RejectedInput{Detail: fmt.Sprintf("请求不是 {kind, document} 的形状：%v", err)}
	}
	if strings.TrimSpace(body.Kind) == "" {
		return none, RejectedInput{Detail: "kind：要点名登记哪一本册"}
	}
	document, err := documentForTenant(body.Document, tenant)
	if err != nil {
		return none, err
	}
	return ParameterRegistration{Tenant: tenant, Kind: body.Kind, Document: document}, nil
}

// documentForTenant 把认证出的租户注入载荷。载荷自带租户键（任何大小写——encoding/json 认字段名不分大小写，变体也会解进
// tenantId 那一格）即拒：在线口不采信自报租户。
func documentForTenant(raw json.RawMessage, tenant domain.TenantID) ([]byte, error) {
	var fields map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &fields) != nil || fields == nil {
		return nil, RejectedInput{Detail: "document：要是一份 JSON 对象"}
	}
	for key := range fields {
		if strings.EqualFold(key, "tenantId") {
			return nil, RejectedInput{Detail: "document：不收租户，租户取登录身份"}
		}
	}
	encodedTenant, err := json.Marshal(tenant.String())
	if err != nil {
		return nil, err
	}
	fields["tenantId"] = encodedTenant
	return json.Marshal(fields)
}

// ParameterOutcome 是一次结算参数登记的业务答案。已登记与已存在（同内容重放）是办成；冲突是同键已在册且内容不同，绝不覆盖；
// 指向的账户不在册、币种没启用是先办别的事再交；未受理是这一笔自己的哪一格不成立（应收账户对不上已发布的结算政策），改了再交。
type ParameterOutcome string

const (
	ParameterRegistered        ParameterOutcome = "REGISTERED"
	ParameterAlreadyRegistered ParameterOutcome = "ALREADY_REGISTERED"
	ParameterConflict          ParameterOutcome = "CONFLICT"
	ParameterTargetMissing     ParameterOutcome = "TARGET_MISSING"
	ParameterCurrencyDisabled  ParameterOutcome = "CURRENCY_NOT_ENABLED"
	ParameterInputNotAccepted  ParameterOutcome = "INPUT_NOT_ACCEPTED"
)

// ParameterAnswer 是登记的答复：Subject 是这一行的键（账户、费用项目、计价代码……），Detail 只在先办别的事与未受理那几格在场，
// Field 只在未受理时点名不成立的那一格（登记载荷上的键）。
type ParameterAnswer struct {
	Outcome ParameterOutcome
	Subject string
	Detail  string
	Field   string
}

// ParameterRegistrar 把一次结算参数登记交给那本册的登记用例，整笔在一个事务里。认不出的册名与译不出的载荷交回 RejectedInput。
type ParameterRegistrar interface {
	RegisterParameter(ctx context.Context, registration ParameterRegistration) (ParameterAnswer, error)
}

type parameterRegistrationResponse struct {
	Outcome string `json:"outcome"`
	Kind    string `json:"kind"`
	Subject string `json:"subject,omitempty"`
	Cause   string `json:"cause,omitempty"`
	Field   string `json:"field,omitempty"`
}

// NewRegisterParameterEndpoint 交回结算参数登记的 HTTP 入口。新登记 201；已存在、冲突、先办别的事是 200 的业务答案；
// 载荷不成立 400 带一句哪一格；没形成答案 5xx。
func NewRegisterParameterEndpoint(intake ParameterRegistrationIntake, registrar ParameterRegistrar) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		registration, err := intake.IntakeParameterRegistration(request.Context(), request)
		if err != nil {
			writeParameterProblem(response, err)
			return
		}
		answer, err := registrar.RegisterParameter(request.Context(), registration)
		if err != nil {
			var rejected RejectedInput
			if errors.As(err, &rejected) {
				writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, rejected.Detail)
				return
			}
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		status := http.StatusOK
		if answer.Outcome == ParameterRegistered {
			status = http.StatusCreated
		}
		writeJSON(response, status, parameterRegistrationResponse{
			Outcome: string(answer.Outcome), Kind: registration.Kind, Subject: answer.Subject, Cause: answer.Detail, Field: answer.Field,
		})
	})
}

func writeParameterProblem(response http.ResponseWriter, err error) {
	var rejected RejectedInput
	if errors.As(err, &rejected) {
		writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, rejected.Detail)
		return
	}
	writeCatalogueIntakeProblem(response, err)
}
