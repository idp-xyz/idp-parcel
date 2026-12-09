package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// SignalEpisodes 实现 ports.SignalEpisodeStore。发作期与它的分诊结论分两表、
// SaveRaised 同一事务写入——只落发作期不落结论，重试会走进「已有活跃发作期」那一支
// 去记命中，结论就永远补不上了（端口注释钉的正是这半句）。
type SignalEpisodes struct {
	db *bentopg.DB
}

func NewSignalEpisodes(db *bentopg.DB) (*SignalEpisodes, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &SignalEpisodes{db: db}, nil
}

// FindLatestForCause 按租户+对象+类型+因果条件取回最近一次发作期，含已结束的——「已结束+再命中」要据它建立关联的新发作期，
// 只查活跃会把重开误判成首启。重开的首命中允许与前期结束同刻，started_at 并列时由到达序（seq）裁决。读回经
// RehydrateSignalEpisode 重验生命周期形状。
func (repository *SignalEpisodes) FindLatestForCause(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ExceptionSignalKindReference,
	cause domain.CausalConditionReference,
) (*domain.SignalEpisode, bool, error) {
	return repository.findLatest(ctx, tenant, parcel, kind,
		` AND causal_condition = $4`, cause.String())
}

// FindLatest 按租户+对象+类型取回最近一次发作期，不问因果条件（端口头注说了谁用、谁不该用）。
func (repository *SignalEpisodes) FindLatest(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ExceptionSignalKindReference,
) (*domain.SignalEpisode, bool, error) {
	return repository.findLatest(ctx, tenant, parcel, kind, ``)
}

var _ ports.SignalEpisodeLookup = (*SignalEpisodes)(nil)

// FindEpisode 按标识找回这件对象这一类信号的那一期；标识不属于它们就答没有。
func (repository *SignalEpisodes) FindEpisode(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ExceptionSignalKindReference,
	episode domain.EpisodeID,
) (*domain.SignalEpisode, bool, error) {
	return repository.findLatest(ctx, tenant, parcel, kind, ` AND episode_id = $4`, episode.String())
}

func (repository *SignalEpisodes) findLatest(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ExceptionSignalKindReference,
	narrowing string,
	narrowingArgs ...any,
) (*domain.SignalEpisode, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("find latest episode: %w", err)
	}

	var (
		episodeID, causeRef, ruleRef, confidenceRef string
		basisJSON                                   []byte
		hits                                        int
		startedAt, lastHitAt                        time.Time
		releaseBasis, priorEpisode                  *string
		endedAt                                     *time.Time
	)
	args := append([]any{tenant.String(), parcel.String(), kind.String()}, narrowingArgs...)
	err = querier.QueryRow(ctx,
		`SELECT episode_id, causal_condition, rule_ref, confidence_ref, fact_basis, hits, started_at, last_hit_at,
		        release_basis, ended_at, prior_episode
		   FROM visibility_exception.signal_episode
		  WHERE tenant_id = $1 AND parcel_ref = $2 AND kind_ref = $3`+narrowing+`
		  ORDER BY started_at DESC, seq DESC
		  LIMIT 1`,
		args...,
	).Scan(&episodeID, &causeRef, &ruleRef, &confidenceRef, &basisJSON, &hits, &startedAt, &lastHitAt,
		&releaseBasis, &endedAt, &priorEpisode)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("find latest episode: %w", err)
	}

	snapshot := domain.SignalEpisodeSnapshot{
		Kind:      kind,
		Parcel:    parcel,
		Hits:      hits,
		StartedAt: startedAt,
		LastHitAt: lastHitAt,
	}
	if snapshot.ID, err = domain.NewEpisodeID(episodeID); err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	if snapshot.Cause, err = domain.NewCausalConditionReference(causeRef); err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	if snapshot.Rule, err = domain.NewSignalRuleVersionReference(ruleRef); err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	if snapshot.Confidence, err = domain.NewConfidenceReference(confidenceRef); err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	if snapshot.Basis, err = signalFactBasisFromJSON(basisJSON); err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	if releaseBasis != nil {
		snapshot.ReleaseBasis = *releaseBasis
	}
	if endedAt != nil {
		snapshot.EndedAt = *endedAt
	}
	if priorEpisode != nil {
		if snapshot.PriorEpisode, err = domain.NewEpisodeID(*priorEpisode); err != nil {
			return nil, false, fmt.Errorf("rebuild episode: %w", err)
		}
	}

	episode, err := domain.RehydrateSignalEpisode(snapshot)
	if err != nil {
		return nil, false, fmt.Errorf("rebuild episode: %w", err)
	}
	return episode, true, nil
}

// signalFactBasisRow 是事实依据一条在 fact_basis 列里的形状（迁移 0029）。判断标识可缺，缺时不写键。
type signalFactBasisRow struct {
	Source    string `json:"source"`
	Fact      string `json:"fact"`
	Version   string `json:"version"`
	Judgement string `json:"judgement,omitempty"`
}

func signalFactBasisToJSON(basis []domain.SignalFactBasis) ([]byte, error) {
	rows := make([]signalFactBasisRow, 0, len(basis))
	for _, item := range basis {
		rows = append(rows, signalFactBasisRow{
			Source:    item.Source.String(),
			Fact:      item.Fact.String(),
			Version:   item.Version.String(),
			Judgement: item.Judgement,
		})
	}
	return json.Marshal(rows)
}

// signalFactBasisFromJSON 把列值译回事实依据。每一格都经领域构造函数重立，立不起来就整行报错：跳过一条会把「依据少了一条」
// 读成「依据就这些」。
func signalFactBasisFromJSON(raw []byte) ([]domain.SignalFactBasis, error) {
	var rows []signalFactBasisRow
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, fmt.Errorf("fact basis: %w", err)
	}
	basis := make([]domain.SignalFactBasis, 0, len(rows))
	for _, row := range rows {
		source, err := basisSourceFrom(row.Source)
		if err != nil {
			return nil, fmt.Errorf("fact basis: %w", err)
		}
		fact, err := domain.NewSourceFactReference(row.Fact)
		if err != nil {
			return nil, fmt.Errorf("fact basis: %w", err)
		}
		version, err := domain.NewSourceFactVersion(row.Version)
		if err != nil {
			return nil, fmt.Errorf("fact basis: %w", err)
		}
		basis = append(basis, domain.SignalFactBasis{Source: source, Fact: fact, Version: version, Judgement: row.Judgement})
	}
	return basis, nil
}

// basisSourceFrom 比 sourceContextFrom 多认一格「操作员登记」：它只在信号的事实依据上出现，已接受事实那张表上没有它。
func basisSourceFrom(value string) (domain.SourceContext, error) {
	if value == domain.SourceOperatorRecord.String() {
		return domain.SourceOperatorRecord, nil
	}
	return sourceContextFrom(value)
}

// SaveRaised 把新开或重开的发作期、它的分诊结论以及（走向为自动建案时）随之建立的
// 案件同一事务写入。发作期是新键新行，并发撞键不是业务答案而是身份签发失守——不译
// ON CONFLICT，让唯一约束如实报错，事务整体回退后重试会在 FindLatestForCause 看到赢家。
//
// 走 RequireExecutor：几条 INSERT 必须同生共死，这正是本方法存在的理由。案件那一条
// 与结论成对（ports.RaisedSignalRecord）：写入前核对，不成对的记录不落——落了就是一份
// 写着 AUTO_ESTABLISH 却永远没有案件、或没说建案却凭空多出案件的记录。
func (repository *SignalEpisodes) SaveRaised(
	ctx context.Context,
	record ports.RaisedSignalRecord,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("save raised signal: %w", err)
	}
	if record.Episode == nil {
		return fmt.Errorf("save raised signal: episode is nil")
	}
	snapshot := record.Episode.Snapshot()
	if record.Parcel != snapshot.Parcel || record.Kind != snapshot.Kind {
		return fmt.Errorf("save raised signal: record scope disagrees with the episode")
	}
	if record.Conclusion.Episode() != snapshot.ID {
		return fmt.Errorf("save raised signal: conclusion belongs to another episode")
	}
	if (record.Conclusion.Outcome() == domain.AutoEstablishCase) != (record.Case != nil) {
		return fmt.Errorf("save raised signal: case and AUTO_ESTABLISH conclusion must come together")
	}
	if record.Case != nil && record.Case.Root() != snapshot.Parcel {
		return fmt.Errorf("save raised signal: case root disagrees with the signalled parcel")
	}

	basisJSON, err := signalFactBasisToJSON(snapshot.Basis)
	if err != nil {
		return fmt.Errorf("save raised signal: fact basis: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.signal_episode
			(tenant_id, episode_id, parcel_ref, kind_ref, causal_condition, rule_ref, confidence_ref, fact_basis,
			 hits, started_at, last_hit_at, release_basis, ended_at, prior_episode)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		record.Tenant.String(),
		snapshot.ID.String(),
		snapshot.Parcel.String(),
		snapshot.Kind.String(),
		snapshot.Cause.String(),
		snapshot.Rule.String(),
		snapshot.Confidence.String(),
		basisJSON,
		snapshot.Hits,
		snapshot.StartedAt,
		snapshot.LastHitAt,
		nullIfBlank(snapshot.ReleaseBasis),
		nullIfZeroTime(snapshot.EndedAt),
		nullIfBlank(snapshot.PriorEpisode.String()),
	); err != nil {
		return fmt.Errorf("save raised signal: episode: %w", err)
	}

	if _, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.triage_conclusion
			(tenant_id, episode_id, outcome, rule_ref, triaged_at)
		 VALUES ($1, $2, $3, $4, $5)`,
		record.Tenant.String(),
		record.Conclusion.Episode().String(),
		record.Conclusion.Outcome().String(),
		record.Conclusion.Rule().String(),
		record.Conclusion.TriagedAt(),
	); err != nil {
		return fmt.Errorf("save raised signal: conclusion: %w", err)
	}

	if record.Case != nil {
		// 案件按聚合完整形状落 0008 那张表：新建案件只有待响应格的列在场，接单、关闭与
		// 归并的列由各自的转移日后回填。案件标识是新键新行，撞键同发作期的处置。单据号随
		// 案件同一条 INSERT 落下（0033）：号是在本事务里取的，与案件同生共死。
		exceptionCase := record.Case.Snapshot()
		documentNumber, _ := exceptionCase.DocumentNumber.Number()
		if _, err := executor.Exec(ctx,
			`INSERT INTO visibility_exception.exception_case
				(tenant_id, case_id, root_parcel, impact_scope, responsible_team, phase,
				 established_at, first_response, closed_at, conclusion, merged_into,
				 document_number, document_number_absence)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
			record.Tenant.String(),
			exceptionCase.ID.String(),
			exceptionCase.Root.String(),
			exceptionCase.Scope.String(),
			exceptionCase.Team.String(),
			exceptionCase.Phase.String(),
			exceptionCase.EstablishedAt,
			nullIfZeroTime(exceptionCase.FirstResponse),
			nullIfZeroTime(exceptionCase.ClosedAt),
			nullIfBlank(exceptionCase.Conclusion),
			nullIfBlank(exceptionCase.MergedInto.String()),
			nullIfBlank(documentNumber),
			nullIfBlank(exceptionCase.DocumentNumber.StoredAbsence()),
		); err != nil {
			return fmt.Errorf("save raised signal: case: %w", err)
		}
	}
	// 这一原因有了发作期，案件撞号册上它那一行（若有）就算分诊过了：重驱建成的、或另一份命中赶在重驱之前走通的，一样销掉，
	// 免得重驱再把同一次命中交进来、在新发作期上多记一次命中。
	if err := resolveCaseNumberingCollision(ctx, executor, ports.CaseNumberingCollisionKey{
		Tenant: record.Tenant, Parcel: record.Parcel, Kind: record.Kind, Cause: snapshot.Cause,
	}); err != nil {
		return fmt.Errorf("save raised signal: %w", err)
	}
	return nil
}

// SaveHit 落同一发作期内的判断历史推进（命中数、末次命中，或结束时的解除依据）。
// 行不存在如实报错——命中只可能落在 FindLatestForCause 刚交回的发作期上；租户条件进语句
// （ADR-0003），另一个租户拿着同名发作期标识也改不动这一行。
func (repository *SignalEpisodes) SaveHit(
	ctx context.Context,
	tenant domain.TenantID,
	episode *domain.SignalEpisode,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("save signal hit: %w", err)
	}
	if episode == nil {
		return fmt.Errorf("save signal hit: episode is nil")
	}
	snapshot := episode.Snapshot()

	tag, err := executor.Exec(ctx,
		`UPDATE visibility_exception.signal_episode
		    SET hits = $3, last_hit_at = $4, release_basis = $5, ended_at = $6
		  WHERE tenant_id = $1 AND episode_id = $2`,
		tenant.String(),
		snapshot.ID.String(),
		snapshot.Hits,
		snapshot.LastHitAt,
		nullIfBlank(snapshot.ReleaseBasis),
		nullIfZeroTime(snapshot.EndedAt),
	)
	if err != nil {
		return fmt.Errorf("save signal hit: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("save signal hit: episode %s not found", snapshot.ID)
	}
	return nil
}

var _ ports.SignalEpisodeEnding = (*SignalEpisodes)(nil)

// SaveEnd 落一期发作期的结束。条件里带「仍然活跃」：两个人同时结束同一期，后落的那一笔零行、答 false，先落的依据与
// 结束人不被盖掉。租户条件进语句，理由同 SaveHit。
func (repository *SignalEpisodes) SaveEnd(
	ctx context.Context,
	tenant domain.TenantID,
	episode *domain.SignalEpisode,
	endedBy string,
) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("save signal episode end: %w", err)
	}
	if episode == nil || episode.Active() {
		return false, fmt.Errorf("save signal episode end: episode has not ended")
	}
	if strings.TrimSpace(endedBy) == "" {
		return false, fmt.Errorf("save signal episode end: who ended it is blank")
	}
	snapshot := episode.Snapshot()
	tag, err := executor.Exec(ctx,
		`UPDATE visibility_exception.signal_episode
		    SET release_basis = $3, ended_at = $4, ended_by = $5
		  WHERE tenant_id = $1 AND episode_id = $2 AND ended_at IS NULL`,
		tenant.String(), snapshot.ID.String(), snapshot.ReleaseBasis, snapshot.EndedAt, endedBy)
	if err != nil {
		return false, fmt.Errorf("save signal episode end: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func nullIfBlank(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func nullIfZeroTime(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}

// ParcelTracked 答本租户有没有这件包裹的当前追踪投影（ports.TrackedParcelLookup）。手工登记信号用它认包裹。
func (repository *SignalEpisodes) ParcelTracked(ctx context.Context, tenant domain.TenantID, parcel domain.TrackedParcelReference) (bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("parcel tracked: %w", err)
	}
	var tracked bool
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM visibility_exception.tracking_projection_current
		                 WHERE tenant_id = $1 AND parcel_ref = $2)`,
		tenant.String(), parcel.String()).Scan(&tracked); err != nil {
		return false, fmt.Errorf("parcel tracked: %w", err)
	}
	return tracked, nil
}
