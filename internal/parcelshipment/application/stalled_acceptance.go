package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// AcceptanceStallGrace 是一份已提交的委托当前版本任务建立多久之后、仍没有决定也没有记下在等谁，就算「受理没有跑起来」。
//
// 它是机制常量，不是租户取值：消费门在内部续办那一停整笔回滚、等信封重投，派发框架的认领预算按秒计，耗尽之后信封落 ABANDONED，
// 委托就停在`已提交`、任务上什么都没留下。宽限只用来把「消费门还在重投」与「已经没人会再驱它」分开，取得比认领预算长得多即可；
// 派发拍子另按自己的预算取两者中较长的那个（cmd/parcel-dispatch 的 stalledAcceptanceRedriveBeat）。
const AcceptanceStallGrace = 10 * time.Minute

// ListStalledAcceptancesHandler 列作用域内受理没有跑起来的委托：停住的截止时刻由本编排按 AcceptanceStallGrace 与钟算出，读口只比较。
type ListStalledAcceptancesHandler struct {
	queue ports.StalledAcceptanceQueue
	clock ports.Clock
}

func NewListStalledAcceptancesHandler(queue ports.StalledAcceptanceQueue, clock ports.Clock) (*ListStalledAcceptancesHandler, error) {
	if queue == nil || clock == nil {
		return nil, errors.New("parcel shipment: stalled acceptance listing needs a queue and a clock")
	}
	return &ListStalledAcceptancesHandler{queue: queue, clock: clock}, nil
}

func (handler *ListStalledAcceptancesHandler) ListStalledAcceptances(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledAcceptanceRecord], error) {
	return handler.queue.ListStalledAcceptances(ctx, scope, handler.clock.Now().Add(-AcceptanceStallGrace), limit, query)
}

// RequestAcceptanceRerunCommand 是运营的「重新受理」：指名委托与它此刻的当前提交版本，请求人取认证出的操作者，理由必填。
type RequestAcceptanceRerunCommand struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	RequestedBy       string
	Reason            string
}

// AcceptanceRerunOutcome 是重新受理请求的封闭结局。只有 AcceptanceRerunRequested 记下了请求；其余三格都没写，各对一种情形：
// 页面上那一版已被新版本取代、委托已不停在这里（形成了决定，或记下了在等谁），或受理还在宽限之内、消费门可能仍在重投。
type AcceptanceRerunOutcome uint8

const (
	AcceptanceRerunOutcomeInvalid AcceptanceRerunOutcome = iota
	AcceptanceRerunRequested
	AcceptanceRerunVersionSuperseded
	AcceptanceRerunNotStalled
	AcceptanceRerunStillInProgress
)

func (outcome AcceptanceRerunOutcome) String() string {
	switch outcome {
	case AcceptanceRerunRequested:
		return "ACCEPTANCE_RERUN_REQUESTED"
	case AcceptanceRerunVersionSuperseded:
		return "VERSION_SUPERSEDED"
	case AcceptanceRerunNotStalled:
		return "NOT_STALLED"
	case AcceptanceRerunStillInProgress:
		return "ACCEPTANCE_STILL_IN_PROGRESS"
	default:
		return ""
	}
}

// RequestAcceptanceRerunResult 交回结局与委托此刻的状态、等待态：不停在这里时，页面据它说清现在在哪一格。
type RequestAcceptanceRerunResult struct {
	Outcome   AcceptanceRerunOutcome
	State     domain.ShipmentRequestState
	WaitingOn domain.ResumePath
}

var (
	// ErrAcceptanceRerunTargetNotFound：来源身份指名的委托读不回，或读回的不是命令指名的那一份。
	ErrAcceptanceRerunTargetNotFound = errors.New("parcel shipment: acceptance rerun target not found")
	// ErrAcceptanceRerunReasonRequired：没给理由。重新受理是运营决定，理由是它留下的唯一依据。
	ErrAcceptanceRerunReasonRequired = errors.New("parcel shipment: acceptance rerun needs a reason")
)

// RequestAcceptanceRerunDeps 收拢重新受理请求要的三样。
type RequestAcceptanceRerunDeps struct {
	Requests interface {
		FindBySourceIdentity(ctx context.Context, identity domain.SourceIdentity) (domain.ShipmentRequest, bool, error)
	}
	Register ports.AcceptanceRerunRegister
	Clock    ports.Clock
}

// RequestAcceptanceRerunHandler 记下运营的「重新受理」。
//
// 它只记请求、不在这里驱链：接受判断链连同它的三步依赖只装在派发进程里，在 API 进程再装一份，同一条链就有了两处装配，漂开时两边
// 判出不同的结果。派发进程每一拍取到期的请求，拿同一只链处理方重跑这一版（stalledAcceptanceRedriveBeat），结果照常落在委托与
// 处理尝试上。请求按版本记一行，重复按只刷新理由与时刻，链自己认得已形成的判断与决定，所以重复请求不会多出第二个结果。
type RequestAcceptanceRerunHandler struct {
	deps RequestAcceptanceRerunDeps
}

func NewRequestAcceptanceRerunHandler(deps RequestAcceptanceRerunDeps) (*RequestAcceptanceRerunHandler, error) {
	if deps.Requests == nil || deps.Register == nil || deps.Clock == nil {
		return nil, errors.New("parcel shipment: acceptance rerun needs requests, a register and a clock")
	}
	return &RequestAcceptanceRerunHandler{deps: deps}, nil
}

func (handler *RequestAcceptanceRerunHandler) Handle(
	ctx context.Context,
	command RequestAcceptanceRerunCommand,
) (RequestAcceptanceRerunResult, error) {
	if strings.TrimSpace(command.Reason) == "" {
		return RequestAcceptanceRerunResult{}, ErrAcceptanceRerunReasonRequired
	}
	request, found, err := handler.deps.Requests.FindBySourceIdentity(ctx, command.Identity)
	if err != nil {
		return RequestAcceptanceRerunResult{}, fmt.Errorf("parcel shipment: acceptance rerun: %w", err)
	}
	if !found || request.ShipmentRequestID() != command.ShipmentRequestID {
		return RequestAcceptanceRerunResult{}, ErrAcceptanceRerunTargetNotFound
	}
	task := request.AcceptanceDecisionTask()
	waitingOn, _ := task.WaitingOn()
	since, stalled := stalledSince(request)
	result := RequestAcceptanceRerunResult{State: request.State(), WaitingOn: waitingOn}
	switch {
	case request.CurrentSubmissionVersion().VersionID() != command.SubmissionVersion:
		result.Outcome = AcceptanceRerunVersionSuperseded
	case !stalled:
		result.Outcome = AcceptanceRerunNotStalled
	case since.After(handler.deps.Clock.Now().Add(-AcceptanceStallGrace)):
		result.Outcome = AcceptanceRerunStillInProgress
	default:
		if err := handler.deps.Register.RequestAcceptanceRerun(ctx, ports.AcceptanceRerunRequest{
			Tenant:            command.Identity.TenantID(),
			ShipmentRequestID: command.ShipmentRequestID,
			SubmissionVersion: command.SubmissionVersion,
			RequestedBy:       command.RequestedBy,
			Reason:            strings.TrimSpace(command.Reason),
		}); err != nil {
			return RequestAcceptanceRerunResult{}, fmt.Errorf("parcel shipment: acceptance rerun: %w", err)
		}
		result.Outcome = AcceptanceRerunRequested
	}
	return result, nil
}

// stalledSince 答这份委托是不是停在「受理没有跑起来」那一格、从哪一刻起：`已提交`，任务上没有等待态、只停在内部续办、或复核已录
// 完成而链没有接着走。起点是复核完成的时刻，没有复核完成即当前版本任务建立的时刻。同一定义在 adapters/postgres 的 stalledPredicate
// 里按投影列写了一遍，两处一起改。
func stalledSince(request domain.ShipmentRequest) (time.Time, bool) {
	if request.State() != domain.ShipmentRequestSubmitted {
		return time.Time{}, false
	}
	task := request.AcceptanceDecisionTask()
	completion, reviewed := task.ManualReviewCompletion()
	waitingOn, waiting := task.WaitingOn()
	switch {
	case !waiting || waitingOn == domain.ResumeByInternalRetry:
	case waitingOn == domain.ResumeByManualReview && reviewed:
	default:
		return time.Time{}, false
	}
	if reviewed {
		return completion.CompletedAt(), true
	}
	return task.EstablishedAt(), true
}
