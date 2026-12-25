package main

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	psaccess "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/accessidentity"
	psdocnumbering "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/docnumbering"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	pspilot "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/pilotgovernance"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pshandoff "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/productionhandoff"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pgpostgres "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// envDatabaseDSN 与 parcel-dispatch 同名：两个进程读同一个部署形态参数，分开命名只会
// 让同一台机器上的同一个库看起来像两份配置。
const envDatabaseDSN = "IDP_PARCEL_POSTGRES_DSN"

// submissionOwnershipAnswerValidity 是归属桥的答复视界，值由审计票 13 裁定
// （`.scratch/syn-wall-door-audit/issues/13-production-ownership-bridge-has-no-assembly-point.md`）：
// 语义是「单次提交判断的处理视界」，答复不跨提交复用——上界要短到暂停与接管在下一次
// 提交判断时必然生效，不存在一份仍在窗内的旧答复替新提交作数；下界要长过单次 Handle
// 内从形成到使用的间隙。登记册里有终点的区间仍会更早截断（适配器取声明视界与登记终点
// 中更早者）。若日后要跨请求复用答复，那是新决定，按 AGENTS 走 ADR，不改这个数了事。
const submissionOwnershipAnswerValidity = time.Minute

// systemClock 是 Clock 端口的生产实现，与 parcel-dispatch 同形：要的是真实时钟，
// `time.Now()` 就是它，不是替身。
type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

// openDatabase 读部署形态并开真实连接池。步骤与理由随 parcel-dispatch 的装配点：
// 建池是惰性的，库可达性由这一次 Ping 认定；`CheckSchema` 排在 Ping 之后，让「缺框架
// schema」与「连不上」在日志里分成两格；装配中途失败就地关池——半开的池会在下一次
// 尝试时耗掉连接数，而那种耗尽看起来像数据库出了问题。
//
// DSN 缺席让进程带原因退出，不静默降级回占位编排：提交编排接真之后，库就是本进程的
// 部署形态之一，缺它是部署坏了，不是一种可运行的形态——静默降级只会把部署错误伪装成
// 运行时故障（与 parcel-dispatch「装配点失败让进程带着原因退出」同一条理由）。
func openDatabase(ctx context.Context, getenv func(string) string) (*bentopg.DB, func(), error) {
	dsn := getenv(envDatabaseDSN)
	if dsn == "" {
		return nil, nil, fmt.Errorf("parcel-api: %s is required", envDatabaseDSN)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, nil, fmt.Errorf("parcel-api: connect: %w", err)
	}
	// 登记册的查询要连好几张表、取回的却只有一页：数据库照估出来的代价去做即时编译，编译本身就要一两秒，比查询还久。
	config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, "SET jit = off")
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, nil, fmt.Errorf("parcel-api: connect: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-api: ping: %w", err)
	}
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-api: framework db: %w", err)
	}
	if err := db.CheckSchema(ctx); err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-api: schema check: %w", err)
	}
	return db, pool.Close, nil
}

// 提交的事务边界按首个消费者切片简报「事务边界」分两段（ADR-0081；PBC-04/05/07 在
// `tests/bentocontract` 取证的正是这两条边界）：来源保全逐笔独立提交，建单与「委托已
// 提交」信封同一事务原子。PS 的写口按框架合同走 RequireExecutor，无事务即拒，事务
// 边界因此归装配点，编排自己不开也不提交；两个边界壳只切事务，不含业务判断。
//
// 续办守卫（submissionContinuationGuard）开第二段那一笔事务：先取这份来源身份的咨询锁，再在锁里判归属、记答案、建单、
// 交出信封，同一来源身份的两路续办因此一次只走一路（ADR-0266 决定二）。答案、委托与信封同生共死；来源保全照旧在锁外逐笔提交。
//
// 先前的整段 Handle 单事务壳（transactionalSubmission）随 ADR-0081 退役：它让编排
// 报错时把已保全的来源一并回滚，而 UC-PS-001 步骤 2 明写「后续解析或依赖失败不能
// 删除该记录」——保全的存活不能系在后续步骤的成败上。

// preservationBoundary 给来源保全的每笔写入各开一个事务（简报「事务边界」第一段）：
// 保全一经提交就不随后续步骤回滚。读口直通——读不改状态，无需事务。
type preservationBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.SourceSubmissionRepository
}

var _ ports.SourceSubmissionRepository = preservationBoundary{}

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

// submissionAnswerBoundary 给答出的答案每笔开一个事务；在续办守卫里调用时并进守卫那一笔（框架的嵌套事务即加入外层）。单独
// 留着这层壳，是让守卫之外的调用也撞不上 RequireExecutor。读口直通。
type submissionAnswerBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.SubmissionAnswers
}

var _ ports.SubmissionAnswers = submissionAnswerBoundary{}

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

// submissionContinuationGuard 是 ports.SubmissionContinuationGuard 的装配：开一笔事务、取这份来源身份的咨询锁，fn 拿这笔事务的
// context 跑——里面各个边界壳的写入都并进来，一路续办只占一条连接。若让写入另取连接，排队等锁的几路各占一条、持锁那一路再要
// 一条，连接池一满就互相等死（实测于两连接的测试池）。
type submissionContinuationGuard struct {
	transactor bentoapp.Transactor
	locks      submissionLocks
}

// submissionLocks 是守卫要的那一个窄口，生产实现是 pspostgres.SubmissionAnswers。
type submissionLocks interface {
	LockSubmission(ctx context.Context, identity domain.SourceIdentity) error
}

var _ ports.SubmissionContinuationGuard = submissionContinuationGuard{}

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

// submissionBoundary 是简报「事务边界」的第二段：建单与「委托已提交」信封在同一个
// 事务里成立或一起消失（ports.ShipmentRequestSubmittedHandoff 的合同即此义）。提交编排
// 在续办守卫里调它，这一段并进守卫那一笔事务，连同这次的提交答案一起提交或回滚；单独
// 留着自己开事务的壳，是让守卫之外的调用也撞不上 RequireExecutor。已存在时这一段没有写下
// 任何东西，把答案交回编排按重放规则重答，不入队第二份意图。
type submissionBoundary struct {
	transactor bentoapp.Transactor
	inner      ports.ShipmentRequestRepository
	handoff    ports.ShipmentRequestSubmittedHandoff
}

var _ ports.ShipmentRequestRepository = submissionBoundary{}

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

// Save 只切事务、不发信封：「委托已提交」是建单那一刻的事实，改写既有委托（撤回、
// 拒绝、新提交版本）各有自己的意图与装配点。提交编排走不到这一口，它在这里是因为
// 端口带着它——同规格切事务，谁日后复用这个壳都不会撞 RequireExecutor。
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

// buildSubmissionOrchestration 装配 `/v1/shipment-requests` 的真编排（UC-PS-001；审计票 13）。
//
// 建单落库即在同一事务交出「委托已提交」信封（ADR-0081 的出站半边）：submissionBoundary
// 携 OutboxShipmentRequestSubmittedHandoff，事件类型 `parcel-shipment.shipment-request.submitted`，
// 消费门在 cmd/parcel-dispatch（接受判断链由它推进，本编排不判接受）。
//
// 治理桥的三个读口（权威区间、暂停、接管）接真库；GovernanceScopeDirectory 是范围缝的
// 实例半边——没有租户就没有目录，缺席即适配器的「显式未配置」，归属如实答`权威未确定`，
// 提交停在 OWNERSHIP_UNRESOLVED。SelfAuthority 取 selfAuthority：本产品在治理登记册里的
// 权威串是一件部署形态参数，与准入范围桥同读那一处（ADR-0180 决定三）。
//
// 与接线前的区别不在结果，在结果的来源，但这句话只对那三个读口成立：它们的恢复动作
// 已从「写代码」变成「登记」（ADR-0063 的「显式未配置」讲的就是这个差别）。**生产形态
// 下留空的目录不在其内**——`governanceScope` 在目录缺席时先于读登记册就早退，因此设了
// 权威串、往 authority_interval 里登记多少行都不会改变答案，那一格的恢复动作仍是「写一个
// 目录实现」。把它读成「登记一条区间就好」会让人登完仍撞 OWNERSHIP_UNRESOLVED 而不知道
// 为什么。
//
// `isolated` 为 nil 即生产形态，目录照旧留空，归属的答复与 ADR-0091 之前逐字节相同；
// 非 nil 时按隔离形态注入合成坐标与合成权威串（ADR-0091 决定二、五，墙二），恢复动作这才
// 变成「往登记册里登一条匹配的区间」——注入的只是坐标，归属仍要读册后才有答案。坐标只给
// 写开关那个租户的拟受理范围；提交口挂的是首方客户渠道，别的租户经它进来，归属照生产形态
// 答`权威未确定`（ADR-0091 决定六「也不因它出现而获得任何真实租户」）。
//
// 面向他方生产权威的出向通道同属实例半边（`PAR-GOV-05..07`），两种形态都放未配置适配器：
// 归属判为`其他权威`时它如实答`通道未配置`，编排据以落 OWNERSHIP_UNRESOLVED 并给出续办引用
// （ADR-0128 决定三）；恢复动作是「接一条真通道」，不是登记，也不是重试。
//
// 委托的单据号（ADR-0355 决定三、四）用 numbers——main 在同一个 db 上装的那一套取号编排，不在这里另装：另装就是第二份类型
// 汇总，且框架按 DB 认事务归属，换一个 DB 构造的序列在守卫那一笔里会被拒。取号与记号都不套事务壳：它们只能并进守卫那一笔，
// 套了壳，守卫之外的调用会自己开一笔事务取号，号就不随委托落定了；不套壳，那样的调用在事务判上就失败。
func buildSubmissionOrchestration(
	db *bentopg.DB,
	isolated *isolatedWriteAdmission,
	selfAuthority string,
	numbers *docnumber.Assigner,
) (shipmenthttp.SubmissionHandler, error) {
	if numbers == nil {
		return nil, fmt.Errorf("parcel-api: shipment document numbering is not assembled")
	}
	sources, err := pspostgres.NewSourceSubmissions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: source submissions: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	answers, err := pspostgres.NewSubmissionAnswers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: submission ownership answers: %w", err)
	}
	clock := systemClock{}
	ownership, err := buildProductionOwnership(db, isolated, selfAuthority)
	if err != nil {
		return nil, err
	}
	identities, err := psidentity.NewSubmissionIdentities()
	if err != nil {
		return nil, fmt.Errorf("parcel-api: submission identities: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	downstream, err := pspostgres.NewOutboxShipmentRequestSubmittedHandoff(db, store, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment request submitted handoff: %w", err)
	}
	issuer, err := psdocnumbering.NewIssuer(numbers, requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment document number issuer: %w", err)
	}
	handler := shipmentapp.NewSubmitShipmentRequestHandler(
		preservationBoundary{transactor: db.Transactor(), inner: sources},
		submissionBoundary{transactor: db.Transactor(), inner: requests, handoff: downstream},
		ownership,
		submissionAnswerBoundary{transactor: db.Transactor(), inner: answers},
		submissionContinuationGuard{transactor: db.Transactor(), locks: answers},
		pshandoff.UnconfiguredOtherProductionAuthorityChannel{},
		identities,
		clock,
		issuer,
		requests,
	)
	return handler, nil
}

// buildProductionOwnership 装配治理桥的三个读口、目录与本产品的权威串。
//
// 它被提交编排与首方提交 Intake 各调一次（Intake 预取期望修订），因此两处**读的是同一本
// 登记册**——那正是门禁要的：Intake 预取的修订与编排提交时点重判出的修订，只在登记册真的
// 变过时才该不同。两处各建一个适配器实例不影响这一点（三个读口都是无状态读，修订由登记内容
// 派生，不由实例派生）；两处传入的 isolated 与 selfAuthority 必须相同，否则 Intake 与编排
// 各认一套坐标，门禁会判修订不符。selfAuthority 只进生产分支；隔离分支照旧取
// isolatedSelfAuthority（ADR-0150 决定三），两值不等的装配在 buildIsolatedWriteAdmission
// 就被拒了。
func buildProductionOwnership(
	db *bentopg.DB,
	isolated *isolatedWriteAdmission,
	selfAuthority string,
) (*pspilot.ProductionOwnershipAdapter, error) {
	intervals, err := pgpostgres.NewAuthorityIntervals(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: authority intervals: %w", err)
	}
	suspensions, err := pgpostgres.NewSuspensions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: suspensions: %w", err)
	}
	takeovers, err := pgpostgres.NewTakeovers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: takeovers: %w", err)
	}
	deps := pspilot.ProductionOwnershipAdapterDeps{
		Intervals:   intervals,
		Suspensions: suspensions,
		Handoffs:    takeovers,
		// Directory 在下面按形态装：生产形态读接入身份的准入范围对照册（ADR-0308），隔离形态用注入式合成目录。
		SelfAuthority:  selfAuthority,
		Clock:          systemClock{},
		AnswerValidity: submissionOwnershipAnswerValidity,
	}
	if isolated != nil {
		deps.Directory = isolated.governanceDirectory
		deps.SelfAuthority = isolated.selfAuthority
	} else {
		// 对照没登、区间没登都照旧答`权威未确定`，目录不代拟；权威串未设时适配器在读目录之前就早退（ADR-0180 决定三）。
		mappings, err := aipg.NewAdmissionScopeMappings(db)
		if err != nil {
			return nil, fmt.Errorf("parcel-api: admission scope mappings for the ownership directory: %w", err)
		}
		directory, err := psaccess.NewProductionGovernanceScopeDirectory(mappings, systemClock{})
		if err != nil {
			return nil, fmt.Errorf("parcel-api: production governance scope directory: %w", err)
		}
		deps.Directory = directory
	}
	adapter, err := pspilot.NewProductionOwnershipAdapter(deps)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: production ownership adapter: %w", err)
	}
	return adapter, nil
}
