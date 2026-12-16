package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
)

// CommercialResolutionKeyStore 是解析键登记面的持久化半边（syn-wall-door-audit 票 03
// 件 2），实现 pspartycommercial.ResolutionKeyStore。
//
// 它只搬运字符串行，不认识 party-commercial 的任何领域类型：词汇翻译在
// adapters/partycommercial 那半边。两半分开是两条架构门禁的交集——翻译不许待在通用
// postgres 包里，驱动不许出现在持久化适配器之外。
type CommercialResolutionKeyStore struct {
	db *bentopg.DB
}

func NewCommercialResolutionKeyStore(db *bentopg.DB) (*CommercialResolutionKeyStore, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &CommercialResolutionKeyStore{db: db}, nil
}

var _ pspartycommercial.ResolutionKeyStore = (*CommercialResolutionKeyStore)(nil)

// resolutionKeyContentColumns 是一版口径的内容列，读写与比对都按这个次序。
const resolutionKeyContentColumns = `scope_ref, legal_entity_ref, anchor_policy_version, required_bases,
		        settlement_counterparty_ref, settlement_charge_scope_ref, settlement_currency_code,
		        credit_level, credit_charge_type`

// resolutionKeyScan 收一版口径的内容列；没登的维在库里是 NULL，读回成空串。
type resolutionKeyScan struct {
	row                                                                *pspartycommercial.ResolutionKeyRow
	counterparty, chargeScope, currency, creditLevel, creditChargeType *string
}

func (scan *resolutionKeyScan) targets() []any {
	return []any{&scan.row.Scope, &scan.row.LegalEntity, &scan.row.AnchorPolicy, &scan.row.RequiredBases,
		&scan.counterparty, &scan.chargeScope, &scan.currency, &scan.creditLevel, &scan.creditChargeType}
}

func (scan *resolutionKeyScan) settle() {
	scan.row.SettlementCounterparty = textOf(scan.counterparty)
	scan.row.SettlementChargeScope = textOf(scan.chargeScope)
	scan.row.SettlementCurrency = textOf(scan.currency)
	scan.row.CreditLevel = textOf(scan.creditLevel)
	scan.row.CreditChargeType = textOf(scan.creditChargeType)
}

// RegisterResolutionKey 给一个账户登一版口径。先读回最新一版再决定写不写，答`已登记`与`内容冲突`的两条路一行不动。
//
// 内容与最新一版相同、起用也不比它早，就是没有要改的：重放一次登记、重复点保存都落在这里，不多长出一版。除此之外调用方必须
// 说得出自己是在哪一版上改的（BaseVersion）：对不上说明中间有人登过新版，照写会把那一版的改动盖掉。
func (repository *CommercialResolutionKeyStore) RegisterResolutionKey(
	ctx context.Context,
	row pspartycommercial.ResolutionKeyRow,
	revision pspartycommercial.ResolutionKeyRevision,
) (pspartycommercial.ResolutionKeySaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return pspartycommercial.ResolutionKeySaveOutcomeInvalid, fmt.Errorf("register resolution key: %w", err)
	}

	// 「从现在起」由库的时钟定，与 registered_at 的缺省值是同一个事务时刻。
	var startsAt time.Time
	if err := executor.QueryRow(ctx, `SELECT COALESCE($1::timestamptz, now())`, optionalInstant(revision.EffectiveFrom)).Scan(&startsAt); err != nil {
		return pspartycommercial.ResolutionKeySaveOutcomeInvalid, fmt.Errorf("register resolution key: %w", err)
	}

	latest := resolutionKeyScan{row: &pspartycommercial.ResolutionKeyRow{}}
	var latestVersion int
	var latestFrom *time.Time
	err = executor.QueryRow(ctx,
		`SELECT version, effective_from, `+resolutionKeyContentColumns+`
		   FROM parcel_shipment.commercial_resolution_key_registration
		  WHERE tenant_id = $1 AND customer_account_id = $2
		  ORDER BY version DESC LIMIT 1`,
		row.TenantID, row.CustomerAccountID,
	).Scan(append([]any{&latestVersion, &latestFrom}, latest.targets()...)...)
	registered := !errors.Is(err, pgx.ErrNoRows)
	if registered && err != nil {
		return pspartycommercial.ResolutionKeySaveOutcomeInvalid, fmt.Errorf("register resolution key: %w", err)
	}
	if registered {
		latest.settle()
		if sameResolutionKeyContent(*latest.row, row) && (latestFrom == nil || !startsAt.Before(*latestFrom)) {
			return pspartycommercial.ResolutionKeyAlreadyRegistered, nil
		}
	}
	if revision.BaseVersion != latestVersion {
		return pspartycommercial.ResolutionKeyContentConflict, nil
	}

	effectiveFrom := &startsAt
	if latestVersion == 0 {
		effectiveFrom = nil
	}
	// 两个人同时在同一版上改，先提交的占住版本号，后到的落在冲突上，与「中间有人登过新版」同一格。
	tag, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.commercial_resolution_key_registration
			(tenant_id, customer_account_id, version, effective_from, registered_by, `+resolutionKeyContentColumns+`)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		 ON CONFLICT (tenant_id, customer_account_id, version) DO NOTHING`,
		row.TenantID,
		row.CustomerAccountID,
		latestVersion+1,
		effectiveFrom,
		nullableText(revision.RegisteredBy),
		row.Scope,
		row.LegalEntity,
		row.AnchorPolicy,
		row.RequiredBases,
		// 缺席写 NULL 不写空串：库内 `..._settlement_paired` / `..._credit_paired` 按 IS NULL
		// 判在场与否，空串会被它们当成在场，于是一行不该带选择维度的登记从缝里过去。
		nullableText(row.SettlementCounterparty),
		nullableText(row.SettlementChargeScope),
		nullableText(row.SettlementCurrency),
		nullableText(row.CreditLevel),
		nullableText(row.CreditChargeType),
	)
	if err != nil {
		return pspartycommercial.ResolutionKeySaveOutcomeInvalid, fmt.Errorf("register resolution key: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return pspartycommercial.ResolutionKeyContentConflict, nil
	}
	return pspartycommercial.ResolutionKeySaved, nil
}

// sameResolutionKeyContent 比两版口径是不是同一套。结算三维与信用二维一并比：漏比它，一次改维会被答成`已登记`，而库里留着旧维。
// 锚点策略版本不比：它由产品给，不是登记方填的内容。
func sameResolutionKeyContent(existing, incoming pspartycommercial.ResolutionKeyRow) bool {
	return existing.Scope == incoming.Scope &&
		existing.LegalEntity == incoming.LegalEntity &&
		sameResolutionBases(existing.RequiredBases, incoming.RequiredBases) &&
		existing.SettlementCounterparty == incoming.SettlementCounterparty &&
		existing.SettlementChargeScope == incoming.SettlementChargeScope &&
		existing.SettlementCurrency == incoming.SettlementCurrency &&
		existing.CreditLevel == incoming.CreditLevel &&
		existing.CreditChargeType == incoming.CreditChargeType
}

func optionalInstant(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	utc := at.UTC()
	return &utc
}

// textOf 是 nullableText 的反向：库里的 NULL 读回成空串，登记面据此判「这一维缺席」。
func textOf(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// FindResolutionKey 读回一个账户在 asOf 那一刻作数的一版。查无行是 (zero, false, nil)：显式未配置等租户来登记，
// 读取失败等依赖恢复，压成一格调用方就不知道该催人还是该重试。
//
// 第一版不看登记时刻：它从来都作数，且早于它的委托接不下来，按登记时刻挡它只会把时钟偏差答成「没登记」。
func (repository *CommercialResolutionKeyStore) FindResolutionKey(
	ctx context.Context,
	tenant, customer string,
	asOf pspartycommercial.ResolutionKeyAsOf,
) (pspartycommercial.ResolutionKeyRow, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return pspartycommercial.ResolutionKeyRow{}, false, fmt.Errorf("find resolution key: %w", err)
	}
	return findResolutionKey(ctx, querier, tenant, customer, asOf)
}

// findResolutionKey 是选版的那一条 SQL，委托详情上的商业范围也走它：另写一条，详情显的范围与授权问的范围迟早不是同一版。
func findResolutionKey(
	ctx context.Context,
	querier bentopg.Querier,
	tenant, customer string,
	asOf pspartycommercial.ResolutionKeyAsOf,
) (pspartycommercial.ResolutionKeyRow, bool, error) {
	none := pspartycommercial.ResolutionKeyRow{}
	if asOf.SubmittedAt.IsZero() {
		return none, false, fmt.Errorf("find resolution key: the submission instant is required")
	}
	row := pspartycommercial.ResolutionKeyRow{TenantID: tenant, CustomerAccountID: customer}
	scan := resolutionKeyScan{row: &row}
	err := querier.QueryRow(ctx,
		`SELECT `+resolutionKeyContentColumns+`
		   FROM parcel_shipment.commercial_resolution_key_registration
		  WHERE tenant_id = $1 AND customer_account_id = $2
		    AND (version = 1
		         OR (effective_from <= $3 AND ($4::timestamptz IS NULL OR registered_at <= $4)))
		  ORDER BY version DESC LIMIT 1`,
		tenant, customer, asOf.SubmittedAt.UTC(), optionalInstant(asOf.AcceptedAt),
	).Scan(scan.targets()...)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("find resolution key: %w", err)
	}
	scan.settle()
	return row, true, nil
}

// ResolutionKeyListing 是列表读回的一版：口径加版本、起用与登记三件事。
type ResolutionKeyListing struct {
	Row     pspartycommercial.ResolutionKeyRow
	Version int
	// EffectiveFrom 为零是第一版：从来都按它办。
	EffectiveFrom time.Time
	// Started 报告此刻已经起用；起用了的里头版本号最大的那一版就是现行的。
	Started      bool
	RegisteredAt time.Time
	// RegisteredBy 为空是没有留下登记人（受控 CLI 登的，或留登记人之前登的）。
	RegisteredBy string
}

// ListResolutionKeys 读回一个租户登过的全部版本，按客户账户排，同一账户新版在前。行数随账户数与改动次数，不分页。
func (repository *CommercialResolutionKeyStore) ListResolutionKeys(ctx context.Context, tenant string) ([]ResolutionKeyListing, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list resolution keys: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT customer_account_id, version, effective_from, effective_from IS NULL OR effective_from <= now(),
		        registered_at, registered_by, `+resolutionKeyContentColumns+`
		   FROM parcel_shipment.commercial_resolution_key_registration
		  WHERE tenant_id = $1
		  ORDER BY customer_account_id, version DESC`,
		tenant,
	)
	if err != nil {
		return nil, fmt.Errorf("list resolution keys: %w", err)
	}
	defer rows.Close()
	listings := []ResolutionKeyListing{}
	for rows.Next() {
		listing := ResolutionKeyListing{Row: pspartycommercial.ResolutionKeyRow{TenantID: tenant}}
		scan := resolutionKeyScan{row: &listing.Row}
		var effectiveFrom *time.Time
		var registeredBy *string
		if err := rows.Scan(append([]any{&listing.Row.CustomerAccountID, &listing.Version, &effectiveFrom, &listing.Started,
			&listing.RegisteredAt, &registeredBy}, scan.targets()...)...); err != nil {
			return nil, fmt.Errorf("list resolution keys: %w", err)
		}
		scan.settle()
		if effectiveFrom != nil {
			listing.EffectiveFrom = *effectiveFrom
		}
		listing.RegisteredBy = textOf(registeredBy)
		listings = append(listings, listing)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list resolution keys: %w", err)
	}
	return listings, nil
}

func sameResolutionBases(existing, incoming []string) bool {
	if len(existing) != len(incoming) {
		return false
	}
	set := make(map[string]bool, len(existing))
	for _, base := range existing {
		set[base] = true
	}
	for _, base := range incoming {
		if !set[base] {
			return false
		}
	}
	return true
}
