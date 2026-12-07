package main

import (
	"context"
	"errors"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	ppaccess "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/accessidentity"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// pricingDutyRulesWiring 是计价两条职责规则三行的依赖。Intake 是操作者接入管理面，由本特性从生产铸造器自建，不经
// endpointChannels；装配测试的占位是未配置那一只。
type pricingDutyRulesWiring struct {
	administrationRead     pricinghttp.DutyRuleQueryIntake
	administrationApproval pricinghttp.PriceCardApprovalDutyRuleRegistrationIntake
	administrationReview   pricinghttp.ReferenceReviewDutyRuleRegistrationIntake
	approval               pricinghttp.PriceCardApprovalDutyRuleRegistrar
	review                 pricinghttp.ReferenceReviewDutyRuleRegistrar
	rules                  pricinghttp.PricingDutyRulesReader
}

// pricingInTransaction 一笔登记一笔事务：插入与撞键读回看同一份快照。
func pricingInTransaction[T any](ctx context.Context, transactor bentoapp.Transactor, work func(context.Context) (T, error)) (T, error) {
	var result T
	err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, err := work(txCtx)
		if err != nil {
			return err
		}
		result = handled
		return nil
	})
	return result, err
}

type transactionalPriceCardApprovalDutyRuleRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterPriceCardApprovalDutyRuleHandler
}

func (registration transactionalPriceCardApprovalDutyRuleRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterPriceCardApprovalDutyRuleCommand,
) (pricingapp.RegisterPriceCardApprovalDutyRuleOutcome, error) {
	return pricingInTransaction(ctx, registration.transactor,
		func(txCtx context.Context) (pricingapp.RegisterPriceCardApprovalDutyRuleOutcome, error) {
			return registration.inner.Handle(txCtx, command)
		})
}

type transactionalReferenceReviewDutyRuleRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterReferenceReviewDutyRuleHandler
}

func (registration transactionalReferenceReviewDutyRuleRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterReferenceReviewDutyRuleCommand,
) (pricingapp.RegisterReferenceReviewDutyRuleOutcome, error) {
	return pricingInTransaction(ctx, registration.transactor,
		func(txCtx context.Context) (pricingapp.RegisterReferenceReviewDutyRuleOutcome, error) {
			return registration.inner.Handle(txCtx, command)
		})
}

func init() {
	registerEndpoints(endpointFeature[pricingDutyRulesWiring]{
		lines: map[string]endpointLine{
			"/pricing-duty-rules-administration":                   {method: http.MethodGet, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/pricing-price-card-approval-duty-rule-registrations": {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
			"/pricing-reference-review-duty-rule-registrations":    {method: http.MethodPost, face: operatorAccessAdministrationFace(), ownIntake: true},
		},
		build: buildPricingDutyRules,
		mount: func(_ endpointChannels, wiring pricingDutyRulesWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 两条规则约束的都是持登记册配置写的人，登记与读回都挂操作者接入管理，判据同商业的审批职责规则。
				{Pattern: "/pricing-duty-rules-administration", Handler: pricinghttp.NewQueryPricingDutyRulesEndpoint(wiring.administrationRead, wiring.rules)},
				{Pattern: "/pricing-price-card-approval-duty-rule-registrations", Handler: pricinghttp.NewRegisterPriceCardApprovalDutyRuleEndpoint(wiring.administrationApproval, wiring.approval)},
				{Pattern: "/pricing-reference-review-duty-rule-registrations", Handler: pricinghttp.NewRegisterReferenceReviewDutyRuleEndpoint(wiring.administrationReview, wiring.review)},
			}
		},
	})
}

func buildPricingDutyRules(sources endpointSources) (pricingDutyRulesWiring, error) {
	none := pricingDutyRulesWiring{}
	if sources.db == nil || sources.operatorMinter == nil {
		return none, errors.New("pricing duty rule administration needs a db and an operator minter")
	}
	authenticator, err := ppaccess.NewOperatorAccessAdministrationAuthenticator(sources.operatorMinter)
	if err != nil {
		return none, err
	}
	administration, err := pricinghttp.NewDutyRuleAdministrationIntake(authenticator)
	if err != nil {
		return none, err
	}
	approvalRules, err := pppostgres.NewPriceCardApprovalDutyRules(sources.db)
	if err != nil {
		return none, err
	}
	reviewRules, err := pppostgres.NewReferenceReviewDutyRules(sources.db)
	if err != nil {
		return none, err
	}
	grants := ppaccess.HoldableOperatorGrants{}
	approval, err := pricingapp.NewRegisterPriceCardApprovalDutyRuleHandler(approvalRules, grants)
	if err != nil {
		return none, err
	}
	review, err := pricingapp.NewRegisterReferenceReviewDutyRuleHandler(reviewRules, grants)
	if err != nil {
		return none, err
	}
	query, err := pricingapp.NewQueryPricingDutyRulesHandler(approvalRules, reviewRules, grants)
	if err != nil {
		return none, err
	}
	transactor := sources.db.Transactor()
	return pricingDutyRulesWiring{
		administrationRead:     administration,
		administrationApproval: administration,
		administrationReview:   administration,
		approval:               transactionalPriceCardApprovalDutyRuleRegistration{transactor: transactor, inner: approval},
		review:                 transactionalReferenceReviewDutyRuleRegistration{transactor: transactor, inner: review},
		rules:                  query,
	}, nil
}
