package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// RecoverySaveOutcome 是保存一项追偿的结果。
type RecoverySaveOutcome uint8

const (
	RecoverySaveOutcomeInvalid RecoverySaveOutcome = iota
	RecoverySaved
	// RecoveryAlreadyOpen：同一件包裹、同一个相对方、同一种损失已经有一项没结束的。
	RecoveryAlreadyOpen
)

// RecoveryStore 存取追偿事项。Lock 在事务里锁住一项再交出，办下一步的人都走它；Save 落新的一项或新加的几笔，先前各笔不改写。
type RecoveryStore interface {
	Find(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID) (*domain.RecoveryMatter, bool, error)
	Lock(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID) (*domain.RecoveryMatter, bool, error)
	// ListOfParcel 交出一件包裹名下的全部事项，结束了的也在，先立的在前。
	ListOfParcel(ctx context.Context, tenant domain.TenantID, parcel domain.TrackedParcelReference) ([]*domain.RecoveryMatter, error)
	Open(ctx context.Context, tenant domain.TenantID, matter *domain.RecoveryMatter) (RecoverySaveOutcome, error)
	Save(ctx context.Context, tenant domain.TenantID, matter *domain.RecoveryMatter) error
}

// RecoveryIdentityFactory 签发追偿事项标识。与其余身份工厂分开，理由相同。
type RecoveryIdentityFactory interface {
	NextRecoveryMatterID(ctx context.Context) (domain.RecoveryMatterID, error)
}

// RecoverySupplier 是承运或办理过一件包裹的一个供应商，照它当时用的那一版协议分行：同一家前后用过两版协议就是两行，各按各的条款追。
// Services 是它为这件包裹做过的各次服务，按发生时刻排。
type RecoverySupplier struct {
	Supplier    string
	Agreement   string
	LegalEntity string
	Services    []RecoverySupplierService
}

// RecoverySupplierService 是一次服务；Scope 指名是哪一段运输或哪个报关批次。
type RecoverySupplierService struct {
	Scope string
	At    time.Time
}

// RecoverySupplierView 答一件包裹经过哪几家供应商的手。它们由结算那边的收费发生项认出来：为谁付钱、凭哪一版协议付，就是谁、凭哪一版
// 协议负责。
type RecoverySupplierView interface {
	SuppliersOfParcel(ctx context.Context, tenant domain.TenantID, parcel domain.TrackedParcelReference) ([]RecoverySupplier, error)
}

// SupplierClaimLimit 是一版供应商协议对一种索赔类型约定的期限。NoticeDays 为零即不用先通知。
type SupplierClaimLimit struct {
	Start      domain.RecoveryDeadlineStart
	NoticeDays int
	ClaimDays  int
	Zone       *time.Location
	CountsWhen domain.RecoveryReceipt
}

// SupplierClaimLimitView 取一版供应商协议里管这种索赔类型的期限；第二个返回值为假即协议没写。
type SupplierClaimLimitView interface {
	ClaimLimitFor(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.LiabilityBasisReference,
		kind domain.ClaimKindReference,
	) (SupplierClaimLimit, bool, error)
}

// RecoveryResponseHandoff 把对方的一次定论交给结算：认可多少由它记成要收的钱，拒赔就把先前认可的撤掉。要补材料、还在审都不交。
type RecoveryResponseHandoff interface {
	HandOffRecoveryResponse(ctx context.Context, tenant domain.TenantID, matter *domain.RecoveryMatter) error
}
