package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 了结一份没让动作过门的判断。重新检查只救得了「当时缺配置、后来补上」的那一类；货已经送到而当时没有清关单的、放行比动作晚到的，
// 照那一刻再问多少遍都过不了，没有这一口就永远挂在卡关清单上，真正还卡着的反而被淹没。

// CloseActionAdmissionOutcome 是一次了结的处理结果。
type CloseActionAdmissionOutcome uint8

const (
	CloseActionAdmissionOutcomeInvalid CloseActionAdmissionOutcome = iota
	ActionAdmissionClosed
	// ActionAdmissionAlreadyClosed：这一份已有人了结过，交回的是先到那一条，本次写的原因没有落下。
	ActionAdmissionAlreadyClosed
	// ActionAdmissionNothingToClose：这一份让动作过了门，本就不在卡关清单上。
	ActionAdmissionNothingToClose
	CloseActionAdmissionJudgementNotFound
	CloseActionAdmissionNotAccepted
	CloseActionAdmissionUnreadable
)

func (outcome CloseActionAdmissionOutcome) String() string {
	switch outcome {
	case ActionAdmissionClosed:
		return "CLOSED"
	case ActionAdmissionAlreadyClosed:
		return "ALREADY_CLOSED"
	case ActionAdmissionNothingToClose:
		return "NOTHING_TO_CLOSE"
	case CloseActionAdmissionJudgementNotFound:
		return "JUDGEMENT_NOT_FOUND"
	case CloseActionAdmissionNotAccepted:
		return "NOT_ACCEPTED"
	case CloseActionAdmissionUnreadable:
		return "UNREADABLE"
	default:
		return ""
	}
}

// CloseActionAdmissionCommand 指名册上的一份判断，连同原因与了结的人。
type CloseActionAdmissionCommand struct {
	TenantID    domain.TenantID
	JudgementID string
	Reason      string
	ClosedBy    string
}

type CloseActionAdmissionResult struct {
	outcome CloseActionAdmissionOutcome
	closure domain.ActionAdmissionClosure
}

func (result CloseActionAdmissionResult) Outcome() CloseActionAdmissionOutcome { return result.outcome }

// Closure 只在了结在册时给出：本次写下的，或先到那一条。
func (result CloseActionAdmissionResult) Closure() (domain.ActionAdmissionClosure, bool) {
	return result.closure, result.outcome == ActionAdmissionClosed || result.outcome == ActionAdmissionAlreadyClosed
}

type CloseActionAdmissionHandler struct {
	store ports.ActionAdmissionClosureStore
	clock ports.Clock
}

func NewCloseActionAdmissionHandler(store ports.ActionAdmissionClosureStore, clock ports.Clock) (*CloseActionAdmissionHandler, error) {
	if store == nil || clock == nil {
		return nil, fmt.Errorf("%w: close action admission", ErrNilDependency)
	}
	return &CloseActionAdmissionHandler{store: store, clock: clock}, nil
}

func (handler *CloseActionAdmissionHandler) Handle(
	ctx context.Context,
	command CloseActionAdmissionCommand,
) (CloseActionAdmissionResult, error) {
	answered := func(outcome CloseActionAdmissionOutcome) (CloseActionAdmissionResult, error) {
		return CloseActionAdmissionResult{outcome: outcome}, nil
	}
	judgementID := strings.TrimSpace(command.JudgementID)
	closure, err := domain.NewActionAdmissionClosure(command.Reason, command.ClosedBy, handler.clock.Now())
	if err != nil || blankTenant(command.TenantID) || judgementID == "" {
		return answered(CloseActionAdmissionNotAccepted)
	}
	answer, found, err := handler.store.FindActionAdmissionAnswer(ctx, command.TenantID, judgementID)
	if err != nil {
		return answered(CloseActionAdmissionUnreadable)
	}
	if !found {
		return answered(CloseActionAdmissionJudgementNotFound)
	}
	if answer.Admits() {
		return answered(ActionAdmissionNothingToClose)
	}
	saved, err := handler.store.SaveActionAdmissionClosure(ctx, command.TenantID, judgementID, closure)
	if err != nil {
		return CloseActionAdmissionResult{}, err
	}
	if saved {
		return CloseActionAdmissionResult{outcome: ActionAdmissionClosed, closure: closure}, nil
	}
	earlier, found, err := handler.store.FindActionAdmissionClosure(ctx, command.TenantID, judgementID)
	if err != nil {
		return CloseActionAdmissionResult{}, err
	}
	if !found {
		return CloseActionAdmissionResult{}, errors.New("customs compliance: the closure that won the conflict cannot be read back")
	}
	return CloseActionAdmissionResult{outcome: ActionAdmissionAlreadyClosed, closure: earlier}, nil
}
