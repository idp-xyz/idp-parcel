package parcelshipment

import (
	"context"
	"errors"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ErrConfirmOnBasisUndecided 表示「记依据并按时点确认」停在自己的未决上（费用册、依据册、时点册或确认编排的依赖读不动）。
// 重投会改变结果，生产装配把它登进 WithUndecidedSentinels；原因留在错误正文里。
var ErrConfirmOnBasisUndecided = errors.New(
	"settlement accounting parcelshipment adapter: recording the confirmation basis is undecided")

// CurrentFinalOutcomeSource 按包裹取回当前有效终局，由 PS 的 *pspostgres.FinalOutcomes 满足；只声明读的这一口。
type CurrentFinalOutcomeSource interface {
	FindCurrentFinal(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psports.FinalOutcomeRecord, bool, error)
}

// ParcelFinalAdapter 实现 saports.ParcelFinalView：按包裹取回 PS 当前终局，译成确认依据。终局信封那一头与费用形成那一头读的是同一份，
// 所以两头先后到、信封晚到或重投，费用跟的都是此刻的终局。
type ParcelFinalAdapter struct {
	finals CurrentFinalOutcomeSource
}

var _ saports.ParcelFinalView = (*ParcelFinalAdapter)(nil)

func NewParcelFinalAdapter(finals CurrentFinalOutcomeSource) (*ParcelFinalAdapter, error) {
	if finals == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: current final outcome source is nil")
	}
	return &ParcelFinalAdapter{finals: finals}, nil
}

func (adapter *ParcelFinalAdapter) FindParcelFinal(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) (sadomain.FinalOutcomeBasis, bool, error) {
	none := sadomain.FinalOutcomeBasis{}
	psTenant, err := psdomain.NewTenantID(tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	psParcel, err := psdomain.NewDeclaredParcelID(parcel.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	record, found, err := adapter.finals.FindCurrentFinal(ctx, psTenant, psParcel)
	if err != nil {
		return none, false, err
	}
	if !found || !record.Finalized || record.Key.Kind.IsLabelService() {
		return none, false, nil
	}
	basis, err := finalBasisOf(record.Key)
	if err != nil {
		return none, false, err
	}
	return basis, true, nil
}

// ChargeConfirmer 是「记依据并按时点确认」那一口。真实装配接 saapplication.ConfirmChargeOnBasisHandler。
type ChargeConfirmer interface {
	OnParcel(
		ctx context.Context,
		tenant sadomain.TenantID,
		parcel sadomain.ParcelReference,
		basis sadomain.FinalOutcomeBasis,
	) (saapplication.ConfirmOnBasisResult, error)
	OnParcelWithoutFinal(ctx context.Context, tenant sadomain.TenantID, parcel sadomain.ParcelReference) error
}

// ParcelFinalSource 是终局信封那一路要的两种读法：按键认这封信说的那一份，按包裹取此刻的终局。
type ParcelFinalSource interface {
	FinalOutcomeSource
	CurrentFinalOutcomeSource
}

// ConfirmOnFinalOutcomeAdapter 是终局信封那一路的真实处理方（sainbox.NewConfirmationBasisOnFinalOutcomeConsumer 装出的消费门）：信封说哪件包裹的终局
// 变了，费用照这件包裹此刻的终局办——有终局的换上那份依据并按时点确认，没有的（签收撤销了）收回依据、已确认的冲回。费用还没形成的
// 什么都不记，那一拍由形成那一笔补上。
type ConfirmOnFinalOutcomeAdapter struct {
	finals    FinalOutcomeSource
	current   *ParcelFinalAdapter
	confirmer ChargeConfirmer
	direct    FinalOutcomeOperatingNotifier
}

// FinalOutcomeOperatingNotifier 是终局之后重算这件包裹直接成本毛利的那一口，由 application.DeriveDirectOperatingResultsHandler 满足。
// 网络服务包裹终局之前不出毛利（后面还可能有段），终局是它能出的那一拍；确认未必随终局发生（确认条件是租户取值），不能只靠确认去带。
type FinalOutcomeOperatingNotifier interface {
	AfterParcel(ctx context.Context, tenant sadomain.TenantID, parcel sadomain.ParcelReference) error
}

// WithDirectOperating 装上终局之后的毛利重算。生产装配必须装上；单测里不装就不通知。
func (adapter *ConfirmOnFinalOutcomeAdapter) WithDirectOperating(direct FinalOutcomeOperatingNotifier) *ConfirmOnFinalOutcomeAdapter {
	adapter.direct = direct
	return adapter
}

var _ sainbox.FormedFinalOutcomeHandler = (*ConfirmOnFinalOutcomeAdapter)(nil)

func NewConfirmOnFinalOutcomeAdapter(finals ParcelFinalSource, confirmer ChargeConfirmer) (*ConfirmOnFinalOutcomeAdapter, error) {
	if finals == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: final outcome source is nil")
	}
	if confirmer == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: charge confirmer is nil")
	}
	current, err := NewParcelFinalAdapter(finals)
	if err != nil {
		return nil, err
	}
	return &ConfirmOnFinalOutcomeAdapter{finals: finals, current: current, confirmer: confirmer}, nil
}

func (adapter *ConfirmOnFinalOutcomeAdapter) HandleFormedFinalOutcome(
	ctx context.Context,
	formed sainbox.FormedFinalOutcome,
) error {
	key, err := finalAdoptionKeyOf(formed)
	if err != nil {
		return err
	}
	record, found, err := adapter.finals.FindByKey(ctx, key)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrFinalOutcomeNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: parcel %q kind %q version %q",
			ErrFinalOutcomeNotVisible, formed.Parcel, formed.Kind, formed.Version)
	}
	if record.Key != key {
		return fmt.Errorf("%w: final outcome parcel %q kind %q version %q",
			ErrAdoptionRecordInconsistent, formed.Parcel, formed.Kind, formed.Version)
	}
	if !record.Finalized {
		return nil
	}
	return adapter.followCurrentFinal(ctx, key.TenantID, key.Parcel)
}

// HandleRevokedFinalOutcome 接终局失效那一封。失效的是哪一份不用问：照此刻的终局办，失效之后又重新签收了的按新的那份。
func (adapter *ConfirmOnFinalOutcomeAdapter) HandleRevokedFinalOutcome(
	ctx context.Context,
	revoked sainbox.FormedFinalOutcome,
) error {
	key, err := finalAdoptionKeyOf(revoked)
	if err != nil {
		return err
	}
	return adapter.followCurrentFinal(ctx, key.TenantID, key.Parcel)
}

func (adapter *ConfirmOnFinalOutcomeAdapter) followCurrentFinal(
	ctx context.Context,
	psTenant psdomain.TenantID,
	psParcel psdomain.DeclaredParcelID,
) error {
	tenant, err := sadomain.NewTenantID(psTenant.String())
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := sadomain.NewParcelReference(psParcel.String())
	if err != nil {
		return fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	basis, found, err := adapter.current.FindParcelFinal(ctx, tenant, parcel)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrFinalOutcomeNotVisible, err)
	}
	if found {
		err = adapter.confirm(ctx, tenant, parcel, basis)
	} else {
		err = adapter.confirmer.OnParcelWithoutFinal(ctx, tenant, parcel)
	}
	if err != nil || adapter.direct == nil {
		return err
	}
	return adapter.direct.AfterParcel(ctx, tenant, parcel)
}

func (adapter *ConfirmOnFinalOutcomeAdapter) confirm(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
	basis sadomain.FinalOutcomeBasis,
) error {
	result, err := adapter.confirmer.OnParcel(ctx, tenant, parcel, basis)
	if err != nil {
		return err
	}
	if result.Retryable() {
		cause := result.UndecidedCause()
		if cause == nil {
			cause = fmt.Errorf("charge confirmation %s", result.Confirmation().UndecidedReason())
		}
		return fmt.Errorf("%w: %v", ErrConfirmOnBasisUndecided, cause)
	}
	return nil
}

// finalBasisOf 把终局采用键译成确认依据。引用的写法与 SELL 请求的来源事实引用同形（parcelMomentCommand），两处指的都是同一份终局采用。
func finalBasisOf(key psports.FinalAdoptionKey) (sadomain.FinalOutcomeBasis, error) {
	none := sadomain.FinalOutcomeBasis{}
	kind := sadomain.EffectiveDeliveryFinalizedBasis()
	if key.Kind != psdomain.EffectiveDeliveryOutcome {
		var err error
		if kind, err = sadomain.UndeliveredFinalBasis(key.Kind.String()); err != nil {
			return none, fmt.Errorf("%w: confirmation basis: %v", ErrUntranslatableAnswer, err)
		}
	}
	reference, err := sadomain.NewConfirmationBasisReference(
		"final-outcome/" + key.Parcel.String() + "/" + key.Kind.String() + "/" + key.Version.String())
	if err != nil {
		return none, fmt.Errorf("%w: confirmation basis: %v", ErrUntranslatableAnswer, err)
	}
	return sadomain.FinalOutcomeBasis{Kind: kind, Reference: reference}, nil
}
