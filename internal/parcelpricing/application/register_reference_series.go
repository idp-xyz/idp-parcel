package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// ErrUnexpectedReferenceSeriesOutcome 说明序列登记册交回了结果代数以外的写入结果。
var ErrUnexpectedReferenceSeriesOutcome = errors.New("parcel pricing: unexpected reference series registration outcome")

// RegisterReferenceSeriesOutcome 是序列登记请求的应用处理结果。
type RegisterReferenceSeriesOutcome uint8

const (
	RegisterReferenceSeriesOutcomeInvalid RegisterReferenceSeriesOutcome = iota
	// ReferenceSeriesRecorded：新序列版本已入册。
	ReferenceSeriesRecorded
	// ReferenceSeriesAlreadyOnRegister：同版本同内容已在册，重复登记是幂等重放。
	ReferenceSeriesAlreadyOnRegister
	// ReferenceSeriesRegistrationConflict：同版本引用装了不同取值。取值更正必须
	// 形成新序列版本（CONTEXT），原行不被顶替，续办属治理裁决。
	ReferenceSeriesRegistrationConflict
	// ReferenceSeriesRegistrationIncomparable：同版本引用已按另一套规范化形状在册，
	// 摘要不可比——不是冲突，也不是幂等重放。
	ReferenceSeriesRegistrationIncomparable
	// ReferenceSeriesRegistrationNotAccepted：请求不合法（零值登记），未到达登记册。
	ReferenceSeriesRegistrationNotAccepted
	// ReferenceSeriesRegistrationUndecided：依赖故障，登记与否未知，原因随错误交回。
	ReferenceSeriesRegistrationUndecided
	// ReferenceSeriesRegistrationCurrencyNotEnabled：金额序列的币种本租户此刻没有启用（没登记过或已停用，见
	// ports.EnabledCurrencies）。未入册。续办是先去启用这个币种。费率序列不带币种，到不了这一格。
	ReferenceSeriesRegistrationCurrencyNotEnabled
)

func (outcome RegisterReferenceSeriesOutcome) String() string {
	switch outcome {
	case ReferenceSeriesRecorded:
		return "RECORDED"
	case ReferenceSeriesAlreadyOnRegister:
		return "ALREADY_REGISTERED"
	case ReferenceSeriesRegistrationConflict:
		return "CONTENT_CONFLICT"
	case ReferenceSeriesRegistrationIncomparable:
		return "CANONICALIZATION_DIFFERS"
	case ReferenceSeriesRegistrationNotAccepted:
		return "NOT_ACCEPTED"
	case ReferenceSeriesRegistrationUndecided:
		return "UNDECIDED"
	case ReferenceSeriesRegistrationCurrencyNotEnabled:
		return "CURRENCY_NOT_ENABLED"
	default:
		return ""
	}
}

// RegisterReferenceSeriesCommand 携带一次序列登记请求。登记本体（来源标识、期次取值
// 与凭证、口径引用、登记责任方、更正关系）全部在领域对象内，编排不拆解它。
type RegisterReferenceSeriesCommand struct {
	Registration domain.ReferenceSeriesRegistration
}

// RegisterReferenceSeriesDeps 是序列登记的依赖。EnabledCurrencies 接上之后，新登记的金额序列的币种才过启用范围这道门；
// 没装就不判，生产装配、受控登记口与来源喂价都装。RegisteredVersions 用来认出已在册的版本：那是重放或冲突，交给登记册
// 按内容答，不问门。没装它时认不出重放，带币种的登记一律问门。
type RegisterReferenceSeriesDeps struct {
	Register           ports.ReferenceSeriesRegister
	EnabledCurrencies  ports.EnabledCurrencies
	RegisteredVersions ports.ReferenceSeriesVersionLoader
}

// RegisterReferenceSeriesHandler 编排序列登记用例（票 08 件③）。证据与责任判断全在
// 领域与登记册（登记门在构造器，冲突判定在登记册的结果代数），这里只做受理与答案翻译。
type RegisterReferenceSeriesHandler struct {
	deps RegisterReferenceSeriesDeps
}

func NewRegisterReferenceSeriesHandler(deps RegisterReferenceSeriesDeps) *RegisterReferenceSeriesHandler {
	return &RegisterReferenceSeriesHandler{deps: deps}
}

// Handle 把一次登记请求推进到登记册答案。依赖故障不吞：登记是治理动作，操作者必须
// 拿到失败原因才能续办。
func (handler *RegisterReferenceSeriesHandler) Handle(
	ctx context.Context,
	command RegisterReferenceSeriesCommand,
) (RegisterReferenceSeriesOutcome, error) {
	// 零值登记连租户都指不出来。构造器保证非零登记整体立得住，所以受理门只需分辨
	// 「根本没构造过」。
	if command.Registration.Tenant().String() == "" {
		return ReferenceSeriesRegistrationNotAccepted, nil
	}
	notEnabled, err := handler.currencyNotEnabled(ctx, command.Registration)
	if err != nil {
		return ReferenceSeriesRegistrationUndecided, fmt.Errorf("register reference series: %w", err)
	}
	if notEnabled {
		return ReferenceSeriesRegistrationCurrencyNotEnabled, nil
	}

	saved, err := handler.deps.Register.Register(ctx, command.Registration)
	if err != nil {
		return ReferenceSeriesRegistrationUndecided, fmt.Errorf("register reference series: %w", err)
	}
	switch saved {
	case ports.ReferenceSeriesRegistered:
		return ReferenceSeriesRecorded, nil
	case ports.ReferenceSeriesAlreadyRegistered:
		return ReferenceSeriesAlreadyOnRegister, nil
	case ports.ReferenceSeriesContentConflict:
		return ReferenceSeriesRegistrationConflict, nil
	case ports.ReferenceSeriesCanonicalizationDiffers:
		return ReferenceSeriesRegistrationIncomparable, nil
	default:
		return RegisterReferenceSeriesOutcomeInvalid, fmt.Errorf("%w: %d", ErrUnexpectedReferenceSeriesOutcome, saved)
	}
}

// currencyNotEnabled 是启用范围的门：只问带币种的新版本。这一版已在册时不问——同内容是重放，不同内容是冲突，两格都由
// 登记册答，币种后来停用了也不改它们的答案。
func (handler *RegisterReferenceSeriesHandler) currencyNotEnabled(
	ctx context.Context,
	registration domain.ReferenceSeriesRegistration,
) (bool, error) {
	currency, carries := registration.Currency()
	if !carries || handler.deps.EnabledCurrencies == nil {
		return false, nil
	}
	if handler.deps.RegisteredVersions != nil {
		reference := registration.Reference()
		_, onRegister, err := handler.deps.RegisteredVersions.LoadVersion(ctx, registration.Tenant(), reference.ID(), reference.Version())
		if err != nil {
			return false, err
		}
		if onRegister {
			return false, nil
		}
	}
	refusal, err := handler.deps.EnabledCurrencies.CurrencyRefusal(ctx, registration.Tenant(), currency)
	if err != nil {
		return false, fmt.Errorf("currency enablement: %w", err)
	}
	return refusal != "", nil
}
