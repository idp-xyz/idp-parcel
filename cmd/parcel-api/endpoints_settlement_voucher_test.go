package main

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func init() {
	unwired := unwiredVouchers{}
	registerUnwired(voucherWiring{books: unwired, batches: unwired, desk: unwired, decisions: unwired})
}

// 不接库的记账凭证：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredVouchers struct{}

func (unwiredVouchers) ListLedgerBooks(context.Context, sadomain.TenantID) ([]saports.LedgerBookRevision, error) {
	return nil, errors.New("unwired")
}

func (unwiredVouchers) ListVoucherBatches(context.Context, sadomain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[saports.VoucherBatch], error) {
	return cataloguepage.Result[saports.VoucherBatch]{}, errors.New("unwired")
}

func (unwiredVouchers) VoucherStandings(context.Context, sadomain.TenantID) ([]saports.VoucherEntityStanding, error) {
	return nil, errors.New("unwired")
}

func (unwiredVouchers) VoucherSources(context.Context, sadomain.TenantID, string, int, int) ([]saports.VouchedSourceRow, error) {
	return nil, errors.New("unwired")
}

func (unwiredVouchers) Preview(context.Context, saapplication.VoucherPlan) (saapplication.VoucherPreview, error) {
	return saapplication.VoucherPreview{}, errors.New("unwired")
}

func (unwiredVouchers) Export(context.Context, sadomain.TenantID, string) (saapplication.VoucherExport, error) {
	return saapplication.VoucherExport{}, errors.New("unwired")
}

func (unwiredVouchers) Generate(context.Context, saapplication.GenerateVouchersCommand) (saapplication.GenerateVouchersResult, error) {
	return saapplication.GenerateVouchersResult{}, errors.New("unwired")
}

func (unwiredVouchers) Void(context.Context, saapplication.VoucherBatchCommand) (bool, error) {
	return false, errors.New("unwired")
}

func (unwiredVouchers) ConfirmPosting(context.Context, saapplication.VoucherBatchCommand) (bool, error) {
	return false, errors.New("unwired")
}

func (unwiredVouchers) WithdrawPosting(context.Context, saapplication.VoucherBatchCommand) (bool, error) {
	return false, errors.New("unwired")
}
