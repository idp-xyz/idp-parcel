package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// PricingDutyRuleReading 是一条职责规则在册上的样子。OnRegister 为假即未登记，其余两格无意义；RequiredGrant 零值即不要求。
type PricingDutyRuleReading struct {
	OnRegister               bool
	RequiresDistinctSubjects bool
	RequiredGrant            domain.OperatorGrant
}

// PricingDutyRulesReadback 是计价两条职责规则的读回，连同登记面可以要求的授予——页面据它摆选项，不在前端抄第二份。
type PricingDutyRulesReadback struct {
	PriceCardApproval PricingDutyRuleReading
	ReferenceReview   PricingDutyRuleReading
	HoldableGrants    []domain.OperatorGrant
}

// QueryPricingDutyRulesHandler 读本租户的价卡发布审批职责规则与参考复核职责规则。两条一起读：管它们的人在同一处登，
// 没登的那一条要在同一眼里看得出来。
type QueryPricingDutyRulesHandler struct {
	approval ports.PriceCardApprovalDutyRuleView
	review   ports.ReferenceReviewDutyRuleView
	grants   ports.HoldableOperatorGrants
}

func NewQueryPricingDutyRulesHandler(
	approval ports.PriceCardApprovalDutyRuleView,
	review ports.ReferenceReviewDutyRuleView,
	grants ports.HoldableOperatorGrants,
) (*QueryPricingDutyRulesHandler, error) {
	if approval == nil || review == nil || grants == nil {
		return nil, errors.New("parcel pricing: duty rule query needs both rule views and the holdable grants")
	}
	return &QueryPricingDutyRulesHandler{approval: approval, review: review, grants: grants}, nil
}

// Handle 册上没有不是错误：那一条的 OnRegister 为假，就是未登记。
func (handler *QueryPricingDutyRulesHandler) Handle(ctx context.Context, tenant domain.TenantID) (PricingDutyRulesReadback, error) {
	at := time.Now().UTC()
	approval, approvalFound, err := handler.approval.LoadPriceCardApprovalDutyRule(ctx, tenant, at)
	if err != nil {
		return PricingDutyRulesReadback{}, fmt.Errorf("query pricing duty rules: %w", err)
	}
	review, reviewFound, err := handler.review.LoadReferenceReviewDutyRule(ctx, tenant, at)
	if err != nil {
		return PricingDutyRulesReadback{}, fmt.Errorf("query pricing duty rules: %w", err)
	}
	readback := PricingDutyRulesReadback{
		HoldableGrants: append([]domain.OperatorGrant(nil), handler.grants.HoldableOperatorGrants()...),
	}
	if approvalFound {
		grant, _ := approval.RequiredGrant()
		readback.PriceCardApproval = PricingDutyRuleReading{
			OnRegister: true, RequiresDistinctSubjects: approval.RequiresDistinctSubjects(), RequiredGrant: grant,
		}
	}
	if reviewFound {
		grant, _ := review.RequiredGrant()
		readback.ReferenceReview = PricingDutyRuleReading{
			OnRegister: true, RequiresDistinctSubjects: review.RequiresDistinctSubjects(), RequiredGrant: grant,
		}
	}
	return readback, nil
}
