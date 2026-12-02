package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// 本文件是「承运商调整成本」：承运商事后在账单上单方面加的钱——按实测改了计费重量或尺寸、加了住宅、偏远、燃油一类
// 附加费——在我方的预期成本里没有对应的一笔。供应商预期成本只来自运输收费发生项加 BUY 评价，这些钱评价算不出来；
// 账单行没有预期成本撑着，审核通过不了一分钱（通过的金额不超过已匹配金额），也进不了按件的成本。
//
// 调整成本是预期成本的另一个来源：有权的人凭承运商的原件，给一件包裹登一笔（哪家供应商、哪个费用项目、多少钱、为什么）。
// 登了之后，账单行像点名一版预期成本那样点名它，匹配与审核走原来的门——「应付必须有预期成本撑着」这条不变，变的只是
// 预期成本可以由人凭原件登出来。它指着一件包裹，所以按件的直接成本算得进它。
//
// 它不是评价的产物：没有发生项、价卡版本、协议与评价可指。登错了撤下，不改；已经有审核应付依着它的不能撤。

var (
	// ErrInvalidSupplierCostAdjustment 说明调整成本的内容立不起来。
	ErrInvalidSupplierCostAdjustment = errors.New("settlement accounting: invalid supplier cost adjustment")
	// ErrSupplierCostAdjustmentWithdrawn 说明这笔调整成本已经撤下，不再撤第二次。
	ErrSupplierCostAdjustmentWithdrawn = errors.New("settlement accounting: the supplier cost adjustment was already withdrawn")
	// ErrUnknownSupplierCostAdjustmentKind 说明载荷里的调整种类不是产品认得的那几种。
	ErrUnknownSupplierCostAdjustmentKind = errors.New("settlement accounting: unknown supplier cost adjustment kind")
)

// SupplierCostAdjustmentVersionPrefix 是调整成本在预期成本版本名字空间里的前缀。账单行与审核应付按版本标识引预期成本，
// 调整成本与评价形成的成本共用这一个名字空间；前缀由服务端加，登记的人起的标识带着它就不会与评价形成的版本撞。
const SupplierCostAdjustmentVersionPrefix = "ADJ/"

// SupplierCostAdjustmentKind 是调整的种类，封闭两值：承运商按它自己的实测改了计费依据，或加了一项附加费。它只分这笔钱
// 是「原来那笔运费算错了」还是「多出来的一项」，具体是哪一项由费用项目与依据说。
type SupplierCostAdjustmentKind uint8

const (
	SupplierCostAdjustmentKindInvalid SupplierCostAdjustmentKind = iota
	MeasurementCorrectionAdjustment
	SurchargeAdjustment
)

func (kind SupplierCostAdjustmentKind) String() string {
	switch kind {
	case MeasurementCorrectionAdjustment:
		return "MEASUREMENT_CORRECTION"
	case SurchargeAdjustment:
		return "SURCHARGE"
	default:
		return ""
	}
}

// SupplierCostAdjustmentKindFromName 按字面取值认调整种类，给登记口的载荷与读回用。
func SupplierCostAdjustmentKindFromName(name string) (SupplierCostAdjustmentKind, error) {
	for kind := MeasurementCorrectionAdjustment; kind <= SurchargeAdjustment; kind++ {
		if kind.String() == name {
			return kind, nil
		}
	}
	return SupplierCostAdjustmentKindInvalid, fmt.Errorf("%w: %q", ErrUnknownSupplierCostAdjustmentKind, name)
}

// SupplierCostAdjustmentSpec 是登记一笔调整成本的全部输入。Version 已带前缀。Basis 是承运商给的调整理由（改到多重、哪项
// 附加费）；Original 是所凭的原件——承运商的调整通知或账单；EnteredBy 是登记的人。金额必须为正：调整成本是一笔要付的
// 钱，承运商退回来的走供应商费用贷项，不在这里记成负数。
type SupplierCostAdjustmentSpec struct {
	Version      SupplierCostVersionID
	Supplier     SupplierPartyReference
	Parcel       ParcelReference
	FeeItem      FeeItemReference
	Kind         SupplierCostAdjustmentKind
	Basis        string
	Currency     CurrencyCode
	AmountMinor  int64
	Original     string
	EnteredBy    string
	RegisteredAt time.Time
}

// SupplierCostAdjustmentWithdrawal 是撤下一笔调整成本时记下的东西。
type SupplierCostAdjustmentWithdrawal struct {
	Reason      string
	WithdrawnBy string
	WithdrawnAt time.Time
}

// SupplierCostAdjustment 是一笔承运商调整成本。
type SupplierCostAdjustment struct {
	version      SupplierCostVersionID
	supplier     SupplierPartyReference
	parcel       ParcelReference
	feeItem      FeeItemReference
	kind         SupplierCostAdjustmentKind
	basis        string
	currency     CurrencyCode
	amountMinor  int64
	original     string
	enteredBy    string
	registeredAt time.Time
	withdrawal   SupplierCostAdjustmentWithdrawal
}

// RegisterSupplierCostAdjustment 登一笔调整成本。每一格都必给，没有默认：哪家供应商、哪件包裹、哪个费用项目、多少钱、
// 凭哪份原件，都是登记的人照承运商的材料填的。
func RegisterSupplierCostAdjustment(spec SupplierCostAdjustmentSpec) (SupplierCostAdjustment, error) {
	if !spec.Version.valid() || !strings.HasPrefix(spec.Version.String(), SupplierCostAdjustmentVersionPrefix) ||
		strings.TrimSpace(strings.TrimPrefix(spec.Version.String(), SupplierCostAdjustmentVersionPrefix)) == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: the version carries the %s prefix and a name", ErrInvalidSupplierCostAdjustment, SupplierCostAdjustmentVersionPrefix)
	}
	if !spec.Supplier.valid() || !spec.Parcel.valid() || !spec.FeeItem.valid() {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: supplier, parcel and fee item are required", ErrInvalidSupplierCostAdjustment)
	}
	if spec.Kind.String() == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: kind is outside the closed set", ErrInvalidSupplierCostAdjustment)
	}
	if !spec.Currency.valid() || spec.AmountMinor <= 0 {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: a currency and a positive amount are required", ErrInvalidSupplierCostAdjustment)
	}
	basis, original, enteredBy := strings.TrimSpace(spec.Basis), strings.TrimSpace(spec.Original), strings.TrimSpace(spec.EnteredBy)
	if basis == "" || original == "" || enteredBy == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: the carrier's basis, the original evidence and the operator are required", ErrInvalidSupplierCostAdjustment)
	}
	if spec.RegisteredAt.IsZero() {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: registered-at is required", ErrInvalidSupplierCostAdjustment)
	}
	return SupplierCostAdjustment{
		version: spec.Version, supplier: spec.Supplier, parcel: spec.Parcel, feeItem: spec.FeeItem, kind: spec.Kind,
		basis: basis, currency: spec.Currency, amountMinor: spec.AmountMinor, original: original, enteredBy: enteredBy,
		registeredAt: spec.RegisteredAt.UTC(),
	}, nil
}

// RehydrateSupplierCostAdjustment 还原库里的一笔调整成本。只给仓储用：它不过登记那道门（门日后收紧，已在册的要读得回），
// 只核种类在封闭集合内。withdrawal 的 WithdrawnAt 为零值即没撤过。
func RehydrateSupplierCostAdjustment(spec SupplierCostAdjustmentSpec, withdrawal SupplierCostAdjustmentWithdrawal) (SupplierCostAdjustment, error) {
	if spec.Kind.String() == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: kind is outside the closed set", ErrInvalidSupplierCostAdjustment)
	}
	return SupplierCostAdjustment{
		version: spec.Version, supplier: spec.Supplier, parcel: spec.Parcel, feeItem: spec.FeeItem, kind: spec.Kind,
		basis: spec.Basis, currency: spec.Currency, amountMinor: spec.AmountMinor, original: spec.Original, enteredBy: spec.EnteredBy,
		registeredAt: spec.RegisteredAt.UTC(), withdrawal: withdrawal,
	}, nil
}

func (adjustment SupplierCostAdjustment) Version() SupplierCostVersionID { return adjustment.version }
func (adjustment SupplierCostAdjustment) Supplier() SupplierPartyReference {
	return adjustment.supplier
}
func (adjustment SupplierCostAdjustment) Parcel() ParcelReference          { return adjustment.parcel }
func (adjustment SupplierCostAdjustment) FeeItem() FeeItemReference        { return adjustment.feeItem }
func (adjustment SupplierCostAdjustment) Kind() SupplierCostAdjustmentKind { return adjustment.kind }
func (adjustment SupplierCostAdjustment) Basis() string                    { return adjustment.basis }
func (adjustment SupplierCostAdjustment) Original() string                 { return adjustment.original }
func (adjustment SupplierCostAdjustment) EnteredBy() string                { return adjustment.enteredBy }
func (adjustment SupplierCostAdjustment) RegisteredAt() time.Time          { return adjustment.registeredAt }

func (adjustment SupplierCostAdjustment) Amount() (CurrencyCode, int64) {
	return adjustment.currency, adjustment.amountMinor
}

// Withdrawal 只在撤下之后在场。
func (adjustment SupplierCostAdjustment) Withdrawal() (SupplierCostAdjustmentWithdrawal, bool) {
	return adjustment.withdrawal, !adjustment.withdrawal.WithdrawnAt.IsZero()
}

// SameRegistration 说两笔是不是同一次登记的同一份内容：登记的人与时刻不比——同一标识同内容再投是重放，换了人再投
// 同一份也不是另一笔。
func (adjustment SupplierCostAdjustment) SameRegistration(other SupplierCostAdjustment) bool {
	return adjustment.version == other.version && adjustment.supplier == other.supplier && adjustment.parcel == other.parcel &&
		adjustment.feeItem == other.feeItem && adjustment.kind == other.kind && adjustment.basis == other.basis &&
		adjustment.currency == other.currency && adjustment.amountMinor == other.amountMinor && adjustment.original == other.original
}

// Withdraw 撤下这笔调整成本：登错了包裹、金额或供应商。撤下的不再是当前有效的预期成本，账单行点名它答「不是当前
// 版本」。撤一次；原因与撤的人必带。
func (adjustment SupplierCostAdjustment) Withdraw(reason, withdrawnBy string, at time.Time) (SupplierCostAdjustment, error) {
	if _, withdrawn := adjustment.Withdrawal(); withdrawn {
		return SupplierCostAdjustment{}, ErrSupplierCostAdjustmentWithdrawn
	}
	reason, withdrawnBy = strings.TrimSpace(reason), strings.TrimSpace(withdrawnBy)
	if reason == "" || withdrawnBy == "" || at.IsZero() {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: a withdrawal carries its reason, the operator and the time", ErrInvalidSupplierCostAdjustment)
	}
	adjustment.withdrawal = SupplierCostAdjustmentWithdrawal{Reason: reason, WithdrawnBy: withdrawnBy, WithdrawnAt: at.UTC()}
	return adjustment, nil
}

// AsExpectedCost 把调整成本交成账单逐行匹配认的那个形状：版本、供应商、费用项目与金额（原币即结算币，调整成本不换算），
// 撤下的带着失效标记。发生项、价卡版本、协议与评价这几格在它上面是空的——FromAdjustment 为真时不要读它们。
func (adjustment SupplierCostAdjustment) AsExpectedCost() SupplierExpectedCost {
	_, withdrawn := adjustment.Withdrawal()
	return SupplierExpectedCost{
		version:            adjustment.version,
		feeItem:            adjustment.feeItem,
		supplier:           adjustment.supplier,
		originalCurrency:   adjustment.currency,
		originalMinor:      adjustment.amountMinor,
		settlementCurrency: adjustment.currency,
		settlementMinor:    adjustment.amountMinor,
		withdrawn:          withdrawn,
		fromAdjustment:     true,
	}
}
