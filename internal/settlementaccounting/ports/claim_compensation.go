package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// ClaimForCompensation 是结算核定赔付要读的那几样索赔事实。它们归索赔那一侧，这里只读不改。
type ClaimForCompensation struct {
	Reference         string
	Customer          string
	Kind              string
	Target            string
	Liability         domain.ClaimLiability
	ConclusionVersion int
}

// CompensationClaimView 按索赔项取回责任结论。found 为假：没有这一项。
type CompensationClaimView interface {
	LoadClaimForCompensation(
		ctx context.Context,
		tenant domain.TenantID,
		claim domain.CompensatedClaim,
	) (ClaimForCompensation, bool, error)
}

// CompensationTermsView 取这件包裹、这种索赔适用的赔付条款：接受委托时固定的那一版客户服务规则，合同版没写的行取产品版那一行。
// found 为假：固定下来的规则里没有管这种索赔的赔付条款。
type CompensationTermsView interface {
	CompensationTermsFor(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
		claimKind string,
	) (domain.CompensationTerms, bool, error)
}

// DeclaredValueAbsence 说为什么读不出一件包裹的申报货值。
type DeclaredValueAbsence string

const (
	DeclaredValueKnown DeclaredValueAbsence = ""
	// DeclaredValueNotDeclared：委托没报货物明细，或货物行缺了金额、币种、数量里的一样。
	DeclaredValueNotDeclared DeclaredValueAbsence = "NOT_DECLARED"
	// DeclaredValueNotAllocated：一票多件没报哪件装了什么，分不出这一件的。
	DeclaredValueNotAllocated DeclaredValueAbsence = "NOT_ALLOCATED"
	// DeclaredValueMixedCurrencies：这一件里的货报了几种币，合不成一个数。
	DeclaredValueMixedCurrencies DeclaredValueAbsence = "MIXED_CURRENCIES"
)

// ParcelDeclaredValueView 取一件包裹接受委托时报的货值，不看接受之后的修订。
type ParcelDeclaredValueView interface {
	LoadParcelDeclaredValue(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
	) (domain.CompensationMoney, DeclaredValueAbsence, error)
}

// CompensationWeightView 取一件包裹封顶用的重量：有实测用实测，没有用申报；都没有交零值。
type CompensationWeightView interface {
	LoadCompensationWeight(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
	) (domain.CompensationWeight, error)
}

// ParcelFreightView 取一件包裹名下没被替掉的客户费用，金额减去既有调整。
type ParcelFreightView interface {
	LoadParcelFreight(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
	) ([]domain.FreightCharge, error)
}

// ClaimCompensationSaveOutcome 是落一次核定的写入结果。
type ClaimCompensationSaveOutcome uint8

const (
	ClaimCompensationSaveOutcomeInvalid ClaimCompensationSaveOutcome = iota
	ClaimCompensationSaved
	// ClaimCompensationSequenceTaken：同一项索赔的这一次已有别人核定，什么都没写。
	ClaimCompensationSequenceTaken
)

// ClaimCompensationStore 是赔付核定册。
type ClaimCompensationStore interface {
	// ListForClaim 按先后交回一项索赔的各次核定，连同各自走到了哪。
	ListForClaim(ctx context.Context, tenant domain.TenantID, claim domain.CompensatedClaim) ([]ClaimCompensationStanding, error)
	// LockForClaim 同上，但先锁住这几行：截单把它们带上对账单、资金核到它们身上都要先取同一把锁，锁住之后读到的「给出去没有」
	// 到提交都作数。须在事务里。
	LockForClaim(ctx context.Context, tenant domain.TenantID, claim domain.CompensatedClaim) ([]ClaimCompensationStanding, error)
	// Save 写下一次核定，并记下它替掉了哪几次。
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		compensation domain.ClaimCompensation,
		superseded []domain.ClaimCompensationID,
		recordedAt time.Time,
	) (ClaimCompensationSaveOutcome, error)
}

// UnbilledCompensations 交一户还没上未作废对账单的赔付，并锁住它们到事务结束；差额为零的不交。
type UnbilledCompensations interface {
	ListUnbilledCompensations(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.SettlementAccountID,
		currency domain.CurrencyCode,
	) ([]domain.ClaimCompensation, error)
}

// CompensationProgress 是一次核定给到客户没有。
type CompensationProgress string

const (
	// CompensationAwaitingStatement：等下一张对账单带上。余额已经抵减。
	CompensationAwaitingStatement CompensationProgress = "AWAITING_STATEMENT"
	CompensationOnStatement       CompensationProgress = "ON_STATEMENT"
	CompensationAwaitingPayment   CompensationProgress = "AWAITING_PAYMENT"
	// CompensationPartlyPaid：银行流水核了一部分。
	CompensationPartlyPaid CompensationProgress = "PARTLY_PAID"
	CompensationPaid       CompensationProgress = "PAID"
	// CompensationNothingToGive：这一次没有要给的。
	CompensationNothingToGive CompensationProgress = "NOTHING_TO_GIVE"
	CompensationSuperseded    CompensationProgress = "SUPERSEDED"
)

// CompensationProgressWords 交回全部进展词，次序即筛选项的次序。
func CompensationProgressWords() []string {
	return []string{
		string(CompensationAwaitingStatement), string(CompensationOnStatement), string(CompensationAwaitingPayment),
		string(CompensationPartlyPaid), string(CompensationPaid), string(CompensationNothingToGive), string(CompensationSuperseded),
	}
}

// ClaimCompensationStanding 是一次核定与它此刻的进展。
type ClaimCompensationStanding struct {
	domain.EarlierCompensation
	Progress CompensationProgress
	// Statement 只在已上对账单时有。
	Statement    string
	PaidMinor    int64
	SupersededBy string
}

// ClaimCompensationCatalogue 上列赔付册：财务按「待付款」去付，按「待进对账单」看还欠客户哪几笔。
type ClaimCompensationCatalogue interface {
	ListClaimCompensations(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ClaimCompensationStanding], error)
}

// ClaimCompensationHandoff 在核定的同一事务里交出「这一项索赔的赔付已核定」，索赔那一侧据此把它从待核定里拿掉。
type ClaimCompensationHandoff interface {
	HandOffClaimCompensation(ctx context.Context, tenant domain.TenantID, compensation domain.ClaimCompensation, recordedAt time.Time) error
}
