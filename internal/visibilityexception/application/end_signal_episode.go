package application

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// EndSignalEpisodeOutcome 是结束一期信号发作期的应用处理结果。
type EndSignalEpisodeOutcome uint8

const (
	EndSignalEpisodeOutcomeInvalid EndSignalEpisodeOutcome = iota
	SignalEpisodeEnded
	// SignalEpisodeAlreadyEnded：这一期已经结束，这次决定不改它的解除依据与结束人。
	SignalEpisodeAlreadyEnded
	SignalEpisodeNotFound
	// SignalEpisodeEndNotAccepted：没给解除依据，或结束时刻早于这一期最后一次命中。
	SignalEpisodeEndNotAccepted
	// SignalEpisodeEndUndecided：发作期册读写不动，没有形成答案。
	SignalEpisodeEndUndecided
)

func (outcome EndSignalEpisodeOutcome) String() string {
	switch outcome {
	case SignalEpisodeEnded:
		return "ENDED"
	case SignalEpisodeAlreadyEnded:
		return "ALREADY_ENDED"
	case SignalEpisodeNotFound:
		return "NOT_FOUND"
	case SignalEpisodeEndNotAccepted:
		return "NOT_ACCEPTED"
	case SignalEpisodeEndUndecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

// EndSignalEpisodeCommand 是一次结束发作期的请求。指名的是包裹、信号类型与哪一期：同一件包裹同一类信号可以因不同原因同时
// 有几期，人作的决定钉在他看过的那一期上。解除依据是操作者写下的原文（凭什么说这段影响已经过去），产品不规定它的取值；
// 结束时刻取服务端时钟，结束人是认证出来的操作者。
type EndSignalEpisodeCommand struct {
	TenantID     domain.TenantID
	Parcel       domain.TrackedParcelReference
	Kind         domain.ExceptionSignalKindReference
	Episode      domain.EpisodeID
	ReleaseBasis string
	Operator     string
}

// EndSignalEpisodeResult 在答复带着发作期时交回它在册的结束：这次形成的，或先前已经落下的那一份。
type EndSignalEpisodeResult struct {
	outcome      EndSignalEpisodeOutcome
	releaseBasis string
	endedAt      time.Time
}

func (result EndSignalEpisodeResult) Outcome() EndSignalEpisodeOutcome { return result.outcome }

// Ending 交回在册的解除依据与结束时刻；答复不带发作期时为假。
func (result EndSignalEpisodeResult) Ending() (string, time.Time, bool) {
	return result.releaseBasis, result.endedAt, !result.endedAt.IsZero()
}

type EndSignalEpisodeDeps struct {
	Episodes ports.SignalEpisodeLookup
	Endings  ports.SignalEpisodeEnding
	Clock    ports.Clock
}

// EndSignalEpisodeHandler 结束一期信号发作期（UC-VE-005 的信号半边）。发作期结束只动发作期自己：不关闭关联的案件，
// 不改分诊结论，也不撤回已作出的披露决定。结束之后同一原因再命中，由信号命中那一路开关联的新发作期并重新分诊。
type EndSignalEpisodeHandler struct {
	deps EndSignalEpisodeDeps
}

func NewEndSignalEpisodeHandler(deps EndSignalEpisodeDeps) (*EndSignalEpisodeHandler, error) {
	if deps.Episodes == nil || deps.Endings == nil || deps.Clock == nil {
		return nil, errors.New("visibility exception: end signal episode handler needs an episode lookup, an ending store and a clock")
	}
	return &EndSignalEpisodeHandler{deps: deps}, nil
}

func (handler *EndSignalEpisodeHandler) Handle(ctx context.Context, command EndSignalEpisodeCommand) (EndSignalEpisodeResult, error) {
	basis := strings.TrimSpace(command.ReleaseBasis)
	if basis == "" || strings.TrimSpace(command.Operator) == "" {
		return EndSignalEpisodeResult{outcome: SignalEpisodeEndNotAccepted}, nil
	}
	episode, found, err := handler.deps.Episodes.FindEpisode(ctx, command.TenantID, command.Parcel, command.Kind, command.Episode)
	if err != nil {
		return EndSignalEpisodeResult{outcome: SignalEpisodeEndUndecided}, nil
	}
	if !found {
		return EndSignalEpisodeResult{outcome: SignalEpisodeNotFound}, nil
	}
	if !episode.Active() {
		return alreadyEnded(episode), nil
	}
	if err := episode.End(basis, handler.deps.Clock.Now().UTC()); err != nil {
		return EndSignalEpisodeResult{outcome: SignalEpisodeEndNotAccepted}, nil
	}
	saved, err := handler.deps.Endings.SaveEnd(ctx, command.TenantID, episode, command.Operator)
	if err != nil {
		return EndSignalEpisodeResult{outcome: SignalEpisodeEndUndecided}, nil
	}
	if !saved {
		// 另一个人先结束了：读回他落下的那一份作答，不拿这次没落成的依据冒充在册的。
		standing, found, err := handler.deps.Episodes.FindEpisode(ctx, command.TenantID, command.Parcel, command.Kind, command.Episode)
		if err != nil || !found || standing.Active() {
			return EndSignalEpisodeResult{outcome: SignalEpisodeEndUndecided}, nil
		}
		return alreadyEnded(standing), nil
	}
	snapshot := episode.Snapshot()
	return EndSignalEpisodeResult{outcome: SignalEpisodeEnded, releaseBasis: snapshot.ReleaseBasis, endedAt: snapshot.EndedAt}, nil
}

func alreadyEnded(episode *domain.SignalEpisode) EndSignalEpisodeResult {
	snapshot := episode.Snapshot()
	return EndSignalEpisodeResult{outcome: SignalEpisodeAlreadyEnded, releaseBasis: snapshot.ReleaseBasis, endedAt: snapshot.EndedAt}
}
