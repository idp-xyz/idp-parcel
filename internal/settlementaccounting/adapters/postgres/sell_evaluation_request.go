package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SellEvaluationRequests 实现 ports.SellEvaluationRequestRegistry（登记面）、ports.SellEvaluationRequestView（只读半边）
// 与 ports.SellEvaluationRequestConclusionRecorder（形成那一半的改记口），同一张表、同一份行模型——分开实现就是第二处
// 定义。
//
// 幂等由库上的唯一约束守：主键（租户+铸造 ID）拦同一份重放，（自然键、代次）拦另一个 ID 带同一件包裹同一时点同一代
// 再来（ADR-0190 决定一、二），前一代上的唯一约束拦同一份请求的第二个下一代（ADR-0229 决定一）。撞上哪一条都答
// `已存在`、不覆盖先到者（写入代数同 ADR-0031）。
type SellEvaluationRequests struct {
	db *bentopg.DB
}

func NewSellEvaluationRequests(db *bentopg.DB) (*SellEvaluationRequests, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &SellEvaluationRequests{db: db}, nil
}

var (
	_ ports.SellEvaluationRequestRegistry           = (*SellEvaluationRequests)(nil)
	_ ports.SellEvaluationRequestView               = (*SellEvaluationRequests)(nil)
	_ ports.SellEvaluationRequestConclusionRecorder = (*SellEvaluationRequests)(nil)
	_ ports.SellEvaluationRequestSuccessorView      = (*SellEvaluationRequests)(nil)
)

// Save 登记一份 SELL 评价请求，状态格落`已提交`。撞主键或撞自然键唯一约束都交回`已存在`而不是错误：那是业务答案，
// 编排据以按自然键读回先到者、交回原 ID。
//
// 写之前先核键与对象说的是同一件事：主键列来自 record.Key、内容列来自 record.Request，两者之间库上没有约束能拦；
// 零值对象的 ID 与零值键相等，单比相等拦不住它，所以键的两维先各核非空。记录若带着`已提交`之外的状态格同样拒——
// 登记口写下的只能是「问了什么」，形成的结论另有写口。
func (registry *SellEvaluationRequests) Save(
	ctx context.Context,
	record ports.SellEvaluationRequestRecord,
) (ports.EvaluationRequestSaveOutcome, error) {
	if strings.TrimSpace(record.Key.TenantID.String()) == "" || strings.TrimSpace(record.Key.Request.String()) == "" {
		return ports.EvaluationRequestSaveOutcomeInvalid,
			fmt.Errorf("save sell evaluation request: the tenant or the request ID in the key is blank")
	}
	if record.Key.Request != record.Request.ID() {
		return ports.EvaluationRequestSaveOutcomeInvalid,
			fmt.Errorf("save sell evaluation request: key %q disagrees with the request %q it claims to index",
				record.Key.Request.String(), record.Request.ID().String())
	}
	if record.State != domain.SellRequestSubmitted || record.FormedCharge.String() != "" ||
		record.StopCause != domain.EvaluationStopCauseInvalid {
		return ports.EvaluationRequestSaveOutcomeInvalid,
			fmt.Errorf("save sell evaluation request: a registration is %s without a charge or a stop cause, got %q with charge %q and stop cause %q",
				domain.SellRequestSubmitted, record.State.String(), record.FormedCharge.String(), record.StopCause.String())
	}

	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return ports.EvaluationRequestSaveOutcomeInvalid, fmt.Errorf("save sell evaluation request: %w", err)
	}

	request := record.Request
	previous, basis := sellRequestLineageColumns(request)
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.sell_evaluation_request
			(tenant_id, request_id, parcel_id, account_id, settlement_currency, pricing_scope_id,
			 billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state,
			 generation, previous_request_id, resume_basis)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		 ON CONFLICT DO NOTHING`,
		record.Key.TenantID.String(),
		record.Key.Request.String(),
		request.Parcel().String(),
		request.Account().String(),
		request.SettlementCurrency().String(),
		request.PricingScope().String(),
		request.Moment().String(),
		request.Source().String(),
		request.PricingBasisAt().UTC(),
		record.RecordedAt.UTC(),
		domain.SellRequestSubmitted.String(),
		request.Generation(),
		previous,
		basis,
	)
	if err != nil {
		return ports.EvaluationRequestSaveOutcomeInvalid, fmt.Errorf("save sell evaluation request: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.EvaluationRequestAlreadyRequested, nil
	}
	if err := insertSellPriceScopes(ctx, executor, record.Key.TenantID.String(), record.Key.Request.String(), request); err != nil {
		return ports.EvaluationRequestSaveOutcomeInvalid, err
	}
	return ports.EvaluationRequestSaved, nil
}

func insertSellPriceScopes(
	ctx context.Context,
	executor bentopg.Executor,
	tenant, requestID string,
	request domain.SellEvaluationRequest,
) error {
	scopes, ordered := request.PricingScopes()
	if !ordered {
		return nil
	}
	for index, scope := range scopes {
		if _, err := executor.Exec(ctx,
			`INSERT INTO settlement_accounting.sell_evaluation_request_pricing_scope
				(tenant_id, request_id, ordinal, pricing_scope_id)
			 VALUES ($1, $2, $3, $4)`,
			tenant, requestID, index+1, scope.String(),
		); err != nil {
			return fmt.Errorf("save sell evaluation request sources: %w", err)
		}
	}
	return nil
}

func loadSellPriceScopeIDs(ctx context.Context, querier bentopg.Querier, tenant, requestID string) ([]string, error) {
	rows, err := querier.Query(ctx,
		`SELECT pricing_scope_id
		   FROM settlement_accounting.sell_evaluation_request_pricing_scope
		  WHERE tenant_id = $1 AND request_id = $2
		  ORDER BY ordinal`,
		tenant, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var scopes []string
	for rows.Next() {
		var scope string
		if err := rows.Scan(&scope); err != nil {
			return nil, err
		}
		scopes = append(scopes, scope)
	}
	return scopes, rows.Err()
}

func sellPriceScopesFrom(raw []string) ([]domain.EstimatePricingScope, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	scopes := make([]domain.EstimatePricingScope, 0, len(raw))
	for _, value := range raw {
		scope, err := domain.NewEstimatePricingScope(value)
		if err != nil {
			return nil, err
		}
		scopes = append(scopes, scope)
	}
	return scopes, nil
}

func optionalScope(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func optionalEstimateScope(value *string) (domain.EstimatePricingScope, error) {
	if value == nil {
		return domain.EstimatePricingScope{}, nil
	}
	return domain.NewEstimatePricingScope(*value)
}

// sellRequestLineageColumns 交回前一代与依据两列的写值；首代与没有依据的那一格写 NULL，不写空串——库上的 CHECK 拒空串。
func sellRequestLineageColumns(request domain.SellEvaluationRequest) (*string, *string) {
	var previous, basis *string
	if id, has := request.Previous(); has {
		value := id.String()
		previous = &value
	}
	if resume := request.ResumeBasis(); resume.Present() {
		value := resume.String()
		basis = &value
	}
	return previous, basis
}

// RecordConclusion 把一份`已提交`的请求改记为结论（ADR-0190 决定五、ADR-0229 决定三）。UPDATE 只认`已提交`那一行：改得到就是写下了；
// 改不到就读回比内容，同一份结论答重放，另一份答另有结论，都不覆盖。并发的两拍里后到者在行锁上等先到者提交，
// 再按提交后的行判，所以不需要先读后写。
//
// 状态格与费用标识、停因的配对由 domain.SellEvaluationRequestConclusion 的构造守，库上的 CHECK 守同一条；`已形成`的费用
// 标识另有外键指向客户费用，费用行没在同一事务里先落，这一笔就报错、整笔回滚。`负向结束（零额）`两格都不写。
func (registry *SellEvaluationRequests) RecordConclusion(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
	conclusion domain.SellEvaluationRequestConclusion,
) (ports.SellEvaluationRequestConclusionEffect, error) {
	none := ports.SellEvaluationRequestConclusionEffectInvalid
	if strings.TrimSpace(key.TenantID.String()) == "" || strings.TrimSpace(key.Request.String()) == "" {
		return none, fmt.Errorf("record sell evaluation request conclusion: the tenant or the request ID in the key is blank")
	}
	if conclusion.State() == domain.SellEvaluationRequestStateInvalid {
		return none, fmt.Errorf("record sell evaluation request conclusion: the conclusion is the zero value")
	}

	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return none, fmt.Errorf("record sell evaluation request conclusion: %w", err)
	}
	var (
		charge, cause *string
		stoppedAt     *time.Time
	)
	if formed, ok := conclusion.FormedCharge(); ok {
		value := formed.String()
		charge = &value
	}
	if stopped, ok := conclusion.StopCause(); ok {
		value := stopped.String()
		at := conclusion.StoppedAt().UTC()
		cause, stoppedAt = &value, &at
	}
	tag, err := executor.Exec(ctx,
		`UPDATE settlement_accounting.sell_evaluation_request
		    SET state = $3, customer_charge_id = $4, stop_cause = $6, stopped_at = $7
		  WHERE tenant_id = $1 AND request_id = $2 AND state = $5`,
		key.TenantID.String(),
		key.Request.String(),
		conclusion.State().String(),
		charge,
		domain.SellRequestSubmitted.String(),
		cause,
		stoppedAt,
	)
	if err != nil {
		return none, fmt.Errorf("record sell evaluation request conclusion: %w", err)
	}
	if tag.RowsAffected() == 1 {
		if err := insertSellPriceSourceStops(ctx, executor, key.TenantID.String(), key.Request.String(), conclusion.SourceStops()); err != nil {
			return none, err
		}
		if err := insertFurtherCharges(ctx, executor, parcelFurtherCharges, key.TenantID.String(), key.Request.String(), conclusion.FurtherCharges()); err != nil {
			return none, err
		}
		return ports.SellEvaluationRequestConcluded, nil
	}

	stored, found, err := registry.FindByID(ctx, key)
	if err != nil {
		return none, fmt.Errorf("record sell evaluation request conclusion: %w", err)
	}
	if !found {
		return none, fmt.Errorf("record sell evaluation request conclusion: request %s is not in the register", key.Request)
	}
	if conclusion.Same(stored.State, stored.FormedCharge, stored.StopCause, stored.FurtherCharges...) && sameSellPriceSourceStops(stored.SourceStops, conclusion.SourceStops()) {
		return ports.SellEvaluationRequestConclusionReplayed, nil
	}
	return ports.SellEvaluationRequestConcludedOtherwise, nil
}

// FindByID 按（租户+铸造 ID）取回。否定结果不区分「不存在」与「属于另一个租户」：租户条件写在 SQL 里，越权探到的
// 与真不存在长得一样（ADR-0029 同款）。
func (registry *SellEvaluationRequests) FindByID(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
) (ports.SellEvaluationRequestRecord, bool, error) {
	return registry.findOne(ctx, key.TenantID,
		`WHERE tenant_id = $1 AND request_id = $2`,
		key.TenantID.String(), key.Request.String())
}

// FindByNaturalKey 按（租户+包裹+计费时点）取回这条代次链上最新的那一代。编排在 Save 答`已存在`时走这里读回赢家，
// 计费时点重放时走这里认出已发起过。
func (registry *SellEvaluationRequests) FindByNaturalKey(
	ctx context.Context,
	tenant domain.TenantID,
	key domain.SellEvaluationRequestNaturalKey,
) (ports.SellEvaluationRequestRecord, bool, error) {
	return registry.findOne(ctx, tenant,
		`WHERE tenant_id = $1 AND parcel_id = $2 AND billing_moment = $3 ORDER BY generation DESC LIMIT 1`,
		tenant.String(), key.Parcel.String(), key.Moment.String())
}

// FindCurrentByParcel 交回这件包裹登记最晚的那份，定序规则在 ports.SellEvaluationRequestView 头注。
func (registry *SellEvaluationRequests) FindCurrentByParcel(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) (ports.SellEvaluationRequestRecord, bool, error) {
	return registry.findOne(ctx, tenant,
		`WHERE tenant_id = $1 AND parcel_id = $2 ORDER BY recorded_at DESC, generation DESC, request_id DESC LIMIT 1`,
		tenant.String(), parcel.String())
}

// FindSuccessor 按前一代取回下一代。前一代上的唯一约束保证至多一份。
func (registry *SellEvaluationRequests) FindSuccessor(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
) (ports.SellEvaluationRequestRecord, bool, error) {
	return registry.findOne(ctx, key.TenantID,
		`WHERE tenant_id = $1 AND previous_request_id = $2`,
		key.TenantID.String(), key.Request.String())
}

func (registry *SellEvaluationRequests) findOne(
	ctx context.Context,
	tenant domain.TenantID,
	where string,
	args ...any,
) (ports.SellEvaluationRequestRecord, bool, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}

	var (
		columns                        sellEvaluationRequestColumns
		charge, previous, basis, cause *string
		stoppedAt                      *time.Time
	)
	err = querier.QueryRow(ctx,
		`SELECT request_id, parcel_id, account_id, settlement_currency, pricing_scope_id,
		        billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state, customer_charge_id,
		        generation, previous_request_id, resume_basis, stop_cause, stopped_at
		   FROM settlement_accounting.sell_evaluation_request `+where,
		args...,
	).Scan(&columns.requestID, &columns.parcel, &columns.account, &columns.currency, &columns.pricingScope,
		&columns.moment, &columns.source, &columns.pricingBasisAt, &columns.recordedAt, &columns.state, &charge,
		&columns.generation, &previous, &basis, &cause, &stoppedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.SellEvaluationRequestRecord{}, false, nil
	}
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}
	columns.charge = derefText(charge)
	columns.previous = derefText(previous)
	columns.basis = derefText(basis)
	columns.cause = derefText(cause)
	columns.pricingScopes, err = loadSellPriceScopeIDs(ctx, querier, tenant.String(), columns.requestID)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}
	columns.decodedScopes, err = sellPriceScopesFrom(columns.pricingScopes)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}

	record, err := rebuildSellEvaluationRequest(tenant, columns)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}
	record.SourceStops, err = loadSellPriceSourceStops(ctx, querier, tenant.String(), columns.requestID)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}
	record.FurtherCharges, err = loadFurtherCharges(ctx, querier, parcelFurtherCharges, tenant.String(), columns.requestID)
	if err != nil {
		return ports.SellEvaluationRequestRecord{}, false, fmt.Errorf("find sell evaluation request: %w", err)
	}
	return record, true, nil
}

// parcelFurtherCharges 与 shipmentFurtherCharges 是两本请求册各自登「头一笔以外的费用」的表。
const (
	parcelFurtherCharges   = "settlement_accounting.sell_evaluation_request_further_charge"
	shipmentFurtherCharges = "settlement_accounting.shipment_sell_evaluation_request_further_charge"
)

// insertFurtherCharges 登下头一笔以外的各笔费用，序号从 2 起。
func insertFurtherCharges(
	ctx context.Context,
	executor bentopg.Executor,
	table, tenant, requestID string,
	charges []domain.CustomerChargeID,
) error {
	for index, charge := range charges {
		if _, err := executor.Exec(ctx,
			`INSERT INTO `+table+` (tenant_id, request_id, ordinal, customer_charge_id) VALUES ($1, $2, $3, $4)`,
			tenant, requestID, index+2, charge.String(),
		); err != nil {
			return fmt.Errorf("save further charges of the request: %w", err)
		}
	}
	return nil
}

func loadFurtherCharges(ctx context.Context, querier bentopg.Querier, table, tenant, requestID string) ([]domain.CustomerChargeID, error) {
	rows, err := querier.Query(ctx,
		`SELECT customer_charge_id FROM `+table+` WHERE tenant_id = $1 AND request_id = $2 ORDER BY ordinal`,
		tenant, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var charges []domain.CustomerChargeID
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, err
		}
		charge, err := domain.NewCustomerChargeID(value)
		if err != nil {
			return nil, err
		}
		charges = append(charges, charge)
	}
	return charges, rows.Err()
}

func insertSellPriceSourceStops(
	ctx context.Context,
	executor bentopg.Executor,
	tenant, requestID string,
	stops []domain.SellPriceSourceStop,
) error {
	for index, stop := range stops {
		if _, err := executor.Exec(ctx,
			`INSERT INTO settlement_accounting.sell_evaluation_request_source_stop
				(tenant_id, request_id, ordinal, pricing_scope_id, stop_cause)
			 VALUES ($1, $2, $3, $4, $5)`,
			tenant, requestID, index+1, stop.Scope().String(), stop.Cause().String(),
		); err != nil {
			return fmt.Errorf("save sell price source stops: %w", err)
		}
	}
	return nil
}

func loadSellPriceSourceStops(ctx context.Context, querier bentopg.Querier, tenant, requestID string) ([]domain.SellPriceSourceStop, error) {
	rows, err := querier.Query(ctx,
		`SELECT pricing_scope_id, stop_cause
		   FROM settlement_accounting.sell_evaluation_request_source_stop
		  WHERE tenant_id = $1 AND request_id = $2
		  ORDER BY ordinal`,
		tenant, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var stops []domain.SellPriceSourceStop
	for rows.Next() {
		var scopeName, causeName string
		if err := rows.Scan(&scopeName, &causeName); err != nil {
			return nil, err
		}
		scope, err := domain.NewEstimatePricingScope(scopeName)
		if err != nil {
			return nil, err
		}
		cause, err := domain.EvaluationStopCauseFromName(causeName)
		if err != nil {
			return nil, err
		}
		stop, err := domain.NewSellPriceSourceStop(scope, cause)
		if err != nil {
			return nil, err
		}
		stops = append(stops, stop)
	}
	return stops, rows.Err()
}

func sameSellPriceSourceStops(stored, wanted []domain.SellPriceSourceStop) bool {
	if len(wanted) == 0 {
		return len(stored) == 0
	}
	if len(stored) != len(wanted) {
		return false
	}
	for index := range wanted {
		if stored[index].Scope() != wanted[index].Scope() || stored[index].Cause() != wanted[index].Cause() {
			return false
		}
	}
	return true
}

// sellEvaluationRequestColumns 是一行 SELL 评价请求的原样取值。customer_charge_id 是唯一可空的列，读成空串：
// 有没有费用标识由状态格判，不由指针是否为 nil 判。表上的 inserted_at 是库侧审计列，不进领域。
type sellEvaluationRequestColumns struct {
	requestID      string
	parcel         string
	account        string
	currency       string
	pricingScope   string
	pricingScopes  []string
	decodedScopes  []domain.EstimatePricingScope
	moment         string
	source         string
	pricingBasisAt time.Time
	recordedAt     time.Time
	state          string
	charge         string
	generation     int
	previous       string
	basis          string
	cause          string
}

// derefText 把可空文本列读成串，NULL 读成空串：可空列有没有值由各自的配对判，不由指针判。
func derefText(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// rebuildResumeBasis 把依据一列折回领域值，空串读成零值。
func rebuildResumeBasis(value string) (domain.ResumeBasis, error) {
	if value == "" {
		return domain.ResumeBasis{}, nil
	}
	return domain.ResumeBasisFromName(value)
}

// rebuildSellEvaluationRequest 把一行折回记录。请求没有独立的重建门：SubmitSellEvaluationRequest 不相信任何输入，
// 走它就是复验。状态格与费用标识的配对再核一次——库上的 CHECK 守着同一条，这里报错只为迁移改坏约束时不静默。
func rebuildSellEvaluationRequest(
	tenant domain.TenantID,
	columns sellEvaluationRequestColumns,
) (ports.SellEvaluationRequestRecord, error) {
	none := ports.SellEvaluationRequestRecord{}
	id, err := domain.NewSellEvaluationRequestID(columns.requestID)
	if err != nil {
		return none, err
	}
	parcel, err := domain.NewParcelReference(columns.parcel)
	if err != nil {
		return none, err
	}
	account, err := domain.NewSettlementAccountID(columns.account)
	if err != nil {
		return none, err
	}
	currency, err := domain.NewCurrencyCode(columns.currency)
	if err != nil {
		return none, err
	}
	scope, err := domain.NewEstimatePricingScope(columns.pricingScope)
	if err != nil {
		return none, err
	}
	moment, err := domain.ParcelBillingMomentFromName(columns.moment)
	if err != nil {
		return none, err
	}
	source, err := domain.NewSourceFactReference(columns.source)
	if err != nil {
		return none, err
	}
	var previous domain.SellEvaluationRequestID
	if columns.previous != "" {
		if previous, err = domain.NewSellEvaluationRequestID(columns.previous); err != nil {
			return none, err
		}
	}
	basis, err := rebuildResumeBasis(columns.basis)
	if err != nil {
		return none, err
	}
	request, err := domain.SubmitSellEvaluationRequest(domain.SellEvaluationRequestSpec{
		ID:                 id,
		Parcel:             parcel,
		Account:            account,
		SettlementCurrency: currency,
		PricingScope:       scope,
		PricingScopes:      columns.decodedScopes,
		Moment:             moment,
		Source:             source,
		PricingBasisAt:     columns.pricingBasisAt,
		Generation:         columns.generation,
		Previous:           previous,
		ResumeBasis:        basis,
	})
	if err != nil {
		return none, err
	}
	state, err := domain.SellEvaluationRequestStateFromName(columns.state)
	if err != nil {
		return none, err
	}
	var charge domain.CustomerChargeID
	if state.RecordsFormedCharge() {
		charge, err = domain.NewCustomerChargeID(columns.charge)
		if err != nil {
			return none, fmt.Errorf("%s is %s without a formed charge: %w", columns.requestID, state, err)
		}
	} else if columns.charge != "" {
		return none, fmt.Errorf("%s is %s yet carries charge %q", columns.requestID, state, columns.charge)
	}
	var cause domain.EvaluationStopCause
	if columns.cause != "" {
		if cause, err = domain.EvaluationStopCauseFromName(columns.cause); err != nil {
			return none, err
		}
		if domain.SellRequestStateOf(cause) != state {
			return none, fmt.Errorf("%s is %s yet carries stop cause %s", columns.requestID, state, cause)
		}
	} else if state.CarriesStopCause() {
		return none, fmt.Errorf("%s is %s without a stop cause", columns.requestID, state)
	}
	return ports.SellEvaluationRequestRecord{
		Key:          ports.SellEvaluationRequestKey{TenantID: tenant, Request: request.ID()},
		Request:      request,
		RecordedAt:   columns.recordedAt.UTC(),
		State:        state,
		FormedCharge: charge,
		StopCause:    cause,
	}, nil
}
