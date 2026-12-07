package application

import (
	"context"
	"strings"

	"go.idp.xyz/idp-parcel/internal/collectionremittance/domain"
	"go.idp.xyz/idp-parcel/internal/collectionremittance/ports"
)

// 代收面四本册子的登记用例：代收指令、代收事实、差异事项、认可的协议抵扣。
//
// 冲突判定一律靠读回：写口 DO NOTHING 只答`已登记`，同键的内容是不是同一份，由这里
// 读回既有登记逐字段比。把比对放在编排而不是 SQL 里，是为了让「重放同一份」与「换了
// 内容」在用例答案上分得开（ADR-0031 的两格代数换来的就是这个）。

// Deps 是本上下文全部用例的依赖：登记册与读口三对成对，外加读 settlement-accounting 已采用事实的一口。成对出现不是
// 对称美——只有写口时「已在册」永远说不出是重放还是改内容。AdoptedFunds 没装配时，登记与移位运营企业真实到账答未决
// （依赖未提供），不放行也不折成业务答案：真实到账必须有结算已采用的事实作证据，没有读它的口就验不了。
type Deps struct {
	Collections  ports.CollectionRegistry
	Collection   ports.CollectionView
	Subledgers   ports.SubledgerRegistry
	Subledger    ports.SubledgerView
	Remittances  ports.RemittanceRegistry
	Remittance   ports.RemittanceView
	AdoptedFunds ports.AdoptedFundsView
	// EnabledCurrencies 接上之后，新开的分户账的币种才过启用范围这道门（见 ports.EnabledCurrencies）。没接就不判；受控登记口接。
	EnabledCurrencies ports.EnabledCurrencies
}

type Handler struct {
	deps Deps
}

func NewHandler(deps Deps) *Handler {
	return &Handler{deps: deps}
}

// RegisterInstructionCommand 携带一次代收指令登记。
type RegisterInstructionCommand struct {
	Tenant      domain.TenantID
	Instruction domain.CollectionInstruction
}

// RegisterInstruction 登记一条代收指令。已在册时读回逐字段比：全同是重放，任何一格
// 不同都是冲突——指令是清分归属的依据，被顶替会让已依它落账的记账指向一份不存在过的
// 义务，换内容走登记新指令，不走覆盖。
func (handler *Handler) RegisterInstruction(
	ctx context.Context,
	command RegisterInstructionCommand,
) (Outcome, error) {
	if blank(command.Tenant) || strings.TrimSpace(command.Instruction.ID().String()) == "" {
		return OutcomeNotAccepted, nil
	}

	saved, err := handler.deps.Collections.RegisterInstruction(ctx, command.Tenant, command.Instruction)
	if err != nil {
		return OutcomeUndecided, nil
	}
	if saved == ports.SaveRegistered {
		return OutcomeRegistered, nil
	}

	existing, found, err := handler.deps.Collection.LoadInstruction(
		ctx, command.Tenant, command.Instruction.ID())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found || !sameInstruction(existing, command.Instruction) {
		return OutcomeContentConflict, nil
	}
	return OutcomeExisting, nil
}

// AcceptFactCommand 携带一次代收事实接受。
type AcceptFactCommand struct {
	Tenant domain.TenantID
	Fact   domain.CollectionFact
}

// AcceptFact 接受一条代收事实。指名的代收指令必须已在册——没有指令就没有代收义务，
// 无来源的本金不许进库。库上那道外键也拦得住它，但撞外键在写口是「依赖故障」那一格，
// 而这明明是一个说得清的业务答案：先把指令登进来。
//
// 运营企业真实到账另走 acceptArrival：它的证据引用必须指向结算已采用的外部资金事实（ADR-0274、ADR-0330）。
func (handler *Handler) AcceptFact(ctx context.Context, command AcceptFactCommand) (Outcome, error) {
	if blank(command.Tenant) || strings.TrimSpace(command.Fact.ID().String()) == "" {
		return OutcomeNotAccepted, nil
	}

	instruction, found, err := handler.deps.Collection.LoadInstruction(
		ctx, command.Tenant, command.Fact.Instruction())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found {
		return OutcomeBasisMissing, nil
	}
	if command.Fact.Layer().SettlesToOperator() {
		return handler.acceptArrival(ctx, command, instruction)
	}

	saved, err := handler.deps.Collections.AcceptCollectionFact(ctx, command.Tenant, command.Fact)
	if err != nil {
		return OutcomeUndecided, nil
	}
	if saved == ports.SaveRegistered {
		return OutcomeRegistered, nil
	}

	existing, found, err := handler.deps.Collection.LoadCollectionFact(
		ctx, command.Tenant, command.Fact.ID())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found || !sameFact(existing, command.Fact) {
		return OutcomeContentConflict, nil
	}
	return OutcomeExisting, nil
}

// RegisterDiscrepancyCommand 携带一次差异事项登记。
type RegisterDiscrepancyCommand struct {
	Tenant domain.TenantID
	Item   domain.DiscrepancyItem
}

// RegisterDiscrepancy 登记一项差异事项。它只登事项，**不落账**：差额进`短款`或`溢款`
// 要另有一笔以本事项为依据的记账（PostSubledger 的差异门）。分两步不是麻烦——一步做完
// 的那种写法在账上看不出差额是凭什么落的。
func (handler *Handler) RegisterDiscrepancy(
	ctx context.Context,
	command RegisterDiscrepancyCommand,
) (Outcome, error) {
	if blank(command.Tenant) || strings.TrimSpace(command.Item.ID().String()) == "" {
		return OutcomeNotAccepted, nil
	}

	_, found, err := handler.deps.Collection.LoadInstruction(
		ctx, command.Tenant, command.Item.Instruction())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found {
		return OutcomeBasisMissing, nil
	}

	saved, err := handler.deps.Collections.RegisterDiscrepancyItem(ctx, command.Tenant, command.Item)
	if err != nil {
		return OutcomeUndecided, nil
	}
	if saved == ports.SaveRegistered {
		return OutcomeRegistered, nil
	}

	existing, found, err := handler.deps.Collection.LoadDiscrepancyItem(
		ctx, command.Tenant, command.Item.ID())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found || !sameDiscrepancy(existing, command.Item) {
		return OutcomeContentConflict, nil
	}
	return OutcomeExisting, nil
}

// RegisterAgreedOffsetCommand 携带一次认可的协议抵扣登记。
type RegisterAgreedOffsetCommand struct {
	Tenant domain.TenantID
	Offset domain.AgreedOffset
}

// RegisterAgreedOffset 登记一条 settlement-accounting 认可的协议抵扣。它只登记引用，
// **不落账**：抵扣怎样离开`渠道在途`是另一笔以本记录为依据的记账（PostSubledger 的
// 认可抵扣门）。分两步，是为了让分户账键与按指令的上限由依据推出来。
//
// 指令必须在册；币种必须是指令所属那本账的币种——金额的币种在键上，不在记录上做第二
// 本账。同标识同内容是重放，同标识改内容与换标识再登记同一份认可（同认可引用、同指令，
// 库上唯一约束）都是内容冲突：写口撞键只答`已登记`，按标识读不回同一条就是后者。
// 本口不读 settlement-accounting：认可及其金额归它，这里保存的是当时引用的那一份。
func (handler *Handler) RegisterAgreedOffset(
	ctx context.Context,
	command RegisterAgreedOffsetCommand,
) (Outcome, error) {
	if blank(command.Tenant) ||
		strings.TrimSpace(command.Offset.ID().String()) == "" ||
		strings.TrimSpace(command.Offset.Instruction().String()) == "" ||
		strings.TrimSpace(command.Offset.Approval().String()) == "" ||
		command.Offset.Amount().AmountMinor() <= 0 {
		return OutcomeNotAccepted, nil
	}

	instruction, found, err := handler.deps.Collection.LoadInstruction(
		ctx, command.Tenant, command.Offset.Instruction())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found {
		return OutcomeBasisMissing, nil
	}
	if command.Offset.Amount().Currency() != instruction.Ledger().Currency() {
		return OutcomeNotAccepted, nil
	}

	saved, err := handler.deps.Collections.RegisterAgreedOffset(ctx, command.Tenant, command.Offset)
	if err != nil {
		return OutcomeUndecided, nil
	}
	if saved == ports.SaveRegistered {
		return OutcomeRegistered, nil
	}

	existing, found, err := handler.deps.Collection.LoadAgreedOffset(
		ctx, command.Tenant, command.Offset.ID())
	if err != nil {
		return OutcomeUndecided, nil
	}
	if !found || !sameAgreedOffset(existing, command.Offset) {
		return OutcomeContentConflict, nil
	}
	return OutcomeExisting, nil
}

func blank(tenant domain.TenantID) bool {
	return strings.TrimSpace(tenant.String()) == ""
}

// 逐字段比而不是用 ==：结构里带 time.Time，`==` 会把单调钟与时区读数算进去，于是
// 同一时刻的两份读数可能不相等，而那与「内容改了」在答案上分不开。
func sameInstruction(left, right domain.CollectionInstruction) bool {
	return left.ID() == right.ID() &&
		left.Parcel() == right.Parcel() &&
		left.Requirement() == right.Requirement() &&
		left.Ledger() == right.Ledger() &&
		left.Amount() == right.Amount() &&
		left.InstructedAt().Equal(right.InstructedAt())
}

func sameFact(left, right domain.CollectionFact) bool {
	return left.ID() == right.ID() &&
		left.Instruction() == right.Instruction() &&
		left.Layer() == right.Layer() &&
		left.Evidence() == right.Evidence() &&
		left.Amount() == right.Amount() &&
		left.OccurredAt().Equal(right.OccurredAt())
}

func sameAgreedOffset(left, right domain.AgreedOffset) bool {
	return left.ID() == right.ID() &&
		left.Instruction() == right.Instruction() &&
		left.Amount() == right.Amount() &&
		left.Approval() == right.Approval() &&
		left.ApprovedAt().Equal(right.ApprovedAt())
}

func sameDiscrepancy(left, right domain.DiscrepancyItem) bool {
	return left.ID() == right.ID() &&
		left.Instruction() == right.Instruction() &&
		left.Kind() == right.Kind() &&
		left.Amount() == right.Amount() &&
		left.Basis() == right.Basis() &&
		left.ObservedAt().Equal(right.ObservedAt())
}
