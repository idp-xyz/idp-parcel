package bentocontract

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	psdocnumbering "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/docnumbering"
	psadapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pshandoff "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/productionhandoff"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber/docnumberpg"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件装配 `PBC-04`/`PBC-05`/`PBC-07` 共用的真实提交管线:真实的 UC-PS-001 编排
// （SubmitShipmentRequestHandler）接真实 PostgreSQL 适配器,事务边界按简报「事务边界」
// 的两段拍——来源保全独立提交,建单与「委托已提交」信封同事务原子。
//
// 两个边界壳只切事务,不含任何业务判断:生产接线（仍阻断在 Bento 闸门之后）要复用的
// 正是这两条边界,而不是这两个壳本身。归属权威与标识来源是隔离合成 `S` 替身——它们替的
// 是 Parcel 自有端口,不是框架合同（简报「实现准入检查」明文这不属「本地框架替身」）。

// submitFlowSubmittedAt 是提交管线的固定时钟读数。归属替身的有效区间锚在它上面,
// 门禁评估因此确定性通过;信封的 RecordedAt 另取一个错开的读数,两个时间位才分得出谁是谁。
var submitFlowSubmittedAt = contractSubmittedAt

// submitFlowRecordedAt 是意图适配器的固定时钟读数,与提交时刻显式错开——
// 「记录时间与领域发生时间分别填写」要靠两个不同的值才证得出。
var submitFlowRecordedAt = contractSubmittedAt.Add(5 * time.Minute)

type fixedContractClock struct{ at time.Time }

func (clock fixedContractClock) Now() time.Time { return clock.at }

// countingTransactor 数提交事务开了几次。PBC-07 的「不触发无条件自动重放」要拿它作证:
// 一次失败的 Handle 之后计数必须停在 1。提交事务是续办守卫开的那一笔(建单与信封并在其中),
// 所以计数器与注入口包在守卫上。
type countingTransactor struct {
	inner bentoapp.Transactor
	calls atomic.Int32
}

func (transactor *countingTransactor) WithinTransaction(
	ctx context.Context,
	fn bentoapp.TxFunc,
) error {
	transactor.calls.Add(1)
	return transactor.inner.WithinTransaction(ctx, fn)
}

// preservationBoundary 给来源保全的每笔写入各开一个事务（简报「事务边界」第一段）:
// 保全一经提交就不随后续步骤回滚,「后续解析或依赖失败不能删除该记录」由边界位置兑现。
type preservationBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.SourceSubmissionRepository
}

func (boundary preservationBoundary) FindPreserved(
	ctx context.Context,
	identity domain.SourceIdentity,
) (domain.SourceSubmissionFingerprint, bool, error) {
	return boundary.inner.FindPreserved(ctx, identity)
}

func (boundary preservationBoundary) Preserve(
	ctx context.Context,
	submission domain.SourceSubmissionFingerprint,
) error {
	return boundary.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return boundary.inner.Preserve(txCtx, submission)
	})
}

func (boundary preservationBoundary) AppendObservation(
	ctx context.Context,
	observed domain.SourceSubmissionFingerprint,
) error {
	return boundary.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return boundary.inner.AppendObservation(txCtx, observed)
	})
}

// submissionAnswerBoundary 给答出的答案每笔开一个事务;在续办守卫里调用时并进守卫那一笔,
// 与委托、信封同生共死。形状照 cmd/parcel-api 的同名壳。读口直通。
type submissionAnswerBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.SubmissionAnswers
}

func (boundary submissionAnswerBoundary) RecordSubmissionAnswer(
	ctx context.Context,
	identity domain.SourceIdentity,
	answer ports.SubmissionAnswer,
) error {
	return boundary.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return boundary.inner.RecordSubmissionAnswer(txCtx, identity, answer)
	})
}

func (boundary submissionAnswerBoundary) FindLatestSubmissionAnswer(
	ctx context.Context,
	identity domain.SourceIdentity,
) (ports.SubmissionAnswer, bool, error) {
	return boundary.inner.FindLatestSubmissionAnswer(ctx, identity)
}

func (boundary submissionAnswerBoundary) FindSubmissionAnswerForRequest(
	ctx context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequestID,
) (ports.SubmissionAnswer, bool, error) {
	return boundary.inner.FindSubmissionAnswerForRequest(ctx, identity, request)
}

// submissionContinuationGuard 开第二段那一笔事务:先取这份来源身份的咨询锁,再在锁里判归属、记答案、建单、交出信封,
// 各边界壳的写入都并进这一笔。形状照 cmd/parcel-api 的同名壳。
type submissionContinuationGuard struct {
	transactor bentoapp.Transactor
	locks      *psadapter.SubmissionAnswers
}

func (guard submissionContinuationGuard) Exclusively(
	ctx context.Context,
	identity domain.SourceIdentity,
	fn func(context.Context) error,
) error {
	return guard.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		if err := guard.locks.LockSubmission(txCtx, identity); err != nil {
			return err
		}
		return fn(txCtx)
	})
}

// submissionBoundary 是简报「事务边界」的第二段:建单与「委托已提交」信封在同一个事务里
// 成立或一起消失;在续办守卫里调用时并进守卫那一笔,连同这次的提交答案。已存在时这一段没有
// 写下任何东西,把答案交回编排按重放规则重答,不入队第二份意图。
type submissionBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.ShipmentRequestRepository
	handoff    ports.ShipmentRequestSubmittedHandoff
}

func (boundary submissionBoundary) FindBySourceIdentity(
	ctx context.Context,
	identity domain.SourceIdentity,
) (domain.ShipmentRequest, bool, error) {
	return boundary.inner.FindBySourceIdentity(ctx, identity)
}

func (boundary submissionBoundary) Insert(
	ctx context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestInsertOutcome, error) {
	var outcome ports.ShipmentRequestInsertOutcome
	err := boundary.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		inserted, err := boundary.inner.Insert(txCtx, identity, request)
		if err != nil {
			return err
		}
		outcome = inserted
		if inserted != ports.ShipmentRequestInserted {
			return nil
		}
		return boundary.handoff.HandOffShipmentRequestSubmitted(txCtx, ports.ShipmentRequestSubmittedHandoffIntent{
			Identity: identity,
			Request:  request,
		})
	})
	if err != nil {
		return ports.ShipmentRequestInsertOutcomeInvalid, err
	}
	return outcome, nil
}

func (boundary submissionBoundary) Save(
	ctx context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestSaveOutcome, error) {
	var outcome ports.ShipmentRequestSaveOutcome
	err := boundary.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		saved, err := boundary.inner.Save(txCtx, identity, request)
		if err != nil {
			return err
		}
		outcome = saved
		return nil
	})
	if err != nil {
		return ports.ShipmentRequestSaveOutcomeInvalid, err
	}
	return outcome, nil
}

// contractProductionOwnership 是归属权威的隔离合成 `S` 替身:对任何拟受理范围答
// 「本产品即当前唯一生产权威、准入开放」,有效区间锚在固定时钟上。命名夹具值,
// 不是生产默认——生产归属只能来自真实权威接线。
type contractProductionOwnership struct{ anchor time.Time }

func (authority contractProductionOwnership) DecideProductionOwnership(
	_ context.Context,
	scope domain.AdmissionScope,
) (domain.ProductionOwnershipDecision, error) {
	interval, err := domain.NewOwnershipValidityInterval(
		authority.anchor.Add(-time.Hour),
		authority.anchor.Add(24*time.Hour),
	)
	if err != nil {
		return domain.ProductionOwnershipDecision{}, err
	}
	decisionID, err := domain.NewProductionOwnershipDecisionID("PBC-OWN-DEC-01")
	if err != nil {
		return domain.ProductionOwnershipDecision{}, err
	}
	ruleVersion, err := domain.NewProductionOwnershipRuleVersion("PBC-OWN-RULE-01")
	if err != nil {
		return domain.ProductionOwnershipDecision{}, err
	}
	revision, err := domain.NewProductionOwnershipRevision("PBC-OWN-REV-01")
	if err != nil {
		return domain.ProductionOwnershipDecision{}, err
	}
	return domain.NewProductionOwnershipDecision(domain.ProductionOwnershipDecisionSpec{
		DecisionID:       decisionID,
		Scope:            scope,
		Authority:        domain.ProductionAuthorityIDPParcel,
		AdmissionControl: domain.AdmissionControlOpen,
		RuleVersion:      ruleVersion,
		AsOf:             authority.anchor.Add(-time.Minute),
		Validity:         interval,
		Revision:         revision,
		DecisionAt:       authority.anchor.Add(-time.Minute),
	})
}

// contractSubmissionIdentities 按序签发版本与任务标识。并发用例的多个协程都可能取号,
// 计数器因此是原子的;只有赢下建单的那一份进库。
type contractSubmissionIdentities struct{ counter atomic.Int64 }

func (identities *contractSubmissionIdentities) NextSubmissionVersionID(
	_ context.Context,
) (domain.SubmissionVersionID, error) {
	return domain.NewSubmissionVersionID(fmt.Sprintf("PBC-VER-%03d", identities.counter.Add(1)))
}

func (identities *contractSubmissionIdentities) NextAcceptanceDecisionTaskID(
	_ context.Context,
) (domain.AcceptanceDecisionTaskID, error) {
	return domain.NewAcceptanceDecisionTaskID(fmt.Sprintf("PBC-TASK-%03d", identities.counter.Add(1)))
}

// shipmentDocumentNumberIssuer 装委托的取号适配器（ADR-0355）：取号编排、平台序列与规则册都是生产件，接在同一个 db 上，取号
// 并进续办守卫那一笔。类型汇总在 cmd 一侧、本包导入不到，这里只汇总委托这一类——管线只开立委托。合成租户没登单据编号时区，
// 委托照常建成、记「单据编号时区未配置」，序列不动。
func shipmentDocumentNumberIssuer(t *testing.T, db *bentopg.DB, requests *psadapter.ShipmentRequests) psdocnumbering.Issuer {
	t.Helper()
	catalogue, err := docnumber.NewCatalogue(domain.DocumentNumberTypes())
	if err != nil {
		t.Fatalf("汇总单据编号类型:%v", err)
	}
	book, err := docnumberpg.NewStore(db)
	if err != nil {
		t.Fatalf("构造规则册:%v", err)
	}
	sequences, err := docnumberpg.NewSequences(db)
	if err != nil {
		t.Fatalf("构造平台序列:%v", err)
	}
	assigner, err := docnumber.NewAssigner(docnumber.AssignerDeps{
		Catalogue: catalogue, Book: book, Sequences: sequences, Series: book, Transactions: book,
		Secrets: docnumber.SecretTable{}, Clock: fixedContractClock{at: submitFlowSubmittedAt},
	})
	if err != nil {
		t.Fatalf("构造取号编排:%v", err)
	}
	issuer, err := psdocnumbering.NewIssuer(assigner, requests)
	if err != nil {
		t.Fatalf("构造取号适配器:%v", err)
	}
	return issuer
}

type submitFlowFixture struct {
	pool     *pgxpool.Pool
	store    *outbox.Store
	requests *psadapter.ShipmentRequests
	handler  *psapplication.SubmitShipmentRequestHandler
	submits  *countingTransactor
}

// newSubmitFlowFixture 起一个独立数据库并装配完整提交管线。wrapSubmitTransactor 给
// PBC-07 注入「提交结果不确定」的口子;传 nil 即直接用真实事务器。计数器始终在最外层,
// 数到的是「编排试图开提交事务的次数」。
func newSubmitFlowFixture(
	t *testing.T,
	wrapSubmitTransactor func(bentoapp.Transactor) bentoapp.Transactor,
) *submitFlowFixture {
	t.Helper()

	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB:%v", err)
	}
	sources, err := psadapter.NewSourceSubmissions(db)
	if err != nil {
		t.Fatalf("构造来源保全仓储:%v", err)
	}
	requests, err := psadapter.NewShipmentRequests(db)
	if err != nil {
		t.Fatalf("构造委托仓储:%v", err)
	}
	answers, err := psadapter.NewSubmissionAnswers(db)
	if err != nil {
		t.Fatalf("构造归属答案仓储:%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store:%v", err)
	}
	handoff, err := psadapter.NewOutboxShipmentRequestSubmittedHandoff(
		db, store, fixedContractClock{at: submitFlowRecordedAt})
	if err != nil {
		t.Fatalf("构造意图适配器:%v", err)
	}

	submitBase := bentoapp.Transactor(db.Transactor())
	if wrapSubmitTransactor != nil {
		submitBase = wrapSubmitTransactor(submitBase)
	}
	submits := &countingTransactor{inner: submitBase}
	issuer := shipmentDocumentNumberIssuer(t, db, requests)

	handler := psapplication.NewSubmitShipmentRequestHandler(
		preservationBoundary{transactor: db.Transactor(), inner: sources},
		submissionBoundary{transactor: db.Transactor(), inner: requests, handoff: handoff},
		contractProductionOwnership{anchor: submitFlowSubmittedAt},
		submissionAnswerBoundary{transactor: db.Transactor(), inner: answers},
		submissionContinuationGuard{transactor: submits, locks: answers},
		pshandoff.UnconfiguredOtherProductionAuthorityChannel{},
		&contractSubmissionIdentities{},
		fixedContractClock{at: submitFlowSubmittedAt},
		issuer,
		requests,
	)

	return &submitFlowFixture{
		pool:     pool,
		store:    store,
		requests: requests,
		handler:  handler,
		submits:  submits,
	}
}

// submitCommand 造一份完整提交命令。摘要与时间可变,好让重放（同摘要异时间）与冲突
// （异摘要）各自成立;ExpectedRevision 与归属替身的修订一致,门禁因此确定性放行。
func (fixture *submitFlowFixture) submitCommand(
	t *testing.T,
	identity domain.SourceIdentity,
	requestID, digest string,
	occurredAt time.Time,
) psapplication.SubmitShipmentRequestCommand {
	t.Helper()
	scopeReference, err := domain.NewAdmissionScopeReference("PBC-SCOPE-01")
	if err != nil {
		t.Fatalf("准入范围引用:%v", err)
	}
	scopeDigest, err := domain.NewAdmissionScopeDigest("PBC-SCOPE-DIGEST-01")
	if err != nil {
		t.Fatalf("准入范围摘要:%v", err)
	}
	scope, err := domain.NewAdmissionScope(scopeReference, scopeDigest)
	if err != nil {
		t.Fatalf("准入范围:%v", err)
	}
	return psapplication.SubmitShipmentRequestCommand{
		Identity:          identity,
		PayloadDigest:     contractValue(t, domain.NewPayloadDigest, digest),
		OccurredAt:        occurredAt,
		ReceivedAt:        occurredAt.Add(time.Second),
		BatchID:           contractValue(t, domain.NewSubmissionBatchID, "PBC-BATCH-01"),
		ShipmentRequestID: contractValue(t, domain.NewShipmentRequestID, requestID),
		DeclaredParcelIDs: []domain.DeclaredParcelID{
			contractValue(t, domain.NewDeclaredParcelID, "PBC-PARCEL-01"),
			contractValue(t, domain.NewDeclaredParcelID, "PBC-PARCEL-02"),
		},
		AdmissionScope:   scope,
		ExpectedRevision: contractValue(t, domain.NewProductionOwnershipRevision, "PBC-OWN-REV-01"),
	}
}

// submittedFlowEventID 与适配器的认领公式同形:来源身份四维的指纹加口名前缀。
func submittedFlowEventID(identity domain.SourceIdentity) string {
	return string(outboxintent.FingerprintEventID("shipment-request-submitted",
		identity.TenantID().String(), identity.CustomerAccountID().String(),
		identity.Source().String(), identity.RequestKey().String()))
}

const submittedFlowEventType = "parcel-shipment.shipment-request.submitted"

// requestRowCount 数库里这个来源身份名下有几行委托。
func (fixture *submitFlowFixture) requestRowCount(t *testing.T, identity domain.SourceIdentity) int {
	t.Helper()
	var count int
	err := fixture.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM parcel_shipment.shipment_request
		  WHERE tenant_id = $1 AND customer_account_id = $2
		    AND source = $3 AND source_request_key = $4`,
		identity.TenantID().String(),
		identity.CustomerAccountID().String(),
		identity.Source().String(),
		identity.RequestKey().String(),
	).Scan(&count)
	if err != nil {
		t.Fatalf("统计委托行数:%v", err)
	}
	return count
}

// submittedIntentCount 数「委托已提交」类型下的全部信封。按类型而不只按 EventID 数,
// 一个意外身份的第二份信封才逃不掉。
func (fixture *submitFlowFixture) submittedIntentCount(t *testing.T) int {
	t.Helper()
	var count int
	err := fixture.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1`,
		submittedFlowEventType,
	).Scan(&count)
	if err != nil {
		t.Fatalf("统计意图行数:%v", err)
	}
	return count
}

// observationCount 数同一来源身份被追加了几次观察——重放追加、冲突不追加。
func (fixture *submitFlowFixture) observationCount(t *testing.T, identity domain.SourceIdentity) int {
	t.Helper()
	var count int
	err := fixture.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM parcel_shipment.source_submission_observation
		  WHERE tenant_id = $1 AND customer_account_id = $2
		    AND source = $3 AND source_request_key = $4`,
		identity.TenantID().String(),
		identity.CustomerAccountID().String(),
		identity.Source().String(),
		identity.RequestKey().String(),
	).Scan(&count)
	if err != nil {
		t.Fatalf("统计观察行数:%v", err)
	}
	return count
}
