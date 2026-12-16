package domain

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// 本文件是「人工登记的预期成本」：评价算不出来、却真要付给供应商的钱。两类来源——承运商事后在账单上单方面加的（按实测改了计费
// 重量或尺寸、加了住宅、偏远、燃油一类附加费），与不跟着运输走的服务费（仓储、清关代办、操作，以及协议算不出时的报关费）。它们
// 没有收费发生项与 BUY 评价可依；账单行没有预期成本撑着，审核通过不了一分钱（通过的金额不超过已匹配金额），也进不了按件的成本。
//
// 它是预期成本在评价之外的另一个来源：有权的人凭原件登一笔（哪家供应商、哪个费用项目、多少钱、怎么算的）。账单行像点名一版预期
// 成本那样点名它，匹配与审核走同一道门，「应付必须有预期成本撑着」照样成立。它指着几件包裹就进那几件的直接成本（不止一件的按费用
// 项目登的分法分），不指包裹的只供对账单。类型名沿用先有的「调整」一词，版本前缀与两张引它的表也都叫它。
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

// SupplierCostAdjustmentKind 是人工登记的种类，封闭四值。前两种是承运商事后调整：按它自己的实测改了计费依据，或加了一项附加费；
// 后两种是服务费。报关费单列一种：它说的是「这一批的报关费就是这一笔」，那一批的报关费由此说清了，不再答成本不全；同一批另外的
// 查验、仓储费是服务费，登了不代表报关费有了着落。
type SupplierCostAdjustmentKind uint8

const (
	SupplierCostAdjustmentKindInvalid SupplierCostAdjustmentKind = iota
	MeasurementCorrectionAdjustment
	SurchargeAdjustment
	CustomsFeeCost
	ServiceFeeCost
)

// carrierAdjustment 报告这一种是不是承运商事后调整。
func (kind SupplierCostAdjustmentKind) carrierAdjustment() bool {
	return kind == MeasurementCorrectionAdjustment || kind == SurchargeAdjustment
}

// MaxParcelsOnManualCost 是一笔人工登记最多落在几件包裹上。整仓一个月的仓租这类说不清是哪几件的，不指包裹。
const MaxParcelsOnManualCost = 1000

func (kind SupplierCostAdjustmentKind) String() string {
	switch kind {
	case MeasurementCorrectionAdjustment:
		return "MEASUREMENT_CORRECTION"
	case SurchargeAdjustment:
		return "SURCHARGE"
	case CustomsFeeCost:
		return "CUSTOMS_FEE"
	case ServiceFeeCost:
		return "SERVICE_FEE"
	default:
		return ""
	}
}

// SupplierCostAdjustmentKindFromName 按字面取值认调整种类，给登记口的载荷与读回用。
func SupplierCostAdjustmentKindFromName(name string) (SupplierCostAdjustmentKind, error) {
	for kind := MeasurementCorrectionAdjustment; kind <= ServiceFeeCost; kind++ {
		if kind.String() == name {
			return kind, nil
		}
	}
	return SupplierCostAdjustmentKindInvalid, fmt.Errorf("%w: %q", ErrUnknownSupplierCostAdjustmentKind, name)
}

// SupplierCostAdjustmentSpec 是登记一笔的全部输入。Version 已带前缀。Basis 是承运商给的调整理由（改到多重、哪项附加费），服务费
// 是怎么算出来的（多少板、什么单价）；Original 是所凭的原件——承运商的调整通知、账单或协议；EnteredBy 是登记的人。金额必须为正：
// 这是一笔要付的钱，供应商退回来的走供应商费用贷项，不在这里记成负数。
//
// Parcels 是它落在哪几件上，Declaration 是哪一个报关批次（申报单元）——指了批次时 Parcels 由登记的编排照那一批的成员抄下。
// IncurredAt 是服务发生的时刻，只有服务费与报关费有；承运商调整照登记时刻。
type SupplierCostAdjustmentSpec struct {
	Version      SupplierCostVersionID
	Supplier     SupplierPartyReference
	Parcels      []ParcelReference
	Declaration  string
	IncurredAt   time.Time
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

// SupplierCostAdjustment 是一笔人工登记的预期成本。
type SupplierCostAdjustment struct {
	version      SupplierCostVersionID
	supplier     SupplierPartyReference
	parcels      []ParcelReference
	declaration  string
	incurredAt   time.Time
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

// RegisterSupplierCostAdjustment 登一笔。没有默认：哪家供应商、落在哪里、哪个费用项目、多少钱、凭哪份原件，都是登记的人照供应商
// 的材料填的。落在哪里按种类各有一条：承运商调整恰指一件包裹；报关费必指一个报关批次；服务费指包裹、指批次，或都不指。
func RegisterSupplierCostAdjustment(spec SupplierCostAdjustmentSpec) (SupplierCostAdjustment, error) {
	if !spec.Version.valid() || !strings.HasPrefix(spec.Version.String(), SupplierCostAdjustmentVersionPrefix) ||
		strings.TrimSpace(strings.TrimPrefix(spec.Version.String(), SupplierCostAdjustmentVersionPrefix)) == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: the version carries the %s prefix and a name", ErrInvalidSupplierCostAdjustment, SupplierCostAdjustmentVersionPrefix)
	}
	if !spec.Supplier.valid() || !spec.FeeItem.valid() {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: supplier and fee item are required", ErrInvalidSupplierCostAdjustment)
	}
	if spec.Kind.String() == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: kind is outside the closed set", ErrInvalidSupplierCostAdjustment)
	}
	parcels, err := manualCostScope(spec)
	if err != nil {
		return SupplierCostAdjustment{}, err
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
		version: spec.Version, supplier: spec.Supplier, parcels: parcels, declaration: strings.TrimSpace(spec.Declaration),
		incurredAt: utcOrZero(spec.IncurredAt), feeItem: spec.FeeItem, kind: spec.Kind,
		basis: basis, currency: spec.Currency, amountMinor: spec.AmountMinor, original: original, enteredBy: enteredBy,
		registeredAt: spec.RegisteredAt.UTC(),
	}, nil
}

// manualCostScope 核一笔落在哪里，交回去重、升序的包裹清单。
func manualCostScope(spec SupplierCostAdjustmentSpec) ([]ParcelReference, error) {
	refuse := func(why string) ([]ParcelReference, error) {
		return nil, fmt.Errorf("%w: %s", ErrInvalidSupplierCostAdjustment, why)
	}
	parcels := slices.Clone(spec.Parcels)
	for _, parcel := range parcels {
		if !parcel.valid() {
			return refuse("a parcel reference is blank")
		}
	}
	slices.SortFunc(parcels, func(left, right ParcelReference) int { return strings.Compare(left.String(), right.String()) })
	parcels = slices.Compact(parcels)
	if len(parcels) > MaxParcelsOnManualCost {
		return refuse(fmt.Sprintf("one entry covers at most %d parcels", MaxParcelsOnManualCost))
	}
	declared := strings.TrimSpace(spec.Declaration) != ""
	if spec.Kind.carrierAdjustment() {
		if len(parcels) != 1 || declared || !spec.IncurredAt.IsZero() {
			return refuse("a carrier adjustment names exactly one parcel and nothing else")
		}
		return parcels, nil
	}
	if spec.IncurredAt.IsZero() {
		return refuse("a service fee says when the service happened")
	}
	if spec.Kind == CustomsFeeCost && !declared {
		return refuse("a customs fee names its declaration")
	}
	if declared && len(parcels) == 0 {
		return refuse("the declaration carries no parcel")
	}
	return parcels, nil
}

// RehydrateSupplierCostAdjustment 还原库里的一笔调整成本。只给仓储用：它不过登记那道门（门日后收紧，已在册的要读得回），
// 只核种类在封闭集合内。withdrawal 的 WithdrawnAt 为零值即没撤过。
func RehydrateSupplierCostAdjustment(spec SupplierCostAdjustmentSpec, withdrawal SupplierCostAdjustmentWithdrawal) (SupplierCostAdjustment, error) {
	if spec.Kind.String() == "" {
		return SupplierCostAdjustment{}, fmt.Errorf("%w: kind is outside the closed set", ErrInvalidSupplierCostAdjustment)
	}
	return SupplierCostAdjustment{
		version: spec.Version, supplier: spec.Supplier, parcels: slices.Clone(spec.Parcels), declaration: spec.Declaration,
		incurredAt: utcOrZero(spec.IncurredAt), feeItem: spec.FeeItem, kind: spec.Kind,
		basis: spec.Basis, currency: spec.Currency, amountMinor: spec.AmountMinor, original: spec.Original, enteredBy: spec.EnteredBy,
		registeredAt: spec.RegisteredAt.UTC(), withdrawal: withdrawal,
	}, nil
}

func (adjustment SupplierCostAdjustment) Version() SupplierCostVersionID { return adjustment.version }
func (adjustment SupplierCostAdjustment) Supplier() SupplierPartyReference {
	return adjustment.supplier
}

// Parcels 是它落在哪几件上，按引用升序；不落在包裹上的为空。
func (adjustment SupplierCostAdjustment) Parcels() []ParcelReference {
	return slices.Clone(adjustment.parcels)
}

// Declaration 是它指的报关批次，没指为空串。
func (adjustment SupplierCostAdjustment) Declaration() string { return adjustment.declaration }

// IncurredAt 是服务发生的时刻；承运商调整没有这一格，为零值。
func (adjustment SupplierCostAdjustment) IncurredAt() time.Time { return adjustment.incurredAt }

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
	return adjustment.version == other.version && adjustment.supplier == other.supplier && slices.Equal(adjustment.parcels, other.parcels) &&
		adjustment.declaration == other.declaration && adjustment.incurredAt.Equal(other.incurredAt) &&
		adjustment.feeItem == other.feeItem && adjustment.kind == other.kind && adjustment.basis == other.basis &&
		adjustment.currency == other.currency && adjustment.amountMinor == other.amountMinor && adjustment.original == other.original
}

// Withdraw 撤下这笔：登错了包裹、金额或供应商。撤下的不再是当前有效的预期成本，账单行点名它答「不是当前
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
