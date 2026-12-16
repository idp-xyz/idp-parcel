package customscompliance

import (
	"context"
	"errors"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 报关收费发生项在结算这一侧走的是运输收费发生项的同一条路：形成了就按协议与放行那一刻发起采购评价，失效了就撤下依它形成的预期
// 成本。这里只把关务的那一份译成同两只编排的命令，触发原因用关务的原词（CUSTOMS_CLEARANCE），结算触发册按同一个词登费用项目。

var (
	// ErrCustomsChargeNotVisible 表示按信封所指的键还读不回那一版报关收费发生项，或关务的册自己答不出。发生项与信封同一事务落库，
	// 读不回只剩可见性滞后，重投会改变结果。生产装配把它登进 WithUndecidedSentinels。
	ErrCustomsChargeNotVisible = errors.New("settlement accounting customscompliance adapter: customs charge is not yet visible")
	// ErrCustomsChargeCostUndecided 表示发起采购评价、撤下成本或重算毛利停在依赖上，同样续办。
	ErrCustomsChargeCostUndecided = errors.New("settlement accounting customscompliance adapter: settling the customs charge is undecided")
	// ErrCustomsChargeUntranslatable 表示某一侧交出了词汇表之外的内容，或本包译出的命令被编排拒收。重投同一份不会变，不进未决名单。
	ErrCustomsChargeUntranslatable = errors.New("settlement accounting customscompliance adapter: customs charge does not translate")
)

// BuyEvaluationTrigger 是触发编排那一口，真实装配接 saapplication.TriggerBuyEvaluationOnOccurrenceFormedHandler。
type BuyEvaluationTrigger interface {
	Trigger(
		ctx context.Context, command saapplication.TriggerBuyEvaluationOnOccurrenceFormedCommand,
	) (saapplication.BuyEvaluationTriggerResult, error)
}

// SupplierCostWithdrawal 是撤下编排那一口，真实装配接 saapplication.WithdrawSupplierExpectedCostHandler。
type SupplierCostWithdrawal interface {
	Withdraw(ctx context.Context, command saapplication.WithdrawSupplierExpectedCostCommand) (saapplication.SupplierCostWithdrawalResult, error)
}

// DirectOperatingRederive 是重算直接成本毛利的两口，由 saapplication.DirectOperatingNotifier 满足。
type DirectOperatingRederive interface {
	RederiveParcels(ctx context.Context, tenant sadomain.TenantID, parcels []sadomain.ParcelReference) error
	AfterOccurrence(
		ctx context.Context, tenant sadomain.TenantID, occurrence sadomain.ChargeOccurrenceID, version sadomain.OccurrenceVersion,
	) error
}

// RequestOnCustomsChargeFormedAdapter 是 sainbox 报关收费已形成那一路的处理方：回读、译成发起命令、交编排，再重算载着的那几件——
// 评价发起了而成本还没出来时，它们的答案是「预期成本还在算」，不是一份少减了报关费的毛利。
type RequestOnCustomsChargeFormedAdapter struct {
	charges  ccports.CustomsChargeView
	trigger  BuyEvaluationTrigger
	rederive DirectOperatingRederive
}

func NewRequestOnCustomsChargeFormedAdapter(
	charges ccports.CustomsChargeView, trigger BuyEvaluationTrigger, rederive DirectOperatingRederive,
) (*RequestOnCustomsChargeFormedAdapter, error) {
	if charges == nil || trigger == nil || rederive == nil {
		return nil, fmt.Errorf("settlement accounting customscompliance adapter: requesting a buy evaluation on a customs charge is missing a dependency")
	}
	return &RequestOnCustomsChargeFormedAdapter{charges: charges, trigger: trigger, rederive: rederive}, nil
}

var _ sainbox.FormedChargeOccurrenceHandler = (*RequestOnCustomsChargeFormedAdapter)(nil)

func (adapter *RequestOnCustomsChargeFormedAdapter) HandleFormedChargeOccurrence(ctx context.Context, formed sainbox.FormedChargeOccurrence) error {
	charge, err := loadCustomsCharge(ctx, adapter.charges, formed)
	if err != nil {
		return err
	}
	command, err := customsTriggerCommandOf(charge)
	if err != nil {
		return err
	}
	result, err := adapter.trigger.Trigger(ctx, command)
	if err != nil {
		return err
	}
	switch result.Outcome() {
	case saapplication.BuyEvaluationTriggerFired, saapplication.BuyEvaluationTriggerUnconfigured:
	case saapplication.BuyEvaluationTriggerOccurrenceRevised:
		// 失效版本没有东西可评价；撤下它的成本是另一路，重算也由那一路带。
		return nil
	case saapplication.BuyEvaluationTriggerUndecided:
		return fmt.Errorf("%w: triggering the buy evaluation: %s", ErrCustomsChargeCostUndecided, result.UndecidedReason())
	default:
		return fmt.Errorf("%w: the buy evaluation trigger answered %q", ErrCustomsChargeUntranslatable, result.Outcome())
	}
	if err := adapter.rederive.AfterOccurrence(ctx, command.TenantID, command.Occurrence.ID(), command.Occurrence.Version()); err != nil {
		return fmt.Errorf("%w: rederiving the parcels: %w", ErrCustomsChargeCostUndecided, err)
	}
	return nil
}

// WithdrawOnCustomsChargeInvalidatedAdapter 是报关收费已形成信封的另一路：按键回读，是失效版本就撤下依它形成的预期成本，不是就入账。
type WithdrawOnCustomsChargeInvalidatedAdapter struct {
	charges    ccports.CustomsChargeView
	withdrawal SupplierCostWithdrawal
}

func NewWithdrawOnCustomsChargeInvalidatedAdapter(
	charges ccports.CustomsChargeView, withdrawal SupplierCostWithdrawal,
) (*WithdrawOnCustomsChargeInvalidatedAdapter, error) {
	if charges == nil || withdrawal == nil {
		return nil, fmt.Errorf("settlement accounting customscompliance adapter: withdrawing the cost of a customs charge is missing a dependency")
	}
	return &WithdrawOnCustomsChargeInvalidatedAdapter{charges: charges, withdrawal: withdrawal}, nil
}

var _ sainbox.InvalidatedChargeOccurrenceHandler = (*WithdrawOnCustomsChargeInvalidatedAdapter)(nil)

func (adapter *WithdrawOnCustomsChargeInvalidatedAdapter) HandleInvalidatedChargeOccurrence(
	ctx context.Context, formed sainbox.FormedChargeOccurrence,
) error {
	charge, err := loadCustomsCharge(ctx, adapter.charges, formed)
	if err != nil {
		return err
	}
	if !charge.Invalidated() {
		return nil
	}
	revision, revised := charge.Revision()
	if !revised {
		return fmt.Errorf("%w: invalidated charge %q version %q corrects nothing", ErrCustomsChargeUntranslatable, formed.Occurrence, formed.Version)
	}
	command, err := customsTriggerCommandOf(charge)
	if err != nil {
		return err
	}
	invalidates, err := sadomain.NewOccurrenceVersion(revision.Corrects.String())
	if err != nil {
		return fmt.Errorf("%w: invalidated version: %w", ErrCustomsChargeUntranslatable, err)
	}
	result, err := adapter.withdrawal.Withdraw(ctx, saapplication.WithdrawSupplierExpectedCostCommand{
		TenantID: command.TenantID, Occurrence: command.Occurrence, Invalidates: invalidates,
	})
	if err != nil {
		return err
	}
	switch result.Outcome() {
	case saapplication.SupplierCostWithdrawn, saapplication.SupplierCostWithdrawalExisting, saapplication.SupplierCostWithdrawalNothingFormed:
		return nil
	case saapplication.SupplierCostWithdrawalUndecided:
		return fmt.Errorf("%w: withdrawing the supplier cost: %w", ErrCustomsChargeCostUndecided, result.UndecidedCause())
	default:
		return fmt.Errorf("%w: the supplier cost withdrawal answered %q", ErrCustomsChargeUntranslatable, result.Outcome())
	}
}

// DeclarationUnitReader 按标识读回一个申报单元，ccports.DeclarationUnitStore 天然满足；不收整只，免得写口进本上下文。
type DeclarationUnitReader interface {
	FindByID(ctx context.Context, tenant ccdomain.TenantID, unit ccdomain.DeclarationUnitID) (ccdomain.DeclarationUnit, bool, error)
}

// RederiveOnCustomsChargeJudgedAdapter 在一个申报单元的报关费判断换了答案之后，重算它载着的每一件。改成自己报关、协议没写怎么收费都
// 不长发生项，没有这一路，那几件的「报关费还没说清」会一直挂着。
type RederiveOnCustomsChargeJudgedAdapter struct {
	units    DeclarationUnitReader
	rederive DirectOperatingRederive
}

func NewRederiveOnCustomsChargeJudgedAdapter(
	units DeclarationUnitReader, rederive DirectOperatingRederive,
) (*RederiveOnCustomsChargeJudgedAdapter, error) {
	if units == nil || rederive == nil {
		return nil, fmt.Errorf("settlement accounting customscompliance adapter: rederiving on a judged customs charge is missing a dependency")
	}
	return &RederiveOnCustomsChargeJudgedAdapter{units: units, rederive: rederive}, nil
}

var _ sainbox.JudgedCustomsChargeHandler = (*RederiveOnCustomsChargeJudgedAdapter)(nil)

func (adapter *RederiveOnCustomsChargeJudgedAdapter) HandleJudgedCustomsCharge(ctx context.Context, judged sainbox.JudgedCustomsCharge) error {
	tenant, err := ccdomain.NewTenantID(judged.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %w", ErrCustomsChargeUntranslatable, err)
	}
	settlementTenant, err := sadomain.NewTenantID(judged.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %w", ErrCustomsChargeUntranslatable, err)
	}
	unitID, err := ccdomain.NewDeclarationUnitID(judged.UnitID)
	if err != nil {
		return fmt.Errorf("%w: declaration unit: %w", ErrCustomsChargeUntranslatable, err)
	}
	unit, found, err := adapter.units.FindByID(ctx, tenant, unitID)
	if err != nil {
		return fmt.Errorf("%w: reading the declaration unit: %w", ErrCustomsChargeNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: declaration unit %q", ErrCustomsChargeNotVisible, judged.UnitID)
	}
	parcels := make([]sadomain.ParcelReference, 0, len(unit.Members()))
	for _, member := range unit.Members() {
		parcel, err := sadomain.NewParcelReference(member.String())
		if err != nil {
			return fmt.Errorf("%w: declared parcel: %w", ErrCustomsChargeUntranslatable, err)
		}
		parcels = append(parcels, parcel)
	}
	if err := adapter.rederive.RederiveParcels(ctx, settlementTenant, parcels); err != nil {
		return fmt.Errorf("%w: rederiving the parcels of %q: %w", ErrCustomsChargeCostUndecided, judged.UnitID, err)
	}
	return nil
}

// loadCustomsCharge 按信封三维回读那一版，并核它确是信封所指的那一版。
func loadCustomsCharge(
	ctx context.Context, charges ccports.CustomsChargeView, formed sainbox.FormedChargeOccurrence,
) (ccdomain.CustomsChargeOccurrence, error) {
	none := ccdomain.CustomsChargeOccurrence{}
	tenant, err := ccdomain.NewTenantID(formed.TenantID)
	if err != nil {
		return none, fmt.Errorf("%w: tenant: %w", ErrCustomsChargeUntranslatable, err)
	}
	reference, err := ccdomain.NewCustomsChargeReference(formed.Occurrence)
	if err != nil {
		return none, fmt.Errorf("%w: occurrence: %w", ErrCustomsChargeUntranslatable, err)
	}
	version, err := ccdomain.NewCustomsChargeVersion(formed.Version)
	if err != nil {
		return none, fmt.Errorf("%w: version: %w", ErrCustomsChargeUntranslatable, err)
	}
	charge, found, err := charges.FindCustomsCharge(ctx, ccports.CustomsChargeKey{TenantID: tenant, Reference: reference, Version: version})
	if err != nil {
		return none, fmt.Errorf("%w: %w", ErrCustomsChargeNotVisible, err)
	}
	if !found {
		return none, fmt.Errorf("%w: occurrence %q version %q", ErrCustomsChargeNotVisible, formed.Occurrence, formed.Version)
	}
	if charge.TenantID() != tenant || charge.Reference() != reference || charge.Version() != version {
		return none, fmt.Errorf("%w: occurrence %q version %q disagrees with its key", ErrCustomsChargeUntranslatable, formed.Occurrence, formed.Version)
	}
	return charge, nil
}

// customsTriggerCommandOf 把一版报关收费发生项译成发起命令。协议取发生项形成时固定下来的那一版，计价基准是放行那一刻。
func customsTriggerCommandOf(charge ccdomain.CustomsChargeOccurrence) (saapplication.TriggerBuyEvaluationOnOccurrenceFormedCommand, error) {
	none := saapplication.TriggerBuyEvaluationOnOccurrenceFormedCommand{}
	fail := func(what string, err error) (saapplication.TriggerBuyEvaluationOnOccurrenceFormedCommand, error) {
		return none, fmt.Errorf("%w: %s: %w", ErrCustomsChargeUntranslatable, what, err)
	}
	tenant, err := sadomain.NewTenantID(charge.TenantID().String())
	if err != nil {
		return fail("tenant", err)
	}
	id, err := sadomain.NewChargeOccurrenceID(charge.Reference().String())
	if err != nil {
		return fail("occurrence", err)
	}
	reason, err := sadomain.NewOccurrenceReasonReference(ccdomain.CustomsClearanceChargeReason)
	if err != nil {
		return fail("occurrence reason", err)
	}
	version, err := sadomain.NewOccurrenceVersion(charge.Version().String())
	if err != nil {
		return fail("occurrence version", err)
	}
	occurrence, err := sadomain.NewTransportChargeOccurrence(id, reason, version, charge.OccurredAt())
	if err != nil {
		return fail("occurrence reference", err)
	}
	agreement, err := sadomain.NewSupplierAgreementReference(charge.Agreement())
	if err != nil {
		return fail("supplier agreement", err)
	}
	return saapplication.TriggerBuyEvaluationOnOccurrenceFormedCommand{
		TenantID: tenant, Occurrence: occurrence, Agreement: agreement, Revised: charge.Invalidated(),
	}, nil
}
