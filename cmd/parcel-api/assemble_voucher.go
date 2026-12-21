package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// voucherWiring 是记账凭证各口的装配结果，只读与决定走同一只编排。
type voucherWiring struct {
	books     settlementhttp.LedgerBookReader
	batches   settlementhttp.VoucherBatchReader
	desk      settlementhttp.VoucherDesk
	decisions settlementhttp.VoucherDecider
}

// transactionalVouchers 给每个决定包一笔事务：一批凭证、它占的来源与它的经过同生死。
type transactionalVouchers struct {
	handler    *saapplication.VoucherHandler
	transactor bentoapp.Transactor
}

var _ settlementhttp.VoucherDecider = transactionalVouchers{}

func (vouchers transactionalVouchers) Generate(
	ctx context.Context, command saapplication.GenerateVouchersCommand,
) (saapplication.GenerateVouchersResult, error) {
	return inVoucherTransaction(ctx, vouchers.transactor, vouchers.handler.Generate, command)
}

func (vouchers transactionalVouchers) Void(ctx context.Context, command saapplication.VoucherBatchCommand) (bool, error) {
	return inVoucherTransaction(ctx, vouchers.transactor, vouchers.handler.Void, command)
}

func (vouchers transactionalVouchers) ConfirmPosting(ctx context.Context, command saapplication.VoucherBatchCommand) (bool, error) {
	return inVoucherTransaction(ctx, vouchers.transactor, vouchers.handler.ConfirmPosting, command)
}

func (vouchers transactionalVouchers) WithdrawPosting(ctx context.Context, command saapplication.VoucherBatchCommand) (bool, error) {
	return inVoucherTransaction(ctx, vouchers.transactor, vouchers.handler.WithdrawPosting, command)
}

func inVoucherTransaction[Command, Result any](
	ctx context.Context, transactor bentoapp.Transactor, decide func(context.Context, Command) (Result, error), command Command,
) (Result, error) {
	var result, none Result
	err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		decided, err := decide(txCtx, command)
		result = decided
		return err
	})
	if err != nil {
		return none, err
	}
	return result, nil
}

func buildVouchers(db *bentopg.DB) (voucherWiring, error) {
	fail := func(what string, err error) (voucherWiring, error) {
		return voucherWiring{}, fmt.Errorf("parcel-api: vouchers: %s: %w", what, err)
	}
	books, err := sapostgres.NewLedgerBooks(db)
	if err != nil {
		return fail("ledger books", err)
	}
	accounts, err := sapostgres.NewLedgerAccounts(db)
	if err != nil {
		return fail("ledger accounts", err)
	}
	sources, err := sapostgres.NewVoucherSources(db)
	if err != nil {
		return fail("sources", err)
	}
	batches, err := sapostgres.NewVoucherBatches(db)
	if err != nil {
		return fail("batches", err)
	}
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return fail("evaluations", err)
	}
	compositions, err := sapricing.NewChargeCompositions(evaluations)
	if err != nil {
		return fail("charge compositions", err)
	}
	catalogue, err := pcpostgres.NewOperationsCatalogue(db)
	if err != nil {
		return fail("parties", err)
	}
	parties, err := sapartycommercial.NewVoucherParties(catalogue)
	if err != nil {
		return fail("parties", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return fail("reference series reviews", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return fail("reference series versions", err)
	}
	rates, err := sapricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		return fail("rates", err)
	}
	handler, err := saapplication.NewVoucherHandler(saapplication.VoucherDeps{
		Books: books, Accounts: accounts, Sources: sources, Compositions: compositions, Parties: parties, Rates: rates, Batches: batches,
		Clock: systemClock{},
	})
	if err != nil {
		return fail("handler", err)
	}
	return voucherWiring{
		books: books, batches: batches, desk: handler, decisions: transactionalVouchers{handler: handler, transactor: db.Transactor()},
	}, nil
}
