package customshttp

import (
	"context"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/customscompliance/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是关务人员在页面上登「案上此刻的事实」的四个口：申报就绪的登记与撤销，关闭核对清单的建立与逐项登记。
// 它们每个报关批次、每张清关单都要做一次，是日常作业，不是租户配置：挂「运营决定」能力面，认的是做这件事的那种
// 决定——就绪由提交申报的人判（CUSTOMS_DECLARATION_SUBMISSION），关闭核对由关闭清关单的人列（CUSTOMS_CASE_CLOSURE），
// 不另立决定种类。载荷与受控 CLI 同一份形状，由 registrationjson 译装，自报租户即拒；答复代数同案件配置登记族。

// CaseFactRegistrar 是这四个口转交的编排方法（application.RegisterCaseConfigurationHandler 的四个方法各包一层事务）。
type CaseFactRegistrar[Command any] interface {
	Handle(ctx context.Context, command Command) (application.CaseConfigurationOutcome, error)
}

// CaseFactIntake 译这四个口的请求。
type CaseFactIntake interface {
	IntakeReadinessRegistration(ctx context.Context, request *http.Request) (application.RegisterReadinessCommand, error)
	IntakeReadinessRevocation(ctx context.Context, request *http.Request) (application.RevokeReadinessCommand, error)
	IntakeObligationCatalogRegistration(ctx context.Context, request *http.Request) (application.RegisterObligationCatalogCommand, error)
	IntakeObligationItemRegistration(ctx context.Context, request *http.Request) (application.RegisterObligationItemCommand, error)
}

var _ CaseFactIntake = (*OperatorDecisionIntake)(nil)

// NewRegisterReadinessEndpoint 交回申报就绪登记口（`POST /customs-readiness-registrations`）。
func NewRegisterReadinessEndpoint(intake CaseFactIntake, registrar CaseFactRegistrar[application.RegisterReadinessCommand]) http.Handler {
	return newConfigurationRegistrationEndpoint(intake.IntakeReadinessRegistration, registrar.Handle)
}

// NewRevokeReadinessEndpoint 交回申报就绪撤销口（`POST /customs-readiness-revocations`）。
func NewRevokeReadinessEndpoint(intake CaseFactIntake, registrar CaseFactRegistrar[application.RevokeReadinessCommand]) http.Handler {
	return newConfigurationRegistrationEndpoint(intake.IntakeReadinessRevocation, registrar.Handle)
}

// NewRegisterObligationCatalogEndpoint 交回关闭核对清单建立口（`POST /customs-closure-obligation-catalog-registrations`）。
func NewRegisterObligationCatalogEndpoint(intake CaseFactIntake, registrar CaseFactRegistrar[application.RegisterObligationCatalogCommand]) http.Handler {
	return newConfigurationRegistrationEndpoint(intake.IntakeObligationCatalogRegistration, registrar.Handle)
}

// NewRegisterObligationItemEndpoint 交回关闭核对逐项登记口（`POST /customs-closure-obligation-registrations`）。
func NewRegisterObligationItemEndpoint(intake CaseFactIntake, registrar CaseFactRegistrar[application.RegisterObligationItemCommand]) http.Handler {
	return newConfigurationRegistrationEndpoint(intake.IntakeObligationItemRegistration, registrar.Handle)
}

func (intake *OperatorDecisionIntake) IntakeReadinessRegistration(ctx context.Context, request *http.Request) (application.RegisterReadinessCommand, error) {
	return intakeCaseFact(ctx, intake, request, OperatorDecisionDeclarationSubmission, registrationjson.ReadinessRegisterFromJSONForTenant)
}

func (intake *OperatorDecisionIntake) IntakeReadinessRevocation(ctx context.Context, request *http.Request) (application.RevokeReadinessCommand, error) {
	return intakeCaseFact(ctx, intake, request, OperatorDecisionDeclarationSubmission, registrationjson.ReadinessRevokeFromJSONForTenant)
}

func (intake *OperatorDecisionIntake) IntakeObligationCatalogRegistration(ctx context.Context, request *http.Request) (application.RegisterObligationCatalogCommand, error) {
	return intakeCaseFact(ctx, intake, request, OperatorDecisionCustomsCaseClosure, registrationjson.ObligationCatalogFromJSONForTenant)
}

func (intake *OperatorDecisionIntake) IntakeObligationItemRegistration(ctx context.Context, request *http.Request) (application.RegisterObligationItemCommand, error) {
	return intakeCaseFact(ctx, intake, request, OperatorDecisionCustomsCaseClosure, registrationjson.ObligationItemFromJSONForTenant)
}

// intakeCaseFact 先认决定、再读批文：没授予的人连批文形状都不该探得到。
func intakeCaseFact[Command any](
	ctx context.Context,
	intake *OperatorDecisionIntake,
	request *http.Request,
	decision OperatorDecision,
	translate func([]byte, domain.TenantID) (Command, error),
) (Command, error) {
	var none Command
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), decision)
	if err != nil {
		return none, err
	}
	payload, err := readSinglePayload(io.LimitReader(request.Body, maxRegistrationBytes+1))
	if err != nil {
		return none, err
	}
	command, err := translate(payload, operator.Tenant)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return command, nil
}
