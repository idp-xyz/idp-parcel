package governanceregistration

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
	pgadapter "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// ProposalBook 是登记台对提议册的依赖，pgadapter.RegistrationProposals 满足它。
type ProposalBook interface {
	Propose(ctx context.Context, proposal domain.RegistrationProposal, digest string) (domain.RegistrationProposal, bool, error)
	Lock(ctx context.Context, proposalID string) (domain.RegistrationProposal, bool, error)
	Close(ctx context.Context, proposalID string, state domain.ProposalState, closedBy string, closedAt time.Time, outcome, detail string) error
	List(ctx context.Context, limit int) ([]domain.RegistrationProposal, error)
}

// AdmissionMappings 是开通对准入范围对照册的依赖：读一个键的各行、登一行。aipg.AdmissionScopeMappings 满足它。
type AdmissionMappings interface {
	accessidentity.AdmissionScopeMappingReader
	RegisterAdmissionScopeMapping(ctx context.Context, mapping accessidentity.AdmissionScopeMapping) (accessidentity.AdmissionScopeMappingOutcome, error)
}

// AuthorityCoverage 是开通对生产权威区间覆盖的依赖：重跑时已覆盖的那一对不再登区间。
type AuthorityCoverage interface {
	CoversEach(ctx context.Context, coordinates []application.AuthorityCoordinates, at time.Time) ([]bool, error)
}

// ScopeNameBook 是范围版本的名称表。
type ScopeNameBook interface {
	Put(ctx context.Context, name domain.ScopeVersionName) error
	List(ctx context.Context, limit int) ([]domain.ScopeVersionName, error)
}

var (
	_ ScopeNameBook     = (*pgadapter.ScopeVersionNames)(nil)
	_ ProposalBook      = (*pgadapter.RegistrationProposals)(nil)
	_ AdmissionMappings = (*aipg.AdmissionScopeMappings)(nil)
	_ AuthorityCoverage = (*application.AuthorityCoverage)(nil)
)

// Desk 是「试点治理」页的登记台：开通与暂停一人即成；阶段评审、恢复、接管与改归范围一人提议、另一人确认。登记走 Execute，与受控命令行
// 同一条链；第①轨记的是送达这笔登记的操作者。
type Desk struct {
	regs          Registrars
	proposals     ProposalBook
	mappings      AdmissionMappings
	coverage      AuthorityCoverage
	scopeNames    ScopeNameBook
	selfAuthority string
}

var _ governancehttp.RegistrationDesk = (*Desk)(nil)

// DeskDeps 是登记台的依赖。SelfAuthority 是本产品在治理登记册里的权威串（部署取值）；空着时开通只登对照，区间那一步如实答
// 未配置。
type DeskDeps struct {
	Registrars    Registrars
	Proposals     ProposalBook
	Mappings      AdmissionMappings
	Coverage      AuthorityCoverage
	ScopeNames    ScopeNameBook
	SelfAuthority string
}

func NewDesk(deps DeskDeps) (*Desk, error) {
	if deps.Registrars.regs.transactor == nil || deps.Proposals == nil || deps.Mappings == nil || deps.Coverage == nil || deps.ScopeNames == nil {
		return nil, errors.New("governance registration: desk needs registrars, a proposal book, admission mappings, coverage and scope names")
	}
	return &Desk{
		regs: deps.Registrars, proposals: deps.Proposals, mappings: deps.Mappings,
		coverage: deps.Coverage, scopeNames: deps.ScopeNames, selfAuthority: deps.SelfAuthority,
	}, nil
}

// BuildDesk 在 db 上装配真实登记台。
func BuildDesk(db *bentopg.DB, selfAuthority string) (*Desk, error) {
	regs, err := Build(db)
	if err != nil {
		return nil, err
	}
	proposals, err := pgadapter.NewRegistrationProposals(db)
	if err != nil {
		return nil, err
	}
	mappings, err := aipg.NewAdmissionScopeMappings(db)
	if err != nil {
		return nil, err
	}
	intervals, err := pgadapter.NewAuthorityIntervals(db)
	if err != nil {
		return nil, err
	}
	coverage, err := application.NewAuthorityCoverage(intervals, selfAuthority)
	if err != nil {
		return nil, err
	}
	scopeNames, err := pgadapter.NewScopeVersionNames(db)
	if err != nil {
		return nil, err
	}
	return NewDesk(DeskDeps{
		Registrars: regs, Proposals: proposals, Mappings: mappings, Coverage: coverage, ScopeNames: scopeNames, SelfAuthority: selfAuthority,
	})
}

// 提议、确认、撤回的答复词。
const (
	outcomeProposed         = "PROPOSED"
	outcomeAlreadyProposed  = "ALREADY_PROPOSED"
	outcomePreviewRefused   = "PREVIEW_REFUSED"
	outcomeConfirmed        = "CONFIRMED"
	outcomeAlreadyConfirmed = "ALREADY_CONFIRMED"
	outcomeRefused          = "REFUSED"
	outcomeWithdrawn        = "WITHDRAWN"

	// proposalListLimit 是提议列表一次给几条：待确认的在前，关上的是近来的历史。
	proposalListLimit = 100
	// scopeNameListLimit 是名称表一次给几行：范围版本是人一个个定下来的，到不了这个数。
	scopeNameListLimit = 1000
)

// errConfirmationNotLanded 让确认那一笔整笔撤回：登记册不肯落时，提议改记被拒另起一笔。它只在事务闭包与 Confirm 之间传话。
var errConfirmationNotLanded = errors.New("confirmation did not land")

// ListScopeNames 交回范围版本的全部名称。
func (desk *Desk) ListScopeNames(ctx context.Context) ([]governancehttp.ScopeName, error) {
	names, err := desk.scopeNames.List(ctx, scopeNameListLimit)
	if err != nil {
		return nil, err
	}
	listed := make([]governancehttp.ScopeName, 0, len(names))
	for _, name := range names {
		listed = append(listed, scopeNameOf(name))
	}
	return listed, nil
}

// NameScope 给一个范围版本起名或改名。名称只供人读：不查这个范围在不在哪本册上——范围往往先起名、再往里放行写入。
func (desk *Desk) NameScope(ctx context.Context, requester governancehttp.Requester, scope, name, note string) (governancehttp.ScopeName, error) {
	named, err := domain.NewScopeVersionName(scope, name, note, requester.Operator, desk.regs.regs.clock.Now())
	if err != nil {
		return governancehttp.ScopeName{}, err
	}
	if err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		return desk.scopeNames.Put(txCtx, named)
	}); err != nil {
		return governancehttp.ScopeName{}, err
	}
	return scopeNameOf(named), nil
}

func scopeNameOf(name domain.ScopeVersionName) governancehttp.ScopeName {
	return governancehttp.ScopeName{Scope: name.Scope, Name: name.Name, Note: name.Note, NamedBy: name.NamedBy, NamedAt: name.NamedAt.UTC()}
}

// Suspend 登一次暂停。暂停一人即成：事件来了要马上停，等第二个人就晚了。
func (desk *Desk) Suspend(ctx context.Context, requester governancehttp.Requester, payload []byte) (governancehttp.RegistrationAnswer, error) {
	answer := Execute(ctx, domain.ChannelCommandSuspend, payload, OperatorChannel(requester.Operator), desk.regs)
	if answer.Verdict == Undecided {
		return governancehttp.RegistrationAnswer{}, fmt.Errorf("%w: %s", governancehttp.ErrRegistrationUndecided, answer.Message)
	}
	return registrationAnswerOf(answer), nil
}

// ListProposals 交回提议册近来的行。
func (desk *Desk) ListProposals(ctx context.Context) ([]governancehttp.Proposal, error) {
	proposals, err := desk.proposals.List(ctx, proposalListLimit)
	if err != nil {
		return nil, err
	}
	views := make([]governancehttp.Proposal, 0, len(proposals))
	for _, proposal := range proposals {
		views = append(views, proposalOf(proposal))
	}
	return views, nil
}

// Propose 立一条待确认的提议。先在一笔随后撤回的事务里预演：此刻就落不了册的（冲突、输入被拒、引用悬空）不立提议，答复里
// 逐条摆出来；落得了的才进提议册，等另一位操作者确认。同一份内容已有一条待确认时交回那一条。
func (desk *Desk) Propose(
	ctx context.Context,
	requester governancehttp.Requester,
	word string,
	payload []byte,
) (governancehttp.ProposalAnswer, error) {
	command, known := domain.ParseChannelCommand(word)
	if !known || !domain.TwoPersonCommand(command) {
		return governancehttp.ProposalAnswer{}, domain.ErrProposalCommandNotTwoPerson
	}
	if command == domain.ChannelCommandAdmissionRescope {
		// 改归范围的租户与权威串不由页上给：租户取这次出示的信封，权威串取本部署的。权威串没配就登不了新范围上的区间，
		// 照预演被拒答，不立提议。
		if strings.TrimSpace(desk.selfAuthority) == "" {
			refused := governancehttp.RegistrationAnswer{
				Verdict: InputRejected.String(), Message: "本产品在治理登记册里的权威串未配置，新范围上的区间登不了；部署方配上之后再提",
				Conflicts: []string{}, Continuations: []string{},
			}
			return governancehttp.ProposalAnswer{Outcome: outcomePreviewRefused, Registration: &refused}, nil
		}
		document, err := rescopeDocumentFor(requester.Tenant, desk.selfAuthority, payload)
		if err != nil {
			return governancehttp.ProposalAnswer{}, err
		}
		payload = document
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, payload); err != nil {
		return governancehttp.ProposalAnswer{}, domain.ErrIncompleteRegistrationProposal
	}
	preview := Preview(ctx, command, compact.Bytes(), OperatorChannel(requester.Operator), desk.regs)
	if preview.Verdict == Undecided {
		return governancehttp.ProposalAnswer{}, fmt.Errorf("%w: %s", governancehttp.ErrRegistrationUndecided, preview.Message)
	}
	previewed := registrationAnswerOf(preview)
	if !preview.Landed {
		return governancehttp.ProposalAnswer{Outcome: outcomePreviewRefused, Registration: &previewed}, nil
	}

	now := desk.regs.Clock().Now()
	id, err := newProposalID(now)
	if err != nil {
		return governancehttp.ProposalAnswer{}, err
	}
	proposal, err := domain.NewRegistrationProposal(id, command, compact.Bytes(), requester.Operator, now)
	if err != nil {
		return governancehttp.ProposalAnswer{}, err
	}
	digest := sha256.Sum256(append([]byte(command.String()+"\n"), compact.Bytes()...))
	var stored domain.RegistrationProposal
	var created bool
	if err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		var err error
		stored, created, err = desk.proposals.Propose(txCtx, proposal, hex.EncodeToString(digest[:]))
		return err
	}); err != nil {
		return governancehttp.ProposalAnswer{}, fmt.Errorf("%w: %w", governancehttp.ErrRegistrationUndecided, err)
	}
	outcome := outcomeProposed
	if !created {
		outcome = outcomeAlreadyProposed
	}
	view := proposalOf(stored)
	return governancehttp.ProposalAnswer{Outcome: outcome, Proposal: &view, Registration: &previewed}, nil
}

// Confirm 由另一位操作者确认一条提议：锁住它、把提议里那份输入原样交给登记链、关上它，三步同一笔。登记册不肯落的，那一笔整笔
// 撤回，另起一笔把提议记为被拒、答案留下。已经确认落册的答「已确认」，谁来问都一样。
func (desk *Desk) Confirm(ctx context.Context, requester governancehttp.Requester, proposalID string) (governancehttp.ProposalAnswer, error) {
	var proposal domain.RegistrationProposal
	var registration Answer
	alreadyConfirmed := false
	err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		locked, found, err := desk.proposals.Lock(txCtx, proposalID)
		if err != nil {
			return err
		}
		if !found {
			return governancehttp.ErrProposalNotFound
		}
		// 改归范围写的是提议里那个租户的对照册：别的租户的确认人看不见也确认不了它。这一问排在最前——排在「已确认」
		// 与「自己确认」之后，那两个答复本身就把这条提议在不在、是谁提的告诉了外人。
		if locked.Command == domain.ChannelCommandAdmissionRescope && rescopeTenantOf(locked.Payload) != requester.Tenant {
			return governancehttp.ErrProposalNotFound
		}
		proposal = locked
		if locked.State == domain.ProposalConfirmed {
			alreadyConfirmed = true
			return nil
		}
		if err := locked.CheckConfirmation(requester.Operator); err != nil {
			return err
		}
		registration = Execute(txCtx, locked.Command, locked.Payload, OperatorChannel(requester.Operator), desk.regs)
		if registration.Verdict == Undecided {
			return fmt.Errorf("%w: %s", governancehttp.ErrRegistrationUndecided, registration.Message)
		}
		if !registration.Landed {
			return errConfirmationNotLanded
		}
		closedAt := desk.regs.Clock().Now()
		if err := desk.proposals.Close(txCtx, proposalID, domain.ProposalConfirmed, requester.Operator, closedAt,
			registration.Outcome, registration.Message); err != nil {
			return err
		}
		proposal.State, proposal.ClosedBy, proposal.ClosedAt = domain.ProposalConfirmed, requester.Operator, closedAt
		proposal.Outcome, proposal.OutcomeDetail = registration.Outcome, registration.Message
		return nil
	})
	switch {
	case err == nil && alreadyConfirmed:
		view := proposalOf(proposal)
		return governancehttp.ProposalAnswer{Outcome: outcomeAlreadyConfirmed, Proposal: &view}, nil
	case err == nil:
		view, answer := proposalOf(proposal), registrationAnswerOf(registration)
		return governancehttp.ProposalAnswer{Outcome: outcomeConfirmed, Proposal: &view, Registration: &answer}, nil
	case errors.Is(err, errConfirmationNotLanded):
		return desk.refuse(ctx, requester, proposalID, registration)
	case errors.Is(err, governancehttp.ErrProposalNotFound), errors.Is(err, governancehttp.ErrRegistrationUndecided),
		errors.Is(err, domain.ErrSelfConfirmation), errors.Is(err, domain.ErrProposalClosed),
		errors.Is(err, domain.ErrIncompleteRegistrationProposal):
		return governancehttp.ProposalAnswer{}, err
	default:
		return governancehttp.ProposalAnswer{}, fmt.Errorf("%w: %w", governancehttp.ErrRegistrationUndecided, err)
	}
}

// refuse 把确认了却落不了册的提议记为被拒。这一笔里提议若已被别人关上，照实交回它现在的样子。
func (desk *Desk) refuse(
	ctx context.Context,
	requester governancehttp.Requester,
	proposalID string,
	registration Answer,
) (governancehttp.ProposalAnswer, error) {
	outcome := registration.Outcome
	if outcome == "" {
		outcome = registration.Verdict.String()
	}
	var proposal domain.RegistrationProposal
	err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		locked, found, err := desk.proposals.Lock(txCtx, proposalID)
		if err != nil {
			return err
		}
		if !found {
			return governancehttp.ErrProposalNotFound
		}
		proposal = locked
		if locked.State != domain.ProposalPending {
			return nil
		}
		closedAt := desk.regs.Clock().Now()
		if err := desk.proposals.Close(txCtx, proposalID, domain.ProposalRefused, requester.Operator, closedAt,
			outcome, registration.Message); err != nil {
			return err
		}
		proposal.State, proposal.ClosedBy, proposal.ClosedAt = domain.ProposalRefused, requester.Operator, closedAt
		proposal.Outcome, proposal.OutcomeDetail = outcome, registration.Message
		return nil
	})
	if err != nil {
		if errors.Is(err, governancehttp.ErrProposalNotFound) {
			return governancehttp.ProposalAnswer{}, err
		}
		return governancehttp.ProposalAnswer{}, fmt.Errorf("%w: %w", governancehttp.ErrRegistrationUndecided, err)
	}
	view, answer := proposalOf(proposal), registrationAnswerOf(registration)
	return governancehttp.ProposalAnswer{Outcome: outcomeRefused, Proposal: &view, Registration: &answer}, nil
}

// Withdraw 由提议人撤回自己的提议。已经撤回的，提议人再撤一次答同一格。
func (desk *Desk) Withdraw(ctx context.Context, requester governancehttp.Requester, proposalID string) (governancehttp.ProposalAnswer, error) {
	var proposal domain.RegistrationProposal
	err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		locked, found, err := desk.proposals.Lock(txCtx, proposalID)
		if err != nil {
			return err
		}
		if !found {
			return governancehttp.ErrProposalNotFound
		}
		proposal = locked
		if locked.State == domain.ProposalWithdrawn && locked.ProposedBy == requester.Operator {
			return nil
		}
		if err := locked.CheckWithdrawal(requester.Operator); err != nil {
			return err
		}
		closedAt := desk.regs.Clock().Now()
		if err := desk.proposals.Close(txCtx, proposalID, domain.ProposalWithdrawn, requester.Operator, closedAt, "", ""); err != nil {
			return err
		}
		proposal.State, proposal.ClosedBy, proposal.ClosedAt = domain.ProposalWithdrawn, requester.Operator, closedAt
		return nil
	})
	switch {
	case err == nil:
		view := proposalOf(proposal)
		return governancehttp.ProposalAnswer{Outcome: outcomeWithdrawn, Proposal: &view}, nil
	case errors.Is(err, governancehttp.ErrProposalNotFound), errors.Is(err, domain.ErrNotTheProposer),
		errors.Is(err, domain.ErrProposalClosed):
		return governancehttp.ProposalAnswer{}, err
	default:
		return governancehttp.ProposalAnswer{}, fmt.Errorf("%w: %w", governancehttp.ErrRegistrationUndecided, err)
	}
}

func newProposalID(at time.Time) (string, error) {
	suffix := make([]byte, 4)
	if _, err := rand.Read(suffix); err != nil {
		return "", fmt.Errorf("governance registration: proposal id: %w", err)
	}
	return "PROPOSAL-" + at.UTC().Format("20060102T150405Z") + "-" + hex.EncodeToString(suffix), nil
}

func registrationAnswerOf(answer Answer) governancehttp.RegistrationAnswer {
	return governancehttp.RegistrationAnswer{
		Verdict: answer.Verdict.String(), Outcome: answer.Outcome, Message: answer.Message, Reference: answer.Reference,
		Landed: answer.Landed, Conflicts: nonNil(answer.Conflicts), Continuations: nonNil(answer.Continuations),
	}
}

func proposalOf(proposal domain.RegistrationProposal) governancehttp.Proposal {
	view := governancehttp.Proposal{
		ProposalID: proposal.ID, Command: proposal.Command.String(), Payload: json.RawMessage(proposal.Payload),
		ProposedBy: proposal.ProposedBy, ProposedAt: proposal.ProposedAt.UTC(), State: string(proposal.State),
		ClosedBy: proposal.ClosedBy, Outcome: proposal.Outcome, OutcomeDetail: proposal.OutcomeDetail,
	}
	if !proposal.ClosedAt.IsZero() {
		closedAt := proposal.ClosedAt.UTC()
		view.ClosedAt = &closedAt
	}
	return view
}

func nonNil(lines []string) []string {
	if lines == nil {
		return []string{}
	}
	return lines
}
