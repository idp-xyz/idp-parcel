package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是人给一条信号定去处：分诊规则判了人工复核、或说归到已有案件而没说是哪件时，由有权的人立案或指明并进哪件。规则判
// 不立案的也可以由人改立——规则只替得了它写到的那些情形。

// PlaceSignalOutcome 是一次归案决定的应用处理结果。
type PlaceSignalOutcome uint8

const (
	PlaceSignalOutcomeInvalid PlaceSignalOutcome = iota
	// SignalCaseEstablished：这一次立了案，案件随结果交回。
	SignalCaseEstablished
	// SignalCaseAttached：这一次并进了指名的案件。
	SignalCaseAttached
	// SignalAlreadyPlaced：这条信号先前已归到一件案件（规则立的，或另一个人先定了）；交回那件，不改它。
	SignalAlreadyPlaced
	// PlacedSignalNotFound：指名的那一期不在册。
	PlacedSignalNotFound
	// PlacedCaseNotFound：要并进的案件不在册。
	PlacedCaseNotFound
	// PlacedCaseClosed：要并进的案件已经关闭。关了的案件不再收新的信号。
	PlacedCaseClosed
	// PlacedCaseOfAnotherCustomer：要并进的案件不是同一个货主客户账户的，或者有一边认不出是哪个账户的。
	PlacedCaseOfAnotherCustomer
	// PlacedCaseNumberingCollided：单据号撞号到了跳号上限，这一次没有立成，什么都没落。
	PlacedCaseNumberingCollided
	PlaceSignalNotAccepted
	PlaceSignalUndecided
)

func (outcome PlaceSignalOutcome) String() string {
	switch outcome {
	case SignalCaseEstablished:
		return "CASE_ESTABLISHED"
	case SignalCaseAttached:
		return "SIGNAL_ATTACHED"
	case SignalAlreadyPlaced:
		return "SIGNAL_ALREADY_ON_CASE"
	case PlacedSignalNotFound:
		return "SIGNAL_NOT_FOUND"
	case PlacedCaseNotFound:
		return "CASE_NOT_FOUND"
	case PlacedCaseClosed:
		return "CASE_ALREADY_CLOSED"
	case PlacedCaseOfAnotherCustomer:
		return "CASE_OF_ANOTHER_CUSTOMER"
	case PlacedCaseNumberingCollided:
		return "CASE_NUMBERING_RULE_COLLISION"
	case PlaceSignalNotAccepted:
		return "NOT_ACCEPTED"
	case PlaceSignalUndecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

// EstablishCaseCommand 指名为哪一期信号立案（包裹、信号类型与哪一期，写法同结束信号那一口）、交给哪个组、凭什么立。
// TakeUp 为真即立案的人自己接着办：案件立起就在处理中，首次响应时刻就是立案时刻；否则停在待响应等那个组接单。
type EstablishCaseCommand struct {
	TenantID domain.TenantID
	Parcel   domain.TrackedParcelReference
	Kind     domain.ExceptionSignalKindReference
	Episode  domain.EpisodeID
	Team     domain.ResponsibleTeamReference
	Grounds  string
	TakeUp   bool
	Operator string
}

// AttachSignalCommand 指名把哪一期信号并进哪件案件、凭什么算同一件事。
type AttachSignalCommand struct {
	TenantID domain.TenantID
	Parcel   domain.TrackedParcelReference
	Kind     domain.ExceptionSignalKindReference
	Episode  domain.EpisodeID
	Case     domain.CaseID
	Grounds  string
	Operator string
}

// PlaceSignalResult 在答复带着案件时交回它：这次立的、并进去的，先前已归到的，或已经关了的那一件。
type PlaceSignalResult struct {
	outcome       PlaceSignalOutcome
	exceptionCase *domain.ExceptionCase
	grounds       string
}

func (result PlaceSignalResult) Outcome() PlaceSignalOutcome { return result.outcome }

func (result PlaceSignalResult) Case() (*domain.ExceptionCase, bool) {
	return result.exceptionCase, result.exceptionCase != nil
}

// Grounds 是先前归案那一次写下的缘故，规则立的没有。送出去没等到答复的人再送一次，凭它认得出先落的是不是自己那一笔。
func (result PlaceSignalResult) Grounds() string { return result.grounds }

type PlaceSignalDeps struct {
	Episodes ports.SignalEpisodeLookup
	Signals  ports.CaseSignalStore
	Cases    ports.ExceptionCaseStore
	// Customers 只在并进已有案件时用：两边的货是不是同一个货主客户账户的。
	Customers ports.ParcelCustomerAccountView
	// Identities 与 CaseNumbers 只在立案时用：人立的与规则立的案件从同一处取标识与单据号。
	Identities  ports.CaseIdentityFactory
	CaseNumbers ports.CaseNumberIssuer
	Clock       ports.Clock
}

type PlaceSignalHandler struct {
	deps PlaceSignalDeps
}

func NewPlaceSignalHandler(deps PlaceSignalDeps) (*PlaceSignalHandler, error) {
	if deps.Episodes == nil || deps.Signals == nil || deps.Cases == nil || deps.Customers == nil || deps.Identities == nil || deps.CaseNumbers == nil || deps.Clock == nil {
		return nil, errors.New("visibility exception: placing a signal needs the episode lookup, the case signal and case stores, the parcel customer accounts, case identities, case numbers and a clock")
	}
	return &PlaceSignalHandler{deps: deps}, nil
}

// Establish 为一条信号立案：锁住这一期 → 已归到案件的交回那件 → 签标识、取号 → 立案（根对象取信号的包裹，初始影响范围只含
// 它）→ 案件与对应同一提交。信号结束了照样能立：影响过去了，后面的赔付与追偿仍要有一件案件来办。
func (handler *PlaceSignalHandler) Establish(ctx context.Context, command EstablishCaseCommand) (PlaceSignalResult, error) {
	if command.Team.String() == "" || strings.TrimSpace(command.Grounds) == "" || strings.TrimSpace(command.Operator) == "" {
		return PlaceSignalResult{outcome: PlaceSignalNotAccepted}, nil
	}
	if settled, done := handler.reach(ctx, command.TenantID, command.Parcel, command.Kind, command.Episode); done {
		return settled, nil
	}
	caseID, err := handler.deps.Identities.NextCaseID(ctx)
	if err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	issue, err := handler.deps.CaseNumbers.IssueCaseNumber(ctx, command.TenantID)
	if err != nil {
		return PlaceSignalResult{}, fmt.Errorf("issue case document number: %w", err)
	}
	number, collided, err := documentNumberOf(issue)
	if err != nil {
		return PlaceSignalResult{}, err
	}
	if collided {
		// 规则立案撞号记进重驱册等重来；人立案撞号当场告诉他，由他再试——没有一次「命中」可重驱。
		return PlaceSignalResult{outcome: PlacedCaseNumberingCollided}, nil
	}
	now := handler.deps.Clock.Now().UTC()
	exceptionCase, err := establishCaseFor(caseID, number, command.Parcel, command.Team, now)
	if err != nil {
		return PlaceSignalResult{}, err
	}
	if command.TakeUp {
		if err := exceptionCase.TakeUp(now); err != nil {
			return PlaceSignalResult{}, fmt.Errorf("take up the case being established: %w", err)
		}
	}
	link, err := domain.DecidedCaseSignal(command.Episode, caseID, domain.CaseEstablishedForSignal, command.Grounds, command.Operator, now)
	if err != nil {
		return PlaceSignalResult{}, err
	}
	if err := handler.deps.Signals.SaveEstablished(ctx, command.TenantID, exceptionCase, link); err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	return PlaceSignalResult{outcome: SignalCaseEstablished, exceptionCase: exceptionCase}, nil
}

// Attach 把一条信号并进一件仍在处置的案件。案件先锁再读：不锁的话，读到「还在办」之后别人把它关了，这条信号就挂在一件关了
// 的案件上再没人看。根对象不必是同一件包裹：一个客户的几十件货赶上同一班晚了的船，各有一条信号，同属一件案件；案件上管着哪些包裹
// 由并进来的信号逐条说明，不隐式带进同批的别的货。货主客户账户必须是同一个：案件与它的证据按根包裹的账户给人看，并进别家的货，
// 就把那家的材料交给了这一家的人，那家的人反而看不见。几家的货是同一回事的，各立一件再归并。
func (handler *PlaceSignalHandler) Attach(ctx context.Context, command AttachSignalCommand) (PlaceSignalResult, error) {
	if command.Case.String() == "" || strings.TrimSpace(command.Grounds) == "" || strings.TrimSpace(command.Operator) == "" {
		return PlaceSignalResult{outcome: PlaceSignalNotAccepted}, nil
	}
	if settled, done := handler.reach(ctx, command.TenantID, command.Parcel, command.Kind, command.Episode); done {
		return settled, nil
	}
	if err := handler.deps.Cases.LockCases(ctx, command.TenantID, command.Case); err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	target, found, err := handler.deps.Cases.FindCase(ctx, command.TenantID, command.Case)
	if err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	if !found {
		return PlaceSignalResult{outcome: PlacedCaseNotFound}, nil
	}
	if target.Phase() == domain.CaseClosed {
		return PlaceSignalResult{outcome: PlacedCaseClosed, exceptionCase: target}, nil
	}
	same, err := handler.sameCustomer(ctx, command.TenantID, command.Parcel, target.Root())
	if err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	if !same {
		return PlaceSignalResult{outcome: PlacedCaseOfAnotherCustomer}, nil
	}
	link, err := domain.DecidedCaseSignal(command.Episode, command.Case, domain.SignalAttachedToCase, command.Grounds, command.Operator, handler.deps.Clock.Now())
	if err != nil {
		return PlaceSignalResult{}, err
	}
	if err := handler.deps.Signals.SaveAttached(ctx, command.TenantID, link); err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, nil
	}
	return PlaceSignalResult{outcome: SignalCaseAttached, exceptionCase: target}, nil
}

// sameCustomer 答两件货是不是同一个货主客户账户的。有一边认不出、或有几个账户都认它的，不算同一个：归属日后定了，两边可能是
// 两家，那时已经并在一起了。
func (handler *PlaceSignalHandler) sameCustomer(ctx context.Context, tenant domain.TenantID, one, other domain.TrackedParcelReference) (bool, error) {
	if one == other {
		return true, nil
	}
	var accounts [2]domain.CustomerAccountReference
	for index, parcel := range [2]domain.TrackedParcelReference{one, other} {
		account, found, err := handler.deps.Customers.FindCustomerAccount(ctx, tenant, parcel)
		if errors.Is(err, ports.ErrAmbiguousCustomerAccount) || (err == nil && !found) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		accounts[index] = account
	}
	return accounts[0] == accounts[1], nil
}

// reach 锁住指名的那一期并看它归了案没有。第二个返回值为真即第一个就是终局答复。先锁再找：锁不在册的一期不报错，在不在册由
// 随后的查找答。
func (handler *PlaceSignalHandler) reach(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ExceptionSignalKindReference,
	episode domain.EpisodeID,
) (PlaceSignalResult, bool) {
	if tenant.String() == "" || parcel.String() == "" || kind.String() == "" || episode.String() == "" {
		return PlaceSignalResult{outcome: PlaceSignalNotAccepted}, true
	}
	if err := handler.deps.Signals.LockSignal(ctx, tenant, episode); err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, true
	}
	_, found, err := handler.deps.Episodes.FindEpisode(ctx, tenant, parcel, kind, episode)
	if err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, true
	}
	if !found {
		return PlaceSignalResult{outcome: PlacedSignalNotFound}, true
	}
	link, placed, err := handler.deps.Signals.CaseOfSignal(ctx, tenant, episode)
	if err != nil {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, true
	}
	if !placed {
		return PlaceSignalResult{}, false
	}
	standing, found, err := handler.deps.Cases.FindCase(ctx, tenant, link.Case())
	if err != nil || !found {
		return PlaceSignalResult{outcome: PlaceSignalUndecided}, true
	}
	return PlaceSignalResult{outcome: SignalAlreadyPlaced, exceptionCase: standing, grounds: link.Grounds()}, true
}
