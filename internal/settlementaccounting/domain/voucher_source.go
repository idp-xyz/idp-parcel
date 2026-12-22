package domain

// 每一笔要进凭证的结算事实先写成一条「来源」：它是什么、哪一天的、对哪一方、几条腿各记什么。腿上还没有科目，只说按什么找科目；
// 找科目、折本位币与合并在 ComposeVouchers。每一条来源自己借贷相等，所以怎么分批、怎么合并都不会出不平的凭证。

// VoucherSourceKind 是来源的种类，也是占用记录上的键的前半截：同一条来源没被作废的批次占着时不再出第二次。
type VoucherSourceKind string

const (
	SourceCustomerCharge         VoucherSourceKind = "CHARGE"
	SourceChargeAdjustment       VoucherSourceKind = "ADJUSTMENT"
	SourceCompensation           VoucherSourceKind = "COMPENSATION"
	SourceCompensationSuperseded VoucherSourceKind = "COMPENSATION_SUPERSEDED"
	SourceAuditedPayable         VoucherSourceKind = "PAYABLE"
	SourceSupplierCreditNote     VoucherSourceKind = "CREDIT_NOTE"
	SourceRecovery               VoucherSourceKind = "RECOVERY"
	SourceFunds                  VoucherSourceKind = "FUNDS"
	SourceApplication            VoucherSourceKind = "APPLICATION"
	SourceApplicationReversal    VoucherSourceKind = "APPLICATION_REVERSAL"
)

// VoucherKind 是这种来源进哪一种凭证。
func (kind VoucherSourceKind) VoucherKind() VoucherKind {
	switch kind {
	case SourceCustomerCharge, SourceChargeAdjustment:
		return VoucherReceivable
	case SourceCompensation, SourceCompensationSuperseded:
		return VoucherCompensation
	case SourceAuditedPayable, SourceSupplierCreditNote:
		return VoucherPayable
	case SourceRecovery:
		return VoucherRecovery
	case SourceFunds, SourceApplication, SourceApplicationReversal:
		return VoucherFunds
	}
	return ""
}

// VoucherPartySide 说往来单位在这条来源上是客户还是供应商，导出时填哪一列由它定。
type VoucherPartySide string

const (
	PartyCustomer VoucherPartySide = "CUSTOMER"
	PartySupplier VoucherPartySide = "SUPPLIER"
)

// postingLeg 是一条腿。科目三选一：按用途、按费用代码（一份评价的费用行拆开）、按费用项目。金额可以为负。
type postingLeg struct {
	debit       bool
	minor       int64
	role        PostingRole
	fundsSource string
	side        LedgerSide
	evaluation  string
	prior       string
	feeItem     string
	// codes 是这条腿只该看的费用代码：一份评价分成几笔费用时各看各的。空即看评价的全部。
	codes []string
}

// VoucherSource 是一条来源。Blocked 是读事实那一侧就知道出不了凭证的原因，空即没有。
type VoucherSource struct {
	Kind VoucherSourceKind
	// Reference 在同一种来源内唯一。
	Reference string
	// Document 是给人对账用的号：账单号、单据号、回单号。没有就留空。
	Document string
	// Date 是业务日，写成 2026-12-09。
	Date     string
	Party    string
	Side     VoucherPartySide
	Currency string
	// Minor 是这条来源的金额，冲减为负，只用来展示与核对。
	Minor   int64
	Blocked VoucherGapCause
	// group 相同的收付款来源合成一张凭证：一笔到账或付出与它的核销，对得上银行流水上的一行。
	group string
	legs  []postingLeg
}

// Key 是占用记录上的键。
func (source VoucherSource) Key() string { return string(source.Kind) + "/" + source.Reference }

// Evaluations 是拆费用代码要读的各份评价。
func (source VoucherSource) Evaluations() []string {
	var evaluations []string
	for _, leg := range source.legs {
		for _, evaluation := range []string{leg.evaluation, leg.prior} {
			if evaluation != "" {
				evaluations = append(evaluations, evaluation)
			}
		}
	}
	return evaluations
}

// ChargeVoucherSource 是一笔已确认的客户费用：借应收，贷收入，收入按评价的费用行拆到各费用代码的科目。codes 是归入这笔费用所属
// 项目的费用代码，拆的时候只看它们。
func ChargeVoucherSource(charge, date, party, currency string, minor int64, evaluation string, codes ...string) VoucherSource {
	return VoucherSource{
		Kind: SourceCustomerCharge, Reference: charge, Date: date, Party: party, Side: PartyCustomer, Currency: currency, Minor: minor,
		legs: []postingLeg{
			{debit: true, minor: minor, role: PostingReceivable},
			{minor: minor, side: LedgerSideIncome, evaluation: evaluation, codes: codes},
		},
	}
}

// AdjustmentVoucherSource 是一笔费用调整，minor 带符号：调增为正。计价纠错按新旧两份评价逐代码之差拆，prior 是它更正的那一份；
// 让利没有新评价，按原费用的构成拆，prior 留空。
func AdjustmentVoucherSource(
	adjustment, date, party, currency string, minor int64, evaluation, prior string, codes ...string,
) VoucherSource {
	source := ChargeVoucherSource(adjustment, date, party, currency, minor, evaluation, codes...)
	source.Kind = SourceChargeAdjustment
	source.legs[1].prior = prior
	return source
}

// CompensationVoucherSource 是一次赔付核定：记进对账单的冲减应收，另行付款的记应付客户赔款。minor 是这一次要给出去的，可以为负。
// superseded 为真是被改定取代的那一笔，原样冲回——取代它的那一笔带着全额再来一次。
func CompensationVoucherSource(compensation, date, party, currency string, minor int64, payout, superseded bool) VoucherSource {
	kind := SourceCompensation
	if superseded {
		kind, minor = SourceCompensationSuperseded, -minor
	}
	against := PostingReceivable
	if payout {
		against = PostingCompensationPayable
	}
	return VoucherSource{
		Kind: kind, Reference: compensation, Date: date, Party: party, Side: PartyCustomer, Currency: currency, Minor: minor,
		legs: []postingLeg{
			{debit: true, minor: minor, role: PostingCompensationExpense},
			{minor: minor, role: against},
		},
	}
}

// PayableVoucherSource 是一笔审核应付：借成本，贷应付。有评价的按费用代码拆；凭单据人工登记的预期成本没有评价，按费用项目找科目。
func PayableVoucherSource(payable, document, date, party, currency string, minor int64, evaluation, feeItem string) VoucherSource {
	return VoucherSource{
		Kind: SourceAuditedPayable, Reference: payable, Document: document, Date: date, Party: party, Side: PartySupplier,
		Currency: currency, Minor: minor,
		legs: []postingLeg{
			{debit: true, minor: minor, side: LedgerSideCost, evaluation: evaluation, feeItem: feeItem},
			{minor: minor, role: PostingPayable},
		},
	}
}

// CreditNoteVoucherSource 是供应商开来的一份贷项，冲它所贷的那笔应付：同样的分录，金额为负。
func CreditNoteVoucherSource(note, date, party, currency string, minor int64, evaluation, feeItem string) VoucherSource {
	source := PayableVoucherSource(note, "", date, party, currency, -minor, evaluation, feeItem)
	source.Kind = SourceSupplierCreditNote
	return source
}

// RecoveryVoucherSource 是责任方对一项追偿认可的金额，minor 是相对已经出过凭证的那部分变了多少。
func RecoveryVoucherSource(recovery, date, party, currency string, minor int64) VoucherSource {
	return VoucherSource{
		Kind: SourceRecovery, Reference: recovery, Date: date, Party: party, Side: PartySupplier, Currency: currency, Minor: minor,
		legs: []postingLeg{
			{debit: true, minor: minor, role: PostingRecoveryReceivable},
			{minor: minor, role: PostingRecoveryIncome},
		},
	}
}

// FundsMovement 说一笔资金进出银行的方向与它记在哪一侧。退回的方向看它落在哪一侧：退给客户的是钱出去，供应商退回来的是钱进来，
// 都记成原方向的负数。
type FundsMovement struct {
	Fact   string
	Source string
	// Inflow 为真是收款那一侧的记法（借银行、贷往来），假是付款那一侧（借往来、贷银行）。
	Inflow bool
	// Sign 是 1 或 -1，退回为 -1。
	Sign int64
}

// NewFundsMovement 按资金事实的种类与它指到哪一侧定方向。付款失败没有钱动过，答假。
func NewFundsMovement(fact, source string, kind FundsFactKind, side VoucherPartySide) (FundsMovement, bool) {
	movement := FundsMovement{Fact: fact, Source: source, Sign: 1}
	switch kind {
	case FundsReceiptConfirmed:
		movement.Inflow = true
	case FundsPaymentConfirmed:
	case FundsReturned:
		movement.Sign, movement.Inflow = -1, side == PartyCustomer
	default:
		return FundsMovement{}, false
	}
	return movement, true
}

func (movement FundsMovement) clearing(side VoucherPartySide) PostingRole {
	if side == PartyCustomer {
		return PostingAdvanceReceipt
	}
	return PostingAdvancePayment
}

// FundsVoucherSource 是一笔到账或付出：按全额记银行，对方先记预收预付，核销再从预收预付转到应收应付。更正过的事实只记与上一版的差额。
func FundsVoucherSource(movement FundsMovement, reference, date, party string, side VoucherPartySide, currency string, minor int64) VoucherSource {
	signed := minor * movement.Sign
	return VoucherSource{
		Kind: SourceFunds, Reference: reference, Document: movement.Fact, Date: date, Party: party, Side: side, Currency: currency, Minor: signed,
		group: movement.Fact,
		legs: []postingLeg{
			{debit: movement.Inflow, minor: signed, role: PostingBank, fundsSource: movement.Source},
			{debit: !movement.Inflow, minor: signed, role: movement.clearing(side)},
		},
	}
}

// ApplicationVoucherSource 是一次核销：从预收预付转到它核掉的应收、应付、赔款或追偿款。reversed 为真是撤销，原样冲回。
func ApplicationVoucherSource(
	movement FundsMovement, application, date, party string, side VoucherPartySide, currency string,
	allocations []SettlementAllocation, reversed bool,
) VoucherSource {
	kind, sign := SourceApplication, movement.Sign
	if reversed {
		kind, sign = SourceApplicationReversal, -sign
	}
	source := VoucherSource{
		Kind: kind, Reference: application, Document: movement.Fact, Date: date, Party: party, Side: side, Currency: currency,
		group: movement.Fact,
	}
	for _, allocation := range allocations {
		leg := postingLeg{debit: !movement.Inflow, minor: allocation.AmountMinor * sign, role: settlesPosting(allocation.TargetKind, side)}
		if allocation.Direction == AllocationCredit {
			source.Minor -= leg.minor
			// 从付款里扣下的追偿款记应收追偿款的贷方；贷项落在同一个应付科目上，记负数才与应付并成一行。
			if allocation.TargetKind == TargetRecoveryAcknowledgement {
				leg.debit = !leg.debit
			} else {
				leg.minor = -leg.minor
			}
		} else {
			source.Minor += leg.minor
		}
		source.legs = append(source.legs, leg)
	}
	source.legs = append(source.legs, postingLeg{debit: !movement.Inflow, minor: -source.Minor, role: movement.clearing(side)})
	return source
}

func settlesPosting(kind SettlementTargetKind, side VoucherPartySide) PostingRole {
	switch kind {
	case TargetStatement:
		return PostingReceivable
	case TargetAccount:
		if side == PartyCustomer {
			return PostingReceivable
		}
		return PostingPayable
	case TargetCustomerCompensation:
		return PostingCompensationPayable
	case TargetRecoveryAcknowledgement:
		return PostingRecoveryReceivable
	default:
		return PostingPayable
	}
}
