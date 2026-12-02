package shipmenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是运单代录的提交口（dox/decisions.md「运单代录」）：运营照客户的指令原件替客户录一票运单。挂操作者渠道「运营决定」
// 能力面，认证的是「运单代录」这一种决定；草案译成命令的那一段与首方客户渠道同一只（submissionCommands），进的也是同一只
// 提交编排。差的只有来源身份从哪来，以及另记一行留痕。

// OnBehalfSubmissionSource 是代录提交的来源。它是一个固定值而不是代录的那个操作者：来源身份是判重的键，按人分开的话，两个
// 操作者各录一遍同一张客户单就成了两票运单。谁录的记在代录留痕里，不记在来源上。
const OnBehalfSubmissionSource = "OPERATOR_ON_BEHALF"

// onBehalfSubmissionPayload 是代录提交的线格式：首方提交口的草案，加客户账户与所凭原件。首方渠道里客户账户取自客户端册上
// 那一行的绑定；这里没有那一行，由代录的人指名，指的是哪一个随留痕记下——指名的账户要在本租户的客户账户册上、此刻已生效。接入请求标识仍是来源请求键：同一客户账户下同一
// 标识再录一次是重放，内容不同是来源冲突。
type onBehalfSubmissionPayload struct {
	submissionDraft
	CustomerAccountID string `json:"customerAccountId"`
	Original          string `json:"original"`
}

// OnBehalfSubmissionIntake 是代录提交的 Intake。租户与代录人只取认证结果。
type OnBehalfSubmissionIntake struct {
	authenticator OperatorAuthenticator
	accounts      ports.CustomerAccountStanding
	commands      *submissionCommands
}

func NewOnBehalfSubmissionIntake(
	authenticator OperatorAuthenticator,
	accounts ports.CustomerAccountStanding,
	ownership ports.ProductionOwnershipAuthority,
	clock ports.Clock,
) (*OnBehalfSubmissionIntake, error) {
	if authenticator == nil || accounts == nil {
		return nil, errors.New("parcel shipment http: on-behalf submission intake needs an authenticator, a customer account standing, an ownership authority and a clock")
	}
	commands, err := newSubmissionCommands(ownership, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel shipment http: on-behalf submission intake: %w", err)
	}
	return &OnBehalfSubmissionIntake{authenticator: authenticator, accounts: accounts, commands: commands}, nil
}

// IntakeSubmissionOnBehalf 把一次代录提交译成提交命令与留痕。先认证、后读载荷。留痕上的委托标识此刻还没有：委托建没建成、
// 是不是重放由编排答，装配点拿到答复再填。
func (intake *OnBehalfSubmissionIntake) IntakeSubmissionOnBehalf(
	ctx context.Context,
	request *http.Request,
) (application.SubmitShipmentRequestCommand, ports.OnBehalfRecord, error) {
	none := application.SubmitShipmentRequestCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionShipmentRequestRecordOnBehalf)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	var payload onBehalfSubmissionPayload
	if err := decodeJSONPayload(request.Body, &payload); err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	account, err := domain.NewCustomerAccountID(strings.TrimSpace(payload.CustomerAccountID))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("customerAccountId", err)
	}
	// 指名的账户要在代录人的可见范围里。先于问册判：看不见的账户不论在不在册都同一个答复，不让人拿这个口试出册上有谁。
	if !operator.Customers.Sees(account) {
		return none, ports.OnBehalfRecord{}, ErrCustomerAccountNotVisible
	}
	// 账户不在册、没生效或已停用就不建委托：改指名的账户才会好，所以是坏请求那一格；册读不动是依赖故障，原样上抛。
	inEffect, err := intake.accounts.CustomerAccountInEffect(ctx, operator.Tenant, account, intake.commands.clock.Now())
	if err != nil {
		return none, ports.OnBehalfRecord{}, fmt.Errorf("parcel shipment http: on-behalf submission: %w", err)
	}
	if !inEffect {
		return none, ports.OnBehalfRecord{}, malformedField("customerAccountId", errors.New("is not a customer account in effect for this tenant"))
	}
	key, err := domain.NewSourceRequestKey(strings.TrimSpace(payload.AccessRequestID))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("accessRequestId", err)
	}
	original, err := originalOf(payload.Original)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	source, err := domain.NewSource(OnBehalfSubmissionSource)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	identity, err := domain.NewSourceIdentity(operator.Tenant, account, source, key)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	command, err := intake.commands.commandFor(ctx, identity, payload.submissionDraft)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	return command, ports.OnBehalfRecord{
		TenantID:        operator.Tenant,
		Kind:            domain.OnBehalfSubmission,
		RequestKey:      key.String(),
		CustomerAccount: account,
		RecordedBy:      operator.Operator,
		Original:        original,
		RecordedAt:      command.ReceivedAt,
	}, nil
}

// OnBehalfSubmissionReception 是代录提交口对 Intake 的依赖。操作者渠道没配时装配点挂 UnconfiguredIntake。
type OnBehalfSubmissionReception interface {
	IntakeSubmissionOnBehalf(ctx context.Context, request *http.Request) (application.SubmitShipmentRequestCommand, ports.OnBehalfRecord, error)
}

var _ OnBehalfSubmissionReception = (*OnBehalfSubmissionIntake)(nil)

// OnBehalfSubmissionHandler 是代录提交口转交的编排：与客户渠道同一只提交编排，答复指名了委托就把留痕落下。
type OnBehalfSubmissionHandler interface {
	Handle(ctx context.Context, command application.SubmitShipmentRequestCommand, record ports.OnBehalfRecord) (application.SubmitShipmentRequestResult, error)
}

// NewSubmitShipmentRequestOnBehalfEndpoint 交回代录提交的 HTTP 入口。答复形状与客户渠道的提交口同一份。
func NewSubmitShipmentRequestOnBehalfEndpoint(intake OnBehalfSubmissionReception, handler OnBehalfSubmissionHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		problem := legacyProblems(response)
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			problem(http.StatusMethodNotAllowed, codeMethodNotAllowed, "")
			return
		}
		command, record, err := intake.IntakeSubmissionOnBehalf(request.Context(), request)
		if err != nil {
			answerIntakeFailure(problem, err)
			return
		}
		result, err := handler.Handle(request.Context(), command, record)
		if err != nil {
			problem(http.StatusInternalServerError, codeNoAnswerFormed, "")
			return
		}
		writeOutcome(response, problem, result)
	})
}
