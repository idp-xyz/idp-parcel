// Package docnumberpg 是单据编号规则册与平台序列的 PostgreSQL 适配器（ADR-0355 决定四、六）。
//
// 规则册在本仓自己的 schema（migrate.SchemaDocumentNumbering）；序列表的资产归平台库，本包只用平台的
// `numbering/postgres` 在 migrate.SchemaPlatform 上构造序列存储，不复制它的 SQL。
package docnumberpg

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-platform-go/numbering"
	numberingpg "go.idp.xyz/idp-platform-go/numbering/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// Store 是规则册与加扰密钥的存储，同时答取号编排「是否在开立事务里」。
//
// 读走 ReadExecutor：在事务里读事务内的快照，在事务外读连接池——读口不必为了读册开一笔事务。写走 RequireExecutor，
// 无事务即拒，同框架合同对写参与者的要求。
type Store struct {
	db *bentopg.DB
}

var (
	_ docnumber.RuleBook           = (*Store)(nil)
	_ docnumber.SeriesLedger       = (*Store)(nil)
	_ docnumber.TransactionScope   = (*Store)(nil)
	_ docnumber.ScrambleSecretBook = (*Store)(nil)
)

func NewStore(db *bentopg.DB) (*Store, error) {
	if db == nil {
		return nil, errors.New("document numbering postgres: db is nil")
	}
	return &Store{db: db}, nil
}

// NewSequences 在平台 schema 上构造平台的序列存储。它与调用方的开立事务必须接在同一个 *bentopg.DB 上：框架按 DB
// 认事务归属，换一个 DB 构造的序列存储在调用方事务里会被拒。
func NewSequences(db *bentopg.DB) (numbering.SequenceAllocator, error) {
	store, err := numberingpg.NewSequenceStore(db, numberingpg.WithSchema(migrate.SchemaPlatform))
	if err != nil {
		return nil, fmt.Errorf("document numbering postgres: sequence store: %w", err)
	}
	return store, nil
}

// RequireTransaction 答 ctx 是否带着本 DB 的事务。
func (store *Store) RequireTransaction(ctx context.Context) error {
	if _, err := store.db.RequireExecutor(ctx); err != nil {
		return err
	}
	return nil
}

const ruleQuery = `SELECT ` + ruleColumns + `,
       (SELECT jsonb_build_object('At',w.withdrawn_at,'By',w.withdrawn_by,'Reason',w.reason)
        FROM document_numbering.schedule_withdrawal w
        WHERE w.tenant_id=v.tenant_id AND w.type_code=v.type_code AND w.effective_from=v.effective_from)
 FROM document_numbering.rule_version v`

const ruleColumns = `tenant_id, type_code, template, start_sequence, check_algorithm, effective_from, registered_by, registered_at, reason`

// AppendRuleVersion 追加一版；同（租户，类型，生效时刻）已在册时不落，交回在册那一版。并发两笔同键追加时，后到者的
// INSERT 等前者提交后走 DO NOTHING，随后的 SELECT 在读已提交下看得见前者那一行。
func (store *Store) AppendRuleVersion(ctx context.Context, version docnumber.RuleVersion) (docnumber.RuleVersion, bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return docnumber.RuleVersion{}, false, fmt.Errorf("append rule version: %w", err)
	}
	stored, err := scanRule(executor.QueryRow(ctx, `
		INSERT INTO document_numbering.rule_version (`+ruleColumns+`)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		ON CONFLICT (tenant_id, type_code, effective_from) DO NOTHING
		RETURNING `+ruleColumns+`, NULL::jsonb`,
		version.Tenant, string(version.Type), version.Template, version.StartSequence, string(version.CheckAlgorithm),
		version.EffectiveFrom, version.RegisteredBy, version.RegisteredAt, version.Reason))
	if err == nil {
		return stored, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return docnumber.RuleVersion{}, false, fmt.Errorf("append rule version: %w", err)
	}
	existing, err := scanRule(executor.QueryRow(ctx, ruleQuery+`
		WHERE tenant_id = $1 AND type_code = $2 AND effective_from = $3`,
		version.Tenant, string(version.Type), version.EffectiveFrom))
	if err != nil {
		return docnumber.RuleVersion{}, false, fmt.Errorf("read the rule version holding that moment: %w", err)
	}
	return existing, false, nil
}

func (store *Store) EffectiveRuleVersion(ctx context.Context, tenant string, code docnumber.TypeCode, at time.Time) (docnumber.RuleVersion, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return docnumber.RuleVersion{}, false, fmt.Errorf("read effective rule version: %w", err)
	}
	version, err := scanRule(querier.QueryRow(ctx, ruleQuery+`
		WHERE tenant_id = $1 AND type_code = $2 AND effective_from <= $3
          AND NOT EXISTS (SELECT 1 FROM document_numbering.schedule_withdrawal w WHERE w.tenant_id=v.tenant_id AND w.type_code=v.type_code AND w.effective_from=v.effective_from)
		ORDER BY effective_from DESC
		LIMIT 1`,
		tenant, string(code), at))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return docnumber.RuleVersion{}, false, nil
	case err != nil:
		return docnumber.RuleVersion{}, false, fmt.Errorf("read effective rule version: %w", err)
	}
	return version, true, nil
}

func (store *Store) RuleVersions(ctx context.Context, tenant string) ([]docnumber.RuleVersion, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("read rule versions: %w", err)
	}
	rows, err := querier.Query(ctx, ruleQuery+`
		WHERE tenant_id = $1
		ORDER BY type_code, effective_from`, tenant)
	if err != nil {
		return nil, fmt.Errorf("read rule versions: %w", err)
	}
	defer rows.Close()
	var versions []docnumber.RuleVersion
	for rows.Next() {
		version, err := scanRule(rows)
		if err != nil {
			return nil, fmt.Errorf("read rule versions: %w", err)
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read rule versions: %w", err)
	}
	return versions, nil
}

// AdvanceSeries 一条语句里定偏移、算流水并记下：偏移取「在册的」与「起始流水减去平台刚分出的值」里大的那个，
// 所以只增不减；流水就是平台的值加偏移。头一回见这条号段这个周期时没有在册的偏移，按零算。
func (store *Store) AdvanceSeries(ctx context.Context, key docnumber.SeriesKey, allocated, startSequence int64, at time.Time) (int64, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("advance series: %w", err)
	}
	var sequence int64
	err = executor.QueryRow(ctx, `
		INSERT INTO document_numbering.series_usage AS usage
		       (tenant_id, type_code, series, period, sequence_offset, last_sequence, last_issued_at)
		VALUES ($1, $2, $3, $4, GREATEST($6::bigint - $5::bigint, 0), $5::bigint + GREATEST($6::bigint - $5::bigint, 0), $7)
		ON CONFLICT (tenant_id, type_code, series, period) DO UPDATE
		   SET sequence_offset = GREATEST(usage.sequence_offset, $6::bigint - $5::bigint),
		       last_sequence   = $5::bigint + GREATEST(usage.sequence_offset, $6::bigint - $5::bigint),
		       last_issued_at  = $7
		RETURNING last_sequence`,
		key.Tenant, string(key.Type), key.Series, key.Period, allocated, startSequence, at).Scan(&sequence)
	if err != nil {
		return 0, fmt.Errorf("advance series: %w", err)
	}
	return sequence, nil
}

// RecordIssuedNumber 把刚出的号记到这条号段这个周期的那一行上。那一行由同一事务里先行的 AdvanceSeries 写下，
// 改不到行就是调用顺序错了，不悄悄放过。
func (store *Store) RecordIssuedNumber(ctx context.Context, key docnumber.SeriesKey, number string) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record issued number: %w", err)
	}
	tag, err := executor.Exec(ctx, `
		UPDATE document_numbering.series_usage
		   SET last_number = $5
		 WHERE tenant_id = $1 AND type_code = $2 AND series = $3 AND period = $4`,
		key.Tenant, string(key.Type), key.Series, key.Period, number)
	if err != nil {
		return fmt.Errorf("record issued number: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("record issued number: series row of %s/%s is missing; advance the series first", key.Tenant, key.Type)
	}
	return nil
}

func (store *Store) RecentSeriesUsage(ctx context.Context, tenant string, perType int) ([]docnumber.SeriesUsage, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("read series usage: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT type_code, series, period, last_sequence, COALESCE(last_number, ''), last_issued_at
		  FROM (SELECT usage.*,
		               row_number() OVER (PARTITION BY type_code ORDER BY last_issued_at DESC, period DESC, series) AS recency
		          FROM document_numbering.series_usage AS usage
		         WHERE tenant_id = $1) AS ranked
		 WHERE recency <= $2
		 ORDER BY type_code, recency`, tenant, perType)
	if err != nil {
		return nil, fmt.Errorf("read series usage: %w", err)
	}
	defer rows.Close()
	var usage []docnumber.SeriesUsage
	for rows.Next() {
		var row docnumber.SeriesUsage
		var code string
		if err := rows.Scan(&code, &row.Series, &row.Period, &row.LastSequence, &row.LastNumber, &row.LastIssuedAt); err != nil {
			return nil, fmt.Errorf("read series usage: %w", err)
		}
		row.Type, row.LastIssuedAt = docnumber.TypeCode(code), row.LastIssuedAt.UTC()
		usage = append(usage, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read series usage: %w", err)
	}
	return usage, nil
}

const timeZoneQuery = `SELECT ` + timeZoneColumns + `,
       (SELECT jsonb_build_object('At',w.withdrawn_at,'By',w.withdrawn_by,'Reason',w.reason)
        FROM document_numbering.schedule_withdrawal w
        WHERE w.tenant_id=v.tenant_id AND w.type_code='' AND w.effective_from=v.effective_from)
 FROM document_numbering.numbering_time_zone_version v`

const timeZoneColumns = `tenant_id, time_zone, effective_from, registered_by, registered_at, reason`

// AppendTimeZoneVersion 追加一版单据编号时区，同键语义同 AppendRuleVersion。
func (store *Store) AppendTimeZoneVersion(ctx context.Context, version docnumber.TimeZoneVersion) (docnumber.TimeZoneVersion, bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return docnumber.TimeZoneVersion{}, false, fmt.Errorf("append numbering time zone version: %w", err)
	}
	stored, err := scanTimeZone(executor.QueryRow(ctx, `
		INSERT INTO document_numbering.numbering_time_zone_version (`+timeZoneColumns+`)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (tenant_id, effective_from) DO NOTHING
		RETURNING `+timeZoneColumns+`, NULL::jsonb`,
		version.Tenant, version.TimeZone, version.EffectiveFrom, version.RegisteredBy, version.RegisteredAt, version.Reason))
	if err == nil {
		return stored, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return docnumber.TimeZoneVersion{}, false, fmt.Errorf("append numbering time zone version: %w", err)
	}
	existing, err := scanTimeZone(executor.QueryRow(ctx, timeZoneQuery+`
		WHERE tenant_id = $1 AND effective_from = $2`,
		version.Tenant, version.EffectiveFrom))
	if err != nil {
		return docnumber.TimeZoneVersion{}, false, fmt.Errorf("read the numbering time zone version holding that moment: %w", err)
	}
	return existing, false, nil
}

func (store *Store) EffectiveTimeZoneVersion(ctx context.Context, tenant string, at time.Time) (docnumber.TimeZoneVersion, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return docnumber.TimeZoneVersion{}, false, fmt.Errorf("read effective numbering time zone: %w", err)
	}
	version, err := scanTimeZone(querier.QueryRow(ctx, timeZoneQuery+`
		WHERE tenant_id = $1 AND effective_from <= $2
          AND NOT EXISTS (SELECT 1 FROM document_numbering.schedule_withdrawal w WHERE w.tenant_id=v.tenant_id AND w.type_code='' AND w.effective_from=v.effective_from)
		ORDER BY effective_from DESC
		LIMIT 1`,
		tenant, at))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return docnumber.TimeZoneVersion{}, false, nil
	case err != nil:
		return docnumber.TimeZoneVersion{}, false, fmt.Errorf("read effective numbering time zone: %w", err)
	}
	return version, true, nil
}

func (store *Store) TimeZoneVersions(ctx context.Context, tenant string) ([]docnumber.TimeZoneVersion, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("read numbering time zone versions: %w", err)
	}
	rows, err := querier.Query(ctx, timeZoneQuery+`
		WHERE tenant_id = $1
		ORDER BY effective_from`, tenant)
	if err != nil {
		return nil, fmt.Errorf("read numbering time zone versions: %w", err)
	}
	defer rows.Close()
	var versions []docnumber.TimeZoneVersion
	for rows.Next() {
		version, err := scanTimeZone(rows)
		if err != nil {
			return nil, fmt.Errorf("read numbering time zone versions: %w", err)
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read numbering time zone versions: %w", err)
	}
	return versions, nil
}

// EstablishScrambleSecret 落这个租户的加扰密钥；已有一把时不落，交回在册那一把的登记事实。并发两笔时后到者的 INSERT 等前者
// 提交后走 DO NOTHING，随后的 SELECT 在读已提交下看得见前者那一行——两个人同时点「生成」，落下的只有一把。
func (store *Store) EstablishScrambleSecret(ctx context.Context, tenant, secret, registeredBy string, registeredAt time.Time) (docnumber.ScrambleSecretStanding, bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return docnumber.ScrambleSecretStanding{}, false, fmt.Errorf("establish scramble secret: %w", err)
	}
	standing, err := scanSecretStanding(executor.QueryRow(ctx, `
		INSERT INTO document_numbering.scramble_secret (tenant_id, secret, registered_by, registered_at)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (tenant_id) DO NOTHING
		RETURNING registered_by, registered_at`,
		tenant, secret, registeredBy, registeredAt))
	if err == nil {
		return standing, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return docnumber.ScrambleSecretStanding{}, false, fmt.Errorf("establish scramble secret: %w", err)
	}
	existing, err := scanSecretStanding(executor.QueryRow(ctx, `
		SELECT registered_by, registered_at FROM document_numbering.scramble_secret WHERE tenant_id = $1`, tenant))
	if err != nil {
		return docnumber.ScrambleSecretStanding{}, false, fmt.Errorf("read the standing scramble secret: %w", err)
	}
	return existing, false, nil
}

// ScrambleSecretStanding 答这个租户有没有加扰密钥、谁在什么时刻生成的。查询不取 secret 那一列：登记、预览与读口都只要这一格。
func (store *Store) ScrambleSecretStanding(ctx context.Context, tenant string) (docnumber.ScrambleSecretStanding, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return docnumber.ScrambleSecretStanding{}, fmt.Errorf("read scramble secret standing: %w", err)
	}
	standing, err := scanSecretStanding(querier.QueryRow(ctx, `
		SELECT registered_by, registered_at FROM document_numbering.scramble_secret WHERE tenant_id = $1`, tenant))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return docnumber.ScrambleSecretStanding{}, nil
	case err != nil:
		return docnumber.ScrambleSecretStanding{}, fmt.Errorf("read scramble secret standing: %w", err)
	}
	return standing, nil
}

// ScrambleSecret 交回这个租户的密钥，只给取号渲染用。
func (store *Store) ScrambleSecret(ctx context.Context, tenant string) (string, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return "", false, fmt.Errorf("read scramble secret: %w", err)
	}
	var secret string
	err = querier.QueryRow(ctx, `SELECT secret FROM document_numbering.scramble_secret WHERE tenant_id = $1`, tenant).Scan(&secret)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return "", false, nil
	case err != nil:
		return "", false, fmt.Errorf("read scramble secret: %w", err)
	}
	return secret, true, nil
}

func scanSecretStanding(row pgx.Row) (docnumber.ScrambleSecretStanding, error) {
	standing := docnumber.ScrambleSecretStanding{Established: true}
	if err := row.Scan(&standing.RegisteredBy, &standing.RegisteredAt); err != nil {
		return docnumber.ScrambleSecretStanding{}, err
	}
	standing.RegisteredAt = standing.RegisteredAt.UTC()
	return standing, nil
}

func scanRule(row pgx.Row) (docnumber.RuleVersion, error) {
	var version docnumber.RuleVersion
	var code, check string
	if err := row.Scan(&version.Tenant, &code, &version.Template, &version.StartSequence, &check,
		&version.EffectiveFrom, &version.RegisteredBy, &version.RegisteredAt, &version.Reason, &version.Withdrawal); err != nil {
		return docnumber.RuleVersion{}, err
	}
	version.Type, version.CheckAlgorithm = docnumber.TypeCode(code), docnumber.CheckAlgorithm(check)
	version.EffectiveFrom, version.RegisteredAt = version.EffectiveFrom.UTC(), version.RegisteredAt.UTC()
	return version, nil
}

func scanTimeZone(row pgx.Row) (docnumber.TimeZoneVersion, error) {
	var version docnumber.TimeZoneVersion
	if err := row.Scan(&version.Tenant, &version.TimeZone, &version.EffectiveFrom, &version.RegisteredBy, &version.RegisteredAt, &version.Reason, &version.Withdrawal); err != nil {
		return docnumber.TimeZoneVersion{}, err
	}
	version.EffectiveFrom, version.RegisteredAt = version.EffectiveFrom.UTC(), version.RegisteredAt.UTC()
	return version, nil
}
