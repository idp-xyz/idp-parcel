package domain

import "errors"

var (
	// ErrInvalidSelfPerformance：自营声明的输入不成形（段没成立、依据空白、声明人缺席）。
	ErrInvalidSelfPerformance = errors.New("transport fulfillment: invalid segment self-performance declaration")
	// ErrInvalidSelfPerformanceWithdrawal：解除自营声明的输入不成形（代次不从 1 数起、解除人缺席）。
	ErrInvalidSelfPerformanceWithdrawal = errors.New("transport fulfillment: invalid segment self-performance withdrawal")
)

// SegmentSelfPerformance 是「本段由本公司自营」这一声明：运营声明一个在册的实际履约段由租户自己的人与车完成，没有外部服务方，
// 也就没有供应商成本可等。
//
// 它与采用委托同是逐段的运营声明，不推导：没有采用的段不读作自营（自营与外包不由委托有无推断），承运商判断为自营法人也不替
// 运营作这一声明——判断说的是谁在承运，声明说的是这一段的成本从哪里来，后者要有人对它负责、写下依据。一段此刻要么采用一份
// 委托、要么声明自营、要么两者都没有；两者互斥由编排在同一把锁下判，不在这里。
//
// 声明之后不改；指错了经解除，解除另成一份事实，解除之后同一段可以再声明（下一代）或改为采用委托。自营之下不形成任何发生项，
// 所以解除不像解除采用那样被已形成的发生项挡住。
type SegmentSelfPerformance struct {
	tenantID   TenantID
	segment    FulfillmentSegmentReference
	basis      requiredValue
	declaredBy RegistrantReference
}

// DeclareSegmentSelfPerformance 判一次自营声明。段须已成立：没有控制事实立起的段，谁在履约无从谈起。依据必填——它是这一段为什么
// 不会有供应商成本的唯一说法，结算据声明把这一段当作成本已齐。
func DeclareSegmentSelfPerformance(segment ActualFulfillmentSegment, basis string, by RegistrantReference) (SegmentSelfPerformance, error) {
	reason, err := newRequiredValue("self-performance basis", basis)
	if err != nil || !segment.tenantID.valid() || !segment.segment.valid() || !segment.Established() || !by.valid() {
		return SegmentSelfPerformance{}, ErrInvalidSelfPerformance
	}
	return SegmentSelfPerformance{tenantID: segment.tenantID, segment: segment.segment, basis: reason, declaredBy: by}, nil
}

func (declaration SegmentSelfPerformance) TenantID() TenantID { return declaration.tenantID }

func (declaration SegmentSelfPerformance) Segment() FulfillmentSegmentReference {
	return declaration.segment
}

// Basis 是声明人写下的依据原话。
func (declaration SegmentSelfPerformance) Basis() string { return declaration.basis.String() }

// DeclaredBy 是作出声明的操作者，写成「发行方#sub」。
func (declaration SegmentSelfPerformance) DeclaredBy() RegistrantReference {
	return declaration.declaredBy
}

// RehydrateSegmentSelfPerformanceSpec 是声明行在库里的样子。
type RehydrateSegmentSelfPerformanceSpec struct {
	TenantID   TenantID
	Segment    FulfillmentSegmentReference
	Basis      string
	DeclaredBy RegistrantReference
}

// RehydrateSegmentSelfPerformance 只验各格成形，不重判段成立：那是声明当时对着段判过的，行里没有段可以再对一遍。
func RehydrateSegmentSelfPerformance(spec RehydrateSegmentSelfPerformanceSpec) (SegmentSelfPerformance, error) {
	reason, err := newRequiredValue("self-performance basis", spec.Basis)
	if err != nil || !spec.TenantID.valid() || !spec.Segment.valid() || !spec.DeclaredBy.valid() {
		return SegmentSelfPerformance{}, ErrInvalidSelfPerformance
	}
	return SegmentSelfPerformance{tenantID: spec.TenantID, segment: spec.Segment, basis: reason, declaredBy: spec.DeclaredBy}, nil
}

// SegmentSelfPerformanceWithdrawal 是对一段的一代自营声明的一次解除：解的是哪一代、谁解的。
type SegmentSelfPerformanceWithdrawal struct {
	tenantID    TenantID
	segment     FulfillmentSegmentReference
	generation  int
	withdrawnBy RegistrantReference
}

// WithdrawSegmentSelfPerformance 判一次解除。代次由编排对着册上的当前那一代核过；这里只拒不成形的输入。
func WithdrawSegmentSelfPerformance(
	declaration SegmentSelfPerformance,
	generation int,
	by RegistrantReference,
) (SegmentSelfPerformanceWithdrawal, error) {
	if !declaration.tenantID.valid() || !declaration.segment.valid() || generation < 1 || !by.valid() {
		return SegmentSelfPerformanceWithdrawal{}, ErrInvalidSelfPerformanceWithdrawal
	}
	return SegmentSelfPerformanceWithdrawal{
		tenantID: declaration.tenantID, segment: declaration.segment, generation: generation, withdrawnBy: by,
	}, nil
}

func (withdrawal SegmentSelfPerformanceWithdrawal) TenantID() TenantID { return withdrawal.tenantID }

func (withdrawal SegmentSelfPerformanceWithdrawal) Segment() FulfillmentSegmentReference {
	return withdrawal.segment
}

// Generation 是被解除的那一代声明。
func (withdrawal SegmentSelfPerformanceWithdrawal) Generation() int { return withdrawal.generation }

// WithdrawnBy 是作出解除决定的操作者，写成「发行方#sub」。
func (withdrawal SegmentSelfPerformanceWithdrawal) WithdrawnBy() RegistrantReference {
	return withdrawal.withdrawnBy
}

// RehydrateSegmentSelfPerformanceWithdrawal 只验各格成形。
func RehydrateSegmentSelfPerformanceWithdrawal(
	tenant TenantID,
	segment FulfillmentSegmentReference,
	generation int,
	by RegistrantReference,
) (SegmentSelfPerformanceWithdrawal, error) {
	if !tenant.valid() || !segment.valid() || generation < 1 || !by.valid() {
		return SegmentSelfPerformanceWithdrawal{}, ErrInvalidSelfPerformanceWithdrawal
	}
	return SegmentSelfPerformanceWithdrawal{tenantID: tenant, segment: segment, generation: generation, withdrawnBy: by}, nil
}

// CanonicalizeSegmentSelfPerformancePayload 定形「本段由本公司自营」，供同一段再来时分已有声明与声明冲突。段是键，不进摘要；
// 声明人不进：另一位操作者原样重交仍是同一个决定（ADR-0303 的操作证据只进审计）。进摘要的只有依据原话。
func CanonicalizeSegmentSelfPerformancePayload(basis string) (string, error) {
	_, digest, err := marshalPayload(struct {
		Canonicalization string `json:"canonicalization"`
		Face             string `json:"face"`
		Basis            string `json:"basis"`
	}{
		Canonicalization: payloadCanonicalizationVersion,
		Face:             "DECLARE_SEGMENT_SELF_PERFORMANCE",
		Basis:            basis,
	})
	return digest, err
}
