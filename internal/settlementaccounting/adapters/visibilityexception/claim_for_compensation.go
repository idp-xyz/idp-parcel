// Package visibilityexception 是 settlement-accounting 对 visibility-exception 的消费侧适配器（ADR-0025：只有本包可以同时导入
// 两个上下文；适配器只翻译不判断）。它只读索赔项与它的责任结论：能不能赔归索赔那一侧，赔多少归结算。
package visibilityexception

import (
	"context"
	"errors"
	"fmt"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// ErrUntranslatableAnswer 表示索赔那一侧交出了本适配器词汇表之外的内容。它是编程错误，不是业务答案。
var ErrUntranslatableAnswer = errors.New("settlement accounting visibilityexception adapter: untranslatable answer")

// ClaimSource 是向索赔那一侧取一项索赔的窄口；真实装配交给它的 adapters/postgres.Claims。只声明读的这一个方法。
type ClaimSource interface {
	FindByBatchItem(
		ctx context.Context,
		tenant vedomain.TenantID,
		batch vedomain.ClaimBatchReference,
		item vedomain.ClaimItemID,
	) (*vedomain.ClaimItem, bool, error)
}

// ClaimsForCompensation 实现 saports.CompensationClaimView。
type ClaimsForCompensation struct {
	claims ClaimSource
}

func NewClaimsForCompensation(claims ClaimSource) (*ClaimsForCompensation, error) {
	if claims == nil {
		return nil, fmt.Errorf("settlement accounting visibilityexception adapter: claim source is nil")
	}
	return &ClaimsForCompensation{claims: claims}, nil
}

var _ saports.CompensationClaimView = (*ClaimsForCompensation)(nil)

func (view *ClaimsForCompensation) LoadClaimForCompensation(
	ctx context.Context,
	tenant sadomain.TenantID,
	claim sadomain.CompensatedClaim,
) (saports.ClaimForCompensation, bool, error) {
	none := saports.ClaimForCompensation{}
	veTenant, err := vedomain.NewTenantID(tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	batch, err := vedomain.NewClaimBatchReference(claim.Batch())
	if err != nil {
		return none, false, fmt.Errorf("%w: claim batch: %v", ErrUntranslatableAnswer, err)
	}
	item, err := vedomain.NewClaimItemID(claim.Item())
	if err != nil {
		return none, false, fmt.Errorf("%w: claim item: %v", ErrUntranslatableAnswer, err)
	}
	found, present, err := view.claims.FindByBatchItem(ctx, veTenant, batch, item)
	if err != nil {
		return none, false, fmt.Errorf("load claim for compensation: %w", err)
	}
	if !present {
		return none, false, nil
	}
	liability, err := liabilityOf(found)
	if err != nil {
		return none, false, err
	}
	// 没取到单据号的旧单或时区未配置的单，拿索赔项标识当称呼，页面上总得有一个能指认它的词。
	reference, numbered := found.DocumentNumber().Number()
	if !numbered {
		reference = found.ID().String()
	}
	return saports.ClaimForCompensation{
		Reference:         reference,
		Customer:          found.Customer().String(),
		Kind:              found.Kind().String(),
		Target:            found.Target().String(),
		Liability:         liability,
		ConclusionVersion: found.ConclusionVersion(),
	}, true, nil
}

// liabilityOf 全部成立与部分成立都可以赔：部分成立时少赔多少由核定的人在货损里体现，结算不拿一个比例去折。
func liabilityOf(claim *vedomain.ClaimItem) (sadomain.ClaimLiability, error) {
	conclusion, concluded := claim.Conclusion()
	if !concluded {
		return sadomain.ClaimLiabilityPending, nil
	}
	switch conclusion {
	case vedomain.LiabilityFullyEstablished, vedomain.LiabilityPartiallyEstablished:
		return sadomain.ClaimLiabilityEstablished, nil
	case vedomain.LiabilityNotEstablished:
		return sadomain.ClaimLiabilityNotEstablished, nil
	case vedomain.LiabilityUndeterminable:
		return sadomain.ClaimLiabilityUndeterminable, nil
	default:
		return sadomain.ClaimLiabilityPending, fmt.Errorf("%w: liability conclusion %d", ErrUntranslatableAnswer, conclusion)
	}
}
