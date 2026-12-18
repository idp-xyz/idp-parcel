package commercialhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 审批职责规则的在线口：登记（POST）与读回（GET）。规则说的是「录入的人与批准的人要不要不同、批准的人要不要另持一格
// 授予」，约束的正是持登记册配置写的人，所以登记口不挂登记册配置写——那等于让被约束的人自己定约束——挂操作者接入管理：
// 定谁能做什么的人，也定录入与批准分不分开。读回有两处要用：管理它的人在操作者接入管理面读，录入与批准的人在查阅面读，
// 同一个处理器、各挂各的 Intake。
//
// 受控登记口是 parcel-commercial register-approval-duty-rule，两口交给同一本规则册、同一条判据。

// OperatorAccessAdministrationAuthenticator 认证一次操作者接入管理出示，交回认证出的身份。失败只交回本包的格。
type OperatorAccessAdministrationAuthenticator interface {
	AuthenticateAccessAdministration(ctx context.Context, bearerToken string) (OperatorIdentity, error)
}

// ApprovalDutyRuleAdministrationIntake 是操作者接入管理面在本包的 Intake：审批职责规则的登记，以及给管理它的人的读回。
type ApprovalDutyRuleAdministrationIntake struct {
	authenticator OperatorAccessAdministrationAuthenticator
}

var (
	_ ApprovalDutyRuleRegistrationIntake = (*ApprovalDutyRuleAdministrationIntake)(nil)
	_ CommercialCatalogueIntake          = (*ApprovalDutyRuleAdministrationIntake)(nil)
)

func NewApprovalDutyRuleAdministrationIntake(
	authenticator OperatorAccessAdministrationAuthenticator,
) (*ApprovalDutyRuleAdministrationIntake, error) {
	if authenticator == nil {
		return nil, errors.New("party commercial http: approval duty rule administration intake needs an authenticator")
	}
	return &ApprovalDutyRuleAdministrationIntake{authenticator: authenticator}, nil
}

// ApprovalDutyRuleRegistrationIntake 把一次已认证的请求翻译成登记命令。租户与登记人只能来自认证结果。
type ApprovalDutyRuleRegistrationIntake interface {
	IntakeApprovalDutyRuleRegistration(
		ctx context.Context,
		request *http.Request,
	) (application.RegisterApprovalDutyRuleCommand, error)
}

// approvalDutyRuleDocument 是登记口的在线载荷，与受控命令的文件逐格同名、去掉 tenantId（键在场即拒）。
// requiresDistinctSubjects 用指针：缺席与 false 分得开，缺了是请求畸形，不读成「不要求」。requiredApproverLevel 缺席
// 或空串即不要求等级。
type approvalDutyRuleDocument struct {
	TenantID                 json.RawMessage `json:"tenantId"`
	RequiresDistinctSubjects *bool           `json:"requiresDistinctSubjects"`
	RequiredApproverLevel    string          `json:"requiredApproverLevel"`
}

// IntakeApprovalDutyRuleRegistration 先认证、后解载荷：令牌不过的请求，请求体一个字节都不读。
func (intake *ApprovalDutyRuleAdministrationIntake) IntakeApprovalDutyRuleRegistration(
	ctx context.Context,
	request *http.Request,
) (application.RegisterApprovalDutyRuleCommand, error) {
	var none application.RegisterApprovalDutyRuleCommand
	operator, err := intake.authenticator.AuthenticateAccessAdministration(ctx, httpapi.BearerToken(request))
	if err != nil {
		return none, err
	}
	document, err := decodeClosedDocument[approvalDutyRuleDocument](request)
	if err != nil {
		return none, err
	}
	if err := refuseSelfReportedTenant(document.TenantID); err != nil {
		return none, err
	}
	if document.RequiresDistinctSubjects == nil {
		return none, fmt.Errorf("%w: requiresDistinctSubjects is required", ErrMalformedRequest)
	}
	command := application.RegisterApprovalDutyRuleCommand{
		Tenant:                   operator.Tenant,
		RequiresDistinctSubjects: *document.RequiresDistinctSubjects,
		Registrant:               operator.Operator.Reference(),
	}
	if document.RequiredApproverLevel != "" {
		if command.RequiredApproverLevel, err = domain.NewAuthorityLevel(document.RequiredApproverLevel); err != nil {
			return none, fmt.Errorf("%w: requiredApproverLevel: %v", ErrMalformedRequest, err)
		}
	}
	return command, nil
}

// IntakeCatalogueQuery 给读回口用：只认租户，不读请求体。
func (intake *ApprovalDutyRuleAdministrationIntake) IntakeCatalogueQuery(
	ctx context.Context,
	request *http.Request,
) (CatalogueQuery, error) {
	operator, err := intake.authenticator.AuthenticateAccessAdministration(ctx, httpapi.BearerToken(request))
	if err != nil {
		return CatalogueQuery{}, err
	}
	reference, err := domain.NewOperationsScopeReference(operatorAccessAdministrationScopeReference)
	if err != nil {
		return CatalogueQuery{}, err
	}
	scope, err := domain.NewOperationsQueryScope(reference, operator.Tenant)
	if err != nil {
		return CatalogueQuery{}, err
	}
	return CatalogueQuery{Scope: scope, Limit: operatorCatalogueReadLimit}, nil
}

const operatorAccessAdministrationScopeReference = "OPERATOR_ACCESS_ADMINISTRATION"

// ApprovalDutyRuleRegistrar 是登记端点转交的编排。事务边界在编排侧给出（规则册的写口无事务即拒）。
type ApprovalDutyRuleRegistrar interface {
	Register(
		ctx context.Context,
		command application.RegisterApprovalDutyRuleCommand,
	) (application.ApprovalDutyRuleRegistrationResult, error)
}

// NewRegisterApprovalDutyRuleEndpoint 交回审批职责规则登记的 HTTP 入口。
func NewRegisterApprovalDutyRuleEndpoint(
	intake ApprovalDutyRuleRegistrationIntake,
	registrar ApprovalDutyRuleRegistrar,
) http.Handler {
	return newRegistrationEndpoint(
		intake.IntakeApprovalDutyRuleRegistration,
		registrar.Register,
		writeApprovalDutyRuleRegistrationAnswer,
	)
}

// approvalDutyRuleBody 是册上那一条规则的线上形状。requiredApproverLevel 缺席即不要求；registeredBy 缺席即这一条是受控
// 命令登的，没有操作者。
type approvalDutyRuleBody struct {
	Dedicated                bool   `json:"dedicated,omitempty"`
	RequiresDistinctSubjects bool   `json:"requiresDistinctSubjects"`
	RequiredApproverLevel    string `json:"requiredApproverLevel,omitempty"`
	RegisteredAt             string `json:"registeredAt"`
	RegisteredBy             string `json:"registeredBy,omitempty"`
}

func approvalDutyRuleBodyOf(readback application.ApprovalDutyRuleRegistrationResult) *approvalDutyRuleBody {
	if !readback.OnRegister {
		return nil
	}
	body := &approvalDutyRuleBody{
		Dedicated:                readback.Record.Rule.RequiresDedicatedApproval(),
		RequiresDistinctSubjects: readback.Record.Rule.RequiresDistinctSubjects(),
		RegisteredAt:             rfc3339(readback.Record.RegisteredAt),
		RegisteredBy:             readback.Record.Registrant.String(),
	}
	if level, required := readback.Record.Rule.RequiredApproverLevel(); required {
		body.RequiredApproverLevel = level.String()
	}
	return body
}

// approvalDutyRuleRegistrationAnswer 是登记口的封闭响应形状。`outcome` 取应用结果枚举原名；`rule` 是登记之后册上的那一条，
// 册上没有时缺席。
type approvalDutyRuleRegistrationAnswer struct {
	Outcome string                `json:"outcome"`
	Rule    *approvalDutyRuleBody `json:"rule,omitempty"`
}

// writeApprovalDutyRuleRegistrationAnswer 登上了取 201，其余取 200：重放、冲突与等级持不到都是服务端形成的业务答案
// （ADR-0022），折成 4xx 会让调用侧把「册上已有另一条」读成「请求本身不合法」。
func writeApprovalDutyRuleRegistrationAnswer(response http.ResponseWriter, result application.ApprovalDutyRuleRegistrationResult) {
	name := result.Outcome.String()
	if name == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	status := http.StatusOK
	if result.Outcome == application.ApprovalDutyRuleRegistrationRecorded {
		status = http.StatusCreated
	}
	writeJSON(response, status, approvalDutyRuleRegistrationAnswer{Outcome: name, Rule: approvalDutyRuleBodyOf(result)})
}

// ApprovalDutyRuleReader 是读回端点消费的读口。
type ApprovalDutyRuleReader interface {
	Handle(ctx context.Context, tenant domain.TenantID) (application.ApprovalDutyRuleReadback, error)
}

var _ ApprovalDutyRuleReader = (*application.QueryApprovalDutyRuleHandler)(nil)

const outcomeApprovalDutyRuleRead = "APPROVAL_DUTY_RULE_READ"

// approvalDutyRuleReadResponse 是读回的响应：`registered` 为假即未登记，此时没有 `rule`；`approverLevels` 是登记面可以
// 要求的等级，页面据它摆选项而不在前端抄第二份。
type approvalDutyRuleReadResponse struct {
	Outcome        string                `json:"outcome"`
	Registered     bool                  `json:"registered"`
	Rule           *approvalDutyRuleBody `json:"rule,omitempty"`
	ApproverLevels []string              `json:"approverLevels"`
}

// NewQueryApprovalDutyRuleEndpoint 交回审批职责规则读回的 HTTP 入口。租户只取自信封。
func NewQueryApprovalDutyRuleEndpoint(intake CommercialCatalogueIntake, reader ApprovalDutyRuleReader) http.Handler {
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
		readback, err := reader.Handle(request.Context(), query.Scope.Tenant())
		if err != nil {
			// 读不回是答案未形成，不是「未登记」。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		levels := make([]string, 0, len(readback.HoldableLevels))
		for _, level := range readback.HoldableLevels {
			levels = append(levels, level.String())
		}
		writeJSON(response, http.StatusOK, approvalDutyRuleReadResponse{
			Outcome:    outcomeApprovalDutyRuleRead,
			Registered: readback.OnRegister,
			Rule: approvalDutyRuleBodyOf(application.ApprovalDutyRuleRegistrationResult{
				Record: readback.Record, OnRegister: readback.OnRegister,
			}),
			ApproverLevels: levels,
		})
	})
}
