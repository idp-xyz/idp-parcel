package domain

import (
	"errors"
	"strings"
	"time"
)

// 两人规则（2026-12-10 定）：阶段评审、恢复、接管与改归范围在管理台上由一位操作者提议、另一位确认，确认时才把提议里那份登记输入交给
// 登记用例。受控命令行仍是一人跑一条命令——那条通道的信任边界是运维边界，不在这里。
//
// 提议册只管提议本身：谁在什么时刻提了哪一种、整份输入是什么、现在走到哪一格、谁关上的、登记册当时怎么答。输入的内容由登记
// 用例的领域门判（九件、四件、六件），这里不重判，只认它是哪一种命令。

var (
	// ErrIncompleteRegistrationProposal 表示提议缺件：标识、种类、输入、提议人、提议时刻缺一不成。
	ErrIncompleteRegistrationProposal = errors.New("pilot governance: registration proposal is incomplete")
	// ErrProposalCommandNotTwoPerson 表示这一种登记不走两人规则：开通与暂停一人即成，不经提议册。
	ErrProposalCommandNotTwoPerson = errors.New("pilot governance: this registration does not take a second person")
	// ErrSelfConfirmation 表示提议人在确认自己的提议。两人规则要的是另一个人看过。
	ErrSelfConfirmation = errors.New("pilot governance: the proposer cannot confirm their own proposal")
	// ErrNotTheProposer 表示撤回的人不是提议人。别人不同意就不确认，不替提议人撤。
	ErrNotTheProposer = errors.New("pilot governance: only the proposer can withdraw a proposal")
	// ErrProposalClosed 表示提议已经关上（确认落册、撤回或被拒），不再动。
	ErrProposalClosed = errors.New("pilot governance: the proposal is closed")
)

// ProposalState 是一条提议此刻在哪一格。只往前走：待确认 → 已确认落册 / 撤回 / 被拒。
type ProposalState string

const (
	ProposalPending   ProposalState = "PENDING"
	ProposalConfirmed ProposalState = "CONFIRMED"
	ProposalWithdrawn ProposalState = "WITHDRAWN"
	// ProposalRefused：确认人确认了，登记册不肯落（冲突、引用悬空、输入不合）。要再走就改了重新提议。
	ProposalRefused ProposalState = "REFUSED"
)

// TwoPersonCommand 答这一种登记是否走两人规则。
func TwoPersonCommand(command ChannelCommand) bool {
	switch command {
	// 改归范围与恢复、接管同理：它把一批放行着的写入挪到另一个范围版本上，等于把生产重新交出去。
	case ChannelCommandStageReview, ChannelCommandResume, ChannelCommandTakeover, ChannelCommandAdmissionRescope:
		return true
	default:
		return false
	}
}

// RegistrationProposal 是提议册的一行。Payload 是提议人交来的那份登记输入，原样存、原样交给登记用例：确认人确认的就是他看到的
// 那一份，不在确认时另拼一份。
type RegistrationProposal struct {
	ID         string
	Command    ChannelCommand
	Payload    []byte
	ProposedBy string
	ProposedAt time.Time
	State      ProposalState
	ClosedBy   string
	ClosedAt   time.Time
	Outcome    string
	// OutcomeDetail 是登记册答案里要人看的那部分：冲突对、续办引用。
	OutcomeDetail string
}

// NewRegistrationProposal 立一条待确认的提议。
func NewRegistrationProposal(id string, command ChannelCommand, payload []byte, proposedBy string, proposedAt time.Time) (RegistrationProposal, error) {
	if !TwoPersonCommand(command) {
		return RegistrationProposal{}, ErrProposalCommandNotTwoPerson
	}
	if strings.TrimSpace(id) == "" || len(payload) == 0 || strings.TrimSpace(proposedBy) == "" || proposedAt.IsZero() {
		return RegistrationProposal{}, ErrIncompleteRegistrationProposal
	}
	return RegistrationProposal{
		ID: strings.TrimSpace(id), Command: command, Payload: payload,
		ProposedBy: strings.TrimSpace(proposedBy), ProposedAt: proposedAt, State: ProposalPending,
	}, nil
}

// CheckConfirmation 判 confirmer 能不能确认这一条：还在待确认，且不是提议人。已经确认落册的由调用方答「已确认」，不当错误。
func (proposal RegistrationProposal) CheckConfirmation(confirmer string) error {
	if proposal.State != ProposalPending {
		return ErrProposalClosed
	}
	if strings.TrimSpace(confirmer) == "" {
		return ErrIncompleteRegistrationProposal
	}
	if strings.TrimSpace(confirmer) == proposal.ProposedBy {
		return ErrSelfConfirmation
	}
	return nil
}

// CheckWithdrawal 判 requester 能不能撤回这一条：还在待确认，且就是提议人。
func (proposal RegistrationProposal) CheckWithdrawal(requester string) error {
	if proposal.State != ProposalPending {
		return ErrProposalClosed
	}
	if strings.TrimSpace(requester) != proposal.ProposedBy {
		return ErrNotTheProposer
	}
	return nil
}
