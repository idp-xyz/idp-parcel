package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// RecoveryForAmount 是结算核定应追偿金额要读的那几样追偿事实。它们归追偿那一侧，这里只读不改。
type RecoveryForAmount struct {
	Parcel       string
	Kind         string
	Counterparty string
	// Agreement 是凭哪一版供应商协议追，Grounds 是由人写明凭什么；至少有一样。
	Agreement   string
	Grounds     string
	LegalEntity string
	// Claim 只在这一项追偿由客户索赔引出时有。
	Claim *domain.CompensatedClaim
	// Closed：已经不追了。Accepted：对方最近一次定论是认可，全部或部分。
	Closed   bool
	Accepted bool
}

// RecoveryMatterView 按标识取回一项追偿。found 为假：没有这一项。
type RecoveryMatterView interface {
	LoadRecoveryForAmount(
		ctx context.Context,
		tenant domain.TenantID,
		matter domain.RecoveryMatterReference,
	) (RecoveryForAmount, bool, error)
}

// SupplierCompensationTermsView 取一版供应商协议里管这种索赔的赔付条款。found 为假：协议没写。
type SupplierCompensationTermsView interface {
	SupplierCompensationTermsFor(
		ctx context.Context,
		tenant domain.TenantID,
		agreement string,
		claimKind string,
	) (domain.CompensationTerms, bool, error)
}

// RecoveryAmountSaveOutcome 是落一次核定的写入结果。
type RecoveryAmountSaveOutcome uint8

const (
	RecoveryAmountSaveOutcomeInvalid RecoveryAmountSaveOutcome = iota
	RecoveryAmountSaved
	// RecoveryAmountSequenceTaken：同一项追偿的这一次已有别人核定，什么都没写。
	RecoveryAmountSequenceTaken
)

// RecoveryAmountStore 是应追偿金额的核定册，只增不改：对方认可时要说得清当时主张的是哪一次的数。
type RecoveryAmountStore interface {
	// ListRecoveryAmounts 按先后交回一项追偿的各次核定。
	ListRecoveryAmounts(ctx context.Context, tenant domain.TenantID, matter domain.RecoveryMatterReference) ([]domain.RecoveryAmount, error)
	SaveRecoveryAmount(ctx context.Context, tenant domain.TenantID, amount domain.RecoveryAmount, recordedAt time.Time) (RecoveryAmountSaveOutcome, error)
}

// RecoveryAmountHandoff 在核定的同一事务里交出「应追偿金额已核定」，追偿那一侧据此去向对方提，也据此判对方是全部认可还是部分认可。
type RecoveryAmountHandoff interface {
	HandOffRecoveryAmount(ctx context.Context, tenant domain.TenantID, amount domain.RecoveryAmount, recordedAt time.Time) error
}

// RecoveryAcknowledgementStore 是对方认可的册，一项追偿一条。
type RecoveryAcknowledgementStore interface {
	// FindRecoveryAcknowledgement 取回那一条，收回了认可的也在。
	FindRecoveryAcknowledgement(
		ctx context.Context,
		tenant domain.TenantID,
		matter domain.RecoveryMatterReference,
	) (domain.RecoveryAcknowledgement, bool, error)
	// RecordRecoveryAcknowledgement 写下对方更新的一次定论。第几次答复不比册上的新，就什么都不写，答假。
	RecordRecoveryAcknowledgement(
		ctx context.Context,
		tenant domain.TenantID,
		acknowledgement domain.RecoveryAcknowledgement,
		recordedAt time.Time,
	) (bool, error)
}

// RecoveryCollections 是资金核到追偿认可上时要多办的几件：从付款里扣要核对是同一家，收到多少要告诉追偿那一侧。都须在事务里。
type RecoveryCollections interface {
	// LockRecoveryAcknowledgement 锁住那一条认可，收回了的也锁。撤销核销没有经 LockClaimTarget，另取这把锁，在锁序里同一个位置。
	LockRecoveryAcknowledgement(ctx context.Context, tenant domain.TenantID, target domain.SettlementTargetReference) error
	// PayablesOwedToRecoveryCounterparty 说这几笔应付是不是都欠着认可赔付的那一方、也在同一个责任法人名下。
	PayablesOwedToRecoveryCounterparty(
		ctx context.Context,
		tenant domain.TenantID,
		target domain.SettlementTargetReference,
		payables []domain.SettlementTargetReference,
	) (bool, error)
	// HandOffRecoveryCollected 把这一条认可此刻一共收到多少交给追偿那一侧。cause 指名是哪一次核销或撤销改的，同一次重放是同一封。
	HandOffRecoveryCollected(ctx context.Context, tenant domain.TenantID, target domain.SettlementTargetReference, cause string, at time.Time) error
}
