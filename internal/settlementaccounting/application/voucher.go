package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// voucherBatchLimit 是一批最多收多少条来源。一个月几十万件的租户分几批出完，每批的摘要核对与落库都在一次请求里做得完；凭证按往来单位
// 合计，分几批只是多几张凭证，金额不受影响。
const voucherBatchLimit = 50000

var (
	// ErrVoucherBatchNotFound 是册上没有这一批。
	ErrVoucherBatchNotFound = errors.New("settlement accounting: voucher batch not found")
	// ErrInvalidVoucherCommand 是命令缺了必要的一格：期间、理由或操作人。
	ErrInvalidVoucherCommand = errors.New("settlement accounting: invalid voucher command")
)

// VoucherPreviewOutcome 是一次预览停在哪一格。
type VoucherPreviewOutcome string

const (
	VoucherPreviewReady VoucherPreviewOutcome = "VOUCHERS_PREVIEWED"
	// VoucherBookNotConfigured 是这家法人还没设账套。
	VoucherBookNotConfigured VoucherPreviewOutcome = "LEDGER_BOOK_NOT_CONFIGURED"
	// VoucherPeriodNotStarted 是期间还没开始。
	VoucherPeriodNotStarted VoucherPreviewOutcome = "PERIOD_NOT_STARTED"
	// VoucherPeriodNotCovered 是这个期间早于账套上每一种凭证的启用月。
	VoucherPeriodNotCovered VoucherPreviewOutcome = "PERIOD_NOT_COVERED"
)

// VoucherPlan 是要出哪家、哪一期的凭证。FirstNumber 为零就接着这一期已有的号往下。
type VoucherPlan struct {
	TenantID    domain.TenantID
	LegalEntity domain.LegalEntityReference
	Period      domain.AccountingPeriod
	FirstNumber int
}

// VoucherPreview 是按此刻的结算事实与设置编出来的凭证，还没落册。
type VoucherPreview struct {
	Outcome     VoucherPreviewOutcome
	Book        ports.LedgerBookRevision
	FirstNumber int
	// Closing 是汇总凭证的日期。
	Closing     string
	Composition domain.VoucherComposition
	// Parties 是用到的往来单位，给缺口点名用。
	Parties map[string]domain.VoucherParty
	Digest  string
}

// GenerateVouchersCommand 生成一批。Digest 是预览交出的摘要：与此刻再编一遍的对不上就不生成。Vouchers 点名只出预览里的哪几张，写预览上的
// 号；没带就是全部。
type GenerateVouchersCommand struct {
	Plan     VoucherPlan
	Digest   string
	Vouchers []int
	Operator string
}

// GenerateVouchersOutcome 是生成停在哪一格。
type GenerateVouchersOutcome string

const (
	VoucherBatchCreated      GenerateVouchersOutcome = "VOUCHER_BATCH_GENERATED"
	VoucherPreviewStale      GenerateVouchersOutcome = "VOUCHER_PREVIEW_STALE"
	VouchersNothingToPost    GenerateVouchersOutcome = "NOTHING_TO_GENERATE"
	VoucherGenerationRefused GenerateVouchersOutcome = "VOUCHER_GENERATION_REFUSED"
)

type GenerateVouchersResult struct {
	Outcome GenerateVouchersOutcome
	Batch   ports.VoucherBatch
	// Preview 只在被拒时在场，说明停在哪一格。
	Preview VoucherPreviewOutcome
}

// VoucherBatchCommand 移动一批凭证。Reason 在撤回入账与作废时必填。
type VoucherBatchCommand struct {
	TenantID domain.TenantID
	Batch    string
	Reason   string
	Operator string
}

// VoucherDeps 是记账凭证编排的依赖。
type VoucherDeps struct {
	Books        ports.LedgerBookRegister
	Accounts     ports.VoucherAccountView
	Sources      ports.VoucherSourceView
	Compositions ports.ChargeCompositionView
	Parties      ports.VoucherPartyView
	Rates        ports.VoucherRateView
	Batches      ports.VoucherBatchStore
	Clock        ports.Clock
}

// VoucherHandler 从结算事实出记账凭证：预览、生成、登记已入账、撤回入账与作废。
type VoucherHandler struct{ deps VoucherDeps }

func NewVoucherHandler(deps VoucherDeps) (*VoucherHandler, error) {
	if deps.Books == nil || deps.Accounts == nil || deps.Sources == nil || deps.Compositions == nil || deps.Parties == nil ||
		deps.Rates == nil || deps.Batches == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: vouchers", ErrNilDependency)
	}
	return &VoucherHandler{deps: deps}, nil
}

// Preview 编出这一期此刻能出的凭证与挡住的缺口，什么都不落。
func (handler *VoucherHandler) Preview(ctx context.Context, plan VoucherPlan) (VoucherPreview, error) {
	none := VoucherPreview{}
	if plan.TenantID.String() == "" || plan.LegalEntity.String() == "" || plan.Period == (domain.AccountingPeriod{}) || plan.FirstNumber < 0 {
		return none, fmt.Errorf("%w: plan", ErrInvalidVoucherCommand)
	}
	book, found, err := handler.deps.Books.LedgerBook(ctx, plan.TenantID, plan.LegalEntity)
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	if !found {
		return VoucherPreview{Outcome: VoucherBookNotConfigured}, nil
	}
	location, err := book.Book.Location()
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	preview := VoucherPreview{Book: book, FirstNumber: plan.FirstNumber, Closing: plan.Period.LastDay()}
	today := handler.deps.Clock.Now().In(location).Format(time.DateOnly)
	if today < plan.Period.FirstDay() {
		preview.Outcome = VoucherPeriodNotStarted
		return preview, nil
	}
	if today < preview.Closing {
		preview.Closing = today
	}
	var windows []ports.VoucherKindWindow
	for _, kind := range domain.VoucherKinds() {
		if from, covered := book.Book.CoveredFrom(kind); covered && from.String() <= plan.Period.String() {
			windows = append(windows, ports.VoucherKindWindow{Kind: kind, FromDay: from.FirstDay(), FromAt: from.StartsAt(location)})
		}
	}
	if len(windows) == 0 {
		preview.Outcome = VoucherPeriodNotCovered
		return preview, nil
	}
	if preview.FirstNumber == 0 {
		if preview.FirstNumber, err = handler.deps.Batches.NextVoucherNumber(ctx, plan.TenantID, plan.LegalEntity, plan.Period); err != nil {
			return none, fmt.Errorf("preview vouchers: %w", err)
		}
	}
	// 每种多取一倍：挡在缺口上的不占批次的额，全取满也还剩得下能出的。
	sources, err := handler.deps.Sources.UnvouchedSources(ctx, plan.TenantID, ports.VoucherSourceQuery{
		LegalEntity: plan.LegalEntity, Timezone: book.Book.Spec().Timezone, Until: preview.Closing, Windows: windows, Limit: 2 * voucherBatchLimit,
	})
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	inputs, err := handler.inputs(ctx, plan, book.Book, sources)
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	preview.Composition, err = domain.ComposeVouchers(book.Book, plan.Period, preview.Closing, inputs, sources, preview.FirstNumber, voucherBatchLimit)
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	preview.Outcome, preview.Parties = VoucherPreviewReady, inputs.Parties
	content, err := preview.Composition.Digest()
	if err != nil {
		return none, fmt.Errorf("preview vouchers: %w", err)
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%d|%d|%s", plan.LegalEntity, plan.Period, book.Revision, preview.FirstNumber, content)))
	preview.Digest = hex.EncodeToString(sum[:])
	return preview, nil
}

func (handler *VoucherHandler) inputs(
	ctx context.Context, plan VoucherPlan, book domain.LedgerBook, sources []domain.VoucherSource,
) (domain.VoucherInputs, error) {
	inputs := domain.VoucherInputs{Rates: map[string]domain.VoucherRate{}, Scale: handler.deps.Rates.MinorScale}
	var evaluations, parties, currencies []string
	for _, source := range sources {
		evaluations = append(evaluations, source.Evaluations()...)
		if source.Party != "" {
			parties = append(parties, source.Party)
		}
		currencies = append(currencies, source.Currency)
	}
	var err error
	if inputs.Accounts, inputs.CodeAccounts, err = handler.deps.Accounts.VoucherAccounts(ctx, plan.TenantID); err != nil {
		return domain.VoucherInputs{}, err
	}
	if inputs.Compositions, err = handler.deps.Compositions.ChargeCompositions(ctx, plan.TenantID, distinct(evaluations)); err != nil {
		return domain.VoucherInputs{}, err
	}
	if inputs.Parties, err = handler.deps.Parties.VoucherParties(ctx, plan.TenantID, book.Spec().ExternalSystem, distinct(parties)); err != nil {
		return domain.VoucherInputs{}, err
	}
	// 记账汇率取期初的，整期同一个：准则许按期初汇率折当期发生的外币业务，期末由财务系统统一调汇。
	now := handler.deps.Clock.Now()
	for _, currency := range distinct(currencies) {
		series, registered := book.RateSeries(currency)
		if !registered {
			continue
		}
		rate, found, err := handler.deps.Rates.RateOn(ctx, plan.TenantID, series, now, plan.Period.RateMoment())
		if err != nil {
			return domain.VoucherInputs{}, fmt.Errorf("rate of %s: %w", currency, err)
		}
		if found {
			inputs.Rates[currency] = domain.VoucherRate{Value: rate.Rate, Series: rate.Series, SeriesVersion: rate.SeriesVersion}
		}
	}
	return inputs, nil
}

func distinct(values []string) []string {
	slices.Sort(values)
	return slices.Compact(values)
}

// Generate 在账套的锁下照同样的口径再编一遍，与预览的摘要一致才落册。摘要核的是整份预览，挑几张也一样：人是对着整份挑的，号也照它认。
func (handler *VoucherHandler) Generate(ctx context.Context, command GenerateVouchersCommand) (GenerateVouchersResult, error) {
	none := GenerateVouchersResult{}
	if command.Digest == "" || command.Operator == "" {
		return none, fmt.Errorf("%w: digest and operator are required", ErrInvalidVoucherCommand)
	}
	if err := handler.deps.Batches.LockLedgerBook(ctx, command.Plan.TenantID, command.Plan.LegalEntity); err != nil {
		return none, fmt.Errorf("generate vouchers: %w", err)
	}
	preview, err := handler.Preview(ctx, command.Plan)
	if err != nil {
		return none, err
	}
	if preview.Outcome != VoucherPreviewReady {
		return GenerateVouchersResult{Outcome: VoucherGenerationRefused, Preview: preview.Outcome}, nil
	}
	if preview.Digest != command.Digest {
		return GenerateVouchersResult{Outcome: VoucherPreviewStale}, nil
	}
	composition := preview.Composition
	if len(composition.Vouchers) == 0 {
		return GenerateVouchersResult{Outcome: VouchersNothingToPost}, nil
	}
	if command.Vouchers != nil {
		if composition, err = composition.Select(command.Vouchers); err != nil {
			return none, fmt.Errorf("%w: %w", ErrInvalidVoucherCommand, err)
		}
	}
	vouchers := composition.Vouchers
	total := int64(0)
	for _, voucher := range vouchers {
		total += voucher.BookMinor
	}
	batch, err := handler.deps.Batches.SaveVoucherBatch(ctx, command.Plan.TenantID, ports.VoucherBatch{
		LegalEntity: command.Plan.LegalEntity.String(), Period: command.Plan.Period.String(), BookRevision: preview.Book.Revision,
		BookCurrency: preview.Book.Book.Currency(), FirstNumber: preview.FirstNumber, LastNumber: preview.FirstNumber + len(vouchers) - 1,
		Vouchers: len(vouchers), Sources: len(composition.Sources), BookMinor: total, Digest: preview.Digest,
	}, composition, ports.VoucherBatchEvent{Kind: ports.VoucherEventGenerated, At: handler.deps.Clock.Now(), Operator: command.Operator})
	if err != nil {
		return none, fmt.Errorf("generate vouchers: %w", err)
	}
	return GenerateVouchersResult{Outcome: VoucherBatchCreated, Batch: batch}, nil
}

// ConfirmPosting 登记这一批在财务系统里已经入账。入账之后不能直接作废：那边的凭证还在，先撤回入账。
func (handler *VoucherHandler) ConfirmPosting(ctx context.Context, command VoucherBatchCommand) (bool, error) {
	command.Reason = ""
	return handler.move(ctx, command, ports.VoucherBatchGenerated, ports.VoucherBatchPosted, ports.VoucherEventPosted)
}

// WithdrawPosting 撤回登错的入账，或财务系统那边已把这一批删掉、要重出。
func (handler *VoucherHandler) WithdrawPosting(ctx context.Context, command VoucherBatchCommand) (bool, error) {
	if strings.TrimSpace(command.Reason) == "" {
		return false, fmt.Errorf("%w: reason", ErrInvalidVoucherCommand)
	}
	return handler.move(ctx, command, ports.VoucherBatchPosted, ports.VoucherBatchGenerated, ports.VoucherEventPostingWithdrawn)
}

// Void 作废一批没入账的凭证，放开它占着的来源，改好设置后重新生成。
func (handler *VoucherHandler) Void(ctx context.Context, command VoucherBatchCommand) (bool, error) {
	if strings.TrimSpace(command.Reason) == "" {
		return false, fmt.Errorf("%w: reason", ErrInvalidVoucherCommand)
	}
	return handler.move(ctx, command, ports.VoucherBatchGenerated, ports.VoucherBatchVoided, ports.VoucherEventVoided)
}

// move 交回移没移成：假是这一批此刻已不在 from，多半是别人先办了。
func (handler *VoucherHandler) move(
	ctx context.Context, command VoucherBatchCommand, from, to ports.VoucherBatchState, kind ports.VoucherBatchEventKind,
) (bool, error) {
	if command.TenantID.String() == "" || command.Batch == "" || command.Operator == "" {
		return false, fmt.Errorf("%w: batch and operator are required", ErrInvalidVoucherCommand)
	}
	batch, found, err := handler.deps.Batches.VoucherBatch(ctx, command.TenantID, command.Batch)
	if err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	if !found {
		return false, ErrVoucherBatchNotFound
	}
	entity, err := domain.NewLegalEntityReference(batch.LegalEntity)
	if err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	if err := handler.deps.Batches.LockLedgerBook(ctx, command.TenantID, entity); err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	return handler.deps.Batches.MoveVoucherBatch(ctx, command.TenantID, command.Batch, from, to, ports.VoucherBatchEvent{
		Kind: kind, At: handler.deps.Clock.Now(), Operator: command.Operator, Reason: strings.TrimSpace(command.Reason),
	})
}

// VoucherExport 是导出一批要的全部：凭证照生成时的，版式与凭证字照账套此刻的——版式多半是导一次发现不对再改，改完重新导出就行，
// 不用作废重出。
type VoucherExport struct {
	Batch    ports.VoucherBatch
	Vouchers []domain.Voucher
	Book     domain.LedgerBook
}

func (handler *VoucherHandler) Export(ctx context.Context, tenant domain.TenantID, batch string) (VoucherExport, error) {
	found, exists, err := handler.deps.Batches.VoucherBatch(ctx, tenant, batch)
	if err != nil {
		return VoucherExport{}, fmt.Errorf("export vouchers: %w", err)
	}
	if !exists {
		return VoucherExport{}, ErrVoucherBatchNotFound
	}
	entity, err := domain.NewLegalEntityReference(found.LegalEntity)
	if err != nil {
		return VoucherExport{}, fmt.Errorf("export vouchers: %w", err)
	}
	book, registered, err := handler.deps.Books.LedgerBook(ctx, tenant, entity)
	if err != nil || !registered {
		return VoucherExport{}, errors.Join(fmt.Errorf("export vouchers: ledger book of %s", found.LegalEntity), err)
	}
	vouchers, err := handler.deps.Batches.Vouchers(ctx, tenant, batch)
	if err != nil {
		return VoucherExport{}, fmt.Errorf("export vouchers: %w", err)
	}
	return VoucherExport{Batch: found, Vouchers: vouchers, Book: book.Book}, nil
}
