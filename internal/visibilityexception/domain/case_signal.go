package domain

import (
	"errors"
	"strings"
	"time"
)

// CaseSignalLinkage 是一条信号归到一件异常案件的归法。
type CaseSignalLinkage uint8

const (
	CaseSignalLinkageInvalid CaseSignalLinkage = iota
	// CaseAutoEstablishedForSignal：分诊规则命中，案件随结论当场立起。没有经办人。
	CaseAutoEstablishedForSignal
	// CaseEstablishedForSignal：有权的人看过这条信号后立的案。
	CaseEstablishedForSignal
	// SignalAttachedToCase：有权的人认定它与一件仍在处置的案件是同一件事，并了进去。
	SignalAttachedToCase
)

func (linkage CaseSignalLinkage) String() string {
	switch linkage {
	case CaseAutoEstablishedForSignal:
		return "AUTO_ESTABLISHED"
	case CaseEstablishedForSignal:
		return "ESTABLISHED"
	case SignalAttachedToCase:
		return "ATTACHED"
	default:
		return ""
	}
}

// ErrInvalidCaseSignal：信号与案件的对应缺了它必须带的一样。
var ErrInvalidCaseSignal = errors.New("visibility exception: a case signal needs its episode, its case, how it was linked and, when a person decided, who and why")

// CaseSignal 是「这条信号归这件案件」这一条对应。信号与案件始终是两个对象，对应是第三样东西：它不改信号的发作期与分诊
// 结论，也不改案件的生命周期。一条信号至多归一件案件。
type CaseSignal struct {
	episode  EpisodeID
	caseID   CaseID
	linkage  CaseSignalLinkage
	grounds  string
	linkedBy string
	linkedAt time.Time
}

// AutoCaseSignal 记分诊规则当场立案的那一条。
func AutoCaseSignal(episode EpisodeID, caseID CaseID, at time.Time) (CaseSignal, error) {
	if !episode.valid() || !caseID.valid() || at.IsZero() {
		return CaseSignal{}, ErrInvalidCaseSignal
	}
	return CaseSignal{episode: episode, caseID: caseID, linkage: CaseAutoEstablishedForSignal, linkedAt: at.UTC()}, nil
}

// DecidedCaseSignal 记人作的那两种：立案或并进已有案件。经办人与缘故必备——分诊规则没有替这条信号作主，凭什么立、凭什么
// 算同一件事，只有作决定的人说得出。
func DecidedCaseSignal(episode EpisodeID, caseID CaseID, linkage CaseSignalLinkage, grounds, operator string, at time.Time) (CaseSignal, error) {
	grounds, operator = strings.TrimSpace(grounds), strings.TrimSpace(operator)
	decided := linkage == CaseEstablishedForSignal || linkage == SignalAttachedToCase
	if !episode.valid() || !caseID.valid() || !decided || grounds == "" || operator == "" || at.IsZero() {
		return CaseSignal{}, ErrInvalidCaseSignal
	}
	return CaseSignal{episode: episode, caseID: caseID, linkage: linkage, grounds: grounds, linkedBy: operator, linkedAt: at.UTC()}, nil
}

func (link CaseSignal) Episode() EpisodeID         { return link.episode }
func (link CaseSignal) Case() CaseID               { return link.caseID }
func (link CaseSignal) Linkage() CaseSignalLinkage { return link.linkage }
func (link CaseSignal) Grounds() string            { return link.grounds }
func (link CaseSignal) LinkedBy() string           { return link.linkedBy }
func (link CaseSignal) LinkedAt() time.Time        { return link.linkedAt }

// SignalStep 是一条信号此刻停在哪一步。它由分诊结论、有没有归到案件、发作期结没结束推出，不另存：读侧在库里按同一组判据算。
type SignalStep uint8

const (
	SignalStepInvalid SignalStep = iota
	// SignalToReview：规则没替它作主，要人看过再定立不立案。
	SignalToReview
	// SignalToAttach：规则说归到已有案件，还没人指明是哪一件。
	SignalToAttach
	// SignalWatched：规则说不用立案，仍在发生。
	SignalWatched
	// SignalOnCase：已归到一件案件，往下看案件。
	SignalOnCase
	// SignalOver：没立案，这段影响已经过去。
	SignalOver
)

func (step SignalStep) String() string {
	switch step {
	case SignalToReview:
		return "REVIEW"
	case SignalToAttach:
		return "ATTACH"
	case SignalWatched:
		return "WATCH"
	case SignalOnCase:
		return "ON_CASE"
	case SignalOver:
		return "OVER"
	default:
		return ""
	}
}

// CustomerNoticeStage 是一条信号对它的客户走到哪一步：判过没有、要不要确认、通知出去没有。由当前披露决定与那份决定的通知
// 节点推出，不另存。
type CustomerNoticeStage uint8

const (
	CustomerNoticeStageInvalid CustomerNoticeStage = iota
	// NoticeNotJudged：还没人判过要不要告诉客户。
	NoticeNotJudged
	// NoticeWithheld：按规则不告诉。
	NoticeWithheld
	// NoticeAwaitingAuthorization：可以告诉，等有权的人确认。
	NoticeAwaitingAuthorization
	// NoticeToSend：定了要告诉，通知还没出去。
	NoticeToSend
	// NoticeSendFailed：最近一次推送没成。
	NoticeSendFailed
	// NoticeSent：通知已出去，或已由人告知。
	NoticeSent
	// NoticeConfirmed：客户确认收到。
	NoticeConfirmed
)

func (stage CustomerNoticeStage) String() string {
	switch stage {
	case NoticeNotJudged:
		return "NOT_JUDGED"
	case NoticeWithheld:
		return "WITHHELD"
	case NoticeAwaitingAuthorization:
		return "AWAITING_AUTHORIZATION"
	case NoticeToSend:
		return "TO_SEND"
	case NoticeSendFailed:
		return "SEND_FAILED"
	case NoticeSent:
		return "SENT"
	case NoticeConfirmed:
		return "CONFIRMED"
	default:
		return ""
	}
}
