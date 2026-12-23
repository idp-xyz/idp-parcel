package customshttp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/customscompliance/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 操作者渠道在本包的三格答复（ADR-0100 决定四），与 ErrAccessChannelNotConfigured 并列，各对一种恢复动作（ADR-0029）。
// 登记写面不判准入范围（ADR-0100：登记一个版本不形成任何生产事实）；运营决定各口判，那一格用集成客户端族那边已有的
// ErrOutsideAdmissionScope，恢复动作相同，不按族分设。
var (
	// ErrOperatorCredentialRejected：令牌缺失、过期或校验不过（401）——持令牌的人去登录或换令牌。
	ErrOperatorCredentialRejected = errors.New("customs http: operator credential rejected")
	// ErrOperatorNotGranted：令牌有效，但不在册、不绑这个租户，或没有该口所要那一格的授予（403）——管授予的人去登记。
	// 登记口要登记册配置写，运营决定口要那一种决定；恢复动作相同，所以不按面分设哨兵。
	ErrOperatorNotGranted = errors.New("customs http: operator holds no grant for the capability face or decision this endpoint needs")
	// ErrIdentityDependencyUnavailable：发行方公钥集或操作者册读不动（503）——运维去救依赖。
	ErrIdentityDependencyUnavailable = errors.New("customs http: identity dependency unavailable")
)

const (
	codeOperatorCredentialRejected    = "OPERATOR_CREDENTIAL_REJECTED"
	codeOperatorNotGranted            = "OPERATOR_NOT_GRANTED"
	codeIdentityDependencyUnavailable = "IDENTITY_DEPENDENCY_UNAVAILABLE"
)

// maxRegistrationBytes 给一份登记批文设读取上限：目录登记以条目计，一兆字节已宽出几个量级，设限只为不让一个坏掉的
// 调用方把整段请求读进内存。超限答坏报文。
const maxRegistrationBytes = 1 << 20

// OperatorRegistryAuthenticator 认证一次登记册配置写出示，交回出示者的租户与主体（发行方#sub）。失败只交回本包的格；从共享
// 接入身份能力译过来的那一层在 adapters/accessidentity（跨上下文翻译的位置，见 internal/architecture 的边界门禁）。
type OperatorRegistryAuthenticator interface {
	AuthenticateRegistryWrite(ctx context.Context, bearerToken string) (OperatorIdentity, error)
}

// OperatorRegistryIntake 是操作者渠道在本包各登记口的 Intake（ADR-0100 决定四；票 operator-channel/04）。
//
// 译装只用 registrationjson 那一份：受控批量口与在线口共用同一套形状，在线那一路租户取认证结果，批文带 tenantId 即拒。
// 先认证、后读批文：令牌不过的调用方看不到批文校验的结果。
type OperatorRegistryIntake struct {
	authenticator OperatorRegistryAuthenticator
}

var (
	_ InterpretationRuleRegistrationIntake      = (*OperatorRegistryIntake)(nil)
	_ GateCatalogRegistrationIntake             = (*OperatorRegistryIntake)(nil)
	_ CandidatePortRegistrationIntake           = (*OperatorRegistryIntake)(nil)
	_ DeclarationPathRegistrationIntake         = (*OperatorRegistryIntake)(nil)
	_ CaseRequirementRegistrationIntake         = (*OperatorRegistryIntake)(nil)
	_ DutyCollaborationRegistrationIntake       = (*OperatorRegistryIntake)(nil)
	_ DutyPaymentVerificationRegistrationIntake = (*OperatorRegistryIntake)(nil)
	_ NodeCustomsZoneRegistrationIntake         = (*OperatorRegistryIntake)(nil)
)

func NewOperatorRegistryIntake(authenticator OperatorRegistryAuthenticator) (*OperatorRegistryIntake, error) {
	if authenticator == nil {
		return nil, errors.New("customs http: operator registry intake needs an authenticator")
	}
	return &OperatorRegistryIntake{authenticator: authenticator}, nil
}

func (intake *OperatorRegistryIntake) IntakeInterpretationRuleRegistration(ctx context.Context, request *http.Request) (application.RegisterInterpretationRuleCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.InterpretationRuleFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeGateCatalogRegistration(ctx context.Context, request *http.Request) (application.RegisterGateCatalogCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.GateCatalogFromJSONForTenant)
}

// 两条门禁规则与节点关务区域记登记人：在线那一路取登录的操作者，受控命令那一路没有，留空。
func (intake *OperatorRegistryIntake) IntakeDutyPaymentGateRuleRegistration(ctx context.Context, request *http.Request) (application.RegisterDutyPaymentGateRuleCommand, error) {
	command, presenter, err := translateOnlineAs(ctx, intake, request, registrationjson.DutyPaymentGateRuleFromJSONForTenant)
	command.RegisteredBy = presenter.Operator
	return command, err
}

func (intake *OperatorRegistryIntake) IntakeWeightDiscrepancyGateRuleRegistration(ctx context.Context, request *http.Request) (application.RegisterWeightDiscrepancyGateRuleCommand, error) {
	command, presenter, err := translateOnlineAs(ctx, intake, request, registrationjson.WeightDiscrepancyGateRuleFromJSONForTenant)
	command.RegisteredBy = presenter.Operator
	return command, err
}

func (intake *OperatorRegistryIntake) IntakePayerRequirementRegistration(ctx context.Context, request *http.Request) (application.RegisterPayerRequirementCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.PayerRequirementFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeCandidatePortRegistration(ctx context.Context, request *http.Request) (application.RegisterCandidatePortCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.CandidatePortFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeDeclarationPathRegistration(ctx context.Context, request *http.Request) (application.RegisterDeclarationPathCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.DeclarationPathFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeCaseRequirementRegistration(ctx context.Context, request *http.Request) (application.RegisterCaseRequirementRuleCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.CaseRequirementFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeDutyCollaborationRegistration(ctx context.Context, request *http.Request) (application.FormDutyCollaborationCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.DutyCollaborationFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeDutyPaymentVerificationRegistration(ctx context.Context, request *http.Request) (application.VerifyDutyPaymentCommand, error) {
	return translateOnline(ctx, intake, request, registrationjson.DutyPaymentVerificationFromJSONForTenant)
}

func (intake *OperatorRegistryIntake) IntakeNodeCustomsZoneRegistration(ctx context.Context, request *http.Request) (application.RegisterNodeCustomsZoneCommand, error) {
	command, presenter, err := translateOnlineAs(ctx, intake, request, registrationjson.NodeCustomsZoneFromJSONForTenant)
	command.RegisteredBy = presenter.Operator
	return command, err
}

// translateOnline 是各口共用的那一段：认证、读批文、交 registrationjson 在线那一路。批文读不出、超限或译不出都答坏报文。
func translateOnline[C any](
	ctx context.Context,
	intake *OperatorRegistryIntake,
	request *http.Request,
	translate func(raw []byte, tenant domain.TenantID) (C, error),
) (C, error) {
	command, _, err := translateOnlineAs(ctx, intake, request, translate)
	return command, err
}

// translateOnlineAs 同 translateOnline，另交回出示者，给记登记人的几口用。失败时出示者是零值，命令也是零值。
func translateOnlineAs[C any](
	ctx context.Context,
	intake *OperatorRegistryIntake,
	request *http.Request,
	translate func(raw []byte, tenant domain.TenantID) (C, error),
) (C, OperatorIdentity, error) {
	var none C
	presenter, err := intake.authenticator.AuthenticateRegistryWrite(ctx, httpapi.BearerToken(request))
	if err != nil {
		return none, OperatorIdentity{}, err
	}
	if request.Body == nil {
		return none, OperatorIdentity{}, fmt.Errorf("%w: empty body", ErrMalformedRequest)
	}
	raw, err := io.ReadAll(io.LimitReader(request.Body, maxRegistrationBytes+1))
	if err != nil {
		return none, OperatorIdentity{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	if len(raw) > maxRegistrationBytes {
		return none, OperatorIdentity{}, fmt.Errorf("%w: body exceeds %d bytes", ErrMalformedRequest, maxRegistrationBytes)
	}
	command, err := translate(raw, presenter.Tenant)
	if err != nil {
		return none, OperatorIdentity{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return command, presenter, nil
}
