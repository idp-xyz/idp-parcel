package pricinghttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 计价两条职责规则的在线口：一处读回（GET）与各自的登记（POST）。价卡发布审批职责规则说录入的人与批准的人要不要不同、
// 批准的人要不要另持一格授予；参考复核职责规则对登记参考取值的人与复核的人说同样两格。两条约束的都是持登记册配置写的人，
// 所以三口都挂操作者接入管理，不挂登记册配置写——那等于让被约束的人自己定约束，判据同 party-commercial 的审批职责规则。
//
// 参考复核职责规则另有受控登记口 parcel-pricing-register -kind reference-review-duty-rule，两口交给同一个用例。

// OperatorAccessAdministrationAuthenticator 认证一次操作者接入管理出示，交回认证出的租户与操作者；授予集不用，不译。
type OperatorAccessAdministrationAuthenticator interface {
	AuthenticateAccessAdministration(ctx context.Context, bearerToken string) (OperatorIdentity, error)
}

// 三口的 Intake 各一格接口：装配测试换上未配置那一只，证三行都接到了处理器、且拒在编排之前。
type (
	DutyRuleQueryIntake interface {
		IntakeDutyRuleQuery(ctx context.Context, request *http.Request) (domain.TenantID, error)
	}
	PriceCardApprovalDutyRuleRegistrationIntake interface {
		IntakePriceCardApprovalDutyRuleRegistration(ctx context.Context, request *http.Request) (application.RegisterPriceCardApprovalDutyRuleCommand, error)
	}
	ReferenceReviewDutyRuleRegistrationIntake interface {
		IntakeReferenceReviewDutyRuleRegistration(ctx context.Context, request *http.Request) (application.RegisterReferenceReviewDutyRuleCommand, error)
	}
)

// DutyRuleAdministrationIntake 是操作者接入管理面在本包的 Intake。租户只能来自认证结果。
type DutyRuleAdministrationIntake struct {
	authenticator OperatorAccessAdministrationAuthenticator
}

var (
	_ DutyRuleQueryIntake                         = (*DutyRuleAdministrationIntake)(nil)
	_ PriceCardApprovalDutyRuleRegistrationIntake = (*DutyRuleAdministrationIntake)(nil)
	_ ReferenceReviewDutyRuleRegistrationIntake   = (*DutyRuleAdministrationIntake)(nil)
)

func NewDutyRuleAdministrationIntake(authenticator OperatorAccessAdministrationAuthenticator) (*DutyRuleAdministrationIntake, error) {
	if authenticator == nil {
		return nil, errors.New("pricing http: duty rule administration intake needs an authenticator")
	}
	return &DutyRuleAdministrationIntake{authenticator: authenticator}, nil
}

// dutyRuleDocument 是两个登记口共用的在线载荷。requiresDistinctSubjects 用指针：缺席与 false 分得开，缺了是请求畸形，
// 不读成「不要求」。requiredGrant 缺席或空串即不要求授予。租户不在载荷里，带了按未知键拒。
type dutyRuleDocument struct {
	RequiresDistinctSubjects *bool  `json:"requiresDistinctSubjects"`
	RequiredGrant            string `json:"requiredGrant"`
}

type dutyRuleRequest struct {
	tenant   domain.TenantID
	distinct bool
	grant    domain.OperatorGrant
}

// intake 先认证、后解载荷：令牌不过的请求，请求体一个字节都不读。
func (intake *DutyRuleAdministrationIntake) intake(ctx context.Context, request *http.Request) (dutyRuleRequest, error) {
	operator, err := intake.authenticator.AuthenticateAccessAdministration(ctx, httpapi.BearerToken(request))
	if err != nil {
		return dutyRuleRequest{}, err
	}
	if operator.Tenant.String() == "" {
		return dutyRuleRequest{}, ErrOperatorIdentityMissing
	}
	if request.Body == nil {
		return dutyRuleRequest{}, fmt.Errorf("%w: empty body", ErrMalformedRequest)
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, maxRegistrationBytes))
	decoder.DisallowUnknownFields()
	var document dutyRuleDocument
	if err := decoder.Decode(&document); err != nil {
		return dutyRuleRequest{}, fmt.Errorf("%w: duty rule payload: %v", ErrMalformedRequest, err)
	}
	if decoder.More() {
		return dutyRuleRequest{}, fmt.Errorf("%w: duty rule payload: trailing content", ErrMalformedRequest)
	}
	if document.RequiresDistinctSubjects == nil {
		return dutyRuleRequest{}, fmt.Errorf("%w: requiresDistinctSubjects is required", ErrMalformedRequest)
	}
	parsed := dutyRuleRequest{tenant: operator.Tenant, distinct: *document.RequiresDistinctSubjects}
	if document.RequiredGrant != "" {
		if parsed.grant, err = domain.NewOperatorGrant(document.RequiredGrant); err != nil {
			return dutyRuleRequest{}, fmt.Errorf("%w: requiredGrant: %v", ErrMalformedRequest, err)
		}
	}
	return parsed, nil
}

func (intake *DutyRuleAdministrationIntake) IntakePriceCardApprovalDutyRuleRegistration(
	ctx context.Context,
	request *http.Request,
) (application.RegisterPriceCardApprovalDutyRuleCommand, error) {
	parsed, err := intake.intake(ctx, request)
	if err != nil {
		return application.RegisterPriceCardApprovalDutyRuleCommand{}, err
	}
	rule, err := domain.NewPriceCardApprovalDutyRule(parsed.tenant, parsed.distinct, parsed.grant)
	if err != nil {
		return application.RegisterPriceCardApprovalDutyRuleCommand{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return application.RegisterPriceCardApprovalDutyRuleCommand{Rule: rule}, nil
}

func (intake *DutyRuleAdministrationIntake) IntakeReferenceReviewDutyRuleRegistration(
	ctx context.Context,
	request *http.Request,
) (application.RegisterReferenceReviewDutyRuleCommand, error) {
	parsed, err := intake.intake(ctx, request)
	if err != nil {
		return application.RegisterReferenceReviewDutyRuleCommand{}, err
	}
	rule, err := domain.NewReferenceReviewDutyRule(parsed.tenant, parsed.distinct, parsed.grant)
	if err != nil {
		return application.RegisterReferenceReviewDutyRuleCommand{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return application.RegisterReferenceReviewDutyRuleCommand{Rule: rule}, nil
}

// IntakeDutyRuleQuery 给读回口用：只认租户，不读请求体。
func (intake *DutyRuleAdministrationIntake) IntakeDutyRuleQuery(ctx context.Context, request *http.Request) (domain.TenantID, error) {
	operator, err := intake.authenticator.AuthenticateAccessAdministration(ctx, httpapi.BearerToken(request))
	if err != nil {
		return domain.TenantID{}, err
	}
	if operator.Tenant.String() == "" {
		return domain.TenantID{}, ErrOperatorIdentityMissing
	}
	return operator.Tenant, nil
}

// PriceCardApprovalDutyRuleRegistrar 与 ReferenceReviewDutyRuleRegistrar 是两个登记端点转交的编排，事务边界在编排侧给出
// （规则册的写口无事务即拒）。
type PriceCardApprovalDutyRuleRegistrar interface {
	Handle(ctx context.Context, command application.RegisterPriceCardApprovalDutyRuleCommand) (application.RegisterPriceCardApprovalDutyRuleOutcome, error)
}

type ReferenceReviewDutyRuleRegistrar interface {
	Handle(ctx context.Context, command application.RegisterReferenceReviewDutyRuleCommand) (application.RegisterReferenceReviewDutyRuleOutcome, error)
}

// NewRegisterPriceCardApprovalDutyRuleEndpoint 交回价卡发布审批职责规则登记的 HTTP 入口。
func NewRegisterPriceCardApprovalDutyRuleEndpoint(intake PriceCardApprovalDutyRuleRegistrationIntake, registrar PriceCardApprovalDutyRuleRegistrar) http.Handler {
	return dutyRuleRegistrationEndpoint(func(request *http.Request) (string, bool, error) {
		command, err := intake.IntakePriceCardApprovalDutyRuleRegistration(request.Context(), request)
		if err != nil {
			return "", false, intakeFailure{err}
		}
		outcome, err := registrar.Handle(request.Context(), command)
		return outcome.String(), outcome == application.PriceCardApprovalDutyRuleRecorded, err
	})
}

// NewRegisterReferenceReviewDutyRuleEndpoint 交回参考复核职责规则登记的 HTTP 入口。
func NewRegisterReferenceReviewDutyRuleEndpoint(intake ReferenceReviewDutyRuleRegistrationIntake, registrar ReferenceReviewDutyRuleRegistrar) http.Handler {
	return dutyRuleRegistrationEndpoint(func(request *http.Request) (string, bool, error) {
		command, err := intake.IntakeReferenceReviewDutyRuleRegistration(request.Context(), request)
		if err != nil {
			return "", false, intakeFailure{err}
		}
		outcome, err := registrar.Handle(request.Context(), command)
		return outcome.String(), outcome == application.ReferenceReviewDutyRuleRecorded, err
	})
}

// intakeFailure 把 Intake 的错与编排的错分开：前者按认证与载荷分流，后者一律是没形成答案。
type intakeFailure struct{ err error }

func (failure intakeFailure) Error() string { return failure.err.Error() }
func (failure intakeFailure) Unwrap() error { return failure.err }

// dutyRuleRegistrationEndpoint 登上了取 201，其余取 200：重放、冲突与授予持不到都是服务端形成的业务答案（ADR-0022）。
func dutyRuleRegistrationEndpoint(handle func(request *http.Request) (string, bool, error)) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		outcome, recorded, err := handle(request)
		var failed intakeFailure
		if errors.As(err, &failed) {
			writeRegistrationIntakeProblem(response, failed.err)
			return
		}
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeRegistrationAnswer(response, outcome, recorded)
	})
}

// PricingDutyRulesReader 是读回端点消费的读口。
type PricingDutyRulesReader interface {
	Handle(ctx context.Context, tenant domain.TenantID) (application.PricingDutyRulesReadback, error)
}

var _ PricingDutyRulesReader = (*application.QueryPricingDutyRulesHandler)(nil)

const outcomePricingDutyRulesRead = "PRICING_DUTY_RULES_READ"

// pricingDutyRuleBody 是一条规则的线上形状：registered 为假即未登记，其余两键缺席；requiredGrant 缺席即不要求。
type pricingDutyRuleBody struct {
	Registered               bool   `json:"registered"`
	RequiresDistinctSubjects *bool  `json:"requiresDistinctSubjects,omitempty"`
	RequiredGrant            string `json:"requiredGrant,omitempty"`
}

type pricingDutyRulesResponse struct {
	Outcome           string              `json:"outcome"`
	PriceCardApproval pricingDutyRuleBody `json:"priceCardApproval"`
	ReferenceReview   pricingDutyRuleBody `json:"referenceReview"`
	Grants            []string            `json:"grants"`
}

func pricingDutyRuleBodyOf(reading application.PricingDutyRuleReading) pricingDutyRuleBody {
	if !reading.OnRegister {
		return pricingDutyRuleBody{}
	}
	distinct := reading.RequiresDistinctSubjects
	return pricingDutyRuleBody{Registered: true, RequiresDistinctSubjects: &distinct, RequiredGrant: reading.RequiredGrant.String()}
}

// NewQueryPricingDutyRulesEndpoint 交回两条职责规则读回的 HTTP 入口。
func NewQueryPricingDutyRulesEndpoint(intake DutyRuleQueryIntake, reader PricingDutyRulesReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, err := intake.IntakeDutyRuleQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		readback, err := reader.Handle(request.Context(), tenant)
		if err != nil {
			// 读不回是答案未形成，不是「未登记」。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		grants := make([]string, 0, len(readback.HoldableGrants))
		for _, grant := range readback.HoldableGrants {
			grants = append(grants, grant.String())
		}
		writeJSON(response, http.StatusOK, pricingDutyRulesResponse{
			Outcome:           outcomePricingDutyRulesRead,
			PriceCardApproval: pricingDutyRuleBodyOf(readback.PriceCardApproval),
			ReferenceReview:   pricingDutyRuleBodyOf(readback.ReferenceReview),
			Grants:            grants,
		})
	})
}
