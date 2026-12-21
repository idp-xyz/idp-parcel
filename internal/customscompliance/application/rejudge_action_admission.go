package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 重新检查：把册上一份判断当时那一问——同一对象、同一动作、同一时点——照此刻的登记册再问一遍。
//
// 判断只在请求到达时形成，来源变了不后台重算；而动作本身往往已经做完，不会有谁再来问同一次。缺的配置补上之后，那一件就会一直
// 挂在卡关清单里，所以要有一个人能主动重问的口。时点仍是当时那一刻：这一问要答的是「那次动作按现在知道的，过不过得了」，换成
// 此刻就成了另一次动作。旧的那份留在册上不改。

// RejudgeActionAdmissionOutcome 是一次重新检查的处理结果。
type RejudgeActionAdmissionOutcome uint8

const (
	RejudgeActionAdmissionOutcomeInvalid RejudgeActionAdmissionOutcome = iota
	// ActionAdmissionRejudged：答复或依据与册上的都不同，记成新的一份。
	ActionAdmissionRejudged
	// ActionAdmissionUnchanged：答复与依据同册上已有的一份，没有新记。
	ActionAdmissionUnchanged
	ActionAdmissionJudgementNotFound
	RejudgeActionAdmissionNotAccepted
	RejudgeActionAdmissionUnreadable
)

func (outcome RejudgeActionAdmissionOutcome) String() string {
	switch outcome {
	case ActionAdmissionRejudged:
		return "REJUDGED"
	case ActionAdmissionUnchanged:
		return "UNCHANGED"
	case ActionAdmissionJudgementNotFound:
		return "JUDGEMENT_NOT_FOUND"
	case RejudgeActionAdmissionNotAccepted:
		return "NOT_ACCEPTED"
	case RejudgeActionAdmissionUnreadable:
		return "UNREADABLE"
	default:
		return ""
	}
}

// RejudgeActionAdmissionCommand 指名册上的一份判断；对象、动作与时点都从那一份读回，不收调用方另报的。
type RejudgeActionAdmissionCommand struct {
	TenantID    domain.TenantID
	JudgementID string
}

type RejudgeActionAdmissionResult struct {
	outcome     RejudgeActionAdmissionOutcome
	reason      ActionAdmissionUnreadableReason
	judgement   domain.ActionAdmissionJudgement
	judgementID string
}

func (result RejudgeActionAdmissionResult) Outcome() RejudgeActionAdmissionOutcome {
	return result.outcome
}

// UnreadableReason 只在`读不动`时非零。
func (result RejudgeActionAdmissionResult) UnreadableReason() ActionAdmissionUnreadableReason {
	return result.reason
}

// Judgement 只在重新检查答出了结论时给出。
func (result RejudgeActionAdmissionResult) Judgement() (domain.ActionAdmissionJudgement, string, bool) {
	formed := result.outcome == ActionAdmissionRejudged || result.outcome == ActionAdmissionUnchanged
	return result.judgement, result.judgementID, formed
}

// ActionAdmissionJudge 是动作准入判断的编排（JudgeActionAdmissionHandler，或替它开事务的那一层）。
type ActionAdmissionJudge interface {
	Handle(ctx context.Context, command JudgeActionAdmissionCommand) (JudgeActionAdmissionResult, error)
}

type RejudgeActionAdmissionHandler struct {
	requests ports.ActionAdmissionRequestView
	judge    ActionAdmissionJudge
}

func NewRejudgeActionAdmissionHandler(
	requests ports.ActionAdmissionRequestView,
	judge ActionAdmissionJudge,
) (*RejudgeActionAdmissionHandler, error) {
	if requests == nil || judge == nil {
		return nil, fmt.Errorf("%w: rejudge action admission", ErrNilDependency)
	}
	return &RejudgeActionAdmissionHandler{requests: requests, judge: judge}, nil
}

func (handler *RejudgeActionAdmissionHandler) Handle(
	ctx context.Context,
	command RejudgeActionAdmissionCommand,
) (RejudgeActionAdmissionResult, error) {
	judgementID := strings.TrimSpace(command.JudgementID)
	if blankTenant(command.TenantID) || judgementID == "" {
		return RejudgeActionAdmissionResult{outcome: RejudgeActionAdmissionNotAccepted}, nil
	}
	request, found, err := handler.requests.FindActionAdmissionRequest(ctx, command.TenantID, judgementID)
	if err != nil {
		return RejudgeActionAdmissionResult{
			outcome: RejudgeActionAdmissionUnreadable, reason: ActionAdmissionStoreUnavailable,
		}, nil
	}
	if !found {
		return RejudgeActionAdmissionResult{outcome: ActionAdmissionJudgementNotFound}, nil
	}
	judged, err := handler.judge.Handle(ctx, JudgeActionAdmissionCommand{
		TenantID: command.TenantID, Object: request.Object, Intent: request.Intent, At: request.At,
	})
	if err != nil {
		return RejudgeActionAdmissionResult{}, err
	}
	judgement, id, _ := judged.Judgement()
	switch judged.Outcome() {
	case ActionAdmissionJudged:
		return RejudgeActionAdmissionResult{outcome: ActionAdmissionRejudged, judgement: judgement, judgementID: id}, nil
	case ActionAdmissionExisting:
		return RejudgeActionAdmissionResult{outcome: ActionAdmissionUnchanged, judgement: judgement, judgementID: id}, nil
	case ActionAdmissionUnreadable:
		return RejudgeActionAdmissionResult{outcome: RejudgeActionAdmissionUnreadable, reason: judged.UnreadableReason()}, nil
	default:
		return RejudgeActionAdmissionResult{}, fmt.Errorf(
			"customs compliance: a recorded admission request was answered %s when asked again", judged.Outcome())
	}
}
