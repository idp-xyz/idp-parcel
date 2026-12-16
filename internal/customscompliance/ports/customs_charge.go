package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// DeclarationHandlingRegister 存取一个申报单元由谁报关的陈述（domain.DeclarationHandling）。陈述按序号追加，没有改旧行的口。
type DeclarationHandlingRegister interface {
	// LockDeclarationUnit 从这一刻起到事务结束，把同一申报单元上的改陈述与判报关费挡成一条队：放行到达与改写谁报关会同时落在
	// 一个单元上，不排队时两边各凭旧样子判，会留下一条没人要的发生项，或把该有的那条漏掉。
	LockDeclarationUnit(ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID) error
	CurrentDeclarationHandling(
		ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
	) (domain.DeclarationHandling, bool, error)
	AppendDeclarationHandling(ctx context.Context, handling domain.DeclarationHandling) error
}

// CustomsChargeJudgement 是最近一次判一个申报单元报关费的答复：为什么有、为什么没有。成本只认发生项，不从这里来；结算拿它判一件
// 已放行的包裹报关费说清了没有——没说清就不出毛利，不当零。
type CustomsChargeJudgement struct {
	TenantID domain.TenantID
	Unit     domain.DeclarationUnitID
	Standing domain.CustomsChargeStanding
	// Agreement 是判的时候用的那一版协议（「对象/版本」），没问到协议或没有在用的版本时为空。
	Agreement string
	// Release 是判的时候认的那一份全部放行，还没放行时为空。
	Release  string
	JudgedAt time.Time
}

// CustomsChargeRegister 存取报关收费发生项的各版与最近一次判断。
type CustomsChargeRegister interface {
	// ListCustomsChargeHeads 交回一个申报单元上每条发生项的链头，失效的也在内。
	ListCustomsChargeHeads(
		ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
	) ([]domain.CustomsChargeOccurrence, error)
	AppendCustomsCharge(ctx context.Context, occurrence domain.CustomsChargeOccurrence, recordedAt time.Time) error
	// LastCustomsChargeJudgement 交回这个单元上一次的判断。
	LastCustomsChargeJudgement(
		ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
	) (CustomsChargeJudgement, bool, error)
	// RecordCustomsChargeJudgement 覆盖这个单元上一次的判断。
	RecordCustomsChargeJudgement(ctx context.Context, judgement CustomsChargeJudgement) error
}

// CustomsChargeKey 指名一条报关收费发生项的一个版本。
type CustomsChargeKey struct {
	TenantID  domain.TenantID
	Reference domain.CustomsChargeReference
	Version   domain.CustomsChargeVersion
}

// CustomsChargeView 按键读回一版，供持引用的上下文（结算的采购评价、计价的成员）用；只读，不带写口。
type CustomsChargeView interface {
	FindCustomsCharge(ctx context.Context, key CustomsChargeKey) (domain.CustomsChargeOccurrence, bool, error)
}

// CustomsChargesCarryingParcel 列出成员里有这一件、仍有效的各版发生项。计价重量变了要按新重量另起采购评价时，凭它找报关费那几条。
type CustomsChargesCarryingParcel interface {
	ListCustomsChargesCarrying(
		ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelReference,
	) ([]CustomsChargeKey, error)
}

// CustomsChargeHandoff 把引用式意图与它说的那件事同事务交给下游：长出一版发生项，或判断换了答案。后者也要交——改成自己报关、
// 协议没写报关怎么收费都不长发生项，下游却要重算载着的那几件。
type CustomsChargeHandoff interface {
	HandOffCustomsCharge(ctx context.Context, occurrence domain.CustomsChargeOccurrence) error
	HandOffCustomsChargeJudged(ctx context.Context, judgement CustomsChargeJudgement) error
}

// BrokerAgreementStanding 是一份协议在某一刻的状态，按续办分三格：用得上；没有在用的版本，要去发版或改指；两版同时在用，
// 要去收尾一版。
type BrokerAgreementStanding uint8

const (
	BrokerAgreementStandingInvalid BrokerAgreementStanding = iota
	BrokerAgreementInForce
	BrokerAgreementNoneInForce
	BrokerAgreementConflicting
)

// BrokerAgreementTerms 是协议在所问时刻的答复。后四格只在 BrokerAgreementInForce 时有值。
type BrokerAgreementTerms struct {
	Standing    BrokerAgreementStanding
	Snapshot    string
	Supplier    string
	LegalEntity string
	// Declared 为假即这一版没写报关怎么收费；写了「不收费」时 Declared 为真而 Form 为零值。
	Declared bool
	Form     domain.CustomsChargeForm
}

// BrokerAgreementSource 问一份供应商协议在 at 这一刻用的是哪一版、报关怎么收费。哪一版算在用、怎么折收尾与区间更正只在协议
// 的所有者那一处定，本上下文不另写判据。读不动与答复译不过去走 error。
type BrokerAgreementSource interface {
	LoadBrokerAgreementAt(
		ctx context.Context, tenant domain.TenantID, agreement domain.BrokerAgreementReference, at time.Time,
	) (BrokerAgreementTerms, error)
}
