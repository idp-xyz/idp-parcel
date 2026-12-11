package visibilityhttp

import (
	"context"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

// ErrAccessChannelNotConfigured 表示当前没有任何已启用的接入渠道：真实渠道分两族
// ——运营侧归操作者渠道（ADR-0100），客户侧归首方客户渠道（ADR-0139），发行方参数未设时两族的 Intake 也交回这一格；
// 客户侧真 Intake 还没换上的口（如 `/claims`），在装配点上挂本包的未配置实现（ADR-0055）。
//
// 与 ErrMalformedRequest、ErrMalformedClaim 各分一格的判据同 ADR-0029——恢复动作不同：
// 这一格要接入方去提供并配置渠道参数，改请求或重试都不会好。哨兵只此一个而不随端点分
// 设：未配置是渠道这一层的状态，本包各端点等的是同一件事，按端点分设哨兵会让装配点
// 看起来能只配一半。本包据以回 403 + ACCESS_CHANNEL_NOT_CONFIGURED；折进 404 会与
// 「产品没有这个能力」不可分辨，折进 INTAKE_FAILED（5xx）会让客户端把一件人不来配就
// 永远不会好的事留队重发。
var ErrAccessChannelNotConfigured = errors.New("visibility exception http: access channel is not configured")

// codeAccessChannelNotConfigured 命名状态，不命名参数（ADR-0055）：这里等的是哪个
// 登记册行由参数登记册说，错误码只说「渠道未配置」。
const codeAccessChannelNotConfigured = "ACCESS_CHANNEL_NOT_CONFIGURED"

// UnconfiguredIntake 是「接入渠道未配置」的如实答复：对每个请求不读业务内容、不采信
// 任何自报身份、不构造查询键或命令，一律交回 ErrAccessChannelNotConfigured。
//
// 它不是 QueryIntake / ClaimIntake 注释所禁的「开发用」采信实现——那条红线禁的是采信
// 客户自报的账户号（穿透账户隔离）；本类型恰是其反面，分界同 ADR-0052：「读一个空
// 登记册并如实答未配置不是默认实现，恰恰是它想保护的东西」。这里的空登记册就是装配点
// 本身。
//
// 与 ADR-0029 的探针纪律不冲突：403 披露的是「本产品有此端点、渠道未配置」，属产品
// 表面；对象是否存在、是否属于别的客户仍由 VIEW_NOT_FOUND 一格同答，那条约束在真渠道
// Intake 就位后照常适用（ADR-0055 第四条）。真渠道就位时在装配点替换，本类型随之退场。
type UnconfiguredIntake struct{}

var (
	_ QueryIntake              = UnconfiguredIntake{}
	_ ShipmentTrackingIntake   = UnconfiguredIntake{}
	_ ClaimIntake              = UnconfiguredIntake{}
	_ OperationsTrackingIntake = UnconfiguredIntake{}
)

// IntakeQuery 不读请求。参数刻意匿名：连签名都不给「读一眼再决定」留位置。
func (UnconfiguredIntake) IntakeQuery(context.Context, *http.Request) (TrackingViewQuery, error) {
	return TrackingViewQuery{}, ErrAccessChannelNotConfigured
}

// IntakeShipmentTrackingQuery 同 IntakeQuery：不读请求，只答未配置。
func (UnconfiguredIntake) IntakeShipmentTrackingQuery(context.Context, *http.Request) (ShipmentTrackingQuery, error) {
	return ShipmentTrackingQuery{}, ErrAccessChannelNotConfigured
}

// IntakeClaim 同 IntakeQuery：不读请求，只答未配置。
func (UnconfiguredIntake) IntakeClaim(context.Context, *http.Request) (application.ReceiveClaimCommand, error) {
	return application.ReceiveClaimCommand{}, ErrAccessChannelNotConfigured
}

// IntakeOperationsQuery 同 IntakeQuery：不读请求，只答未配置，不铸造任何作用域。装配点在运营查阅面换上的是
// OperatorOperationsReadIntake（ADR-0100 决定四）。
func (UnconfiguredIntake) IntakeOperationsQuery(context.Context, *http.Request) (OperationsTrackingQuery, error) {
	return OperationsTrackingQuery{}, ErrAccessChannelNotConfigured
}

// 配置登记命令口的未配置实现（ADR-0085）：与查阅口同一分界——不读业务内容、不采信
// 自报身份、不构造命令。查阅读 Intake 不实现这些接口，写行换不了。
var (
	_ MilestoneMappingRegistrationIntake         = UnconfiguredIntake{}
	_ TriageRulesRegistrationIntake              = UnconfiguredIntake{}
	_ NotificationPolicyRegistrationIntake       = UnconfiguredIntake{}
	_ ClaimEligibilityRegistrationIntake         = UnconfiguredIntake{}
	_ ClaimAuthorizationRegistrationIntake       = UnconfiguredIntake{}
	_ DisclosurePolicyRegistrationIntake         = UnconfiguredIntake{}
	_ ExceptionDisclosureRulesRegistrationIntake = UnconfiguredIntake{}
	_ ConflictSignalRuleRegistrationIntake       = UnconfiguredIntake{}
	_ DepartureGateSignalRuleRegistrationIntake  = UnconfiguredIntake{}
	_ MaterialReceiptRegistrationIntake          = UnconfiguredIntake{}
	_ MaterialReceiptRevocationIntake            = UnconfiguredIntake{}
)

// IntakeMilestoneMappingRegistration 不读请求，判据同上。以下各登记口同此。
func (UnconfiguredIntake) IntakeMilestoneMappingRegistration(
	context.Context,
	*http.Request,
) (application.RegisterMilestoneMappingCommand, error) {
	return application.RegisterMilestoneMappingCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeTriageRulesRegistration(
	context.Context,
	*http.Request,
) (application.RegisterTriageRulesCommand, error) {
	return application.RegisterTriageRulesCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeNotificationPolicyRegistration(
	context.Context,
	*http.Request,
) (application.RegisterNotificationPolicyCommand, error) {
	return application.RegisterNotificationPolicyCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeClaimEligibilityRegistration(
	context.Context,
	*http.Request,
) (application.RegisterClaimEligibilityCommand, error) {
	return application.RegisterClaimEligibilityCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeClaimAuthorizationRegistration(
	context.Context,
	*http.Request,
) (application.RegisterClaimAuthorizationCommand, error) {
	return application.RegisterClaimAuthorizationCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeDisclosurePolicyRegistration(
	context.Context,
	*http.Request,
) (application.RegisterDisclosurePolicyCommand, error) {
	return application.RegisterDisclosurePolicyCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeExceptionDisclosureRulesRegistration(
	context.Context,
	*http.Request,
) (application.RegisterExceptionDisclosureRulesCommand, error) {
	return application.RegisterExceptionDisclosureRulesCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeConflictSignalRuleRegistration(
	context.Context,
	*http.Request,
) (application.RegisterConflictSignalRuleCommand, error) {
	return application.RegisterConflictSignalRuleCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeDepartureGateSignalRuleRegistration(
	context.Context,
	*http.Request,
) (application.RegisterDepartureGateSignalRuleCommand, error) {
	return application.RegisterDepartureGateSignalRuleCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeMaterialReceiptRegistration(
	context.Context,
	*http.Request,
) (application.RegisterMaterialReceiptCommand, error) {
	return application.RegisterMaterialReceiptCommand{}, ErrAccessChannelNotConfigured
}

func (UnconfiguredIntake) IntakeMaterialReceiptRevocation(
	context.Context,
	*http.Request,
) (application.RevokeMaterialReceiptCommand, error) {
	return application.RevokeMaterialReceiptCommand{}, ErrAccessChannelNotConfigured
}
