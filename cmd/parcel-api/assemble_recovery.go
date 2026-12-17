package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/directoperating"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	savisibility "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/visibilityexception"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	veidentity "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/identity"
	vepartycommercial "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/partycommercial"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	vesettlement "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/settlementaccounting"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

// recoveryDesk 把办追偿的各步各包一笔事务：事项、它名下的那一笔与交给结算的答复同生死。没办成的那几种答复照常提交，编排在那几处什么都没写。
type recoveryDesk struct {
	transactor bentoapp.Transactor
	inner      *visibilityapp.RecoveryHandler
}

var _ visibilityhttp.RecoveryDesk = recoveryDesk{}

func (desk recoveryDesk) Open(ctx context.Context, command visibilityapp.OpenRecoveryCommand) (visibilityapp.RecoveryResult, error) {
	return inRecoveryTransaction(ctx, desk.transactor, desk.inner.Open, command)
}

func (desk recoveryDesk) SetDeadline(ctx context.Context, command visibilityapp.SetRecoveryDeadlineCommand) (visibilityapp.RecoveryResult, error) {
	return inRecoveryTransaction(ctx, desk.transactor, desk.inner.SetDeadline, command)
}

func (desk recoveryDesk) RecordAction(ctx context.Context, command visibilityapp.RecordRecoveryActionCommand) (visibilityapp.RecoveryResult, error) {
	return inRecoveryTransaction(ctx, desk.transactor, desk.inner.RecordAction, command)
}

func (desk recoveryDesk) RecordResponse(ctx context.Context, command visibilityapp.RecordRecoveryResponseCommand) (visibilityapp.RecoveryResult, error) {
	return inRecoveryTransaction(ctx, desk.transactor, desk.inner.RecordResponse, command)
}

func (desk recoveryDesk) Close(ctx context.Context, command visibilityapp.CloseRecoveryCommand) (visibilityapp.RecoveryResult, error) {
	return inRecoveryTransaction(ctx, desk.transactor, desk.inner.Close, command)
}

func inRecoveryTransaction[Command any](
	ctx context.Context,
	transactor bentoapp.Transactor,
	handle func(context.Context, Command) (visibilityapp.RecoveryResult, error),
	command Command,
) (visibilityapp.RecoveryResult, error) {
	var result visibilityapp.RecoveryResult
	err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := handle(txCtx, command)
		result = handled
		return handleErr
	})
	if err != nil {
		return visibilityapp.RecoveryResult{}, err
	}
	return result, nil
}

// buildRecoveries 装追偿的办理口与查看口。经手这件包裹的供应商从收费发生项认，与经营结果读同一只；期限从出事那一次服务用的那一版
// 供应商协议上取，签收起算的与索赔读同一份签收事实。
func buildRecoveries(db *bentopg.DB) (*visibilityapp.RecoveryHandler, error) {
	fail := func(what string, err error) (*visibilityapp.RecoveryHandler, error) {
		return nil, fmt.Errorf("parcel-api: recovery %s: %w", what, err)
	}
	matters, err := vepostgres.NewRecoveries(db)
	if err != nil {
		return fail("store", err)
	}
	identities, err := veidentity.NewRecoveryMatters()
	if err != nil {
		return fail("identities", err)
	}
	accounts, err := buildCustomerTrackingViewAttributions(db)
	if err != nil {
		return nil, err
	}
	claims, err := vepostgres.NewClaims(db)
	if err != nil {
		return fail("claims", err)
	}
	facts, err := directoperating.ParcelFacts(db)
	if err != nil {
		return fail("suppliers", err)
	}
	suppliers, err := vesettlement.NewRecoverySuppliers(facts)
	if err != nil {
		return fail("suppliers", err)
	}
	agreements, err := pcpostgres.NewSupplierAgreementLiabilities(db)
	if err != nil {
		return fail("supplier agreements", err)
	}
	limits, err := vepartycommercial.NewSupplierClaimLimits(agreements)
	if err != nil {
		return fail("claim limits", err)
	}
	startFacts, err := buildClaimStartFacts(db)
	if err != nil {
		return nil, err
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return fail("outbox store", err)
	}
	settlement, err := vepostgres.NewOutboxRecoveryResponseHandoff(db, store)
	if err != nil {
		return fail("response handoff", err)
	}
	handler, err := visibilityapp.NewRecoveryHandler(visibilityapp.RecoveryDeps{
		Matters: matters, Identities: identities, Accounts: accounts, Claims: claims, Suppliers: suppliers, Limits: limits,
		StartFacts: startFacts, Settlement: settlement, Clock: systemClock{},
	})
	if err != nil {
		return fail("handler", err)
	}
	return handler, nil
}

// recoveryAmountWiring 是应追偿金额两个口的装配结果，看全貌与核定走同一只编排。
type recoveryAmountWiring struct {
	standing  settlementhttp.RecoveryAmountStandingReader
	decisions settlementhttp.RecoveryAmountDecider
}

type transactionalRecoveryAmounts struct {
	handler    *saapplication.RecoveryAmountHandler
	transactor bentoapp.Transactor
}

// DecideRecoveryAmount 包一笔事务：核定与「应追偿金额已核定」同生死。
func (amounts transactionalRecoveryAmounts) DecideRecoveryAmount(
	ctx context.Context,
	command saapplication.DecideRecoveryAmountCommand,
) (saapplication.RecoveryAmountResult, error) {
	var result saapplication.RecoveryAmountResult
	err := amounts.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		decided, decideErr := amounts.handler.Decide(txCtx, command)
		result = decided
		return decideErr
	})
	if err != nil {
		return saapplication.RecoveryAmountResult{}, err
	}
	return result, nil
}

func buildRecoveryAmounts(db *bentopg.DB) (recoveryAmountWiring, error) {
	fail := func(what string, err error) (recoveryAmountWiring, error) {
		return recoveryAmountWiring{}, fmt.Errorf("parcel-api: recovery amount %s: %w", what, err)
	}
	recoveries, err := vepostgres.NewRecoveries(db)
	if err != nil {
		return fail("recoveries", err)
	}
	matters, err := savisibility.NewRecoveriesForAmount(recoveries)
	if err != nil {
		return fail("matters", err)
	}
	suppliers, err := directoperating.ParcelFacts(db)
	if err != nil {
		return fail("suppliers", err)
	}
	agreements, err := pcpostgres.NewSupplierAgreementLiabilities(db)
	if err != nil {
		return fail("supplier agreements", err)
	}
	terms, err := sapartycommercial.NewSupplierCompensationTerms(agreements)
	if err != nil {
		return fail("terms", err)
	}
	facts, err := buildCompensationFacts(db)
	if err != nil {
		return recoveryAmountWiring{}, err
	}
	amounts, err := sapostgres.NewRecoveryAmounts(db)
	if err != nil {
		return fail("store", err)
	}
	compensations, err := sapostgres.NewClaimCompensations(db)
	if err != nil {
		return fail("claim compensations", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return fail("outbox store", err)
	}
	handoff, err := sapostgres.NewOutboxRecoveryHandoff(db, store)
	if err != nil {
		return fail("handoff", err)
	}
	handler, err := saapplication.NewRecoveryAmountHandler(saapplication.RecoveryAmountDeps{
		Matters: matters, Suppliers: suppliers, Terms: terms, DeclaredValues: facts.declaredValues, Weights: facts.weights,
		Conversions: facts.conversions, Rates: facts.rates, Amounts: amounts, Compensations: compensations,
		Downstream: handoff, Clock: systemClock{},
	})
	if err != nil {
		return fail("handler", err)
	}
	return recoveryAmountWiring{
		standing:  handler,
		decisions: transactionalRecoveryAmounts{handler: handler, transactor: db.Transactor()},
	}, nil
}
