package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// settlementParameterRegistrar 是结算参数在线登记口背后的那一组登记用例。装法照受控批量口 parcel-settlement-register 的
// buildRegistrar：同一组用例、同一只启用范围的门、同一批交接口——SELL 计费时点、费用项目映射、BUY 触发与实测差异采用落行时同笔交
// 「评价参数已登记」，停着的计费由它续办；结算账户与受理前估价采用各交自己那封信。这里只装参数册；运营续办另装在
// onlineEvaluationResume，资金的采用、映射与核销走运营决定口。
type settlementParameterRegistrar struct {
	accounts         *application.RegisterSettlementAccountHandler
	catalogues       *application.RegisterSettlementCatalogueHandler
	ceilings         *application.RegisterAuditEscalationCeilingHandler
	triggers         *application.RegisterBuyEvaluationTriggerHandler
	attributions     *application.RegisterChargeAttributionHandler
	arrangements     *application.RegisterStatementArrangementHandler
	moments          *application.RegisterSettlementMomentHandler
	conditions       *application.RegisterChargeConfirmationConditionHandler
	finalRates       *application.RegisterFinalOutcomeChargeRateHandler
	cycles           *application.RegisterStatementCycleHandler
	adoptions        *application.RegisterPreAcceptanceEstimateAdoptionHandler
	sellMoments      *application.RegisterSellBillingMomentAdoptionHandler
	shipmentMoments  *application.RegisterShipmentBillingMomentAdoptionHandler
	feeMappings      *application.RegisterFeeItemMappingHandler
	reweighAdoptions *application.RegisterReweighAdjustmentAdoptionHandler
	basisAdoptions   *application.RegisterOperatingBasisAdoptionHandler
	conversions      *application.RegisterOperatingConversionHandler
	feeItemRules     *application.RegisterAllocationFeeItemRuleHandler
	feeItems         *application.RegisterFeeItemHandler
	forms            *application.RegisterAllocationFormHandler
	ledgerAccounts   *application.RegisterLedgerAccountHandler
	ledgerMappings   *application.RegisterChargeCodeLedgerAccountHandler
	ledgerBooks      *application.RegisterLedgerBookHandler
	transactor       bentoapp.Transactor
}

var _ settlementhttp.ParameterRegistrar = (*settlementParameterRegistrar)(nil)

func buildSettlementParameterRegistrar(db *bentopg.DB) (*settlementParameterRegistrar, error) {
	fail := func(what string, err error) (*settlementParameterRegistrar, error) {
		return nil, fmt.Errorf("构造结算参数登记的%s：%w", what, err)
	}
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return fail("Outbox Store", err)
	}
	clock := systemClock{}
	gate, err := enablement.Gate(db)
	if err != nil {
		return fail("启用范围的门", err)
	}
	enabledCurrencies, err := sapartycommercial.NewEnabledCurrencies(gate)
	if err != nil {
		return fail("启用范围的门", err)
	}
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return fail("结算账户册", err)
	}
	accountHandoff, err := sapostgres.NewOutboxSettlementAccountRegisteredHandoff(db, outboxStore, clock)
	if err != nil {
		return fail("结算账户已登记交接口", err)
	}
	accountHandler, err := application.NewRegisterSettlementAccountHandler(accounts, accountHandoff, clock)
	if err != nil {
		return fail("结算账户登记", err)
	}
	accountHandler.WithEnabledCurrencies(enabledCurrencies)
	// 新登记的应收账户要对得上已发布的结算政策（用户 2026-12-10 定）：政策读口归参与方与商业，经适配器只读它的各版本。
	commercialCatalogue, err := pcpostgres.NewOperationsCatalogue(db)
	if err != nil {
		return fail("结算政策读口", err)
	}
	publishedPolicies, err := sapartycommercial.NewPublishedSettlementPolicies(commercialCatalogue)
	if err != nil {
		return fail("结算政策读口", err)
	}
	accountHandler.WithPublishedSettlementPolicies(publishedPolicies)
	catalogues, err := sapostgres.NewSettlementCatalogues(db)
	if err != nil {
		return fail("结算读口册", err)
	}
	catalogueHandler, err := application.NewRegisterSettlementCatalogueHandler(catalogues, catalogues, catalogues, clock)
	if err != nil {
		return fail("结算读口登记", err)
	}
	catalogueHandler.WithEnabledCurrencies(enabledCurrencies)
	ceilings, err := sapostgres.NewAuditEscalationCeilings(db)
	if err != nil {
		return fail("越权升级上限册", err)
	}
	ceilingHandler, err := application.NewRegisterAuditEscalationCeilingHandler(ceilings, clock)
	if err != nil {
		return fail("越权升级上限登记", err)
	}
	ceilingHandler.WithEnabledCurrencies(enabledCurrencies)
	parameterHandoff, err := sapostgres.NewOutboxEvaluationParameterRegisteredHandoff(db, outboxStore, clock)
	if err != nil {
		return fail("评价参数已登记交接口", err)
	}
	feeItemStore, err := sapostgres.NewFeeItems(db)
	if err != nil {
		return fail("费用项目目录", err)
	}
	feeItemHandler, err := application.NewRegisterFeeItemHandler(feeItemStore, clock)
	if err != nil {
		return fail("费用项目登记", err)
	}
	triggerStore, err := sapostgres.NewBuyEvaluationTriggers(db)
	if err != nil {
		return fail("评价请求触发册", err)
	}
	triggerHandler, err := application.NewRegisterBuyEvaluationTriggerHandler(triggerStore, feeItemStore, parameterHandoff, clock)
	if err != nil {
		return fail("评价请求触发登记", err)
	}
	attributionStore, err := sapostgres.NewChargeAttributions(db)
	if err != nil {
		return fail("归属日判定册", err)
	}
	attributionHandler, err := application.NewRegisterChargeAttributionHandler(attributionStore, feeItemStore, clock)
	if err != nil {
		return fail("归属日判定登记", err)
	}
	arrangementStore, err := sapostgres.NewStatementArrangements(db)
	if err != nil {
		return fail("对账安排册", err)
	}
	arrangementHandler, err := application.NewRegisterStatementArrangementHandler(arrangementStore, clock)
	if err != nil {
		return fail("对账安排登记", err)
	}
	momentStore, err := sapostgres.NewSettlementMoments(db)
	if err != nil {
		return fail("结算触发册", err)
	}
	momentHandler, err := application.NewRegisterSettlementMomentHandler(momentStore, clock)
	if err != nil {
		return fail("结算触发登记", err)
	}
	conditionStore, err := sapostgres.NewChargeConfirmationConditions(db)
	if err != nil {
		return fail("确认条件目录", err)
	}
	conditionHandler, err := application.NewRegisterChargeConfirmationConditionHandler(conditionStore, feeItemStore, clock)
	if err != nil {
		return fail("确认条件登记", err)
	}
	finalRateHandler, err := application.NewRegisterFinalOutcomeChargeRateHandler(conditionStore, feeItemStore, clock)
	if err != nil {
		return fail("终局计收比例登记", err)
	}
	cycleStore, err := sapostgres.NewStatementCycles(db)
	if err != nil {
		return fail("对账周期册", err)
	}
	cycleHandler, err := application.NewRegisterStatementCycleHandler(cycleStore, clock)
	if err != nil {
		return fail("对账周期登记", err)
	}
	adoptionStore, err := sapostgres.NewPreAcceptanceEstimateAdoptions(db)
	if err != nil {
		return fail("受理前估价采用册", err)
	}
	adoptionHandoff, err := sapostgres.NewOutboxPreAcceptanceEstimateAdoptionRegisteredHandoff(db, outboxStore, clock)
	if err != nil {
		return fail("受理前估价采用已登记交接口", err)
	}
	adoptionHandler, err := application.NewRegisterPreAcceptanceEstimateAdoptionHandler(adoptionStore, adoptionHandoff, clock)
	if err != nil {
		return fail("受理前估价采用登记", err)
	}
	sellMomentStore, err := sapostgres.NewSellBillingMomentAdoptions(db)
	if err != nil {
		return fail("SELL 计费时点采用册", err)
	}
	sellMomentHandler, err := application.NewRegisterSellBillingMomentAdoptionHandler(sellMomentStore, parameterHandoff, clock)
	if err != nil {
		return fail("SELL 计费时点采用登记", err)
	}
	adoptionHandler.CompareSellBillingMomentScopes(sellMomentStore)
	sellMomentHandler.CompareEstimateScopes(adoptionStore)
	shipmentMomentStore, err := sapostgres.NewShipmentBillingMomentAdoptions(db)
	if err != nil {
		return fail("委托级计费时点采用册", err)
	}
	shipmentMomentHandler, err := application.NewRegisterShipmentBillingMomentAdoptionHandler(shipmentMomentStore, clock)
	if err != nil {
		return fail("委托级计费时点采用登记", err)
	}
	shipmentMomentHandler.ComparePeerScopes(adoptionStore, sellMomentStore)
	feeItemMappingStore, err := sapostgres.NewFeeItemMappings(db)
	if err != nil {
		return fail("费用项目映射册", err)
	}
	feeItemMappingHandler, err := application.NewRegisterFeeItemMappingHandler(feeItemMappingStore, feeItemStore, parameterHandoff, clock)
	if err != nil {
		return fail("费用项目映射登记", err)
	}
	// 映射的计价那一头只收计价费用代码目录里有的码：代码只在计价一处定义，这里只选。
	pricingCodes, err := pppostgres.NewChargeCodes(db)
	if err != nil {
		return fail("计价费用代码目录", err)
	}
	pricingCodeGate, err := sapricing.NewChargeCodeCatalogueAdapter(pricingCodes)
	if err != nil {
		return fail("计价费用代码目录", err)
	}
	feeItemMappingHandler.RequireCataloguedChargeCodes(pricingCodeGate)
	ledgerAccountStore, err := sapostgres.NewLedgerAccounts(db)
	if err != nil {
		return fail("会计科目册", err)
	}
	ledgerBookStore, err := sapostgres.NewLedgerBooks(db)
	if err != nil {
		return fail("账套册", err)
	}
	voucherBatches, err := sapostgres.NewVoucherBatches(db)
	if err != nil {
		return fail("凭证批次册", err)
	}
	ledgerBookHandler, err := application.NewRegisterLedgerBookHandler(ledgerBookStore, ledgerAccountStore, voucherBatches, feeItemStore, clock)
	if err != nil {
		return fail("账套设置登记", err)
	}
	ledgerAccountHandler, err := application.NewRegisterLedgerAccountHandler(ledgerAccountStore, ledgerAccountStore, ledgerBookStore, clock)
	if err != nil {
		return fail("会计科目登记", err)
	}
	ledgerMappingHandler, err := application.NewRegisterChargeCodeLedgerAccountHandler(ledgerAccountStore, ledgerAccountStore, pricingCodeGate, clock)
	if err != nil {
		return fail("费用代码科目登记", err)
	}
	reweighAdoptionStore, err := sapostgres.NewReweighAdjustmentAdoptions(db)
	if err != nil {
		return fail("实测差异自动调整采用册", err)
	}
	reweighAdoptionHandler, err := application.NewRegisterReweighAdjustmentAdoptionHandler(reweighAdoptionStore, parameterHandoff, clock)
	if err != nil {
		return fail("实测差异自动调整采用登记", err)
	}
	basisAdoptionStore, err := sapostgres.NewOperatingBasisAdoptions(db)
	if err != nil {
		return fail("经营口径采用册", err)
	}
	basisAdoptionHandler, err := application.NewRegisterOperatingBasisAdoptionHandler(basisAdoptionStore, clock)
	if err != nil {
		return fail("经营口径采用登记", err)
	}
	conversionStore, err := sapostgres.NewOperatingConversions(db)
	if err != nil {
		return fail("经营核算换算册", err)
	}
	// 登了换算、分摊规则或分法同笔记下这一户的重算请求，由 parcel-dispatch 分批重算。
	rederiver, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return fail("直接成本毛利重算请求册", err)
	}
	conversionHandler, err := application.NewRegisterOperatingConversionHandler(conversionStore, rederiver, clock)
	if err != nil {
		return fail("经营核算换算登记", err)
	}
	feeItemRuleStore, err := sapostgres.NewAllocationFeeItemRules(db)
	if err != nil {
		return fail("费用项目分摊规则册", err)
	}
	feeItemRuleHandler, err := application.NewRegisterAllocationFeeItemRuleHandler(feeItemRuleStore, feeItemStore, rederiver, clock)
	if err != nil {
		return fail("费用项目分摊规则登记", err)
	}
	formStore, err := sapostgres.NewAllocationForms(db)
	if err != nil {
		return fail("分摊分法册", err)
	}
	formHandler, err := application.NewRegisterAllocationFormHandler(formStore, clock)
	if err != nil {
		return fail("分摊分法登记", err)
	}
	formHandler.WithRederive(rederiver)
	return &settlementParameterRegistrar{
		accounts:         accountHandler,
		catalogues:       catalogueHandler,
		ceilings:         ceilingHandler,
		triggers:         triggerHandler,
		attributions:     attributionHandler,
		arrangements:     arrangementHandler,
		moments:          momentHandler,
		conditions:       conditionHandler,
		finalRates:       finalRateHandler,
		cycles:           cycleHandler,
		adoptions:        adoptionHandler,
		sellMoments:      sellMomentHandler,
		shipmentMoments:  shipmentMomentHandler,
		feeMappings:      feeItemMappingHandler,
		reweighAdoptions: reweighAdoptionHandler,
		basisAdoptions:   basisAdoptionHandler,
		conversions:      conversionHandler,
		feeItemRules:     feeItemRuleHandler,
		feeItems:         feeItemHandler,
		ledgerAccounts:   ledgerAccountHandler,
		ledgerMappings:   ledgerMappingHandler,
		ledgerBooks:      ledgerBookHandler,
		forms:            formHandler,
		transactor:       db.Transactor(),
	}, nil
}

// parameterStep 是译装好、等进事务的一笔登记：交回这一笔的答案与它的键。
type parameterStep func(ctx context.Context, registrar *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error)

// RegisterParameter 先译装、后进事务：载荷译不出当场拒，不开事务。一次请求一笔事务，参数行与它的交接信封同生同灭。
func (registrar *settlementParameterRegistrar) RegisterParameter(ctx context.Context, registration settlementhttp.ParameterRegistration) (settlementhttp.ParameterAnswer, error) {
	step, err := parameterStepFor(registration.Kind, registration.Document)
	if err != nil {
		return settlementhttp.ParameterAnswer{}, err
	}
	var answer settlementhttp.ParameterAnswer
	err = registrar.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		answered, err := step(txCtx, registrar)
		answer = answered
		return err
	})
	if err == nil {
		return answer, nil
	}
	// 以下几格事务已回滚、什么都没落，答案按恢复动作分：先办别的事、改报文，余下是没形成答案。
	var notEnabled *application.CurrencyNotEnabledError
	var offPolicy *application.SettlementPolicyNotAcceptedError
	var uncatalogued *application.FeeItemNotCataloguedError
	var uncataloguedCode *application.PricingChargeCodeNotCataloguedError
	var accountMissing *application.LedgerAccountNotRegisteredError
	var accountRefused *application.LedgerAccountNotAcceptedError
	var accountConflict *application.LedgerAccountConflictError
	var stale *application.StaleRegistrationError
	switch {
	case errors.As(err, &accountMissing):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterTargetMissing, Detail: accountMissing.Error()}, nil
	case errors.As(err, &accountRefused):
		return settlementhttp.ParameterAnswer{
			Outcome: settlementhttp.ParameterInputNotAccepted, Detail: accountRefused.Error(), Field: accountRefused.Field(),
		}, nil
	case errors.As(err, &stale):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterConflict, Detail: stale.Error()}, nil
	case errors.As(err, &accountConflict):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterConflict, Detail: accountConflict.Error()}, nil
	case errors.As(err, &uncatalogued):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterTargetMissing, Detail: uncatalogued.Error()}, nil
	case errors.As(err, &uncataloguedCode):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterTargetMissing, Detail: uncataloguedCode.Error()}, nil
	case errors.As(err, &notEnabled):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterCurrencyDisabled, Detail: notEnabled.Error()}, nil
	case errors.As(err, &offPolicy):
		return settlementhttp.ParameterAnswer{
			Outcome: settlementhttp.ParameterInputNotAccepted, Detail: offPolicy.Cause(), Field: offPolicy.Field(),
		}, nil
	case errors.Is(err, sadomain.ErrCatalogueTargetMissing):
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterTargetMissing, Detail: "指向的结算账户还不在账户册上，先登记账户"}, nil
	case errors.Is(err, sadomain.ErrNotReceivableAccount):
		return settlementhttp.ParameterAnswer{}, settlementhttp.RejectedInput{Detail: "指向的结算账户不是本租户的应收账户"}
	case errors.Is(err, ports.ErrSettlementAccountHandoffRejected), errors.Is(err, ports.ErrPreAcceptanceEstimateAdoptionHandoffRejected):
		return settlementhttp.ParameterAnswer{}, settlementhttp.RejectedInput{Detail: fmt.Sprintf("账户标识的长度或形不收：%v", err)}
	}
	return settlementhttp.ParameterAnswer{}, err
}

func catalogueOutcome(effect ports.CatalogueRegistrationEffect, subject string) (settlementhttp.ParameterAnswer, error) {
	switch effect {
	case ports.CatalogueRegistered:
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterRegistered, Subject: subject}, nil
	case ports.CatalogueReplay:
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterAlreadyRegistered, Subject: subject}, nil
	case ports.CatalogueConflict:
		return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterConflict, Subject: subject}, nil
	}
	return settlementhttp.ParameterAnswer{}, fmt.Errorf("结算参数登记：未知应用结果 %d", effect)
}

// rejected 把译装的拒绝归「改报文」那一格，原因原样给操作者看。
func rejected(err error) error {
	return settlementhttp.RejectedInput{Detail: err.Error()}
}

// parameterStepFor 按册名译装。册名与受控批量口的命令名同词；不开在线口的册在这里认不出，答改报文。
func parameterStepFor(kind string, raw []byte) (parameterStep, error) {
	switch kind {
	case "settlement-account":
		translated, err := registrationjson.SettlementAccountFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.accounts.Register(ctx, translated)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			subject := translated.Account.ID().String()
			switch effect {
			case ports.SettlementAccountRegistered:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterRegistered, Subject: subject}, nil
			case ports.SettlementAccountReplay:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterAlreadyRegistered, Subject: subject}, nil
			case ports.SettlementAccountConflict:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterConflict, Subject: subject}, nil
			}
			return settlementhttp.ParameterAnswer{}, fmt.Errorf("结算账户登记：未知应用结果 %d", effect)
		}, nil
	case "pre-acceptance-estimate-adoption":
		translated, err := registrationjson.PreAcceptanceEstimateAdoptionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.adoptions.Register(ctx, translated)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			subject := translated.Adoption.Account().String()
			switch effect {
			case ports.PreAcceptanceEstimateAdoptionRegistered:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterRegistered, Subject: subject}, nil
			case ports.PreAcceptanceEstimateAdoptionReplay:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterAlreadyRegistered, Subject: subject}, nil
			case ports.PreAcceptanceEstimateAdoptionConflict:
				return settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterConflict, Subject: subject}, nil
			}
			return settlementhttp.ParameterAnswer{}, fmt.Errorf("受理前估价采用登记：未知应用结果 %d", effect)
		}, nil
	case "sell-billing-moment-adoption":
		translated, err := registrationjson.SellBillingMomentAdoptionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.sellMoments.Register(ctx, translated)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, translated.Adoption.Account().String())
		}, nil
	case "shipment-billing-moment-adoption":
		tenant, adoption, err := registrationjson.ShipmentBillingMomentAdoptionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.shipmentMoments.Register(ctx, tenant, adoption)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, adoption.Account().String())
		}, nil
	case "ledger-account":
		tenant, registration, err := registrationjson.LedgerAccountFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.ledgerAccounts.RegisterLedgerAccount(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Code().String())
		}, nil
	case "charge-code-ledger-account":
		tenant, mapping, err := registrationjson.ChargeCodeLedgerAccountFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.ledgerMappings.RegisterChargeCodeLedgerAccount(ctx, tenant, mapping)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, mapping.ChargeCode().String())
		}, nil
	case "ledger-book":
		tenant, book, err := registrationjson.LedgerBookFromJSON(raw)
		var unformed *sadomain.LedgerBookFieldError
		if errors.As(err, &unformed) {
			refused := settlementhttp.ParameterAnswer{
				Outcome: settlementhttp.ParameterInputNotAccepted, Detail: unformed.Error(), Field: unformed.Field(),
			}
			return func(context.Context, *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
				return refused, nil
			}, nil
		}
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.ledgerBooks.RegisterLedgerBook(ctx, tenant, book)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, book.LegalEntity().String())
		}, nil
	case "fee-item":
		tenant, registration, err := registrationjson.FeeItemFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.feeItems.RegisterFeeItem(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.FeeItem().String())
		}, nil
	case "fee-item-mapping":
		tenant, mapping, err := registrationjson.FeeItemMappingFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.feeMappings.RegisterFeeItemMapping(ctx, tenant, mapping)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, mapping.ChargeCode().String())
		}, nil
	case "supplier-audit-authority":
		tenant, registration, err := registrationjson.SupplierAuditAuthorityFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.catalogues.RegisterSupplierAuditAuthority(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Authority().Auditor().String())
		}, nil
	case "supplier-payable-account":
		tenant, registration, err := registrationjson.SupplierPayableAccountFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.catalogues.RegisterSupplierPayableAccount(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Account().String())
		}, nil
	case "audit-escalation-ceiling":
		tenant, registration, err := registrationjson.AuditEscalationCeilingFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.ceilings.RegisterAuditEscalationCeiling(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Supplier().String())
		}, nil
	case "buy-evaluation-trigger":
		tenant, registration, err := registrationjson.BuyEvaluationTriggerFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.triggers.RegisterBuyEvaluationTrigger(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Reason().String())
		}, nil
	case "charge-attribution":
		tenant, registration, err := registrationjson.ChargeAttributionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.attributions.RegisterChargeAttribution(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.FeeItem().String())
		}, nil
	case "statement-arrangement":
		tenant, arrangement, err := registrationjson.StatementArrangementFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.arrangements.RegisterStatementArrangement(ctx, tenant, arrangement)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, arrangement.Account().String())
		}, nil
	case "settlement-moment":
		tenant, moment, err := registrationjson.SettlementMomentFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.moments.RegisterSettlementMoment(ctx, tenant, moment)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, moment.String())
		}, nil
	case "charge-confirmation-condition":
		tenant, feeItem, basisKind, err := registrationjson.ChargeConfirmationConditionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.conditions.RegisterChargeConfirmationCondition(ctx, tenant, feeItem, basisKind)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, feeItem.String())
		}, nil
	case "final-outcome-charge-rate":
		tenant, rate, err := registrationjson.FinalOutcomeChargeRateFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.finalRates.RegisterFinalOutcomeChargeRate(ctx, tenant, rate)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, rate.FeeItem().String()+"/"+rate.Outcome().String())
		}, nil
	case "statement-cycle":
		tenant, cycle, err := registrationjson.StatementCycleFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.cycles.RegisterStatementCycle(ctx, tenant, cycle)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, cycle.Account().String())
		}, nil
	case "reweigh-adjustment-adoption":
		tenant, account, basis, err := registrationjson.ReweighAdjustmentAdoptionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.reweighAdoptions.RegisterReweighAdjustmentAdoption(ctx, tenant, account, basis)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, account.String())
		}, nil
	case "operating-basis-adoption":
		tenant, adoption, err := registrationjson.OperatingBasisAdoptionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.basisAdoptions.Register(ctx, tenant, adoption)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, "经营口径")
		}, nil
	case "operating-conversion":
		tenant, conversion, err := registrationjson.OperatingConversionFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.conversions.Register(ctx, tenant, conversion)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, conversion.From())
		}, nil
	case "allocation-fee-item-rule":
		tenant, feeItem, rule, err := registrationjson.AllocationFeeItemRuleFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.feeItemRules.Register(ctx, tenant, feeItem, rule)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, feeItem)
		}, nil
	case "allocation-form":
		tenant, registration, err := registrationjson.AllocationFormFromJSON(raw)
		if err != nil {
			return nil, rejected(err)
		}
		return func(ctx context.Context, r *settlementParameterRegistrar) (settlementhttp.ParameterAnswer, error) {
			effect, err := r.forms.RegisterAllocationForm(ctx, tenant, registration)
			if err != nil {
				return settlementhttp.ParameterAnswer{}, err
			}
			return catalogueOutcome(effect, registration.Rule().String())
		}, nil
	}
	return nil, settlementhttp.RejectedInput{Detail: fmt.Sprintf("kind：在线口不收 %q 这本册", kind)}
}
