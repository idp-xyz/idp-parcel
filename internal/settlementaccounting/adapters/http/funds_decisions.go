package settlementhttp

import (
	"context"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 资金映射、核销与核销撤销的运营决定口（dox/decisions.md「结算与经营核算」）：财务照银行回单在管理台把一笔已采用的资金指到对账单或
// 账户、按写全的分配核掉、撤回一笔核错的。三步各成一种决定（UC-SA-005）：能映射的不因此能核销，能核销的不因此能撤销。
// 编排、载荷形状与答案代数与离线命令 parcel-settlement-register 是同一份；两边只差谁在提交、凭什么授予。
const (
	OperatorDecisionFundsMapping             OperatorDecision = "FUNDS_MAPPING"
	OperatorDecisionFundsApplication         OperatorDecision = "FUNDS_APPLICATION"
	OperatorDecisionFundsApplicationReversal OperatorDecision = "FUNDS_APPLICATION_REVERSAL"
)

type FundsMappingIntake interface {
	IntakeFundsMapping(ctx context.Context, request *http.Request) (application.MapFundsCommand, error)
}

type FundsApplicationIntake interface {
	IntakeFundsApplication(ctx context.Context, request *http.Request) (application.ApplySettlementCommand, error)
}

type FundsApplicationReversalIntake interface {
	IntakeFundsApplicationReversal(ctx context.Context, request *http.Request) (application.ReverseApplicationCommand, error)
}

type FundsMappingRegistrar interface {
	Map(ctx context.Context, command application.MapFundsCommand) (application.FundsResult, error)
}

type FundsApplicationRegistrar interface {
	Apply(ctx context.Context, command application.ApplySettlementCommand) (application.FundsResult, error)
}

type FundsApplicationReversalRegistrar interface {
	Reverse(ctx context.Context, command application.ReverseApplicationCommand) (application.FundsResult, error)
}

var (
	_ FundsMappingIntake             = (*OperatorDecisionIntake)(nil)
	_ FundsApplicationIntake         = (*OperatorDecisionIntake)(nil)
	_ FundsApplicationReversalIntake = (*OperatorDecisionIntake)(nil)
)

func NewFundsMappingEndpoint(intake FundsMappingIntake, registrar FundsMappingRegistrar) http.Handler {
	return newFundsRegistrationEndpoint(intake.IntakeFundsMapping, registrar.Map)
}

func NewFundsApplicationEndpoint(intake FundsApplicationIntake, registrar FundsApplicationRegistrar) http.Handler {
	return newFundsRegistrationEndpoint(intake.IntakeFundsApplication, registrar.Apply)
}

func NewFundsApplicationReversalEndpoint(intake FundsApplicationReversalIntake, registrar FundsApplicationReversalRegistrar) http.Handler {
	return newFundsRegistrationEndpoint(intake.IntakeFundsApplicationReversal, registrar.Reverse)
}

func (intake *OperatorDecisionIntake) IntakeFundsMapping(ctx context.Context, request *http.Request) (application.MapFundsCommand, error) {
	return intakeFundsDecision(ctx, intake, request, OperatorDecisionFundsMapping, registrationjson.FundsMappingFromJSONForTenant,
		func(command *application.MapFundsCommand, evidence string) { command.OperationEvidence = evidence },
		func(command application.MapFundsCommand) []ports.CustomerObject {
			objects := []ports.CustomerObject{proposed(ports.CustomerObjectFundsMapping, command.Mapping), named(ports.CustomerObjectFundsFact, command.Fact)}
			return append(objects, fundsTarget(command.TargetKind, command.Target)...)
		})
}

func (intake *OperatorDecisionIntake) IntakeFundsApplication(ctx context.Context, request *http.Request) (application.ApplySettlementCommand, error) {
	return intakeFundsDecision(ctx, intake, request, OperatorDecisionFundsApplication, registrationjson.FundsApplicationFromJSONForTenant,
		func(command *application.ApplySettlementCommand, evidence string) {
			command.OperationEvidence = evidence
		},
		func(command application.ApplySettlementCommand) []ports.CustomerObject {
			objects := []ports.CustomerObject{proposed(ports.CustomerObjectFundsApplication, command.Application), named(ports.CustomerObjectFundsFact, command.Fact)}
			for _, mapping := range command.MappingRefs {
				objects = append(objects, named(ports.CustomerObjectFundsMapping, mapping))
			}
			for _, allocation := range command.Allocations {
				objects = append(objects, fundsTarget(allocation.TargetKind, allocation.Target)...)
			}
			return objects
		})
}

func (intake *OperatorDecisionIntake) IntakeFundsApplicationReversal(ctx context.Context, request *http.Request) (application.ReverseApplicationCommand, error) {
	return intakeFundsDecision(ctx, intake, request, OperatorDecisionFundsApplicationReversal, registrationjson.FundsApplicationReversalFromJSONForTenant,
		func(command *application.ReverseApplicationCommand, evidence string) {
			command.OperationEvidence = evidence
		},
		func(command application.ReverseApplicationCommand) []ports.CustomerObject {
			return []ports.CustomerObject{named(ports.CustomerObjectFundsApplication, command.Application)}
		})
}

// fundsTarget 指名资金目标里归得到客户的那几种；供应商一侧的目标不涉客户。账户按应收账户认：映射只收应收账户，应付账户那一格
// 编排本来就不受理。
func fundsTarget(kind domain.SettlementTargetKind, target string) []ports.CustomerObject {
	switch kind {
	case domain.TargetStatement:
		return []ports.CustomerObject{named(ports.CustomerObjectStatement, target)}
	case domain.TargetAccount:
		return []ports.CustomerObject{named(ports.CustomerObjectAccount, target)}
	case domain.TargetCustomerCompensation:
		return []ports.CustomerObject{named(ports.CustomerObjectCompensation, target)}
	default:
		return nil
	}
}

// intakeFundsDecision 是三口共用的收件：先认证、后读载荷（令牌不过的调用方看不到载荷校验的结果），租户取自操作者，提交人记成操作证据。
func intakeFundsDecision[Command any](
	ctx context.Context,
	intake *OperatorDecisionIntake,
	request *http.Request,
	decision OperatorDecision,
	translate func([]byte, domain.TenantID) (Command, error),
	stamp func(*Command, string),
	touched func(Command) []ports.CustomerObject,
) (Command, error) {
	var none Command
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), decision)
	if err != nil {
		return none, err
	}
	payload, err := readSinglePayload(io.LimitReader(request.Body, maxManualRegistrationBytes+1))
	if err != nil {
		return none, err
	}
	command, err := translate(payload, operator.Tenant)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	if err := intake.requireVisible(ctx, operator, touched(command)...); err != nil {
		return none, err
	}
	stamp(&command, operatorEvidence(operator))
	return command, nil
}
