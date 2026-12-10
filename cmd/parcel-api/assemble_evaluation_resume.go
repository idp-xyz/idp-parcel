package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	saidentity "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/identity"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// onlineEvaluationResume 是运营续办在线口背后的那一笔（ADR-0229 决定六）：译装同受控批量口 parcel-settlement-register
// evaluation-resume，一次续办一笔事务，某一件未决整笔回滚——已续办的那几件随之撤回，同一个续办引用再交时再办，不留半份。
type onlineEvaluationResume struct {
	handler    *application.OperatorResumeEvaluationHandler
	transactor bentoapp.Transactor
}

var _ settlementhttp.EvaluationResumer = onlineEvaluationResume{}

func (resume onlineEvaluationResume) ResumeEvaluation(ctx context.Context, request settlementhttp.EvaluationResumeRequest) (settlementhttp.EvaluationResumeAnswer, error) {
	command, err := registrationjson.EvaluationResumeFromJSON(request.Document)
	if err != nil {
		return settlementhttp.EvaluationResumeAnswer{}, settlementhttp.RejectedInput{Detail: err.Error()}
	}
	var result application.OperatorResumeEvaluationResult
	err = resume.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		answered, err := resume.handler.Handle(txCtx, command)
		if err != nil {
			return err
		}
		result = answered
		if answered.Outcome == application.OperatorResumeEvaluationUndecided {
			return settlementhttp.ErrEvaluationResumeUndecided
		}
		return nil
	})
	if err != nil {
		return settlementhttp.EvaluationResumeAnswer{}, err
	}
	switch result.Outcome {
	case application.OperatorResumeEvaluationNotAccepted:
		return settlementhttp.EvaluationResumeAnswer{}, nil
	case application.OperatorResumeEvaluationDone:
		answer := settlementhttp.EvaluationResumeAnswer{Accepted: true}
		for _, item := range result.Items {
			resumed := settlementhttp.ResumedEvaluation{
				Kind:   item.Item.Kind.String(),
				Cause:  item.Item.Cause.String(),
				Result: item.Result.Outcome().String(),
			}
			if id := item.Result.SellRequest().String(); id != "" {
				resumed.Request = id
			}
			if id := item.Result.BuyRequest().String(); id != "" {
				resumed.Request = id
			}
			if cause, stalled := item.Result.StopCause(); stalled {
				resumed.StillStalledOn = cause.String()
			}
			answer.Items = append(answer.Items, resumed)
		}
		return answer, nil
	default:
		return settlementhttp.EvaluationResumeAnswer{}, fmt.Errorf("运营续办：未知应用结果 %d", result.Outcome)
	}
}

func buildOnlineEvaluationResume(db *bentopg.DB) (onlineEvaluationResume, error) {
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return onlineEvaluationResume{}, fmt.Errorf("构造运营续办的 Outbox Store：%w", err)
	}
	handler, err := buildEvaluationResume(db, outboxStore)
	if err != nil {
		return onlineEvaluationResume{}, err
	}
	return onlineEvaluationResume{handler: handler, transactor: db.Transactor()}, nil
}

// buildEvaluationResume 装运营续办编排，装法与受控批量口 parcel-settlement-register 的同名函数逐件相同（两个进程各装各的，
// cmd 之间不互相引用）：两只发起编排（重跑发起停办）与两本请求册的整套写口（起下一代）都接真册与真 Outbox 适配器。
func buildEvaluationResume(db *bentopg.DB, outboxStore *outbox.Store) (*application.OperatorResumeEvaluationHandler, error) {
	clock := systemClock{}
	stalls, err := sapostgres.NewEvaluationResumptions(db)
	if err != nil {
		return nil, fmt.Errorf("构造评价续办队列：%w", err)
	}
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("构造包裹商业解析来源：%w", err)
	}
	resolutions, err := saparcelshipment.NewParcelCommercialResolutions(shipments)
	if err != nil {
		return nil, fmt.Errorf("构造包裹商业解析：%w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, fmt.Errorf("构造商业闭包：%w", err)
	}
	terms, err := sapartycommercial.NewAdoptedSettlementTerms(closures)
	if err != nil {
		return nil, fmt.Errorf("构造结算政策读口：%w", err)
	}
	sellPriceRows, err := pcpostgres.NewContractSellPriceArrangements(db)
	if err != nil {
		return nil, fmt.Errorf("构造销售价格约定读口：%w", err)
	}
	sellPrices, err := sapartycommercial.NewAdoptedSellPriceArrangement(closures, sellPriceRows)
	if err != nil {
		return nil, fmt.Errorf("构造销售价格约定适配器：%w", err)
	}
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return nil, fmt.Errorf("构造结算账户册：%w", err)
	}
	moments, err := sapostgres.NewSellBillingMomentAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("构造 SELL 计费时点采用册：%w", err)
	}
	sellRequests, err := sapostgres.NewSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("构造 SELL 评价请求册：%w", err)
	}
	sellIdentities, err := saidentity.NewSellEvaluationRequestIdentities()
	if err != nil {
		return nil, fmt.Errorf("构造 SELL 请求铸造口：%w", err)
	}
	sellHandoff, err := sapostgres.NewOutboxSellEvaluationRequestHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("构造 SELL 请求交接口：%w", err)
	}
	sellMoments, err := application.NewRequestSellEvaluationOnParcelMomentHandler(application.RequestSellEvaluationOnParcelMomentDeps{
		Resolutions: resolutions, Terms: terms, Accounts: accounts, Adoptions: moments,
		Registry: sellRequests, Identity: sellIdentities, Downstream: sellHandoff, Stalls: stalls, Clock: clock,
		SellPrices: sellPrices,
	})
	if err != nil {
		return nil, fmt.Errorf("构造 SELL 发起编排：%w", err)
	}
	buyRequests, err := sapostgres.NewEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 评价请求册：%w", err)
	}
	buyIdentities, err := saidentity.NewEvaluationRequestIdentities()
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 请求铸造口：%w", err)
	}
	buyHandoff, err := sapostgres.NewOutboxEvaluationRequestHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 请求交接口：%w", err)
	}
	buyRequester, err := application.NewRequestBuyEvaluationHandler(application.RequestBuyEvaluationDeps{
		Registry: buyRequests, Identity: buyIdentities, Downstream: buyHandoff, Clock: clock,
	})
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 请求编排：%w", err)
	}
	triggers, err := sapostgres.NewBuyEvaluationTriggers(db)
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 触发册：%w", err)
	}
	agreementScopes, err := pcpostgres.NewSupplierAgreementScopes(db)
	if err != nil {
		return nil, fmt.Errorf("构造协议范围读口：%w", err)
	}
	scopes, err := sapartycommercial.NewSupplierAgreementScope(agreementScopes)
	if err != nil {
		return nil, fmt.Errorf("构造协议范围：%w", err)
	}
	agreementPlans, err := pcpostgres.NewSupplierAgreementPurchasePlanReads(db)
	if err != nil {
		return nil, fmt.Errorf("构造协议约定价卡读口：%w", err)
	}
	cards, err := sapartycommercial.NewSupplierAgreementCards(agreementPlans)
	if err != nil {
		return nil, fmt.Errorf("构造协议约定价卡：%w", err)
	}
	buyOccurrences, err := application.NewTriggerBuyEvaluationOnOccurrenceFormedHandler(application.TriggerBuyEvaluationOnOccurrenceFormedDeps{
		Triggers: triggers, Agreements: scopes, Requests: buyRequester, Stalls: stalls, Clock: clock, Cards: cards,
	})
	if err != nil {
		return nil, fmt.Errorf("构造 BUY 发起编排：%w", err)
	}
	resumer, err := application.NewResumeStalledEvaluationHandler(application.ResumeStalledEvaluationDeps{
		SellStalls: stalls, BuyStalls: stalls, SellMoments: sellMoments, BuyOccurrences: buyOccurrences,
		SellRequests: sellRequests, SellSuccessors: sellRequests, SellRegistry: sellRequests,
		SellIdentity: sellIdentities, SellHandoff: sellHandoff,
		BuyRequests: buyRequests, BuySuccessors: buyRequests, BuyRegistry: buyRequests,
		BuyIdentity: buyIdentities, BuyHandoff: buyHandoff, Clock: clock,
	})
	if err != nil {
		return nil, fmt.Errorf("构造续办编排：%w", err)
	}
	handler, err := application.NewOperatorResumeEvaluationHandler(stalls, resumer)
	if err != nil {
		return nil, fmt.Errorf("构造运营续办口：%w", err)
	}
	return handler, nil
}
