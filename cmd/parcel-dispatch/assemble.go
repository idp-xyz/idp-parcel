package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	"go.idp.xyz/idp-parcel/cmd/internal/warehouseswitch"
	ccinbox "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/inbox"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	ccsettlement "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/settlementaccounting"
	ccapplication "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	nrcustoms "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/customscompliance"
	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	nrpricing "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/parcelpricing"
	nrparcelshipment "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/parcelshipment"
	nrpartycommercial "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/partycommercial"
	nrpostgres "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	nrapplication "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	noapplication "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	ppcustoms "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/customscompliance"
	ppidentity "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/identity"
	ppinbox "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/inbox"
	ppnodeops "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/nodeoperations"
	ppshipment "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/parcelshipment"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	ppsettlement "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/settlementaccounting"
	pptransport "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/transportfulfillment"
	ppapplication "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/labelfinal"
	psnetworkrouting "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/networkrouting"
	psnodeops "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/nodeoperations"
	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pssettlement "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/settlementaccounting"
	pstf "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/transportfulfillment"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	sacustoms "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/customscompliance"
	saidentity "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/identity"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	satransport "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/transportfulfillment"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	vecc "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/customscompliance"
	veidentity "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/identity"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	venr "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/networkrouting"
	venodeops "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/nodeoperations"
	veps "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/parcelshipment"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	vetf "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/transportfulfillment"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/veconsume"
	veapplication "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是派发进程的组合根。它是全仓依赖面最宽的包，而这是 ADR-0049 认下的代价：
// 进程内直投要求派发方与被投递的消费者同进程，组合根因此必须同时知道消费侧适配器
// 与它们的编排。约束是「只在这一个包里知道」——`internal/platform/` 一行上下文类型
// 都不进，平台层对事件类型一无所知这条不破。

// systemClock 是各处 Clock 端口的生产实现。一拍要的是真实时钟，`time.Now()` 就是它，
// 不是替身。
type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

// dispatchSettings 是本进程的部署形态参数，全部必填、一个默认值都不给。
//
// ADR-0049 第四条要求投递超时显式给出，`dispatch.Config` 的注释也写明批量与租约没有
// 合理默认。给默认值的坏处很具体：一个没人调过的节奏会在生产上表现为「事件好像卡住
// 了」，而现场看不出那个数是谁定的。
type dispatchSettings struct {
	databaseDSN     string
	purpose         nrdomain.ServicePurpose
	deliveryTimeout time.Duration
	config          dispatch.Config
	// undecidedBackoffCeiling 与 undecidedHorizon 是停放之后未决自动重投的节奏（dispatch.RedrivePolicy 的同名两格）：退避封顶多久、
	// 自动重投到哪一天为止。与其余各格一样必填：一份等不到依赖的信封要转多久才交给人，是部署方要说出口的数。
	undecidedBackoffCeiling time.Duration
	undecidedHorizon        time.Duration
	// warehouseFulfillment 是仓配履约的部署开关（ADR-0375 决定四），在 settingsFromEnv 里读一次。它不是必填：产品不带仓配
	// 也是完整的，缺省为关；关着时仓配的路一路都不登记（registerWarehouseFulfillmentRoutes）。
	warehouseFulfillment bool
}

const (
	envDatabaseDSN     = "IDP_PARCEL_POSTGRES_DSN"
	envServicePurpose  = "IDP_PARCEL_ROUTE_SERVICE_PURPOSE"
	envDeliveryTimeout = "IDP_PARCEL_DISPATCH_DELIVERY_TIMEOUT"
	envBatchLimit      = "IDP_PARCEL_DISPATCH_LIMIT"
	envLeaseFor        = "IDP_PARCEL_DISPATCH_LEASE"
	envMaxAttempts     = "IDP_PARCEL_DISPATCH_MAX_ATTEMPTS"
	envRetryAfter      = "IDP_PARCEL_DISPATCH_RETRY_AFTER"
	// 停放之后未决自动重投的退避封顶与期限（见 dispatchSettings 的同名两格）。
	envUndecidedBackoffCeiling = "IDP_PARCEL_DISPATCH_UNDECIDED_BACKOFF_CEILING"
	envUndecidedHorizon        = "IDP_PARCEL_DISPATCH_UNDECIDED_HORIZON"
)

func settingsFromEnv(getenv func(string) string) (dispatchSettings, error) {
	var settings dispatchSettings
	var err error

	if settings.databaseDSN = getenv(envDatabaseDSN); settings.databaseDSN == "" {
		return dispatchSettings{}, fmt.Errorf("parcel-dispatch: %s is required", envDatabaseDSN)
	}
	// 服务目的属实例半边：判断键含它，而目的由服务产品定义。未配置时停下不猜——
	// 猜一个等于替租户宣布这批包裹按哪种服务判断。
	rawPurpose := getenv(envServicePurpose)
	if rawPurpose == "" {
		return dispatchSettings{}, fmt.Errorf("parcel-dispatch: %s is required", envServicePurpose)
	}
	if settings.purpose, err = nrdomain.NewServicePurpose(rawPurpose); err != nil {
		return dispatchSettings{}, fmt.Errorf("parcel-dispatch: %s: %w", envServicePurpose, err)
	}
	if settings.deliveryTimeout, err = durationFromEnv(getenv, envDeliveryTimeout); err != nil {
		return dispatchSettings{}, err
	}
	if settings.config.LeaseFor, err = durationFromEnv(getenv, envLeaseFor); err != nil {
		return dispatchSettings{}, err
	}
	if settings.config.RetryAfter, err = durationFromEnv(getenv, envRetryAfter); err != nil {
		return dispatchSettings{}, err
	}
	limit, err := positiveIntFromEnv(getenv, envBatchLimit)
	if err != nil {
		return dispatchSettings{}, err
	}
	settings.config.Limit = limit
	attempts, err := positiveIntFromEnv(getenv, envMaxAttempts)
	if err != nil {
		return dispatchSettings{}, err
	}
	settings.config.MaxAttempts = uint32(attempts)
	if settings.undecidedBackoffCeiling, err = durationFromEnv(getenv, envUndecidedBackoffCeiling); err != nil {
		return dispatchSettings{}, err
	}
	if settings.undecidedHorizon, err = durationFromEnv(getenv, envUndecidedHorizon); err != nil {
		return dispatchSettings{}, err
	}
	// 开关不是必填项，读法在 warehouseswitch 一处：parcel-api 读的是同一个变量、同一条规则。
	settings.warehouseFulfillment = warehouseswitch.Enabled(getenv)
	return settings, nil
}

func durationFromEnv(getenv func(string) string, name string) (time.Duration, error) {
	raw := getenv(name)
	if raw == "" {
		return 0, fmt.Errorf("parcel-dispatch: %s is required", name)
	}
	value, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("parcel-dispatch: %s: %w", name, err)
	}
	if value <= 0 {
		return 0, fmt.Errorf("parcel-dispatch: %s must be positive", name)
	}
	return value, nil
}

func positiveIntFromEnv(getenv func(string) string, name string) (int, error) {
	raw := getenv(name)
	if raw == "" {
		return 0, fmt.Errorf("parcel-dispatch: %s is required", name)
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("parcel-dispatch: %s: %w", name, err)
	}
	if value <= 0 {
		return 0, fmt.Errorf("parcel-dispatch: %s must be positive", name)
	}
	return value, nil
}

// assembleDispatcher 是派发一拍的装配点：读部署形态、开连接池、验启动就绪、接完整
// 依赖图。
//
// 交回的第二个值是收尾函数，进程停机时调。装配中途失败时连接池就地关掉——半开的池
// 会在下一次装配尝试时耗掉连接数，而那种耗尽看起来像数据库出了问题。
//
// 就绪检查放在这里而不是交给 Loop，是因为两类失败要运维做的事相反。`Loop.Run` 对
// 一拍失败只记不停是对的，运行中的依赖抖动不该拖死进程；但错的 DSN、库不可达、缺
// 框架 schema 都是部署本身坏了，让它经同一条路径表现，就与抖动在日志里长成同一种
// 东西——进程照常常驻，每拍报一次错，没人看得出该去改部署还是去等上游。装配点失败
// 让进程带着原因退出，这两格才分得开。
//
// 业务迁移是否施加齐全没有第三道检查：`migrate` 今天只导出施加计划的 `Run`，它要一
// 条独占连接、会建表，而那个包明写自己从不在应用启动时运行；没有可用的只读状态读口。
// 因此业务表缺失这一格仍会起得来并按每拍报错表现——要补得先给 `migrate` 定出只读
// 状态口，那是另一件事。
// logger 只用来构造失败观察口（ADR-0095）。收 logger 而不是收一个现成的观察口，是因为
// 「怎么出声」本就该在这一层定：平台层交出原始错误，装配点决定级别与维度。传 nil 即不观察，
// 行为与加这道缝之前逐字相同。
func assembleDispatcher(
	ctx context.Context,
	getenv func(string) string,
	logger *slog.Logger,
) (Beat, func(), error) {
	settings, err := settingsFromEnv(getenv)
	if err != nil {
		return nil, nil, err
	}
	// 加扰密钥由租户在页面上生成、存在租户库里；实例配置里那一项密钥文件不读。与其余部署形态同处开池之前查：还设着它
	// 的部署带原因退出，与 parcel-api 同一个判法。
	if err := docnumber.RejectRetiredScrambleSecretsFile(getenv); err != nil {
		return nil, nil, fmt.Errorf("parcel-dispatch: %w", err)
	}
	// 仓配开关开没开都出声（ADR-0375 决定四），同样排在开池之前：关着时派发一路仓配的路都不登记，启动日志是事后查得出
	// 这一次启动是开是关的第一处。
	warehouseswitch.LogStartup(logger, settings.warehouseFulfillment)
	pool, err := pgxpool.New(ctx, settings.databaseDSN)
	if err != nil {
		return nil, nil, fmt.Errorf("parcel-dispatch: connect: %w", err)
	}
	// 建池是惰性的：`pgxpool.New` 只解析连接串，不实际连库，因此错的 DSN 到这里
	// 一声不响。库可达性由这一次 Ping 认定。
	//
	// 不在这里加拨号超时常量：那是部署形态，写死一个数就是替租户定了启动等多久。
	// 要限时的部署把 `connect_timeout` 写进 DSN，pgx 认它；ctx 则由停机信号驱动，
	// 启动途中收到 SIGTERM 就当场停下。
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-dispatch: ping: %w", err)
	}
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-dispatch: framework db: %w", err)
	}
	// `CheckSchema` 是 bento 自带的只读形状检查，排在 Ping 之后：库连不上时它一样
	// 会失败，但失败发生在它自己开只读事务那一步，成因被记在「schema check」名下，
	// 运维会去查迁移而不是查连通。
	if err := db.CheckSchema(ctx); err != nil {
		pool.Close()
		return nil, nil, fmt.Errorf("parcel-dispatch: schema check: %w", err)
	}
	beat, err := wireDispatcher(db, settings, dispatch.WithDeliveryFailureObserver(logDeliveryFailure(logger)))
	if err != nil {
		pool.Close()
		return nil, nil, err
	}
	return beat, pool.Close, nil
}

// acceptanceChainUndecidedSentinels 是接受判断链这条路登记的未决哨兵。名单只有一格：
// 三步各自的未决（商业依据、时点策略、可达性权威、财务控制、人工复核……）在编排里已经
// 收成同一个「本轮没形成决定」，消费门这一侧只认得那一格，停在哪一步与原因都在错误正文里。
//
// 不在名单里的，恢复动作与「等一个依赖」相反：
//   - psinbox.ErrUnexpectedAcceptanceChainOutcome——编排交回了封闭集合以外的结果，是
//     编程错误。登记成未决只会一路重投到失败预算耗尽，而重投改不了它。
//   - psapplication.ErrAcceptanceChainNotAssembled / ErrAcceptanceChainHasNoMembers——
//     前者是本文件漏接了一步，后者是发布侧发了一份没有声明成员的委托。两者都不会因为
//     等下去而长出来，保持 dispatch.publish_failed 让它们响亮。
//   - psapplication.ErrControlReleaseNotAccepted 与包着 psports.ErrUntranslatableProviderAnswer 的错误——
//     放被取代各版时提供方确定不受理，或财务控制、释放两口答出了译不动的东西。重投得到同一份答复，要人来看
//     （ADR-0282 决定三，ADR-0081 决定三）。
var acceptanceChainUndecidedSentinels = []error{
	psinbox.ErrAcceptanceChainUndecided,
}

// nodeIntakeUndecidedSentinels 是采用那条链登记的未决哨兵。做成包级量是为了让测试
// 用生产的同一份名单：名单在测试里重抄一遍，抄漏的那个哨兵会在测试里绿、在生产里
// 塌成 dispatch.publish_failed。
//
// ErrAdoptionHandoffPending 不在名单里，它要运维查的是 outbox 下游而非商业资格目录；
// ErrAmbiguousParcelTarget 同样不在——反查歧义要人去看为什么两份已接受委托声明了同一
// 个包裹，不是等某个依赖到位。
var nodeIntakeUndecidedSentinels = []error{
	psnodeops.ErrReceptionNotVisible,
	psnodeops.ErrParcelTargetNotFound,
	psnodeops.ErrAdoptionUndecided,
	psnodeops.ErrUnidentifiedHandlingUnit,
}

// veProjectionUndecidedSentinels 只给 VE 投影这一路。与采用那份分开列：两路停的依赖
// 不同，合用一份会把资格未证明也宣布成「等映射」，或把收寄还看不见宣布成「等资格」。
//
// 不在名单里的几格，恢复动作各不相同，保持 publish_failed：
//   - ErrReceptionRecordInconsistent——仓储不变量已破，重投不自愈。
//   - ErrUntranslatableAnswer——词汇表外，编程错误。
//   - ErrProjectionHandoffPending——投影已提交、意图还没交出去，要查 outbox 下游。
//   - veconsume.ErrUnexpectedProjectionOutcome——封闭集合外，静默入账等于替编排作判断。
//
// 毒丸 veinbox.ErrPoisonEnvelope 由消费门入账后交 nil，不要当未决哨兵。
var veProjectionUndecidedSentinels = []error{
	venodeops.ErrReceptionNotVisible,
	venodeops.ErrUnidentifiedHandlingUnit,
	venodeops.ErrProjectionUndecided,
}

// vePickupUndecidedSentinels 只给 VE 揽收投影这一路。与 PS 采用那份分开列，也不与
// 节点收寄投影合用——揽收没有「实物还没识别」，多出来的 inconsistent 不得宣布成等依赖。
// ErrConsolidationMembershipNotVisible：问节点作业对象是不是集运单元读不动。
//
// 不在名单里：ErrPickupRecordInconsistent、ErrPickupUntranslatableAnswer、
// ErrConsolidationMembershipInconsistent（节点作业答了却译不回，重问同一个结果）、
// ErrPickupProjectionHandoffPending、veconsume.ErrUnexpectedProjectionOutcome。
var vePickupUndecidedSentinels = []error{
	vetf.ErrPickupNotVisible,
	vetf.ErrConsolidationMembershipNotVisible,
	vetf.ErrPickupProjectionUndecided,
}

// veDeliveryUndecidedSentinels 只给 VE 交付投影这一路。与 PS 终局那份分开列。
// ErrConsolidationMembershipNotVisible：问节点作业对象是不是集运单元读不动。
//
// 不在名单里：ErrDeliveryRecordInconsistent、ErrUntranslatableAnswer、
// ErrConsolidationMembershipInconsistent（节点作业答了却译不回，重问同一个结果）、
// ErrProjectionHandoffPending、veconsume.ErrUnexpectedProjectionOutcome。
var veDeliveryUndecidedSentinels = []error{
	vetf.ErrDeliveryNotVisible,
	vetf.ErrConsolidationMembershipNotVisible,
	vetf.ErrProjectionUndecided,
}

// veHandoverUndecidedSentinels 只给 VE 交接投影这一路。与 TF 派送发起那一路
// （deliveryDispatchOnHandoverUndecidedSentinels）分开列：同一封信扇出给两路，各包各的哨兵再 FanOut。
// 不投 PS：终局只认有效交付，交接不是终局事实。
// ErrConsolidationMembershipNotVisible：问节点作业对象是不是集运单元读不动。
//
// 不在名单里：ErrHandoverRecordInconsistent、ErrHandoverUntranslatableAnswer、
// ErrConsolidationMembershipInconsistent（节点作业答了却译不回，重问同一个结果）、
// ErrHandoverProjectionHandoffPending、veconsume.ErrUnexpectedProjectionOutcome。
var veHandoverUndecidedSentinels = []error{
	vetf.ErrHandoverNotVisible,
	vetf.ErrConsolidationMembershipNotVisible,
	vetf.ErrHandoverProjectionUndecided,
}

// veExternalTrackingUndecidedSentinels 只给 VE 外部承运轨迹投影这一路（label-channel/16）。
// ErrConsolidationMembershipNotVisible：问节点作业对象是不是集运单元读不动。
//
// 不在名单里：ErrExternalTrackingRecordInconsistent——它含「待判断版本到了这里」那一格，那是
// TF 侧交接口的缺陷不是等谁（ADR-0102 决定三：待判断的不提供给 VE）；以及
// ErrExternalTrackingUntranslatableAnswer、ErrConsolidationMembershipInconsistent（节点作业答了
// 却译不回，重问同一个结果）、ErrExternalTrackingProjectionHandoffPending、
// veconsume.ErrUnexpectedProjectionOutcome。
var veExternalTrackingUndecidedSentinels = []error{
	vetf.ErrExternalTrackingNotVisible,
	vetf.ErrConsolidationMembershipNotVisible,
	vetf.ErrExternalTrackingProjectionUndecided,
}

// veFinalOutcomeUndecidedSentinels 只给 VE 终局投影这一路。与上面四份分开列：本路
// 的未决面只有终局登记可见性与派生未决两样，合用别路名单会把不存在的格子也宣布成
// 「等依赖」。
//
// 不在名单里：ErrFinalRecordInconsistent（仓储不变量已破，含采认时刻为零）、
// ErrFinalUntranslatableAnswer（词汇表外，编程错误）、ErrFinalProjectionHandoffPending
// （要查 outbox 下游）、veconsume.ErrUnexpectedProjectionOutcome。
var veFinalOutcomeUndecidedSentinels = []error{
	veps.ErrFinalNotVisible,
	veps.ErrFinalProjectionUndecided,
}

// veInitialRouteUndecidedSentinels 只给 VE 初始路由投影这一路。与 TF 运输准备那一路
// （tfInitialRoutePreparationUndecidedSentinels）分开列：同一封信扇出给两路，各包各的哨兵再 FanOut。
//
// 不在名单里：ErrInitialRouteRecordInconsistent、ErrInitialRouteUntranslatableAnswer、
// ErrInitialRouteProjectionHandoffPending、veconsume.ErrUnexpectedProjectionOutcome。
var veInitialRouteUndecidedSentinels = []error{
	venr.ErrInitialRouteNotVisible,
	venr.ErrInitialRouteProjectionUndecided,
}

// veExceptionJourneyUndecidedSentinels 只给 VE 异常旅程投影这一路。本路不 FanOut：
// 旅程启动是 TF 自家过程事实，PS 侧今天没有它的消费者——登记接不住的比不登记更糟
// （ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照交接路先例只投 VE。
//
// 不在名单里：ErrExceptionJourneyRecordInconsistent（仓储不变量已破，含成员为空）、
// ErrExceptionJourneyUntranslatableAnswer（词汇表外，编程错误）、
// ErrJourneyProjectionHandoffPending（要查 outbox 下游）、
// veconsume.ErrUnexpectedProjectionOutcome。
var veExceptionJourneyUndecidedSentinels = []error{
	vetf.ErrExceptionJourneyNotVisible,
	vetf.ErrJourneyProjectionUndecided,
}

// veCustomsCaseUndecidedSentinels 只给 VE 关务案件投影这一路。本路不 FanOut：案件
// 建立是 CC 自家责任容器事实，PS 侧今天没有它的消费者——登记接不住的比不登记更糟
// （ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照旅程路先例只投 VE。
//
// 不在名单里：ErrCustomsCaseRecordInconsistent（仓储不变量已破，含成员关联为空）、
// ErrCustomsCaseUntranslatableAnswer（词汇表外，编程错误）、
// ErrProjectionHandoffPending（要查 outbox 下游）、veconsume.ErrUnexpectedProjectionOutcome。
var veCustomsCaseUndecidedSentinels = []error{
	vecc.ErrCustomsCaseNotVisible,
	vecc.ErrProjectionUndecided,
}

// veDeclarationSubmissionUndecidedSentinels 只给 VE 申报提交投影这一路。本路不
// FanOut：提交版本是 CC 自家申报链事实，PS 侧今天没有它的消费者——登记接不住的比
// 不登记更糟（ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照案件路先例只投 VE。
//
// 不在名单里：ErrDeclarationSubmissionRecordInconsistent（仓储不变量已破，含版本
// 身份与载荷宣告不符、成员快照为空）、ErrDeclarationSubmissionUntranslatableAnswer
// （词汇表外，编程错误）、ErrProjectionHandoffPending（要查 outbox 下游）、
// veconsume.ErrUnexpectedProjectionOutcome。
var veDeclarationSubmissionUndecidedSentinels = []error{
	vecc.ErrDeclarationSubmissionNotVisible,
	vecc.ErrProjectionUndecided,
}

// veExternalResultUndecidedSentinels 只给 VE 外部结果投影这一路。本路不 FanOut：CC 的
// 放行门禁核对按动作请求驱动、不订阅这封信（ADR-0197 决定一），PS 侧也没有它的消费者。
// 与申报提交那份分开列：本路多停一站——结果范围指名的申报单元。
//
// 不在名单里：ErrExternalResultRecordInconsistent（仓储不变量已破，含归属不上的留存、
// 放行三件与层次不配、范围单元答非所问）、ErrExternalResultUntranslatableAnswer
// （引用坏了）、ErrProjectionHandoffPending（要查 outbox 下游）、
// veconsume.ErrUnexpectedProjectionOutcome。
var veExternalResultUndecidedSentinels = []error{
	vecc.ErrExternalResultNotVisible,
	vecc.ErrResultScopeUnitNotVisible,
	vecc.ErrProjectionUndecided,
}

// veCustomerViewUndecidedSentinels 只给「投影派生 → 客户视图」这一路。
//
// 歧义账户也在名单里：同包裹被多份已接受委托同时声明是机制拒绝自动采认（ADR-0060、
// AT-VE-152），运维要去 PS 侧解开歧义，解开前这封信如实卡着——不任选，也不折成
// 「无视图」。不在名单里：ErrDerivedProjectionUntranslatable 与
// ErrDerivedProjectionInconsistent（引用坏了 / 仓储不变量已破，编程错误）、
// ErrCustomerAccountUntranslatable（同前）、veconsume.ErrCustomerViewHandoffPending
// （要查 outbox 下游）、veconsume.ErrUnexpectedCustomerViewOutcome。
var veCustomerViewUndecidedSentinels = []error{
	veps.ErrDerivedProjectionUnreadable,
	veps.ErrCustomerAccountUnavailable,
	veps.ErrAmbiguousCustomerAccount,
	veconsume.ErrCustomerViewUndecided,
}

// veAcceptanceRederiveUndecidedSentinels 只给「接受决定 → 客户归属确立补派生」这一路
// （UC-VE-008 AT-VE-169）。与投影派生那路分开列：本路多一格「声明清单读口调不通」；
// 歧义、投影库、反查口与派生编排四格与那路同义——歧义仍是机制拒绝自动采认（ADR-0060、
// AT-VE-152），运维去 PS 侧解开歧义，解开前这封信如实卡着，不任选也不折成「无视图」。
//
// 不在名单里的几格，恢复动作各不相同，保持 publish_failed：
//   - veps.ErrAcceptanceDecisionUntranslatable——集合外状态字或引用坏了，编程错误。
//   - veps.ErrAcceptanceRecordInconsistent——信封在而委托行不在 / 成员在清单里而反查
//     零行，两次读自相矛盾，仓储不变量已破，重投不自愈。
//   - veps.ErrCustomerAccountMismatch——信封账户与权威反查不符。基线上结构不可达
//     （已接受撤不了换不了代、修订不动成员不动账户），到达即绕过领域直写库，硬失败。
//   - veconsume.ErrCustomerViewHandoffPending——要查 outbox 下游。
//   - veconsume.ErrUnexpectedCustomerViewOutcome——封闭集合外。
var veAcceptanceRederiveUndecidedSentinels = []error{
	veps.ErrDeclaredParcelsUnavailable,
	veps.ErrDerivedProjectionUnreadable,
	veps.ErrCustomerAccountUnavailable,
	veps.ErrAmbiguousCustomerAccount,
	veconsume.ErrCustomerViewUndecided,
}

// offsitePickupUndecidedSentinels 是揽收采用那条链登记的未决哨兵。与上面那份分开列：
// 两条链的未决面不同，合用一份会把某条链接不住的格子也宣布成「等依赖」。
//
// ErrParcelTargetNotFound 在名单里是因为委托可能还没落到已接受，重投会改变结果；载运对象是集运单元的信封在反查之前就
// 已收工（单元没有委托），到不了这一格。ErrConsolidationUnitNotVisible：问节点作业载运对象是不是集运单元读不动，
// 读得动之后重投从头再问。
//
// 不在名单里的几格，恢复动作各不相同：
//   - ErrPickupRecordInconsistent——按键取回的登记指着另一个键或另一个对象，是仓储/数据
//     不变量已破（ADR-0029）。重投同一内容不自愈，登记成未决只会一路重试到失败预算耗尽，
//     而现场要做的是去查那一行为什么长成这样。保持 dispatch.publish_failed 让它响亮。
//   - ErrAdoptionHandoffPending——采用行已提交、意图还没交出去。要查的是 outbox 下游收不
//     下那份意图的原因，不是商业资格目录。
//   - ErrAmbiguousParcelTarget——两份当前已接受委托声明了同一个包裹。要人去看为什么，
//     不是等某个依赖到位；机制上也不允许按 latest 挑一份。
//   - ErrConsolidationUnitAnswerInconsistent——节点作业答了，答复却立不成本口的形状（租户
//     译不过去、答复自相矛盾），重问同一个结果，要查的是单元册。
var offsitePickupUndecidedSentinels = []error{
	pstf.ErrPickupNotVisible,
	pstf.ErrConsolidationUnitNotVisible,
	pstf.ErrParcelTargetNotFound,
	pstf.ErrAdoptionUndecided,
}

// effectiveDeliveryUndecidedSentinels 是终局这条链登记的未决哨兵。与揽收那份分开列：
// 未决面是交付可见性、目标委托与终局规则三样，合用揽收名单会把资格未决也宣布成「等
// 依赖」。
//
// ErrParcelTargetNotFound 在名单里是因为委托可能还没落到已接受，重投会改变结果；载运对象是集运单元的信封在反查之前就
// 已收工（单元没有委托），到不了这一格。ErrConsolidationUnitNotVisible：问节点作业载运对象是不是集运单元读不动，
// 读得动之后重投从头再问。
//
// 不在名单里的几格，恢复动作各不相同：
//   - ErrDeliveryRecordInconsistent——按键取回的登记指着另一个键或另一个对象，是仓储
//     不变量已破（ADR-0029）。重投同一内容不自愈，登记成未决只会一路重试到失败预算
//     耗尽，而现场要查的是那一行为什么长成这样。保持 dispatch.publish_failed 让它响亮。
//   - ErrFinalHandoffPending——终局行已提交、意图还没交出去。要查的是 outbox 下游收
//     不下那份意图的原因，不是终局规则目录。
//   - ErrAmbiguousParcelTarget——两份当前已接受委托声明了同一个包裹。要人去看为什么，
//     不是等某个依赖到位；机制上也不允许按 latest 挑一份。
//   - ErrConsolidationUnitAnswerInconsistent——节点作业答了，答复却立不成本口的形状（租户
//     译不过去、答复自相矛盾），重问同一个结果，要查的是单元册。
//   - ErrUntranslatableAnswer——词汇表外，编程错误。
//   - ErrUnexpectedFinalOutcome——封闭集合外，静默入账等于替编排作判断。
var effectiveDeliveryUndecidedSentinels = []error{
	pstf.ErrDeliveryNotVisible,
	pstf.ErrConsolidationUnitNotVisible,
	pstf.ErrParcelTargetNotFound,
	pstf.ErrFinalUndecided,
}

// labelTransactionJudgmentUndecidedSentinels 是面单交易判断意图这条链（lc/26，ADR-0134）登记的未决
// 哨兵：目标委托尚未接受或不可见、判断编排的读口之一答不出、终局采用停在自己的未决——都是
// 「等一个依赖」，重投会改变结果。
//
// 不在名单里的几格，恢复动作各不相同：
//   - labelfinal.ErrJudgmentNotAccepted——信封与反查都过了命令还立不起，是适配器缺陷，重投不自愈。
//   - labelfinal.ErrFinalHandoffPending——终局行已提交、意图还没交出去，要查的是 outbox 下游。
//   - psdomain.ErrAmbiguousParcelTarget——两份当前已接受委托声明了同一个包裹，要人去看。
//   - labelfinal.ErrUntranslatableEnvelope——引用坏了，编程错误。
//   - labelfinal.ErrUnexpectedJudgmentOutcome——封闭集合外，静默入账等于替编排作判断。
var labelTransactionJudgmentUndecidedSentinels = []error{
	labelfinal.ErrParcelTargetNotFound,
	labelfinal.ErrJudgmentUndecided,
	labelfinal.ErrFinalUndecided,
}

// continuedAttemptDecisionJudgmentUndecidedSentinels 是关闭 / 重开决定判断意图这条链（lc/27，ADR-0134）
// 登记的未决哨兵。它与面单交易那一路是**同一张名单**：两路的处理方是同一只 labelfinal.ParcelJudgmentCore，
// 未决与不在名单里的几格由核一处回答，这里只是让名字各指各路——名单不抄第二份。
var continuedAttemptDecisionJudgmentUndecidedSentinels = labelTransactionJudgmentUndecidedSentinels

// carrierFirstEffectivePickupJudgmentUndecidedSentinels 是 TF 实际承运商首次有效收寄登记 → 面单渠道终局判断
// 这条链（lc/25，ADR-0135）登记的未决哨兵。核那一段与面单交易 / 关闭重开两路是同一只 labelfinal.ParcelJudgmentCore，
// 核的几格因此直接取那份名单不抄第二份；本路在核之前多出「按信封所指版本取回 TF 事实」与「问载运对象是不是集运单元」两段，未决面因此多出几格：
//   - pstf.ErrCarrierPickupNotVisible——信封所指那一代在 TF 登记册还读不回，可见性滞后是续办，重投会改变结果。
//   - pstf.ErrVoidedCarrierPickupRederivationUndecided——TF 交出失效版本（ADR-0135 决定六），已据前版形成的
//     非取消终局怎么重派生归 PS owner、尚未裁定（票 label-channel/25「要裁的」2）。按「未确认规则保持显式未决」
//     停在这一格：不吸收、不重派生、零写入；owner 裁定并在适配器接上重派生之后这一格随之消失。载运对象是集运单元的
//     失效版本不停在这一格：单元没有据前版形成的终局，在这一问之前就收工。
//   - pstf.ErrConsolidationUnitNotVisible——进共用核之前问节点作业载运对象是不是集运单元读不动，读得动之后重投从头
//     再问。核里的 labelfinal.ErrParcelTargetNotFound 因此只剩「委托可能还没落到已接受」一个意思：单元的信封到不了它。
//
// 不在名单里的几格，恢复动作各不相同，保持 publish_failed：
//   - pstf.ErrCarrierPickupRecordInconsistent——取回的登记指着另一个键 / 另一个对象，或取回的是待确认版本（TF
//     对待确认版本响亮拒绝入队，ADR-0135 决定七），是提供方交接口或仓储不变量已破，重投不自愈；适配器头注明写
//     生产装配不得把它进未决。
//   - pstf.ErrUntranslatableAnswer——信封三维译不成 TF 的键，引用坏了，编程错误。
//   - pstf.ErrConsolidationUnitAnswerInconsistent——节点作业答了，答复却立不成本口的形状（租户译不过去、答复自相
//     矛盾），重问同一个结果，要查的是单元册；登成未决，这一封会重投到失败预算耗尽。
//   - labelfinal.ErrJudgmentNotAccepted / ErrFinalHandoffPending / ErrUntranslatableEnvelope /
//     ErrUnexpectedJudgmentOutcome 与 psdomain.ErrAmbiguousParcelTarget——与面单交易那一路同一套理由，见
//     labelTransactionJudgmentUndecidedSentinels 的头注。
var carrierFirstEffectivePickupJudgmentUndecidedSentinels = append(
	[]error{
		pstf.ErrCarrierPickupNotVisible,
		pstf.ErrConsolidationUnitNotVisible,
		pstf.ErrVoidedCarrierPickupRederivationUndecided,
	},
	labelTransactionJudgmentUndecidedSentinels...,
)

// externalFundsFactUndecidedSentinels 是 SA 资金事实采用信封 → CC 入向登记这条线（sa-cc/03）登记的未决
// 哨兵：信封所指那一版在提供方还看不见（可见性滞后）、登记编排停在登记册不可用、新版本落册后接着形成新核对
// 版本的编排停在哪一口不可用（sa-cc/19；与接收同一事务，重投从接收重来；自 sa-cc/29 起含交结算意图时 Outbox
// 存储不可用）。编排的 `未受理` 与 `内容冲突` 不在名单里——它们是编排给出的答案、入账不重投
// （ReceiveOnAdoptedFundsFactAdapter 头注）；重派里某条谱系的业务未决（程序要求付款人而新版本没给）同理是答案、
// 不在名单里；ccsettlement.ErrAdoptedFactVersionInconsistent 也不在——按信封所指版本回查却交回别版本体，是提供方
// 视图答非所问的装配 / 视图缺陷，重投不自愈，保持 publish_failed（与 pstf.ErrCarrierPickupRecordInconsistent 同一条
// 理由）；ccsettlement.ErrDutyVerificationHandoffRejected 同样不在——重派形成的新核对版本交结算意图时信封被框架
// 确定性校验拒收，重投同一份永远同一个结果，登进名单只会以未决之名耗尽失败预算（sa-cc/29 裁决 2 (b)）。
var externalFundsFactUndecidedSentinels = []error{
	ccsettlement.ErrAdoptedFactNotVisible,
	ccsettlement.ErrFundsFactReceiveUndecided,
	ccsettlement.ErrDutyVerificationRederivationUndecided,
}

// dutyPaymentVerificationUndecidedSentinels 是 CC 付款核对形成信封 → SA 结算输入采用这条线（sa-cc/09）登记的
// 未决哨兵：信封所指那一版在提供方还看不见（可见性滞后）、采用编排停在登记册不可用。编排的 `已存在` 与
// `未受理` 不在名单里——它们是编排给出的答案、入账不重投（AdoptOnDutyPaymentVerificationAdapter 头注）；
// sacustoms.ErrUntranslatableReference 也不在——两侧词汇分歧是编程错误，重投不自愈。
var dutyPaymentVerificationUndecidedSentinels = []error{
	sacustoms.ErrVerificationNotVisible,
	sacustoms.ErrAdoptionUndecided,
}

// buyEvaluationRecordedUndecidedSentinels 是 PP 评价已记录信封 → SA 供应商预期成本形成这条线（sa-cc/01；
// 票 demo-chain-gaps/08、ADR-0200）登记的未决哨兵，恢复动作都是等依赖、重投：
//   - sapricing.ErrEvaluationNotVisible——信封所指的评价在提供方读不回，或读口自己答不出。读不回里混着重投不自愈
//     的格，见那枚哨兵的头注。
//   - sapricing.ErrSupplierCostFormationUndecided——BUY 请求册、评价读口、预期成本库或协议供应商读口（ADR-0358）答不出：
//     形成与否未知，整笔回滚等重投。停在哪一个依赖上、它原样答了什么都在错误正文里。
//
// 不在名单里的：
//   - 入账定局的各格不是错误，处理方答 nil——不是 BUY·SUPPLIER_COST 的评价（SELL 那一半由扇出的另一路接）、没有
//     回指的评价、预期成本已采用（含重放）或同三维已有首版、评价采用不了（不可计价、评价冲突、待判断、未形成、跨币种
//     无换算步骤、卡没声明金额取整）。评价不可变，计价对同一份请求也不再形成第二份评价，重投这一封不会变；采用不了的
//     那几格在 BUY 请求册上记停因，补登之后由「参数已登记」另起下一代（ADR-0229）。记停因时请求册答不出，仍折进
//     ErrSupplierCostFormationUndecided 重投。
//   - sapricing.ErrUntranslatableAnswer、sapricing.ErrUntranslatableReference——提供方形状变了或引用坏了，重投不自愈。
//   - 形成编排上抛的矛盾（回指的请求不在 BUY 请求册上、派生版本上已有另一份内容、刚读到`已完成`的评价形成时却
//     未受理、PC 不认成本所依的那一版协议或答出译不过来的供应商），落 publish_failed 等人看。
var buyEvaluationRecordedUndecidedSentinels = []error{
	sapricing.ErrEvaluationNotVisible,
	sapricing.ErrSupplierCostFormationUndecided,
}

// sellEvaluationRecordedUndecidedSentinels 是 PP 评价已记录信封 → SA 预估客户费用形成这条线（ADR-0190 决定五、六；
// 票 sell-customer-charge/04）登记的未决哨兵。同一种信封扇出给 BUY 与本路，两路各包各的名单，不合成一份。
//   - sapricing.ErrSellChargeFormationUndecided——评价在提供方读不回，或 SELL 请求册、费用项目映射册、客户费用库某一个
//     答不出：形成与否未知，整笔回滚等重投。停在哪一个依赖上写在错误正文里，名单只要这一枚。读不回里混着两种重投
//     不自愈的格，见那枚哨兵的头注。
//
// 不在名单里的：
//   - 入账定局的各格不是错误，处理方答 nil——不是 SELL·客户费用的评价、没有回指的评价、请求记下了结论（`已形成`、
//     `待判断`、`不可计价`、`冲突`、`未形成`）或早有结论。`待判断`里含费用行映不全、某个费用项目合起来是负数与卡没声明金额
//     取整：缺的是租户取值（映射行、卡上的取整声明），评价不可变，重投这一封不会变；结论连同停因记在请求册上，补登
//     之后由「参数已登记」另起下一代（ADR-0229）。
//   - sapricing.ErrUntranslatableAnswer、sapricing.ErrUntranslatableReference——提供方形状变了或引用坏了，重投不自愈。
//   - 形成编排上抛的矛盾（回指的请求不在册上、结算币种对不上请求快照、请求册上另有结论、刚读到`已完成`的评价形成时
//     却未受理），落 publish_failed 等人看。
var sellEvaluationRecordedUndecidedSentinels = []error{
	sapricing.ErrSellChargeFormationUndecided,
}

// evaluationRequestSubmittedUndecidedSentinels 是 SA 评价请求已提交信封 → PP「按评价请求形成评价」这条线
// （sa-cc/11 裁决 5）登记的未决哨兵，每一枚是入口停在的一格「等谁」，恢复动作各不相同，所以分开列：
//   - ppsettlement.ErrEvaluationRequestNotVisible——信封所指的请求在 SA 还读不回（请求与信封同事务落库，读不回
//     只剩可见性滞后），或读口自己答不出；续办，重投会改变结果。
//   - ppsettlement.ErrEvaluationFormationUndecided——依赖故障（回指读口 / 铸造口 / 评价库 / 交「评价未形成」信封），
//     形成与否未知；含同租户同回指第二份撞迁移 0010 唯一索引那一格，重投按回指命中`已存在`定稿。
//
// 不在名单里、入账的：入口答不出评价的三格——范围下没卡、多卡同时适用、造不出计价输入快照。重投不会让它们变好，
// 处理方经「评价未形成」信封交给 SA 记停因后答 nil（ADR-0229 决定三）；补登之后由 SA 按停因另起下一代请求。
//
// 不在名单里、落 publish_failed 的：ppsettlement.ErrUntranslatableReference（引用坏了，编程错误）、
// ppsettlement.ErrUntranslatableAnswer（SA 记录译不成 PP 命令 / 译出的命令被入口答未受理——两侧词汇表分歧，
// 重投不会变好）、「评价未形成」信封被框架确定性拒收、入口上抛的结构性错误（封闭集之外的结果、替身装错）。
var evaluationRequestSubmittedUndecidedSentinels = []error{
	ppsettlement.ErrEvaluationRequestNotVisible,
	ppsettlement.ErrEvaluationFormationUndecided,
}

// sellEvaluationOnNetworkIntakeUndecidedSentinels 是 PS 收寄采用信封 → SA 发起 SELL 评价这一路（ADR-0190 决定二、六）
// 登记的未决哨兵：信封所指的采用记录还读不回（可见性滞后）、发起编排停在自己的未决（链上某一口、采用册、请求册、
// 铸造口或交接口不可用）。与 network-routing 复核那一路各列各的：同一封信，两路等的依赖不同。
//
// 不在名单里、落 publish_failed 的：saparcelshipment.ErrAdoptionRecordInconsistent（提供方仓储不变量已破）、
// saparcelshipment.ErrUntranslatableAnswer（词汇表外，含本包译出的命令被编排拒收）、
// saparcelshipment.ErrUnexpectedSellEvaluationRequestOutcome，以及请求信封被框架确定性拒收那一格
// （errors.Is ports.ErrSellEvaluationRequestHandoffRejected）——重投同一份永远同一个结果，登进名单只会以未决之名耗尽
// 失败预算，而请求行随事务回滚，不会留下一份没有信封的请求。`不采用`、`未配置`与`包裹无商业解析`是答案，处理方
// 入账，本来就到不了这里。
var sellEvaluationOnNetworkIntakeUndecidedSentinels = []error{
	saparcelshipment.ErrIntakeAdoptionNotVisible,
	saparcelshipment.ErrSellEvaluationRequestUndecided,
}

// sellEvaluationOnFinalOutcomeUndecidedSentinels 是 PS 终局信封 → SA 发起 SELL 评价这一路的未决哨兵。与收寄采用那一路
// 同形、只换可见性那一枚，仍各列一份：两路回读的是两本册，合成一份就会把对方的可见性也宣布成本路在等的依赖。
// 不在名单里的几格同上；不采用的终局与有效交付以外的终局是答案，入账。
var sellEvaluationOnFinalOutcomeUndecidedSentinels = []error{
	saparcelshipment.ErrFinalOutcomeNotVisible,
	saparcelshipment.ErrSellEvaluationRequestUndecided,
}

// sellEvaluationRequestSubmittedUndecidedSentinels 是 SA SELL 评价请求已提交信封 → PP「按评价请求形成评价」这条线
// （ADR-0190 决定四）登记的未决哨兵。处理方与 BUY 那一路共用同一套哨兵与折法，各格的恢复动作也同：
//   - ErrEvaluationRequestNotVisible——SELL 请求在 SA 还读不回（请求与信封同事务落库），续办。
//   - ErrEvaluationFormationUndecided——依赖故障，形成与否未知。
//
// 入口答不出评价的三格（没有在用价卡、多于一版同时在用、按包裹造不出快照）与 BUY 那一路同样经「评价未形成」交给 SA、
// 入账。落 publish_failed 的与 BUY 那一路同：引用坏了、SELL 请求记录译不成命令（例如结算币种不在计价的币种形里）、
// 入口答未受理或上抛结构性错误。
var sellEvaluationRequestSubmittedUndecidedSentinels = []error{
	ppsettlement.ErrEvaluationRequestNotVisible,
	ppsettlement.ErrEvaluationFormationUndecided,
}

// chargeOccurrenceFormedUndecidedSentinels 是 TF 发生项已形成信封 → SA 发起 BUY 评价这一路（ADR-0208）登记的未决哨兵，
// 恢复动作都是等依赖、重投：
//   - satransport.ErrChargeOccurrenceNotVisible——信封所指的发生项还读不回（发生项与信封同事务落库，读不回只剩可见性
//     滞后），或登记册自己答不出。
//   - satransport.ErrBuyEvaluationTriggerUndecided——触发编排停在自己的未决上（saapplication.BuyEvaluationTriggerUndecidedReason
//     的各格，BUY 发起停办册记不下也在其中）。停在哪一口写在错误正文里。
//
// 不在名单里的：
//   - 入账定局的各格不是错误，处理方答 nil——已发起（含已存在）、没登这个原因、登了却没登费用项目、修订版不经本路发起。
//     未配置缺的是租户取值，这一拍记进 BUY 发起停办册，补登触发册之后由「参数已登记」续办（ADR-0229）；记不下折进
//     ErrBuyEvaluationTriggerUndecided 重投。
//   - saapplication.ErrOccurrenceAgreementNotRegistered——发生项上的协议 PC 不认，两侧矛盾，落 publish_failed 等人看。
//   - SA 的 ports.ErrSupplierAgreementScopeUntranslatable——协议范围读口答出确定性坏答案（译不过去、指称比中不止一版），
//     编排原样上抛，不折进 ErrBuyEvaluationTriggerUndecided。
//   - satransport.ErrChargeOccurrenceInconsistent、satransport.ErrUntranslatableAnswer、
//     satransport.ErrUnexpectedBuyEvaluationTriggerOutcome——提供方不变量已破、词汇表外或本包译出的命令被拒，重投不自愈。
var chargeOccurrenceFormedUndecidedSentinels = []error{
	satransport.ErrChargeOccurrenceNotVisible,
	satransport.ErrBuyEvaluationTriggerUndecided,
}

// wireDispatcher 接依赖图。它与读环境分开，是为了让组合根能对着真库整体验一遍——
// 一个只能靠进程起停验证的装配点，等于没有验证。
//
// 路由表由登记处展开（assembleRoutes，ADR-0222）：各路登在各自的 routes_<特性>.go，登了哪一类信封、在扇出里排第几、
// 为什么只投 VE 或不投 PS，都写在那一路的登记处。
// 登记的仍然只有本进程真接得住的类型——按 ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」，
// 登记一个接不住的比不登记更糟。其余已发布但无消费者的类型照旧撞 `dispatch.no_subscriber`。
// options 用变参收：多数调用点（含各真库装配用例）不需要观察口，变参让它们一个都不必改，
// 与 dispatch.NewDispatcher 那一处同一手法（ADR-0095 Decision 四）。
// dispatchSourcesFor 开好各路构造消费者时共用的件。路由表的覆盖用例（本产品发出的每一类事件要么有路、要么登为终局事实）
// 照同一份件展开路由表，所以与 wireDispatcher 共用这一处，不各开一遍。
func dispatchSourcesFor(db *bentopg.DB, settings dispatchSettings) (dispatchSources, error) {
	clock := systemClock{}
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return dispatchSources{}, fmt.Errorf("parcel-dispatch: outbox store: %w", err)
	}
	inboxStore, err := inbox.NewStore(db)
	if err != nil {
		return dispatchSources{}, fmt.Errorf("parcel-dispatch: inbox store: %w", err)
	}
	documentNumbers, err := buildDocumentNumbers(db)
	if err != nil {
		return dispatchSources{}, err
	}
	projectionDerive, err := newTenantBoundProjectionDerive(db, outboxStore, clock, documentNumbers)
	if err != nil {
		return dispatchSources{}, err
	}
	return dispatchSources{
		db:               db,
		outbox:           outboxStore,
		inbox:            inboxStore,
		settings:         settings,
		clock:            clock,
		projectionDerive: projectionDerive,
		documentNumbers:  documentNumbers,
	}, nil
}

func wireDispatcher(db *bentopg.DB, settings dispatchSettings, options ...dispatch.Option) (Beat, error) {
	if db == nil {
		return nil, errors.New("parcel-dispatch: framework db is required")
	}
	sources, err := dispatchSourcesFor(db, settings)
	if err != nil {
		return nil, err
	}
	clock, outboxStore, inboxStore := sources.clock, sources.outbox, sources.inbox
	documentNumbers, projectionDerive := sources.documentNumbers, sources.projectionDerive

	routes, err := assembleRoutes(sources)
	if err != nil {
		return nil, err
	}
	publisher, err := dispatch.NewDirectPublisher(routes, settings.deliveryTimeout, settings.config, settings.terminalEventTypes()...)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct publisher: %w", err)
	}

	// 预算耗尽的信封停放到派发器自己的表里（dispatch.WithAbandonmentLedger），由同一只发布通道接着送：未决的到点自动重投，
	// 别的等人在「事件投递」页上决定重新投递。停放表与 outbox 是同一个 db，停放才并得进框架落 ABANDONED 的那一笔。
	parked, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parked deliveries: %w", err)
	}
	policy := settings.redrivePolicy()
	dispatcherOptions := append(append([]dispatch.Option{}, options...), dispatch.WithAbandonmentLedger(parked, db.Transactor(), policy))
	dispatcher, err := dispatch.NewDispatcher(outboxStore, outboxStore, publisher, clock, settings.config, dispatcherOptions...)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: dispatcher: %w", err)
	}
	redriver, err := dispatch.NewRedriver(parked, db.Transactor(), publisher, clock, policy, settings.config.Limit, settings.config.LeaseFor, options...)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: redriver: %w", err)
	}
	gaps, err := dispatch.NewAssemblyGapSettler(parked, db.Transactor(), publisher, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: assembly gap settler: %w", err)
	}
	cycles, err := cutOffStatementsOnCycle(db, outboxStore, clock, documentNumbers.Assigner)
	if err != nil {
		return nil, err
	}
	caseNumberingRedrive, err := veapplication.NewCaseNumberingRedrive(projectionDerive.caseCollisions, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: case numbering redrive: %w", err)
	}
	trackingPull, err := pullTrackingOnBeat(db, outboxStore, clock, productTrackingSources())
	if err != nil {
		return nil, err
	}
	// 「受理没有跑起来」的再驱拍子要与消费门同一条接受判断链：这里再装一遍那一组门取它的链处理方，各件都是 db 上的无状态包装。
	chainGates, err := acceptanceChainConsumers(db, outboxStore, inboxStore, settings, clock)
	if err != nil {
		return nil, err
	}
	stalledAcceptances, err := pspostgres.NewAcceptanceReruns(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance reruns: %w", err)
	}
	operatingRederive, err := rederiveDirectOperatingOnBeat(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	autoClosure, err := closeSegmentsOnBeat(db, clock)
	if err != nil {
		return nil, err
	}
	return dispatchBesideSlowBeats{
		Beat: parkedRedriveBeat{
			inner: &stalledAcceptanceRedriveBeat{
				inner: caseNumberingRedriveBeat{
					inner:      cycleCutBeat{dispatch: dispatcher, cycles: cycles, transactor: db.Transactor()},
					derive:     projectionDerive,
					redrive:    caseNumberingRedrive,
					transactor: db.Transactor(),
				},
				due:        stalledAcceptances,
				chain:      chainGates.chain,
				transactor: db.Transactor(),
				clock:      clock,
				quiet:      stalledAcceptanceQuiet(settings),
			},
			gaps:     gaps,
			redriver: redriver,
		},
		trackingPull:       trackingPullBeat{pull: trackingPull},
		operatingRederive:  operatingRederive,
		segmentAutoClosure: autoClosure,
	}, nil
}

// logDeliveryFailure 是 ADR-0095 Decision 二那个观察口在本装配点的实现。
//
// 出声这件事归装配方：平台层对事件类型一无所知、十个上下文共用同一拍，它只把手上那个原始
// 错误交出来。这里决定用哪个 logger、什么级别、带哪几个维度。
//
// 带上 `error` 是要害。库里那一行只留得下失败码，而失败码按运维要做的动作取值，答不出「停在
// 哪一站」；消费方恰恰把停站与未决原因写在错误正文里（见 psinbox 的
// `advanceAcceptanceChainThrough`）。此前它被派发器就地丢弃，于是那些字没有任何人读得到——
// 实测 dispatch 连跑 11 分钟、库里累计 24 次失败、进程输出零行。
//
// 用 Warn 不用 Error：这一条失败已经入账且会按重投节奏再来，进程本身没坏。整拍失败才是
// Error，那一格由 `Loop.report` 管。
//
// 会按重投节奏重复出现，这是真实的，不在这里压噪——要压由部署形态决定，而只有装配方知道
// 这个部署的节奏。
func logDeliveryFailure(logger *slog.Logger) dispatch.DeliveryFailureObserver {
	if logger == nil {
		return nil
	}
	return func(delivery eventing.Delivery, code eventing.FailureCode, err error) {
		logger.Warn("Delivery failed and was recorded for retry",
			"eventType", delivery.Envelope.Type,
			"subject", delivery.Envelope.Subject,
			"eventId", delivery.Envelope.ID,
			"attempt", delivery.Attempt,
			"failures", delivery.Failures,
			"failureCode", code,
			"error", err)
	}
}

// acceptanceChainGates 是接受判断链的各扇消费门：同一个编排，各扇门各有各的触发时机（ADR-0086
// ——「委托已提交」开局，「复核已完成」续办；ADR-0094 Decision 四——「参数已登记」按租户
// 重驱；ADR-0293 决定四——「释放拒收已处理」续办）。各扇门各占各的 inbox 名与事件类型，
// 但依赖图必须同一份，所以由同一个装配函数一次建成。
type acceptanceChainGates struct {
	submitted                     dispatch.Consumer
	reviewCompleted               dispatch.Consumer
	operatorRegistration          dispatch.Consumer
	settlementAccountRegistration dispatch.Consumer
	estimateAdoptionRegistration  dispatch.Consumer
	submissionVersionFormed       dispatch.Consumer
	controlReleaseRefusalHandled  dispatch.Consumer
	// pricingParameterRegistration 收计价「参数已登记」（ADR-0383 决定二）。
	pricingParameterRegistration dispatch.Consumer
	// networkDefinitionRegistration 收网络路由「网络定义已登记」：解开可达性判断停在网络定义还没登的那一停。
	networkDefinitionRegistration dispatch.Consumer
	// customsCatalogueRegistration 收关务合规「关务目录已登记」：解开可达性判断停在口岸或申报路径没登齐的那一停。
	customsCatalogueRegistration dispatch.Consumer
	// operationalPositionRaised 收结算「运营余额或信用状况已上调」：解开财务控制停在余额、信用状况从没登过的那一停。
	operationalPositionRaised dispatch.Consumer
	// chain 是各扇门共用的那一只链处理方，交给「受理没有跑起来」的再驱拍子（stalledAcceptanceRedriveBeat）：拍子重跑的必须是与
	// 消费门同一条链，另装一份就有了两处装配。
	chain *psapplication.AdvanceAcceptanceChainHandler
}

// operatorRegistrationRedrivePageSize 是登记续办门每次向`等待运营登记`队列要多少行。它不是
// 租户参数：队列按租户过滤，页只管一轮重驱分几次读，读口对页大小唯一的要求是正数。取一个
// 让一个租户在无配置期积压的委托通常一页读完的数，翻页那条路由消费门自己的用例守。
const operatorRegistrationRedrivePageSize = 200

// acceptanceChainConsumers 接 UC-PS-001 步骤 8 那条线：PS「委托已提交」信封 → 消费门 →
// 接受判断链（逐成员可达性 → 整份委托财务控制 → 形成决定）；外加 ADR-0086 的续办门：
// PS「复核已完成」信封 → 同一条链再驱一拍（前两步读回已记录判断即过，形成决定读到已
// 完成的复核即成决定）；外加 ADR-0094 Decision 四的登记续办门：PC「参数已登记」信封 →
// 按租户取回停在`等待运营登记`的委托逐份再驱（时点策略登记后两条 as-of 腿能形成时点了）。
//
// 它是本进程里**信封驱动本上下文自己**的链：发布侧是 parcel-shipment 的提交事务（续办
// 那扇是 cmd/parcel-api 的复核完成事务），消费侧也是 parcel-shipment。之所以不做成 HTTP
// 端点，是因为「提交之后自动推进接受判断」在用例里是提交的后继，不是外部再发一条命令——
// 由调用方显式推进会把「谁来调它」变成新的实例半边问题，而 outbox/inbox 的续办语义正好
// 是这条链需要的（未决整笔回滚等重投；停等复核那一格的例外见 ADR-0086）。
//
// 三步共用一个商业依据适配器实例，不是省事：形成决定那一步要按**判断当初采用的那份解析**
// 重校验（UC-PC-002 步骤 8），三步各建一个适配器不改变行为，但会让「三条腿问的是同一个
// 权威」这件事在装配上看不出来，下一个改这里的人很容易给某一条腿换上另一份配置。
//
// 其余实例半边留空，各自的「显式未配置」形状各归各口——今天没有租户，这些参数一个也说
// 不出，而每一个空位都是首发该停下的地方，不是要绕过的地方：
//
//   - 时点取值源只折「提交接收」（产品参考配置引用 → 本提交版本的系统接收时间）。
//     租户在哪格采用就在哪格形成，没采用的格答`未配置`；
//   - 可达性闭包标识从本轮已采用的商业解析回指（ADR-0156）；
//   - 结算账户目录读结算账户登记册：册上没有与这次解析回显相符的应收账户时，控制停在
//     `CONTROL_SCOPE_NOT_CONFIGURED`，不代拟账户。控制金额由结算按受理前估价采用册形成（ADR-0179）：
//     册上没有这一户时停在 `SA-CONTROL_AMOUNT_NOT_CONFIGURED`，不拿零去占客户资金。
//
// 解析键登记面（Keys）反而接真：它是本上下文自己的登记表，`parcel-commercial
// register-resolution-key` 已经能往里写，空册时按「显式未配置」答`解析未决`。接上它与留
// nil 的区别不在结果在来源——恢复动作从「写代码」变成「登记参数」（ADR-0063）。
func acceptanceChainConsumers(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	settings dispatchSettings,
	clock systemClock,
) (acceptanceChainGates, error) {
	none := acceptanceChainGates{}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance chain shipment requests: %w", err)
	}
	// 判断库一物两用：AcceptanceJudgmentRecorder（前两步写）与 RecordedJudgmentReader
	// （形成决定读）读写的是同一批判断行。拆两个对象等于让写的那半与读的那半各自决定
	// 认哪些列，而形成决定要的正是「前两步刚记下的那几条」。
	judgments, err := pspostgres.NewAcceptanceJudgments(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance judgments: %w", err)
	}

	commercial, err := acceptanceCommercialBasis(db, requests, clock)
	if err != nil {
		return none, err
	}
	// 解析库在下面三处各要一次（商业依据、可达性资格、控制策略）。它在 acceptanceCommercialBasis
	// 里已经建过一个，这里再建一个：都是 db 上的无状态包装，共享反而让三条依赖看不出各自要什么
	// （与 acceptanceConsumer / networkIntakeConsumer 各建各的仓储同一条理由）。
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance chain commercial resolutions: %w", err)
	}

	reachability, err := acceptanceReachability(db, outboxStore, resolutions, settings, clock)
	if err != nil {
		return none, err
	}
	control, err := acceptanceFinancialControl(db, commercial, resolutions, clock)
	if err != nil {
		return none, err
	}
	// 受限项的失败处置与责任引用从同一份闭包采用的控制策略正文读（ADR-0132 决定三）：与 SA 执行控制时读的
	// 是同一只解析库、同一版正文、同一个费用范围，受限项的种类才按行对得上。不接它，正文登了`进入授权处置`
	// 的合同仍会按 ADR-0125 的过渡口径被自动拒绝。
	dispositionContents, err := pcpostgres.NewPreAcceptanceFinancialControlPolicyContents(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: control disposition policy contents: %w", err)
	}
	dispositions, err := pspartycommercial.NewControlDispositionAdapter(resolutions, dispositionContents)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: control disposition view: %w", err)
	}

	identities, err := psidentity.NewAcceptanceDecisions()
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance decision identities: %w", err)
	}
	downstream, err := pspostgres.NewOutboxAcceptanceDecisionHandoff(db, outboxStore, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance decision handoff: %w", err)
	}
	supplementHandoff, err := pspostgres.NewOutboxCustomerSupplementHandoff(db, outboxStore, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: customer supplement handoff: %w", err)
	}
	// 释放未受理册：自动拒绝与停进`等待受控补充`之后随附释放被提供方确定不受理时记在这里交人处理（ADR-0282 决定二）。
	// 链开头放被取代各版那一步不用它，遇到拒收响亮停下（决定三）。
	refusals, err := pspostgres.NewControlReleaseRefusals(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: control release refusals: %w", err)
	}
	// 释放未受理册上的处理留痕：链开头放被取代各版遇确定未受理时，凭它认出「这一笔人已处理」并放行（ADR-0293 决定四）。
	refusalHandlings, err := pspostgres.NewControlReleaseRefusalHandlings(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: control release refusal handlings: %w", err)
	}

	// 保存委托之前取占用所在作用域的锁：与施加、释放取的是 SA 同一把，锁序见 ports.PreAcceptanceControlScopeLock 头注。接受链里
	// 施加与链开头放被取代各版已取过，形成决定那一步取的是重入，不依赖上游。
	scopeLocks, err := sapostgres.NewPreAcceptanceControlScopeLocks(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: pre-acceptance control scope locks: %w", err)
	}

	chain := psapplication.NewAdvanceAcceptanceChainHandler(psapplication.AdvanceAcceptanceChainDeps{
		Requests: requests,
		Reachability: psapplication.NewAdvanceAcceptanceJudgmentHandler(
			commercial, reachability, judgments, requests, clock),
		FinancialControl: psapplication.NewAdvanceFinancialControlJudgmentHandler(
			commercial, control, dispositions, judgments, requests, clock).WithCustomerSupplementHandoff(supplementHandoff),
		Decision: psapplication.NewFormAcceptanceDecisionHandler(psapplication.FormAcceptanceDecisionDeps{
			Requests:     requests,
			Commercial:   commercial,
			Reachability: reachability,
			// 重校答换代或未找回时就地重判，问的是可达性那一步的同一个权威。
			Rejudge:    reachability,
			Judgments:  judgments,
			Recorder:   judgments,
			Release:    pspostgres.NewSavepointedControlRelease(db, control),
			Refusals:   refusals,
			ScopeLock:  pssettlement.NewControlScopeLocks(scopeLocks),
			Downstream: downstream,
			Supplement: supplementHandoff,
			Identities: identities,
			Clock:      clock,
			// 链开头放被取代各版那一步读：凭留痕认出已处理的拒收并放行。
			RefusalHandlings: refusalHandlings,
		}),
	})

	submitted, err := psinbox.NewShipmentRequestSubmittedConsumer(db.Transactor(), inboxStore, chain)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: acceptance chain consumer: %w", err)
	}
	reviewCompleted, err := psinbox.NewManualReviewCompletedConsumer(db.Transactor(), inboxStore, chain)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: review resume consumer: %w", err)
	}
	// 队列读口装同一个 ShipmentRequests：它列的是聚合投影列上的等待态（迁移 0013 的部分索引），
	// 与链要 Save 的是同一张表，另建一个对象等于让两处各自决定读哪些列。
	operatorRegistration, err := psinbox.NewOperatorRegistrationCompletedConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: operator registration resume consumer: %w", err)
	}
	// 「结算账户已登记」那一份：发布侧是 cmd/parcel-settlement-register 结算账户登记的事务边界壳，解开的是控制
	// 那一步停在作用域`未配置`的等待。队列读口同上。
	settlementAccountRegistration, err := psinbox.NewSettlementAccountRegisteredConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: settlement account resume consumer: %w", err)
	}
	// 「受理前估价采用已登记」那一份：发布侧是 cmd/parcel-settlement-register 采用登记的事务边界壳（票
	// product-strategy-boundary/25）。队列读口同上。
	estimateAdoptionRegistration, err := psinbox.NewPreAcceptanceEstimateAdoptionRegisteredConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: pre-acceptance estimate adoption resume consumer: %w", err)
	}
	// 计价「参数已登记」那一份：发布侧是 parcel-pricing 价卡登记、价卡收尾与序列、目录复核的事务边界（ADR-0229 决定五），解开的
	// 是控制那一步停在价卡一侧的等待（ADR-0383 决定一、二）。只认 SELL 方向，队列读口同上。
	pricingParameterRegistration, err := psinbox.NewPricingParameterRegisteredConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: pricing parameter resume consumer: %w", err)
	}
	// 「网络定义已登记」那一份：发布侧是 network-routing 网络目录登记的事务边界（在线登记口与 parcel-network-register），
	// 解开的是可达性判断停在网络定义还没登的等待——网点目录是空的，或判断时点没有适用的路线策略。队列读口同上。
	networkDefinitionRegistration, err := psinbox.NewNetworkDefinitionRegisteredConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: network definition resume consumer: %w", err)
	}
	// 「关务目录已登记」那一份：发布侧是 customs-compliance 口岸与申报路径登记的事务边界（在线登记口与 parcel-customs-register），
	// 解开的是可达性判断停在口岸没登、口岸没登国家或这个方向没有申报路径的等待。队列读口同上。
	customsCatalogueRegistration, err := psinbox.NewCustomsCatalogueRegisteredConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: customs catalogue resume consumer: %w", err)
	}
	// 「运营余额或信用状况已上调」那一份：发布侧是 settlement-accounting 重算余额的事务边界（收款映射、费用确认收口、取消份额
	// 释放、调整），解开的是财务控制停在这个结算作用域还从没有过余额或信用状况的等待。队列读口同上。
	operationalPositionRaised, err := psinbox.NewOperationalPositionRaisedConsumer(
		db.Transactor(), inboxStore, requests, chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: operational position resume consumer: %w", err)
	}
	// ADR-0106 Decision 三的续办门：PS「新提交版本已形成」信封 → 同一条链拿新版本的任务再驱一拍，
	// 停在`等待受控补充`的那一版已随入账留在库里。发布侧是 cmd/parcel-api 受控补充的事务边界壳。
	submissionVersionFormed, err := psinbox.NewSubmissionVersionFormedConsumer(db.Transactor(), inboxStore, chain)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: submission version formed resume consumer: %w", err)
	}
	// ADR-0293 决定四的续办门：PS「释放拒收已处理」信封 → 同一条链拿委托此刻的当前版本再驱一拍。接受链开头放被取代各版遇确定未受理落
	// publish_failed 之后，人处理完那一笔（核对后在结算侧释放，或标记已处理），处理动作同笔交这封信，新版本由它重新驱动。发布侧是
	// cmd/parcel-api 释放拒收处理的事务边界壳。
	controlReleaseRefusalHandled, err := psinbox.NewControlReleaseRefusalHandledConsumer(db.Transactor(), inboxStore, chain)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: control release refusal handled resume consumer: %w", err)
	}
	return acceptanceChainGates{
		submitted:                     submitted,
		reviewCompleted:               reviewCompleted,
		operatorRegistration:          operatorRegistration,
		settlementAccountRegistration: settlementAccountRegistration,
		estimateAdoptionRegistration:  estimateAdoptionRegistration,
		submissionVersionFormed:       submissionVersionFormed,
		controlReleaseRefusalHandled:  controlReleaseRefusalHandled,
		pricingParameterRegistration:  pricingParameterRegistration,
		networkDefinitionRegistration: networkDefinitionRegistration,
		customsCatalogueRegistration:  customsCatalogueRegistration,
		operationalPositionRaised:     operationalPositionRaised,
		chain:                         chain,
	}, nil
}

// acceptanceCommercialBasis 接商业依据三阶段（UC-PC-002）：解析闭包、按规则包声明形成
// 判断时点、提交决定前按原解析重校验。
//
// 时点取值源接「提交接收」：租户采用产品参考配置后，值是该提交版本的系统接收时间。
// 租户在哪格采用就在哪格形成。没采用的格在第二阶段答`未配置`，在发起权威调用之前
// 停下——一次在无人授权的时点上作出的判断，既解释不了自己按哪一版策略执行，也没法
// 在事后核对。
func acceptanceCommercialBasis(
	db *bentopg.DB,
	requests psports.ShipmentRequestRepository,
	clock systemClock,
) (*pspartycommercial.CommercialBasisAdapter, error) {
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: commercial publications: %w", err)
	}
	authority, err := pcpostgres.NewCommercialAuthority(publications)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: commercial authority: %w", err)
	}
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: commercial basis resolutions: %w", err)
	}
	asOfPolicies, err := pcpostgres.NewAsOfPolicyDeclarations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: as-of policy declarations: %w", err)
	}
	contents, err := pcpostgres.NewAcceptanceContentDeclarations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance content declarations: %w", err)
	}
	// 规则包正文只为提交条件读（ADR-0376 决定一）：规则包声明「必要资料」组适用时，按它引用的参考配置判。
	rulePackages, err := pcpostgres.NewAcceptanceRulePackages(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rule packages: %w", err)
	}
	keyStore, err := pspostgres.NewCommercialResolutionKeyStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: resolution key store: %w", err)
	}
	formed, err := pspartycommercial.NewCommercialResolutionKeys(keyStore)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: resolution keys: %w", err)
	}
	// 登记面只折（租户，客户账户）那一行。委托声明的服务产品在提交版本上，叠到键上之后
	// 同一范围里的多个产品才能按身份收窄（票 psb/17）；不在这里叠，受理链仍停在格 1。
	products, err := pspartycommercial.NewShipmentRequestedServiceProduct(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: requested service product: %w", err)
	}
	keys, err := pspartycommercial.NewRequestedServiceProductKeys(formed, products)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: resolution keys with declared product: %w", err)
	}
	values, err := pspartycommercial.NewSubmissionReceiptAsOf(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: submission receipt as-of: %w", err)
	}
	return pspartycommercial.NewCommercialBasisAdapter(pspartycommercial.CommercialBasisAdapterDeps{
		Resolve:      pcapplication.NewResolveCommercialBasisHandler(authority, resolutions, clock),
		Revalidate:   pcapplication.NewValidateCommercialBasisHandler(resolutions, authority, clock),
		Judgments:    pcapplication.NewFormJudgmentAsOfHandler(resolutions, asOfPolicies),
		AsOfPolicies: asOfPolicies,
		Contents:     contents,
		Rules:        rulePackages,
		Keys:         keys,
		Values:       values,
		Requests:     requests,
	}), nil
}

// acceptanceReachability 接可达性两个端口（UC-NR-002）：形成三值判断，与提交决定前重校
// 那一份是否仍基于当前网络证据视图。
//
// 服务目的取本进程的部署形态参数——它属实例半边但已由 settingsFromEnv 强制必填，因此这
// 里拿到的一定是配置过的值，不是零值兜底。
//
// 资格视图只持解析闭包的只读口（ADR-0156）。闭包标识由消费方把本轮已采用的解析
// 随命令带来，不在这里留一份判断键到解析的映射，也不代拟标识。空引用时视图答未配置，
// 编排形成`未形成判断`。
//
// 证据视图从版本化网络目录折出（ADR-0148）。关务来源接 customs-compliance 的判断口
// （routing-first-cut/12）：候选投影翻译过去、三格答案译回硬约束，出处随之留痕。目录读
// 不到时，两端异国的件在这条装配上形成`未形成判断`——适配器把 CC 的状态未知·目录读不到
// 当依赖调不通上抛（nrcustoms.ErrCustomsCatalogUnreadable），不冒充满足，也不记成`资料不足`。
func acceptanceReachability(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	resolutions *pcpostgres.CommercialResolutions,
	settings dispatchSettings,
	clock systemClock,
) (*psnetworkrouting.ReachabilityAdapter, error) {
	catalog, err := nrpostgres.NewNetworkCatalog(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reachability network catalog: %w", err)
	}
	evidence, err := nrapplication.NewCatalogNetworkEvidence(catalog, customsApplicabilitySource(db))
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reachability network evidence: %w", err)
	}
	store, err := nrpostgres.NewReachabilityJudgments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reachability judgments: %w", err)
	}
	handoff, err := nrpostgres.NewOutboxReachabilityHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reachability handoff: %w", err)
	}
	eligibility, err := nrpartycommercial.NewCommercialEligibility(resolutions)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reachability commercial eligibility: %w", err)
	}
	return psnetworkrouting.NewReachabilityAdapter(psnetworkrouting.ReachabilityAdapterDeps{
		Assess: nrapplication.NewAssessParcelReachabilityHandler(
			eligibility, evidence, store, handoff, clock),
		Revalidate: nrapplication.NewValidateReachabilityJudgmentHandler(evidence, store),
		Purpose:    settings.purpose,
	}), nil
}

// acceptanceFinancialControl 接接受前财务控制两个端口：施加与释放。
//
// 两侧都接真而不是只接施加半边：形成决定那一步在拒绝时要按原关联释放冻结（AT-PS-035），
// 只接施加会让一次拒绝把货主的钱留在原处占着。撤回那条链（cmd/parcel-api）只接释放半边，
// 两处的取舍相反而各自都对——那里根本不发起控制。
//
// 控制策略视图接 PC 的声明册：SA 不得自行从资金作用域反查合同（sa-preacceptance-policy-view
// 那笔裁决），回指由本装配显式接上。空册时它答未配置，编排形成`待判断`而不是「不要求控制」
// ——后者正是 CONTEXT 禁止的默认信用通过。
//
// 作用域源接 PolicyBackedControlScopeSource。账户目录是结算账户登记册：空册与「这一组
// 应收账户没登记」都答 `CONTROL_SCOPE_NOT_CONFIGURED`，差别只在租户有没有登过别的账户。
//
// 控制金额是 SA 施加编排自己形成的估价（ADR-0179 决定一）：采用册读口、受理前试算口（preAcceptanceTrials）
// 与估价留痕册三件都接真。采用册空着就停在金额未配置——那一行是租户取值，这里不登，也不为验它造一份。
//
// 它与三条判断腿共用同一个商业依据适配器：作用域从**那一次**解析的结算政策回显派生
// （ADR-0044/0047 接通的缝），另建一个解析入口会给出第二次解析的机会。释放不问作用域源：
// 施加时用的那一份随控制结果存下，释放按它认领（ADR-0282 决定四）。
func acceptanceFinancialControl(
	db *bentopg.DB,
	commercial *pspartycommercial.CommercialBasisAdapter,
	resolutions *pcpostgres.CommercialResolutions,
	clock systemClock,
) (*pssettlement.PreAcceptanceControlAdapter, error) {
	freezes, err := sapostgres.NewFreezeLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: freeze ledgers: %w", err)
	}
	exposures, err := sapostgres.NewCreditExposureLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit exposure ledgers: %w", err)
	}
	balances, err := sapostgres.NewOperationalBalances(db, freezes)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: operational balances: %w", err)
	}
	standings, err := sapostgres.NewCreditStandings(db, exposures)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit standings: %w", err)
	}
	scopeLocks, err := sapostgres.NewPreAcceptanceControlScopeLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance control scope locks: %w", err)
	}
	declarations, err := pcpostgres.NewPreAcceptanceControlDeclarations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance control declarations: %w", err)
	}
	// 控制项从策略正文点读（ADR-0122）：声明答「要不要」，正文答「要执行哪些控制」。
	contents, err := pcpostgres.NewPreAcceptanceFinancialControlPolicyContents(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance financial control policy contents: %w", err)
	}
	// 合同总的说要控制，仍可以写明某个费用范围不做；那一格在合同正文上。
	contracts, err := pcpostgres.NewCustomerContractContents(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer contract contents: %w", err)
	}
	policy, err := sapartycommercial.NewPreAcceptanceControlPolicy(resolutions, declarations, contracts, contents)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance control policy: %w", err)
	}
	// 账期分支的授信额度从同一份闭包采用的信用政策取（ADR-0127）：与控制策略视图共用同一只
	// 解析库、同一条回指，额度出处随结果带回；不接它，编排会沿旧路拿登记状况里的 limit 当额度。
	creditBasis, err := sapartycommercial.NewCreditBasis(resolutions)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit basis view: %w", err)
	}
	// 比例额度的基数取 SA 自己的账本（ADR-0129 决定三）：入账余额读运营余额登记、上一周期费用读已发布对账单，
	// 都在同一只 db 上；不接它，比例额度折不出金额，编排会停在自己的`待判断`。
	ratioBases, err := sapostgres.NewCreditRatioBases(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit ratio bases: %w", err)
	}
	adoptions, err := sapostgres.NewPreAcceptanceEstimateAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance estimate adoptions: %w", err)
	}
	trials, err := preAcceptanceTrials(db, clock)
	if err != nil {
		return nil, err
	}
	traces, err := sapostgres.NewPreAcceptanceEstimateTraces(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance estimate traces: %w", err)
	}
	sellPriceRows, err := pcpostgres.NewContractSellPriceArrangements(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: contract sell price arrangements for estimates: %w", err)
	}
	sellPrices, err := sapartycommercial.NewAdoptedSellPriceArrangement(resolutions, sellPriceRows)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopted sell price arrangement for estimates: %w", err)
	}
	apply, err := saapplication.NewApplyPreAcceptanceControlHandler(saapplication.ApplyPreAcceptanceControlDeps{
		Policy:      policy,
		Adoptions:   adoptions,
		Trials:      trials,
		Traces:      traces,
		SellPrices:  sellPrices,
		Balance:     balances,
		Freezes:     freezes,
		Credit:      standings,
		CreditBasis: creditBasis,
		RatioBases:  ratioBases,
		Exposures:   exposures,
		ScopeLock:   scopeLocks,
		Clock:       clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: apply pre-acceptance control: %w", err)
	}
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement accounts: %w", err)
	}
	directory, err := pssettlement.NewRegisteredAccountDirectory(accounts)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement account directory: %w", err)
	}
	return pssettlement.NewPreAcceptanceControlAdapter(pssettlement.PreAcceptanceControlAdapterDeps{
		Apply:   apply,
		Release: saapplication.NewReleasePreAcceptanceControlHandler(freezes, exposures, scopeLocks, clock),
		Scopes: pssettlement.NewPolicyBackedControlScopeSource(
			commercial,
			directory,
		),
	}), nil
}

// preAcceptanceTrialEvidence 是受理前试算评价的证据层级，由装配声明（ADR-0179 决定四）。取 S 的理由与
// evaluationRequestFormationEvidence 同一条，将来要改的也是同一处：让证据层级按租户实例从登记册取，而不是把常量翻成 P。
const preAcceptanceTrialEvidence = ppdomain.EvidenceSynthetic

// preAcceptanceTrials 接结算的受理前试算口（ADR-0179 决定一、三、四）：SA 的 PP 消费侧适配器 → PP「按委托提交版本形成受理前
// 试算」入口 → PS 提交版本申报读口（经 PP 的 PS 消费侧适配器，连同申报的服务产品）、按申报产品的在用 SELL·客户费用价卡解析
// （ADR-0382 决定三）与对给定价卡形成试算的入口。补齐读数
// 那两对与正式评价（formEvaluationFromRequest）同源同形：估价与随后的客户费用按同一版本清单作答，靠的就是这一点。
// 这条链上没有评价库写口与交付口：试算只算不存、不交付（ADR-0152 决定二）。
func preAcceptanceTrials(db *bentopg.DB, clock systemClock) (*sapricing.PreAcceptanceTrials, error) {
	cards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance price card in-force resolver: %w", err)
	}
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance submission version declarations: %w", err)
	}
	declarations, err := ppshipment.NewSubmissionDeclarations(shipments)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance submission declaration view: %w", err)
	}
	planGiven, err := planGivenEstimateEvaluations(db, clock)
	if err != nil {
		return nil, err
	}
	estimates, err := ppapplication.NewFormPreAcceptanceEstimatesHandler(ppapplication.FormPreAcceptanceEstimatesDeps{
		PriceCards:   cards,
		Declarations: declarations,
		Estimates:    planGiven,
		Evidence:     preAcceptanceTrialEvidence,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance estimates: %w", err)
	}
	trials, err := sapricing.NewPreAcceptanceTrials(estimates)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance trials: %w", err)
	}
	return trials, nil
}

// planGivenEstimateEvaluations 装 PP「对给定价卡形成试算」的入口：补齐读数那两对与正式评价（formEvaluationFromRequest）同源
// 同形。受理前估价与选路比价共用这一只的装法（ADR-0179 决定四、ADR-0189 决定一）：两路与随后的正式评价按同一版本清单作答，
// 靠的就是补齐读数只有一种装法；入口里没有评价库写口与交付口，试算只算不存、不交付（ADR-0152 决定二）。
func planGivenEstimateEvaluations(db *bentopg.DB, clock systemClock) (*ppapplication.FormPlanGivenEstimateEvaluationsHandler, error) {
	seriesVersions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: plan-given estimate reference series register: %w", err)
	}
	seriesReviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: plan-given estimate reference series in-force resolver: %w", err)
	}
	catalogueVersions, err := pppostgres.NewReferenceCatalogueVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: plan-given estimate reference catalogue register: %w", err)
	}
	catalogueReviews, err := pppostgres.NewReferenceCatalogueReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: plan-given estimate reference catalogue in-force resolver: %w", err)
	}
	planGiven, err := ppapplication.NewFormPlanGivenEstimateEvaluationsHandler(ppapplication.FormPlanGivenEstimateEvaluationsDeps{
		Clock:            clock,
		SeriesInForce:    seriesReviews,
		SeriesVersions:   seriesVersions,
		CatalogueInForce: catalogueReviews,
		Catalogues:       catalogueVersions,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: plan-given estimate evaluations: %w", err)
	}
	return planGiven, nil
}

// acceptanceConsumer 接 UC-NR-001 那条线：PS 接受决定信封 → 消费门 → 初始路由编排。
//
// 商业适用性视图的解析标识来源是实例半边，今天没有租户登记过，因此它按「依赖不可用」
// 答复，编排形成`未决`。初始路由证据视图读版本化网络目录：目录为空或没有适用的路由策略
// 版本答`未配置`，包裹落`路由未形成`、原因落未形成登记（与判断库同一只），信封入账。
// 两者都不是接线错误——首发就该停在这里，而不是靠一份编出来的默认值往下走。
func acceptanceConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	settings dispatchSettings,
	clock systemClock,
) (dispatch.Consumer, error) {
	decisions, _, _, err := routeOnAcceptance(db, outboxStore, settings, clock)
	if err != nil {
		return nil, err
	}
	consumer, err := nrinbox.NewAcceptanceConsumer(db.Transactor(), inboxStore, decisions)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance consumer: %w", err)
	}
	return consumer, nil
}

// routeOnAcceptance 装接受决定那一路的处理方。受理那一拍与「没定出路线」的重驱共用这一只的装法：重驱按受理那一拍原样
// 再跑（nrparcelshipment.NotFormedRedriveAdapter），装法一分家，两拍的证据、取数与交接就不是同一套。另交回委托仓储与
// 初始路由库，重驱要拿它们反查当前已接受委托、列未形成登记。
func routeOnAcceptance(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	settings dispatchSettings,
	clock systemClock,
) (*nrparcelshipment.RouteOnAcceptanceAdapter, *pspostgres.ShipmentRequests, *nrpostgres.InitialRoutes, error) {
	evidence, err := initialRouteEvidence(db, clock, customsApplicabilitySource(db))
	if err != nil {
		return nil, nil, nil, err
	}
	routeStore, err := nrpostgres.NewInitialRoutes(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: initial route store: %w", err)
	}
	handoffLog, err := nrpostgres.NewRouteHandoffLogs(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: route handoff log: %w", err)
	}
	identities, err := nrpostgres.NewRouteIdentities(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: route identities: %w", err)
	}
	downstream, err := nrpostgres.NewOutboxInitialRouteHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: initial route handoff: %w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: commercial resolutions: %w", err)
	}
	// 适用性闭包标识从已接受解析回指（ADR-0064），不再要一份判断键到 RES 的实例映射。
	// 解析库没有 SYN-RES-01 那一行时 found=false，视图答依赖不可用——不要默认适用，
	// 也不要为纵向变绿去种服务产品。
	applicability, err := nrpartycommercial.NewRoutingApplicability(closures)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: routing applicability: %w", err)
	}

	// 取数侧包 savepoint：一件包裹的成本读失败之后，编排还要重读证据做提交前重校，事务若已中毒，那一读跟着失败，未决原因
	// 就被报成网络证据读不动。
	costs, err := nrpostgres.NewSavepointedRouteCandidateCosts(db, routeCosts(db, clock))
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: initial route candidate costs savepoint: %w", err)
	}

	routeHandler := nrapplication.NewCreateInitialRouteHandler(nrapplication.CreateInitialRouteDeps{
		Applicability: applicability,
		Evidence:      evidence,
		Costs:         costs,
		Store:         routeStore,
		NotFormed:     routeStore,
		Log:           handoffLog,
		Downstream:    downstream,
		Identities:    identities,
		Clock:         clock,
	})

	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: shipment requests: %w", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: parcel cancellations for initial route: %w", err)
	}
	decisions, err := nrparcelshipment.NewRouteOnAcceptanceAdapter(requests, cancellations, routeHandler, settings.purpose)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parcel-dispatch: route on acceptance: %w", err)
	}
	return decisions, requests, routeStore, nil
}

// initialRouteEvidence 是初始路由与复核共用的证据视图：读版本化网络目录，选版时点取本上下文的
// 路由判断时点（时钟）。关务来源与可达性同一条（routing-first-cut/12）。
func initialRouteEvidence(
	db *bentopg.DB,
	clock systemClock,
	customs nrports.CustomsApplicabilitySource,
) (*nrapplication.CatalogInitialRouteEvidence, error) {
	catalog, err := nrpostgres.NewNetworkCatalog(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: network catalog: %w", err)
	}
	evidence, err := nrapplication.NewCatalogInitialRouteEvidence(catalog, customs, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: initial route evidence: %w", err)
	}
	return evidence, nil
}

// customsApplicabilitySource 装配关务适用性取数侧（票 routing-first-cut/12）：CC 的判断
// 服务读两本目录的全量快照即时作答，NR 侧适配器翻译投影与答案。
func customsApplicabilitySource(db *bentopg.DB) nrports.CustomsApplicabilitySource {
	snapshots, err := ccpostgres.NewPortsPathsSnapshots(db)
	if err != nil {
		return brokenCustomsSource{err: fmt.Errorf("parcel-dispatch: ports paths snapshots: %w", err)}
	}
	assessor, err := nrcustoms.NewCustomsApplicabilityAssessor(
		ccapplication.NewCustomsApplicabilityHandler(ccapplication.CustomsApplicabilityDeps{Catalog: snapshots}))
	if err != nil {
		return brokenCustomsSource{err: fmt.Errorf("parcel-dispatch: customs applicability assessor: %w", err)}
	}
	return assessor
}

// brokenCustomsSource 是关务来源装配失败时的如实形态：调用即答依赖故障，让编排形成
// `未形成判断`，不代拟一条满足（判据同 brokenCostSource）。
type brokenCustomsSource struct {
	err error
}

func (broken brokenCustomsSource) AssessCustomsApplicability(
	context.Context, nrports.CustomsApplicabilityQuery,
) (nrports.CustomsApplicabilityAssessment, error) {
	return nrports.CustomsApplicabilityAssessment{}, broken.err
}

// routeCosts 装配候选成本取数侧（票 routing-first-cut/10、/17、/18、/20）：目录依据、内部政策解析与方案装载全接库；包裹事实取
// parcel-shipment 的客户声明；逐段区域取租户登的段计价区域（ADR-0189 决定二）；评价走 PP「对给定价卡形成试算」的入口，与受理前
// 估价同一种装法（planGivenEstimateEvaluations），绑了分区目录的卡由随请求携带的邮编路线经在用目录解区，要按序列换算的卡按在用
// 序列取值（ADR-0189 决定一）。卡要的那一格没有（没登区、没有路线、没有在用版本），那一段待判断，候选缺成本依据——不给任何租户
// 编一个区让候选假出价。计价时点取路由判断的时钟，与证据视图同一个。
//
// 包裹事实按判断点选来源（PointedParcelFacts）。物理事实来自计价按包裹读当前有效实测的那一只：
// 取哪一条、单位怎么译只有那一处，路由不另写一套。没称过退回客户声明并标明，定不下不退回。
func routeCosts(db *bentopg.DB, clock systemClock) nrports.RouteCandidateCostSource {
	measured, err := actualMeasurements(db)
	if err != nil {
		return brokenCostSource{err: err}
	}
	physical, err := nrpricing.NewMeasurementPhysicalFacts(measured)
	if err != nil {
		return brokenCostSource{err: fmt.Errorf("parcel-dispatch: physical parcel facts: %w", err)}
	}
	return routeCostsOver(db, clock, physical)
}

// routeCostsOver 是 routeCosts 的本体，物理事实来源由调用方交入。生产交计价那只带时点的读法；
// 真库用例要钉判断点本身时交一份预置答复。
func routeCostsOver(db *bentopg.DB, clock systemClock, physical nrpricing.PhysicalParcelFactsSource) nrports.RouteCandidateCostSource {
	catalog, err := nrpostgres.NewNetworkCatalog(db)
	if err != nil {
		return brokenCostSource{err: fmt.Errorf("parcel-dispatch: network catalog: %w", err)}
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return brokenCostSource{err: fmt.Errorf("parcel-dispatch: commercial publications: %w", err)}
	}
	priceCards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return brokenCostSource{err: fmt.Errorf("parcel-dispatch: price cards: %w", err)}
	}
	facts, err := routeParcelFacts(db, clock, physical)
	if err != nil {
		return brokenCostSource{err: err}
	}
	zones, err := nrpricing.NewRegisteredLegZones(catalog)
	if err != nil {
		return brokenCostSource{err: fmt.Errorf("parcel-dispatch: leg pricing zones: %w", err)}
	}
	estimates, err := planGivenEstimateEvaluations(db, clock)
	if err != nil {
		return brokenCostSource{err: err}
	}
	return nrpricing.NewRouteCandidateCostAdapter(nrpricing.RouteCandidateCostDeps{
		Bases:     catalog,
		Internal:  nrpartycommercial.NewInternalPlanResolver(publications),
		Facts:     facts,
		Zones:     zones,
		Estimates: estimates,
		Plans:     priceCards,
		Clock:     clock,
	})
}

// routeParcelFacts 装配候选出价的包裹事实：客户声明取自 parcel-shipment 申报测量读口（委托仓储兼实现），物理事实取自调用方
// 交入的来源，两路按判断点合成。
func routeParcelFacts(
	db *bentopg.DB,
	clock systemClock,
	physical nrpricing.PhysicalParcelFactsSource,
) (*nrpricing.PointedParcelFacts, error) {
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: route parcel facts shipment requests: %w", err)
	}
	declared, err := nrpricing.NewDeclaredParcelFacts(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: route declared parcel facts: %w", err)
	}
	facts, err := nrpricing.NewPointedParcelFacts(declared, physical, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: route parcel facts: %w", err)
	}
	return facts, nil
}

// brokenCostSource 把装配期的失败留到判断时如实报出来，不静默落进某一格。
type brokenCostSource struct {
	err error
}

func (broken brokenCostSource) LoadCandidateCosts(
	context.Context, nrdomain.InitialRouteJudgmentKey, nrdomain.ParcelFactsPoint, nrports.InitialRouteEvidence, nrports.RequestCarriedContent,
) (nrports.RouteCandidateCosts, error) {
	return nrports.RouteCandidateCosts{}, broken.err
}

// networkIntakeConsumer 接 UC-NR-003 那条线：PS 有效网络收寄采用结果信封 → 消费门 →
// 按采用键取回记录 → 读回已接受委托取接受时刻（ADR-0279）→ 复核编排。它是纵向闭环里收寄
// 那一段回到路由的一拍。
//
// 与接受决定那条线各建各的仓储包装：它们都是 db 上的无状态包装，共享一份反而让两条
// 链的依赖图看不出各自要什么。真正共享的只有 db、inbox 与时钟。
func networkIntakeConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	settings dispatchSettings,
	clock systemClock,
) (dispatch.Consumer, error) {
	reassessHandler, err := reassessRouteHandler(db, clock)
	if err != nil {
		return nil, err
	}

	adoptions, err := pspostgres.NewIntakeAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: intake adoptions: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: network intake shipment requests: %w", err)
	}
	accepted, err := nrparcelshipment.NewAcceptedCarriedGeoSource(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: network intake accepted parcel source: %w", err)
	}
	intakes, err := nrparcelshipment.NewReassessOnNetworkIntakeAdapter(
		adoptions,
		accepted,
		nrparcelshipment.NewReassessOnIntakeAdapter(reassessHandler, settings.purpose),
	)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reassess on network intake: %w", err)
	}
	consumer, err := nrinbox.NewNetworkIntakeConsumer(db.Transactor(), inboxStore, intakes)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: network intake consumer: %w", err)
	}
	return consumer, nil
}

// adoptNodeIntakeConsumer 接 UC-PS-003 那条线：NO 节点收寄形成信封 → 消费门 → 按收寄
// 幂等键重读记录 → 按版本化包裹关联反查当前已接受委托（ADR-0060）→ 来源采用编排。
//
// 与前两条的方向相反：信封由 node-operations 发出，消费者在 parcel-shipment 侧
// （ADR-0025 适配器在消费方）。信封只带收寄键，收寄本体由处理方按键重取——载荷里带
// 一份收寄快照会让「权威事实在 NO」这条变成两处定义。
//
// 编排与委托仓储取自 networkIntakeAdoption，实例半边的停点写在那里。
func adoptNodeIntakeConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	receptions, err := nopostgres.NewReceptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: receptions: %w", err)
	}
	adoption, err := networkIntakeAdoption(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}

	processing, err := psnodeops.NewAdoptOnNodeIntakeAdapter(
		receptions, adoption.requests, psnodeops.NewNodeIntakeAdapter(adoption.handler))
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopt on node intake: %w", err)
	}
	consumer, err := psinbox.NewNodeIntakeConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: node intake consumer: %w", err)
	}
	return consumer, nil
}

// deriveProjectionConsumer 接 UC-VE-002 那条线：同一封 NO 节点收寄形成信封 → VE 消费
// 门 → 按收寄幂等键重读记录 → 译成已接受源事实 → 派生追踪投影。
//
// 与 adoptNodeIntakeConsumer 分函数、分 inbox 名：Inbox 键只由（消费者名 + 来源 +
// 事件 ID）认领，塞进采用那路会让投影把采用的投递当重复跳过。
func deriveProjectionConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	receptions, err := nopostgres.NewReceptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection receptions: %w", err)
	}
	processing, err := venodeops.NewDeriveOnNodeIntakeAdapter(receptions, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on node intake: %w", err)
	}
	consumer, err := veinbox.NewNodeIntakeConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive projection consumer: %w", err)
	}
	return consumer, nil
}

// deriveFinalOutcomeConsumer 接 PS 包裹服务终局 → VE 投影。本路不接 PS：终局就是 PS
// 自己形成的事实，让 PS 经调度器消费自己等于把一份事实记两遍。
//
// 与交付投影分 inbox 名也分事实引用前缀：有效交付是终局的**上游来源**，同一包裹上两者
// 都会到，共用会让追踪把「交付发生」与「服务终局成立」叠成一条。
func deriveFinalOutcomeConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection final outcomes: %w", err)
	}
	processing, err := veps.NewDeriveOnFinalOutcomeAdapter(finals, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on final outcome: %w", err)
	}
	consumer, err := veinbox.NewFinalOutcomeConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive final outcome consumer: %w", err)
	}
	return consumer, nil
}

// deriveInitialRouteConsumer 接 NR 包裹级初始路由判断 → VE 投影。路由表上它与 TF 运输准备
// （prepareOpportunityOnInitialRouteConsumer）FanOut 同一封信，VE 在前。
//
// 信封只带完整判断键（含 customerAccountId），判断本体由处理适配器按键重取——权威
// 事实留在 network-routing，计划段链与候选依据都不进载荷。
func deriveInitialRouteConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	routes, err := nrpostgres.NewInitialRoutes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection initial routes: %w", err)
	}
	processing, err := venr.NewDeriveOnInitialRouteAdapter(routes, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on initial route: %w", err)
	}
	consumer, err := veinbox.NewInitialRouteConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive initial route consumer: %w", err)
	}
	return consumer, nil
}

// deriveExceptionJourneyConsumer 接 TF 替代/退运旅程启动 → VE 投影。本路只投 VE 不
// FanOut：旅程启动是 TF 自家过程事实，PS 侧今天没有它的消费者——登记接不住的比不
// 登记更糟（ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照交接路先例办。
//
// 信封只带旅程幂等键四维，本体（含成员清单）由处理适配器按键重取——权威事实留在
// transport-fulfillment。一个信封型对两个事实类型（目的分格 alternate/return 进
// 类型，ADR-0066），登记仍按信封型一行，分岔在适配器里译。
func deriveExceptionJourneyConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	journeys, err := tfpostgres.NewAlternateJourneys(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection alternate journeys: %w", err)
	}
	processing, err := vetf.NewDeriveOnExceptionJourneyAdapter(journeys, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on exception journey: %w", err)
	}
	consumer, err := veinbox.NewExceptionJourneyConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive exception journey consumer: %w", err)
	}
	return consumer, nil
}

// deriveCustomsCaseConsumer 接 CC 关务案件建立 → VE 投影。本路只投 VE 不 FanOut：
// 案件建立是 CC 自家责任容器事实，PS 侧今天没有它的消费者——登记接不住的比不登记
// 更糟（ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照旅程路先例办。
//
// 信封只带案件身份键五维，本体（含成员关联与客户归属）由处理适配器按键重取——权威
// 事实留在 customs-compliance。成员维与案件维一并进事实引用（ADR-0066）；建立是一件
// 事、无语义分支，单一事实类型，不存在旅程路那种目的分岔。
func deriveCustomsCaseConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	cases, err := ccpostgres.NewCustomsCases(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection customs cases: %w", err)
	}
	processing, err := vecc.NewDeriveOnCustomsCaseAdapter(cases, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on customs case: %w", err)
	}
	consumer, err := veinbox.NewCustomsCaseConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive customs case consumer: %w", err)
	}
	return consumer, nil
}

// deriveDeclarationSubmissionConsumer 接 CC 申报提交版本形成 → VE 投影。本路只投
// VE 不 FanOut：提交版本是 CC 自家申报链事实，PS 侧今天没有它的消费者——登记接不
// 住的比不登记更糟（ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」），照案件路先例办。
//
// 信封只带提交幂等键三维加提交版本维，本体（含成员快照）由处理适配器按键重取——
// 权威事实留在 customs-compliance。成员维进事实引用、提交版本进版本维（ADR-0066；
// 同一逻辑申报目标的引用跨版本稳定，版本演进走版本维不走引用）；形成是一件事、
// 无语义分支，单一事实类型，不存在旅程路那种目的分岔。
func deriveDeclarationSubmissionConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	submissions, err := ccpostgres.NewDeclarationSubmissions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection declaration submissions: %w", err)
	}
	processing, err := vecc.NewDeriveOnDeclarationSubmissionAdapter(submissions, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on declaration submission: %w", err)
	}
	consumer, err := veinbox.NewDeclarationSubmissionConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive declaration submission consumer: %w", err)
	}
	return consumer, nil
}

// deriveExternalResultConsumer 接 CC 外部结果已收 → VE 投影（ADR-0197）。本路只投 VE
// 不 FanOut：放行门禁核对按动作请求驱动，不订阅到达。
//
// 信封只带接收幂等键两维；处理适配器按键重读接收记录，取这一次接收实际形成的那一层，
// 再沿结果范围→申报单元取回组成逐成员派生（ADR-0066）——权威事实留在 customs-compliance。
func deriveExternalResultConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	derive *tenantBoundProjectionDerive,
) (dispatch.Consumer, error) {
	results, err := ccpostgres.NewExternalResults(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection external results: %w", err)
	}
	units, err := ccpostgres.NewDeclarationUnits(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection declaration units: %w", err)
	}
	processing, err := vecc.NewDeriveOnExternalResultAdapter(results, units, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on external result: %w", err)
	}
	consumer, err := veinbox.NewExternalResultConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive external result consumer: %w", err)
	}
	return consumer, nil
}

// deriveCustomerViewConsumer 接 VE 投影派生 → 客户视图（UC-VE-008 的内部半边）。
// 账户维经 veps.ParcelCustomerAccountLookup 从 PS 的按包裹反查取回（ADR-0060 零/一/
// 多三格：零行入账不派生、恰一行取账户、多行落未决不任选）；披露策略在租户现绑包装
// 里按命令租户构造，空册即四维全部待确认——实例半边如实说等，不虚构可见性。
func deriveCustomerViewConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	projections, err := vepostgres.NewProjections(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer view projections: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer view parcel targets: %w", err)
	}
	accounts, err := veps.NewParcelCustomerAccountLookup(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer account lookup: %w", err)
	}
	views, err := vepostgres.NewCustomerViews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer views: %w", err)
	}
	identities, err := veidentity.NewCustomerViewVersions()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer view versions: %w", err)
	}
	downstream, err := vepostgres.NewOutboxCustomerViewHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer view handoff: %w", err)
	}
	processing, err := veps.NewDeriveCustomerViewOnProjectionAdapter(
		projections,
		accounts,
		&tenantBoundCustomerViewDerive{
			db:         db,
			views:      views,
			identities: identities,
			downstream: downstream,
			clock:      clock,
		},
	)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive customer view on projection: %w", err)
	}
	consumer, err := veinbox.NewTrackingProjectionConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive customer view consumer: %w", err)
	}
	return consumer, nil
}

// deriveCustomerViewOnAcceptanceConsumer 接 PS 接受决定 → VE 客户归属确立补派生
// （UC-VE-008 AT-VE-169：归属迟于包裹源事实时，视图在归属确立时按当前投影形成，
// 不等下一份源事实）。与初始路由消费者收同一封信、各记各的 inbox 账（FanOut 前提）。
//
// 声明清单读口与账户反查口装同一个 ShipmentRequests：两口读的本就是同一投影列的两个
// 方向（ADR-0060），拆两个对象等于让两处各自决定读哪些列。账户维必走反查口，信封的
// CustomerAccountID 只作一致性校验——绕开反查就丢了多行歧义闸（AT-VE-152），跨账户
// 泄露正是从那里进来。视图/标识/交接与投影派生那路各建各的包装（无状态，共享只会让
// 依赖图看不出各自要什么）；披露策略仍按命令租户现绑。
func deriveCustomerViewOnAcceptanceConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive parcel views: %w", err)
	}
	projections, err := vepostgres.NewProjections(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive projections: %w", err)
	}
	accounts, err := veps.NewParcelCustomerAccountLookup(requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive account lookup: %w", err)
	}
	views, err := vepostgres.NewCustomerViews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive customer views: %w", err)
	}
	identities, err := veidentity.NewCustomerViewVersions()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive view versions: %w", err)
	}
	downstream, err := vepostgres.NewOutboxCustomerViewHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive view handoff: %w", err)
	}
	processing, err := veps.NewDeriveCustomerViewOnAcceptanceAdapter(
		requests,
		projections,
		accounts,
		&tenantBoundCustomerViewDerive{
			db:         db,
			views:      views,
			identities: identities,
			downstream: downstream,
			clock:      clock,
		},
	)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive customer view on acceptance: %w", err)
	}
	consumer, err := veinbox.NewAcceptanceDecisionConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: acceptance rederive consumer: %w", err)
	}
	return consumer, nil
}

// tenantBoundCustomerViewDerive 在每次 Handle 用命令上的租户构造披露策略视图。
// DisclosurePolicies 在构造期绑租户，AssessDisclosure 签名没有租户；派发进程是多租户。
// 禁止 NewDisclosurePolicies(db, 空租户)——看起来接了库、永远读不到行。该租户策略
// 空册 → configured=false → 编排四维全部待确认（实例半边如实说等）。ETA 客户可见性判断读口
// 的签名带租户，无需现绑；它只在策略准许展示 ETA 时才被读。
type tenantBoundCustomerViewDerive struct {
	db         *bentopg.DB
	views      *vepostgres.CustomerViews
	identities *veidentity.CustomerViewVersions
	downstream *vepostgres.OutboxCustomerViewHandoff
	clock      systemClock
}

var _ veps.CustomerViewDeriveHandler = (*tenantBoundCustomerViewDerive)(nil)

func (derive *tenantBoundCustomerViewDerive) Handle(
	ctx context.Context,
	command veapplication.DeriveCustomerViewCommand,
) (veapplication.DeriveCustomerViewResult, error) {
	if command.TenantID.String() == "" {
		return veapplication.DeriveCustomerViewResult{}, errors.New("parcel-dispatch: customer view tenant is empty")
	}
	policy, err := vepostgres.NewDisclosurePolicies(derive.db, command.TenantID)
	if err != nil {
		return veapplication.DeriveCustomerViewResult{}, err
	}
	judgements, err := vepostgres.NewETAVisibilityJudgements(derive.db)
	if err != nil {
		return veapplication.DeriveCustomerViewResult{}, err
	}
	return veapplication.NewDeriveCustomerViewHandler(veapplication.DeriveCustomerViewDeps{
		Policy:        policy,
		ETAJudgements: judgements,
		Views:         derive.views,
		Identities:    derive.identities,
		Downstream:    derive.downstream,
		Clock:         derive.clock,
	}).Handle(ctx, command)
}

// newTenantBoundProjectionDerive 让 routes_*.go 里经 sources.projectionDerive 取用的各投影路
// 共用一份事实/投影/交接仓储。映射仍按每次 Handle 的租户现绑，不要为每一路再各复制一份包装。
//
// numbers 是本进程那一套编号组件（buildDocumentNumbers）：分诊自动建案在派生事务里给案件取单据号，取号编排与派生事务
// 必须接在同一个 db 上。
func newTenantBoundProjectionDerive(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
	numbers docnumbering.Components,
) (*tenantBoundProjectionDerive, error) {
	facts, err := vepostgres.NewAcceptedFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: accepted facts: %w", err)
	}
	projections, err := vepostgres.NewProjections(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projections: %w", err)
	}
	identities, err := veidentity.NewProjectionVersions()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection versions: %w", err)
	}
	downstream, err := vepostgres.NewOutboxProjectionHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: projection handoff: %w", err)
	}
	// 冲突信号进分诊（UC-VE-002 → UC-VE-004）那一支的租户无关半边：发作期库、发作期与
	// 案件标识、分诊结论意图。分诊规则与冲突信号规则两份目录在构造期绑租户，随 Handle 现绑。
	episodes, err := vepostgres.NewSignalEpisodes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: signal episodes: %w", err)
	}
	episodeIdentities, err := veidentity.NewSignalEpisodes()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: signal episode identities: %w", err)
	}
	caseIdentities, err := veidentity.NewExceptionCases()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: exception case identities: %w", err)
	}
	if numbers.Assigner == nil {
		return nil, errors.New("parcel-dispatch: exception case numbers need the document numbering components")
	}
	caseNumbers, err := vepostgres.NewDocumentNumbers(db, numbers.Assigner)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: exception case document numbers: %w", err)
	}
	caseCollisions, err := vepostgres.NewCaseNumberingCollisions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: case numbering collisions: %w", err)
	}
	triageHandoff, err := vepostgres.NewOutboxTriageHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: triage handoff: %w", err)
	}
	return &tenantBoundProjectionDerive{
		db:                db,
		facts:             facts,
		projections:       projections,
		identities:        identities,
		episodes:          episodes,
		episodeIdentities: episodeIdentities,
		caseIdentities:    caseIdentities,
		caseNumbers:       caseNumbers,
		caseCollisions:    caseCollisions,
		triageHandoff:     triageHandoff,
		downstream:        downstream,
		clock:             clock,
	}, nil
}

// tenantBoundProjectionDerive 在每次 Handle 用命令上的租户构造映射视图。
// MilestoneMappings 在构造期绑租户，ClassifyFact 签名没有租户；派发进程是多租户。
// 禁止 NewMilestoneMappings(db, 空租户)——看起来接了库、永远读不到行。该租户目录空
// → found=false → 编排 PROJECTION_DERIVED + 未归类（MAPPING_NOT_CONFIGURED）。
//
// 分诊规则（TriageRules）与冲突信号规则（ConflictSignalRules）同一纪律：都在构造期绑租户，
// 都随 Handle 现绑；该租户目录空 → 冲突记为无适用信号规则 / 信号进人工复核格，不虚构。
type tenantBoundProjectionDerive struct {
	db                *bentopg.DB
	facts             *vepostgres.AcceptedFacts
	projections       *vepostgres.Projections
	identities        *veidentity.ProjectionVersions
	episodes          *vepostgres.SignalEpisodes
	episodeIdentities *veidentity.SignalEpisodes
	caseIdentities    *veidentity.ExceptionCases
	caseNumbers       *vepostgres.DocumentNumbers
	caseCollisions    *vepostgres.CaseNumberingCollisions
	triageHandoff     *vepostgres.OutboxTriageHandoff
	downstream        *vepostgres.OutboxProjectionHandoff
	clock             systemClock
}

var (
	_ venodeops.ProjectionHandler        = (*tenantBoundProjectionDerive)(nil)
	_ vetf.PickupProjectionHandler       = (*tenantBoundProjectionDerive)(nil)
	_ vetf.ProjectionHandler             = (*tenantBoundProjectionDerive)(nil)
	_ vetf.HandoverProjectionHandler     = (*tenantBoundProjectionDerive)(nil)
	_ vetf.JourneyProjectionHandler      = (*tenantBoundProjectionDerive)(nil)
	_ vecc.CaseProjectionHandler         = (*tenantBoundProjectionDerive)(nil)
	_ vecc.SubmissionProjectionHandler   = (*tenantBoundProjectionDerive)(nil)
	_ vecc.ResultProjectionHandler       = (*tenantBoundProjectionDerive)(nil)
	_ veps.FinalProjectionHandler        = (*tenantBoundProjectionDerive)(nil)
	_ venr.InitialRouteProjectionHandler = (*tenantBoundProjectionDerive)(nil)
)

func (derive *tenantBoundProjectionDerive) Handle(
	ctx context.Context,
	command veapplication.DeriveProjectionCommand,
) (veapplication.DeriveProjectionResult, error) {
	if command.TenantID.String() == "" {
		return veapplication.DeriveProjectionResult{}, errors.New("parcel-dispatch: projection tenant is empty")
	}
	mapping, err := vepostgres.NewMilestoneMappings(derive.db, command.TenantID)
	if err != nil {
		return veapplication.DeriveProjectionResult{}, err
	}
	conflictRules, err := vepostgres.NewConflictSignalRules(derive.db, command.TenantID)
	if err != nil {
		return veapplication.DeriveProjectionResult{}, err
	}
	triage, err := vepostgres.NewTriageRules(derive.db, command.TenantID)
	if err != nil {
		return veapplication.DeriveProjectionResult{}, err
	}
	// 冲突信号走真的信号编排进分诊：与派生同一事务（两边都按 RequireExecutor 落库），
	// 分叉双方留在投影里的那一笔与它们的信号发作期同生共死。
	signals := derive.signalsFor(triage)
	return veapplication.NewDeriveProjectionHandler(veapplication.DeriveProjectionDeps{
		Facts:         derive.facts,
		Mapping:       mapping,
		Projections:   derive.projections,
		Identities:    derive.identities,
		ConflictRules: conflictRules,
		Signals:       signals,
		Downstream:    derive.downstream,
		Clock:         derive.clock,
	}).Handle(ctx, command)
}

// signalsFor 用本派生那一套发作期库、身份签发、案件取号、撞号册与分诊意图，加上已按租户绑好的分诊规则，装一只信号编排
// （UC-VE-004 的入口）。冲突信号、出发门禁阻断信号与案件撞号重驱都经它，各处不各装一份。
func (derive *tenantBoundProjectionDerive) signalsFor(triage veports.TriageRuleView) *veapplication.RaiseSignalHandler {
	return veapplication.NewRaiseSignalHandler(veapplication.RaiseSignalDeps{
		Episodes:    derive.episodes,
		Triage:      triage,
		Identities:  derive.episodeIdentities,
		Cases:       derive.caseIdentities,
		CaseNumbers: derive.caseNumbers,
		Collisions:  derive.caseCollisions,
		Downstream:  derive.triageHandoff,
		Clock:       derive.clock,
	})
}

// adoptOffsitePickupConsumer 接 UC-PS-003 的另一个合格物理来源：TF 对象级场外揽收登记
// 信封 → 消费门 → 按（租户+对象+尝试）重读登记 → 按包裹反查当前已接受委托（ADR-0060）
// → 同一个来源采用编排。
//
// 反查包裹之前先问节点作业的单元册（carriedObjectUnitView）：载运对象是集运单元的信封收工，不采用。
//
// 只接对象级的 `offsite-pickup.registered`，不接尝试级的 `offsite-pickup.formed`：后者
// 一封信带一批成功对象，而采用判断逐对象成立，两条都登记会让同一份揽收结果被采用两次
// （第二次落已有结果），把一次事实变成两处消费。
//
// 信封只带揽收登记键，揽收本体由处理适配器按键重取——权威事实留在 transport-fulfillment，
// 载荷里带一份快照会让它变成两处定义。
func adoptOffsitePickupConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	registrations, err := tfpostgres.NewOffsitePickupRegistrations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: offsite pickup registrations: %w", err)
	}
	adoption, err := networkIntakeAdoption(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}

	units, err := carriedObjectUnitView(db)
	if err != nil {
		return nil, err
	}

	processing, err := pstf.NewAdoptOnOffsitePickupAdapter(
		registrations, adoption.requests, pstf.NewOffsitePickupAdapter(adoption.handler), units)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopt on offsite pickup: %w", err)
	}
	consumer, err := psinbox.NewOffsitePickupConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: offsite pickup consumer: %w", err)
	}
	return consumer, nil
}

// adoptEffectiveDeliveryConsumer 接 UC-PS-004 那条线：TF 有效交付登记信封 → 消费门 →
// 按（租户+对象+尝试）重读当前版 → 按包裹反查当前已接受委托（ADR-0060）→ 终局编排。
//
// 反查包裹之前先问节点作业的单元册（carriedObjectUnitView）：载运对象是集运单元的信封收工，不形成终局。
//
// 只接 `effective-delivery.registered`。信封只带键，交付本体由处理适配器按键重取当前
// 版——版本进事件 ID 是为了两代入队，不从 ID 回解析去查已翻旧的行。
//
// 终局规则从已接受委托的解析标识回指提供方闭包，与收寄采用同一条 ADR-0062 纪律，但
// 编排与仓储刻意自建：不要从 networkIntakeAdoption 掏 Eligibility，两条链的停点（收寄
// 资格 vs 终局规则）必须各自诚实，合用一份 handler 会把终局未配置讲成资格未成立。
func adoptEffectiveDeliveryConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	deliveries, err := tfpostgres.NewEffectiveDeliveries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: effective deliveries: %w", err)
	}
	chain, err := parcelFinalAdoptionChain(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}

	units, err := carriedObjectUnitView(db)
	if err != nil {
		return nil, err
	}

	processing, err := pstf.NewAdoptOnEffectiveDeliveryAdapter(
		deliveries, chain.requests, pstf.NewDeliveryOutcomeAdapter(chain.handler), units)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopt on effective delivery: %w", err)
	}
	consumer, err := psinbox.NewEffectiveDeliveryConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: effective delivery consumer: %w", err)
	}
	return consumer, nil
}

// labelFinalJudgmentCore 装配面单渠道服务终局判断各路触发共用的处理方核（ADR-0134 决定二）：按包裹反查
// 当前已接受委托 → 终局判断编排 → 五值译成消费结论 → 判出终局的格交既有终局采用路径。面单交易那一路
// （lc/26）、关闭 / 重开决定那一路（lc/27）与 TF 首次有效收寄那一路（lc/25）各自的消费者都接它——核只装一次
// 的形，各路各装一只实例是因为每扇消费门各持自己的处理方，实例之间不共享状态。
//
// 判断编排的各口：交易册与继续尝试登记册各用同一只 postgres 适配器的只读半边；取消视图与终局采用路径
// 与交付那一路**同一条链**（parcelFinalAdoptionChain）——两种服务形态的产物都叫「终局服务结果」，只认
// FinalOutcomeStore 里那一处当前有效终局，采用路径不另建。`Validity` 接 ps-port-remainder/01 的
// DeclaredLabelValidityRule：它按接受时固定的规则包版本读有效期那一格，声明缺席答未配置、不推算失效，
// 与「未配置即 nil」在判断结果上同一格，接上是为了租户登记那一格之后不必再改装配。
func labelFinalJudgmentCore(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (*labelfinal.ParcelJudgmentCore, error) {
	chain, err := parcelFinalAdoptionChain(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	transactions, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label transactions: %w", err)
	}
	registers, err := pspostgres.NewContinuedAttemptRegisters(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: continued attempt registers: %w", err)
	}
	validity, err := pspartycommercial.NewDeclaredLabelValidityRule(chain.requests, chain.declared)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label validity rule: %w", err)
	}
	// 首次有效收寄发生不晚于有效取消的业务时间是事实冲突（ADR-0254），判断记进同一本冲突册再答`不形成`。
	conflicts, err := pspostgres.NewCancellationOrderConflicts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: cancellation order conflicts: %w", err)
	}
	// 与 parcel-api 的取消编排、本进程的收寄采用同一把锁：判断在读取消之前按包裹排队，判出的终局经采用路径落在同一笔里。
	boundaryLocks, err := pspostgres.NewCancellationBoundaryLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: cancellation boundary locks: %w", err)
	}
	// 冲突的解开决定（ADR-0295）：被认定「边界事实有误、交来源方更正」的那一代收寄不停在冲突上。装 nil 时决定面等于没接入，已决定的冲突
	// 仍答冲突。
	conflictDecisions, err := pspostgres.NewCancellationOrderConflictDecisions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: cancellation order conflict decisions: %w", err)
	}
	judge := psapplication.NewJudgeLabelServiceFinalHandler(psapplication.JudgeLabelServiceFinalDeps{
		Transactions:  transactions,
		Registers:     registers,
		Cancellations: chain.cancellations,
		Validity:      validity,
		Conflicts:     conflicts,
		Decisions:     conflictDecisions,
		Adoption:      chain.handler,
		Clock:         clock,
		BoundaryLock:  boundaryLocks,
	})
	core, err := labelfinal.NewParcelJudgmentCore(chain.requests, judge)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label final judgment core: %w", err)
	}
	return core, nil
}

// judgeLabelFinalOnContinuedAttemptDecisionConsumer 接 lc/27 那条线（ADR-0134）：`面单继续尝试决定`写侧在
// 关闭 / 重开决定落册后交出的 `continued-attempt-decision.judgment-due` 指针式信封 → 消费门 → 与 lc/26 共用
// 的处理方核。两种决定都到这里，分格归 JudgeLabelServiceFinal：关闭之后按 CONTEXT 判失败 / 服务结果 / 不形成，
// 重开之后判 NOT_FINAL；消费者与装配都不按决定种类挑（票 label-channel/27 红线）。
//
// 写入侧（lc/30 的命令编排把意图入队那一半）不在这里：它的组合根与事务壳在 `cmd/parcel-api`，本进程只消费。
// 系统不自动形成任何关闭或重开决定（CONTEXT 硬句）——这条线只在人形成的决定落库之后判终局。
func judgeLabelFinalOnContinuedAttemptDecisionConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	core, err := labelFinalJudgmentCore(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	processing, err := labelfinal.NewContinuedAttemptDecisionJudgmentAdapter(core)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: continued attempt decision judgment adapter: %w", err)
	}
	consumer, err := psinbox.NewContinuedAttemptDecisionJudgmentConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: continued attempt decision judgment consumer: %w", err)
	}
	return consumer, nil
}

// judgeLabelFinalOnLabelTransactionConsumer 接 lc/26 那条线（ADR-0134）：面单交易写侧在定案与后续动作
// 两拍 `Save` 成功后交出的 `label-transaction.judgment-due` 指针式信封 → 消费门 → 各路共用的处理方核
// （labelFinalJudgmentCore）→ 判出终局的格交既有终局采用路径。
//
// 写入侧（06 编排把意图入队那一半）不在这里：`LabelTransactionDeps` 的生产装配与事务壳归 lc/28 的
// 组合根，本进程只消费。
func judgeLabelFinalOnLabelTransactionConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	core, err := labelFinalJudgmentCore(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	processing, err := labelfinal.NewLabelTransactionJudgmentAdapter(core)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label transaction judgment adapter: %w", err)
	}
	consumer, err := psinbox.NewLabelTransactionJudgmentConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label transaction judgment consumer: %w", err)
	}
	return consumer, nil
}

// judgeLabelFinalOnCarrierFirstEffectivePickupConsumer 接 lc/25 那条线（ADR-0135）：TF 就一个载运对象登记一版
// 实际承运商首次有效收寄后交出的 `carrier-first-effective-pickup.registered` 指针式信封 → 消费门 → 按信封所指
// （租户 + 事实 + 版本）向 TF 登记册取回**指名那一代**、核键与本体一致、把（事实、版本、业务发生时间）折成
// CarrierFirstEffectivePickupSpec → 与 lc/26、lc/27 共用的处理方核。它是 PS CONTEXT 生命周期里「`transport-fulfillment`
// 提供实际承运商首次有效收寄事件 → 面单渠道服务非取消终局结果」那一步在本进程的落点。
//
// 取回之后、进核之前先问节点作业的单元册（carriedObjectUnitView）：载运对象是集运单元的信封收工，不判终局。
//
// 只接 `carrier-first-effective-pickup.registered`，不接 `external-carrier-tracking.judged`：外部承运轨迹事实按
// TF CONTEXT 不构成收寄，PS 消费它等于替 TF 判「这条状态词算收寄」（票 label-channel/25 红线）；那封信在本进程
// 只投 VE 投影（deriveExternalTrackingConsumer）。本路不 FanOut 给 VE：VE 侧今天没有收寄登记的消费者，登记
// 接不住的比不登记更糟（ADR-0049 决定三「没有订阅者的事件类型显式失败并入账」）。
//
// TF 登记册接 tfpostgres.CarrierFirstEffectivePickups 的只读一口（FindByKey）：信封每份代表一代，按键取、不问
// 链尾（票 label-channel/24 的教训）。`Deps.Validity` 随 labelFinalJudgmentCore 接 ps-port-remainder/01 的
// DeclaredLabelValidityRule——它已进 main，票 label-channel/25「未进 main 前填 nil」那一格不再成立。
func judgeLabelFinalOnCarrierFirstEffectivePickupConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	pickups, err := tfpostgres.NewCarrierFirstEffectivePickups(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: carrier first effective pickups: %w", err)
	}
	core, err := labelFinalJudgmentCore(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	units, err := carriedObjectUnitView(db)
	if err != nil {
		return nil, err
	}
	processing, err := pstf.NewJudgeOnCarrierFirstEffectivePickupAdapter(pickups, core, units)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: judge on carrier first effective pickup: %w", err)
	}
	consumer, err := psinbox.NewCarrierFirstEffectivePickupConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: carrier first effective pickup consumer: %w", err)
	}
	return consumer, nil
}

// receiveExternalFundsFactConsumer 接 sa-cc/03 那条线：SA 采用一条外部资金事实后交出的
// `settlement-accounting.external-funds-fact.adopted` 引用式信封 → CC 消费门 → 按（租户 + 事实 + 版本）
// 向 SA 只读视图回查事实本体（取信封所指那一版，不取 latest）→ 译成入向登记交 UC-CC-009 步 6 的
// `ReceiveFundsFact`。跨上下文翻译只在 CC 的 `adapters/settlementaccounting`；CC application 不 import SA。
//
// 消费者不关联、不核对（票面红线）：三轴由谁交、要不要形成都在编排里判，这里只让事实进得来。新版本落册后
// 编排接着对该事实每条既往核对谱系各形成一版待人重判的核对（sa-cc/19，`RederiveDutyVerificationsOnFundsFactVersion`，
// 与接收同一事务），所以这条线上协作事项、核对、付款人规则与向 SA 交信封的 `Handoff`（票 sa-cc/05）几口都会被
// 真的读写——接的全是真登记册与真 Outbox 适配器，生产装配里不放任何替身。
func receiveExternalFundsFactConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	adoptedFacts, err := sapostgres.NewAdoptedFundsFactView(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopted funds fact view: %w", err)
	}
	source, err := ccsettlement.NewSettlementAdoptedFundsFactSource(adoptedFacts)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopted funds fact source: %w", err)
	}
	reconciliation, err := ccpostgres.NewDutyPaymentReconciliation(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment reconciliation store: %w", err)
	}
	verificationHandoff, err := ccpostgres.NewOutboxDutyPaymentVerificationHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment verification handoff: %w", err)
	}
	receiver, err := ccapplication.NewDutyPaymentReconciliationHandler(ccapplication.DutyPaymentReconciliationDeps{
		Collaborations: reconciliation,
		Funds:          reconciliation,
		Verifications:  reconciliation,
		PayerRules:     reconciliation,
		Handoff:        verificationHandoff,
		Clock:          clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment reconciliation handler: %w", err)
	}
	processing, err := ccsettlement.NewReceiveOnAdoptedFundsFactAdapter(source, receiver)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: receive on adopted funds fact: %w", err)
	}
	consumer, err := ccinbox.NewExternalFundsFactConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: external funds fact consumer: %w", err)
	}
	return consumer, nil
}

// adoptDutyPaymentVerificationConsumer 接 sa-cc/09 那条线：CC 形成一版税费付款核对后交出的
// `customs-compliance.duty-payment-verification.formed` 引用式信封 → SA 消费门 → 按（租户 + 申报范围 + 税费 +
// 资金事实 + 版本指纹）向 CC 只读半边核那一版在册（取信封所指那一版，不取 latest）→ 译成采用命令交
// UC-SA-001 步 2 的 `AdoptDutyPaymentVerification`。跨上下文翻译只在 SA 的 `adapters/customscompliance`；SA
// application 不 import CC。它与 receiveExternalFundsFactConsumer 是同一条缝的两个方向：那一路 SA 发 CC 收，
// 这一路 CC 发 SA 收。
//
// 消费者只译不判（票面红线）：采用一格不形成实际代垫判断、不形成回收、不交任何回收意图。处理方是同一只
// `AssessAdvanceRecoveryHandler`（判据 1「NewAssessAdvanceRecoveryHandler 在 cmd/ 有非测试调用点」），
// 其余各口在这条线上不被调用，但都接真：评估 / 回收 / 调整各库与回收交接是本上下文自己的 postgres 适配器；
// 合同责任目录属实例半边（`PAR-SET-08`），接显式未配置口——FormRecovery 走到那一步答 `CONTRACT_UNCONFIGURED`
// 未决，而 nil 在那里是 panic，两者的恢复动作完全不同。金额文法三项取值接真登记册，空册答
// `RECOVERY_GRAMMAR_UNCONFIGURED`，不用主张金额顶上。生产装配里不放任何替身。
//
// CC 只读半边接 `ccpostgres.DutyPaymentReconciliation`：它还带着写口与别的册子的口，这里经
// `sacustoms.DutyVerificationReader` 窄接口只拿 FindVerification 一口——写口在类型上就不进本上下文的依赖图。
func adoptDutyPaymentVerificationConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	reconciliation, err := ccpostgres.NewDutyPaymentReconciliation(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment verification reader: %w", err)
	}
	view, err := sacustoms.NewCustomsDutyPaymentVerificationView(reconciliation)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment verification view: %w", err)
	}
	adoptions, err := sapostgres.NewDutyPaymentVerificationAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment verification adoptions: %w", err)
	}
	assessments, err := sapostgres.NewAdvanceAssessments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: advance assessments: %w", err)
	}
	recoveries, err := sapostgres.NewAdvanceRecoveries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: advance recoveries: %w", err)
	}
	adjustments, err := sapostgres.NewRecoveryAdjustments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: recovery adjustments: %w", err)
	}
	recoveryHandoff, err := sapostgres.NewOutboxAdvanceRecoveryHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: advance recovery handoff: %w", err)
	}
	grammars, err := sapostgres.NewAmountGrammars(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: amount grammar view: %w", err)
	}
	adopter := saapplication.NewAssessAdvanceRecoveryHandler(saapplication.AssessAdvanceRecoveryDeps{
		Assessments:      assessments,
		Recoveries:       recoveries,
		Adjustments:      adjustments,
		Contracts:        sapartycommercial.UnconfiguredContractResponsibility{},
		Grammar:          grammars,
		Downstream:       recoveryHandoff,
		SettlementInputs: adoptions,
		Clock:            clock,
	})
	processing, err := sacustoms.NewAdoptOnDutyPaymentVerificationAdapter(view, adopter)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopt on duty payment verification: %w", err)
	}
	consumer, err := sainbox.NewDutyPaymentVerificationConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: duty payment verification consumer: %w", err)
	}
	return consumer, nil
}

// formSupplierExpectedCostOnBuyEvaluationConsumer 接 sa-cc/01 那条线（票 demo-chain-gaps/08 接上形成路，ADR-0200）：
// parcel-pricing 记下一份评价后交出的 `parcel-pricing.evaluation.recorded` 引用式信封 → SA 消费门 → 按（租户 + 评价
// 标识）经 SA 的消费侧适配器读 PP 评价库（mech/06 SA-c 缝，ADR-0025）→ 不是 BUY·SUPPLIER_COST 的放过 → 形成编排外层
// 按评价回指读回 BUY 评价请求，以请求上的合格来源引用与由请求派生的版本标识调既有的 FormSupplierExpectedCostHandler。
// 跨上下文翻译只在 SA 的 `adapters/parcelpricing`；SA application 不 import PP。
//
// 消费门与本体读的是同一只 BUY 读口：消费门取回指交外层，本体按评价引用自己再读结果与金额，命令上不带金额
// （FormSupplierExpectedCostCommand 头注）。请求册与预期成本库都是真册；请求册不记状态，采用不了时在请求册上记停因
// （ADR-0229），评价已完成而合计为零时记`负向结束（零额）`（ADR-0306）。
func formSupplierExpectedCostOnBuyEvaluationConsumer(
	db *bentopg.DB,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing evaluation store: %w", err)
	}
	view, err := sapricing.NewBuyEvaluationAdapter(evaluations)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: buy evaluation view: %w", err)
	}
	costs, err := sapostgres.NewSupplierExpectedCosts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier expected cost store: %w", err)
	}
	requests, err := sapostgres.NewEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement evaluation request register: %w", err)
	}
	// 成本所依那一版协议的供应商问 party-commercial，记在成本上，匹配门凭它核账单的供应商（ADR-0358 决定一）。
	agreementSuppliers, err := pcpostgres.NewSupplierAgreementSuppliers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier agreement supplier view: %w", err)
	}
	suppliers, err := sapartycommercial.NewSupplierAgreementSupplier(agreementSuppliers)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier agreement supplier: %w", err)
	}
	costFormation := saapplication.NewFormSupplierExpectedCostHandler(saapplication.FormSupplierExpectedCostDeps{
		Evaluations: view,
		Costs:       costs,
		Registry:    costs,
		Suppliers:   suppliers,
		Clock:       clock,
	})
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating results: %w", err)
	}
	costFormation.NoticeDirectOperating(direct)
	formation, err := saapplication.NewFormRequestedSupplierExpectedCostHandler(saapplication.FormRequestedSupplierExpectedCostDeps{
		Requests:   requests,
		Costs:      costFormation,
		Stops:      requests,
		ZeroTotals: requests,
		Clock:      clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form requested supplier expected cost: %w", err)
	}
	processing, err := sapricing.NewFormOnBuyEvaluationRecordedAdapter(view, formation)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form on buy evaluation recorded: %w", err)
	}
	consumer, err := sainbox.NewBuyEvaluationRecordedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: buy evaluation recorded consumer: %w", err)
	}
	return consumer, nil
}

// formEstimatedCustomerChargeOnSellEvaluationConsumer 接 ADR-0190 决定五、六那条线：同一封
// `parcel-pricing.evaluation.recorded` 扇出到这里 → SA 的 SELL 消费门按（租户 + 评价标识）经消费侧适配器读 PP 评价库
// → 不是 SELL·客户费用的放过 → 形成编排外层按评价回指读回 SELL 请求、经费用项目映射册映到唯一费用项目、以请求派生的
// 费用标识调既有的 FormSellCustomerChargeHandler，并在同一事务里把请求改记为结论。跨上下文翻译只在 SA 的
// `adapters/parcelpricing`；SA application 不 import PP。
//
// 形成编排本体与外层读的是同一只 SELL 读口：外层看结果、回指与费用代码，本体按评价引用自己再读金额，命令上不带金额
// （FormSellCustomerChargeCommand 头注）。映射册与请求册都是真册，空册时答`待判断`或「不归本编排」，不替租户配。
func formEstimatedCustomerChargeOnSellEvaluationConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing evaluation store: %w", err)
	}
	view, err := sapricing.NewSellEvaluationAdapter(evaluations)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation view: %w", err)
	}
	charges, err := sapostgres.NewCustomerCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer charge store: %w", err)
	}
	formSell, err := saapplication.NewFormSellCustomerChargeHandler(view, charges)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form sell customer charge: %w", err)
	}
	requests, err := sapostgres.NewSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement sell evaluation request register: %w", err)
	}
	mappings, err := sapostgres.NewFeeItemMappings(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: fee item mapping register: %w", err)
	}
	followUp, err := formedChargeConfirmationFollowUp(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	supersessions, err := sapostgres.NewChargeSupersessions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge supersessions: %w", err)
	}
	reweighAdoptions, err := sapostgres.NewReweighAdjustmentAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reweigh adjustment adoptions: %w", err)
	}
	reweigh, err := chargeAdjustmentHandler(db, clock)
	if err != nil {
		return nil, err
	}
	parcelLocks, err := sapostgres.NewParcelConfirmationLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel confirmation locks for formation: %w", err)
	}
	formation, err := saapplication.NewFormEstimatedCustomerChargeHandler(saapplication.FormEstimatedCustomerChargeDeps{
		Requests:         requests,
		Conclusions:      requests,
		Mappings:         mappings,
		Charges:          formSell,
		FollowUp:         followUp,
		Clock:            clock,
		PriorCharges:     charges,
		Supersessions:    supersessions,
		ReweighAdoptions: reweighAdoptions,
		Reweigh:          reweigh,
		Successors:       requests,
		Serializer:       parcelLocks,
		ChargeLock:       charges,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form estimated customer charge: %w", err)
	}
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating results: %w", err)
	}
	formation.NoticeDirectOperating(direct)
	shipmentRequests, err := sapostgres.NewShipmentSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell evaluation requests: %w", err)
	}
	formation.UseShipmentRequests(shipmentRequests)
	processing, err := sapricing.NewFormOnSellEvaluationRecordedAdapter(view, formation)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form on sell evaluation recorded: %w", err)
	}
	consumer, err := sainbox.NewSellEvaluationRecordedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation recorded consumer: %w", err)
	}
	return consumer, nil
}

// evaluationRequestFormationEvidence 是这条线今天形成的每一份评价的证据层级。取 S 不是默认值，是现状的如实
// 陈述：本仓尚无租户，价卡登记册里只有合成实例（`SYN-`），从它们形成的评价只能是隔离合成 S（AGENTS「证据层级
// 诚实」）。某租户实例进入生产、这条线要形成 P 级评价，是 PN-08 `Go` 对那一个租户实例的裁决，本组合根作不了
// ——那天要改的不是把这个常量翻成 P（那会把仍在跑的合成实例一并抬成生产证据），而是让证据层级按租户实例从
// 登记册取。适配器构造期拒空值：这一格必须由装配方说出来。
const evaluationRequestFormationEvidence = ppdomain.EvidenceSynthetic

// formEvaluationOnEvaluationRequestConsumer 接 sa-cc/11 那条线（裁决 5）：SA 登记一份评价请求后同事务交出的
// `settlement-accounting.evaluation-request.submitted` 引用式信封 → PP 消费门 → 按（租户 + 请求 ID）经 PP 的消费侧
// 适配器读 SA 评价请求登记册的只读半边（ADR-0025；口径照 sa-cc/03 裁决：只读口、信封所指那一份）→ 译成命令交
// 「按评价请求形成评价」入口 → 入口三步：解析在用价卡 → 造快照 → 交既有 EvaluatePricingHandler。跨上下文翻译只在
// PP 的 `adapters/settlementaccounting`；PP application 不 import SA。这是 PP 第一条生产形成路：EvaluatePricingHandler
// 此前在组合根里零调用。
//
// Inputs 装的是消费侧解析器（ADR-0171）：发生项成员走 TF，报关收费发生项走 CC，申报测量与地址要素走 PS，当前有效实测走节点作业。
// 没有实测时用申报，并在事实引用里标明来源是申报。不接一只永远答「不在」的替身。
func formEvaluationOnEvaluationRequestConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	occurrences, err := tfpostgres.NewChargeOccurrences(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge occurrence members: %w", err)
	}
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: declared measurement and address elements: %w", err)
	}
	measured, err := actualMeasurements(db)
	if err != nil {
		return nil, err
	}
	units, err := unitParcels(db)
	if err != nil {
		return nil, err
	}
	customsCharges, err := ccpostgres.NewCustomsCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customs charge members: %w", err)
	}
	members, err := ppcustoms.NewOccurrenceMembers(occurrences, customsCharges)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: occurrence members: %w", err)
	}
	inputs, err := pptransport.NewResolver(pptransport.ResolverDeps{
		Members:      members,
		Declared:     shipments,
		Addresses:    shipments,
		Measured:     measured,
		Units:        units,
		UnitMeasured: measured,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing input resolver: %w", err)
	}
	form, err := formEvaluationFromRequest(db, outboxStore, clock, inputs)
	if err != nil {
		return nil, err
	}
	supplierCards, err := supplierCostCards(db, occurrences)
	if err != nil {
		return nil, err
	}
	amongCards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: price card resolver among agreed cards: %w", err)
	}
	form.UseSupplierCostCards(supplierCards, amongCards)
	requests, err := sapostgres.NewEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement evaluation request view: %w", err)
	}
	unformed, err := pppostgres.NewOutboxEvaluationResumptionHandoffs(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: evaluation request unformed handoff: %w", err)
	}
	processing, err := ppsettlement.NewFormOnEvaluationRequestSubmittedAdapter(requests, form, unformed, evaluationRequestFormationEvidence)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form on evaluation request submitted: %w", err)
	}
	consumer, err := ppinbox.NewEvaluationRequestSubmittedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: evaluation request submitted consumer: %w", err)
	}
	return consumer, nil
}

// formEvaluationOnSellEvaluationRequestConsumer 接 ADR-0190 决定四那条线：SA 在包裹计费时点登记一份 SELL 评价请求后
// 同事务交出的 `settlement-accounting.sell-evaluation-request.submitted` → PP 消费门 → 按（租户 + SELL 请求标识）经 PP 的
// 消费侧适配器读 SA SELL 请求册的只读半边 → 译成 SELL·客户费用命令交同一只「按评价请求形成评价」入口。评价已记录
// 之后形成预估客户费用是 SA 那一侧的另一只编排。
//
// Inputs 装按包裹的解析器：SELL 请求点名包裹，快照不经发生项，所以不接 TF 的成员读口。申报测量与地址要素走 PS，
// 当前有效实测与 BUY 那一路同一只读口。没有实测时用申报并标明来源，这是 ADR-0190 决定四对 ADR-0171 决定五在
// SELL·客户费用预估那一格的作答。证据层级与 BUY 那一路同一个常量，理由见它的头注。
func formEvaluationOnSellEvaluationRequestConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: declared measurement and address elements: %w", err)
	}
	measured, err := actualMeasurements(db)
	if err != nil {
		return nil, err
	}
	inputs, err := pptransport.NewParcelResolver(pptransport.ParcelResolverDeps{
		Declared:  shipments,
		Addresses: shipments,
		Measured:  measured,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel pricing input resolver: %w", err)
	}
	form, err := formEvaluationFromRequest(db, outboxStore, clock, inputs)
	if err != nil {
		return nil, err
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel cancellations for shipment members: %w", err)
	}
	members, err := ppshipment.NewShipmentMembers(shipments, shipments, cancellations)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment members for sell price probe: %w", err)
	}
	form.UseShipmentMembers(members)
	requests, err := sapostgres.NewSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement sell evaluation request view: %w", err)
	}
	unformed, err := pppostgres.NewOutboxEvaluationResumptionHandoffs(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: evaluation request unformed handoff: %w", err)
	}
	processing, err := ppsettlement.NewFormOnSellEvaluationRequestSubmittedAdapter(requests, form, unformed, evaluationRequestFormationEvidence)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form on sell evaluation request submitted: %w", err)
	}
	shipmentRequests, err := sapostgres.NewShipmentSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell evaluation request view: %w", err)
	}
	processing.UseShipmentRequests(shipmentRequests)
	consumer, err := ppinbox.NewSellEvaluationRequestSubmittedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation request submitted consumer: %w", err)
	}
	return consumer, nil
}

// currentParcelMeasurementQuery 装按包裹答当前有效实测的那一只。取哪一条只在节点作业这一处；
// 计价视图把它译成重量与外廓。别的上下文要毛重、三边与来源原词时，接这一只，不另写取用。
func currentParcelMeasurementQuery(db *bentopg.DB) (*noapplication.CurrentParcelMeasurementQuery, error) {
	associations, err := nopostgres.NewParcelAssociations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel associations: %w", err)
	}
	measurements, err := nopostgres.NewActualMeasurements(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual measurements: %w", err)
	}
	adoptions, err := nopostgres.NewMeasurementSelectionAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: measurement selection adoptions: %w", err)
	}
	query, err := noapplication.NewCurrentParcelMeasurementQuery(associations, measurements, adoptions)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: current parcel measurement query: %w", err)
	}
	return query, nil
}

// actualMeasurements 装按包裹读当前有效实测的计价视图。BUY 与 SELL 共用：没有关联实物、或实物上没有仍有效实测时，
// 解析器改走申报。返回具体视图而不是计价消费口：带时点的读法不在那只消费口上，路由的物理事实来源要同一只视图。
// 视图只译 currentParcelMeasurementQuery：三只口若在视图上再装一遍，取哪一条就会和查询各写一份。
func actualMeasurements(db *bentopg.DB) (*ppnodeops.ParcelMeasurementView, error) {
	query, err := currentParcelMeasurementQuery(db)
	if err != nil {
		return nil, err
	}
	view, err := ppnodeops.NewParcelMeasurementView(query)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual measurement view: %w", err)
	}
	return view, nil
}

// supplierCostCards 装协议约定了几张卡时 BUY 选卡的依据：对象进段的交接节点、包裹的面单交易与路由逐腿的成本卡，都接真册。
// 约定了哪几张卡不在这里接：结算发起时已钉在请求上。
func supplierCostCards(db *bentopg.DB, occurrences *tfpostgres.ChargeOccurrences) (*pptransport.SupplierCostCards, error) {
	entries, err := tfpostgres.NewSegmentEntries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: segment entries: %w", err)
	}
	labels, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: label transactions by parcel: %w", err)
	}
	routes, err := nrpostgres.NewInitialRoutes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: route leg cost cards: %w", err)
	}
	units, err := unitParcels(db)
	if err != nil {
		return nil, err
	}
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: fulfillment segments: %w", err)
	}
	cards, err := pptransport.NewSupplierCostCards(pptransport.SupplierCostCardDeps{
		Members:  occurrences,
		Segments: pptransport.SegmentServiceActions{Records: segments},
		Entries:  entries,
		Labels:   labels,
		Routes:   routes,
		Units:    units,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier cost cards: %w", err)
	}
	return cards, nil
}

// unitParcels 装「这件承运对象在那一刻是不是集运单元、袋里是哪几件」的读口。选卡与造计价输入共用一只：袋子展开到
// 哪几件只该有一种答法。
func unitParcels(db *bentopg.DB) (*ppnodeops.UnitParcels, error) {
	memberships, err := nopostgres.NewConsolidationMembershipsAt(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: consolidation memberships: %w", err)
	}
	identities, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: intake identities: %w", err)
	}
	units, err := ppnodeops.NewUnitParcels(memberships, identities)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: unit parcels: %w", err)
	}
	return units, nil
}

// formEvaluationFromRequest 装「按评价请求形成评价」入口。BUY 与 SELL 两路各装一只，只差 Inputs：评价库与交接、价卡
// 在用解析、铸造口和 EvaluatePricingHandler 两路同源同形，选卡与补齐读数因此只有一种装法。
//
// EvaluatePricingHandler 的序列 / 目录两对在用解析成对装齐（ADR-0099 决定四、ADR-0109 Decision 三）：卡绑了序列或
// 目录时评价前按在用版本补齐取值，解析不到留说明落待判断；只装一半构造期就拒。
func formEvaluationFromRequest(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
	inputs ppports.PricingInputResolver,
) (*ppapplication.FormEvaluationFromRequestHandler, error) {
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing evaluation store: %w", err)
	}
	handoff, err := pppostgres.NewOutboxEvaluationHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing evaluation handoff: %w", err)
	}
	seriesVersions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reference series register: %w", err)
	}
	seriesReviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reference series in-force resolver: %w", err)
	}
	catalogueVersions, err := pppostgres.NewReferenceCatalogueVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reference catalogue register: %w", err)
	}
	catalogueReviews, err := pppostgres.NewReferenceCatalogueReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: reference catalogue in-force resolver: %w", err)
	}
	evaluate := ppapplication.NewEvaluatePricingHandler(ppapplication.EvaluatePricingDeps{
		Store:            evaluations,
		Downstream:       handoff,
		Clock:            clock,
		InForce:          seriesReviews,
		SeriesVersions:   seriesVersions,
		CatalogueInForce: catalogueReviews,
		Catalogues:       catalogueVersions,
	})
	cards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: price card in-force resolver: %w", err)
	}
	identities, err := ppidentity.NewEvaluationIdentities()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pricing evaluation identities: %w", err)
	}
	// SELL 请求选卡前读覆盖包裹的已接受委托申报的服务产品（ADR-0382 决定三），经 PP 的 PS 消费侧适配器；BUY 那一路同装、
	// 不问它——选卡只有一种装法。
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: accepted service product source: %w", err)
	}
	products, err := ppshipment.NewAcceptedServiceProducts(shipments)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: accepted service product view: %w", err)
	}
	form, err := ppapplication.NewFormEvaluationFromRequestHandler(ppapplication.FormEvaluationFromRequestDeps{
		Evaluations:     evaluations,
		PriceCards:      cards,
		Identity:        identities,
		Evaluate:        evaluate,
		Inputs:          inputs,
		ServiceProducts: products,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: form evaluation from request: %w", err)
	}
	return form, nil
}

// sellEvaluationRequester 装 ADR-0190 决定二、三的发起编排。包裹到结算账户那条链三段都接真读口：PS 委托仓储兼答
// 委托接受时固定的商业解析回指，PC 解析库答闭包采用的结算政策，SA 账户册答账户——与受理前财务控制同一条链、同一份
// 账户册。采用册、请求册与交接口接真册与真 Outbox 适配器。生产装配里不放任何替身：空册答未配置，那是真话，演示
// 租户的采用行由种子登，不在这里预选时点。
//
// 两只计费时点消费者各调一次、各得一只：它们都是 db 上的无状态包装，共享一份反而让两条线的依赖图看不出各自要什么。
func sellEvaluationRequester(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (*saapplication.RequestSellEvaluationOnParcelMomentHandler, error) {
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel commercial resolution source: %w", err)
	}
	resolutions, err := saparcelshipment.NewParcelCommercialResolutions(shipments)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel commercial resolutions: %w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: commercial closures for settlement terms: %w", err)
	}
	terms, err := sapartycommercial.NewAdoptedSettlementTerms(closures)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopted settlement terms: %w", err)
	}
	sellPriceRows, err := pcpostgres.NewContractSellPriceArrangements(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: contract sell price arrangements: %w", err)
	}
	sellPrices, err := sapartycommercial.NewAdoptedSellPriceArrangement(closures, sellPriceRows)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: adopted sell price arrangement: %w", err)
	}
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement accounts: %w", err)
	}
	adoptions, err := sapostgres.NewSellBillingMomentAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell billing moment adoptions: %w", err)
	}
	requests, err := sapostgres.NewSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation requests: %w", err)
	}
	identities, err := saidentity.NewSellEvaluationRequestIdentities()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation request identities: %w", err)
	}
	handoff, err := sapostgres.NewOutboxSellEvaluationRequestHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation request handoff: %w", err)
	}
	stalls, err := sapostgres.NewEvaluationResumptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation initiation stalls: %w", err)
	}
	requester, err := saapplication.NewRequestSellEvaluationOnParcelMomentHandler(saapplication.RequestSellEvaluationOnParcelMomentDeps{
		Resolutions: resolutions,
		Terms:       terms,
		Accounts:    accounts,
		Adoptions:   adoptions,
		Registry:    requests,
		Identity:    identities,
		Downstream:  handoff,
		Stalls:      stalls,
		Clock:       clock,
		SellPrices:  sellPrices,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: request sell evaluation on parcel moment: %w", err)
	}
	return requester, nil
}

// requestSellEvaluationOnNetworkIntakeConsumer 接 ADR-0190 决定二「有效网络收寄已采用」那一拍：PS 收寄采用信封 → SA 消费门
// → 按采用键回读 PS 采用记录（不采用的略过）→ 发起编排。跨上下文翻译只在 SA 的 `adapters/parcelshipment`。
func requestSellEvaluationOnNetworkIntakeConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	requester, err := sellEvaluationRequester(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	router, err := routeSellOnNetworkIntake(db, outboxStore, clock, requester)
	if err != nil {
		return nil, err
	}
	adoptions, err := pspostgres.NewIntakeAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: intake adoptions for sell evaluation: %w", err)
	}
	processing, err := saparcelshipment.NewRequestOnNetworkIntakeAdapter(adoptions, router)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: request sell evaluation on network intake: %w", err)
	}
	consumer, err := sainbox.NewNetworkIntakeRecordedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation on network intake consumer: %w", err)
	}
	return consumer, nil
}

// routeSellOnNetworkIntake 在有效网络收寄这一拍上按在用销售卡的聚合方式改道。终局那一拍仍只走包裹计费。
func routeSellOnNetworkIntake(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
	parcels *saapplication.RequestSellEvaluationOnParcelMomentHandler,
) (*saapplication.RouteSellOnNetworkIntakeHandler, error) {
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment intake picture: %w", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel cancellations for shipment sell: %w", err)
	}
	intakes, err := pspostgres.NewIntakeAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: intake adoptions for shipment picture: %w", err)
	}
	picture, err := saparcelshipment.NewShipmentIntakePictureAdapter(shipments, shipments, intakes, cancellations, shipments)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment intake picture adapter: %w", err)
	}
	cards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: price cards for shipment sell path: %w", err)
	}
	paths, err := sapricing.NewSellPriceCardPaths(cards)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell price card paths: %w", err)
	}
	probe, err := sellPriceCardListProbe(db, outboxStore, clock, cards)
	if err != nil {
		return nil, err
	}
	paths.UseListProbe(probe)
	shipmentAdoptions, err := sapostgres.NewShipmentBillingMomentAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment billing moment adoptions: %w", err)
	}
	shipmentRequests, err := sapostgres.NewShipmentSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell evaluation requests: %w", err)
	}
	identities, err := saidentity.NewShipmentSellEvaluationRequestIdentities()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell evaluation request identities: %w", err)
	}
	handoff, err := sapostgres.NewOutboxShipmentSellEvaluationRequestHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell evaluation request handoff: %w", err)
	}
	resolutions, terms, accounts, parcelAdoptions, sellPrices, err := sellChainReads(db)
	if err != nil {
		return nil, err
	}
	router, err := saapplication.NewRouteSellOnNetworkIntakeHandler(saapplication.RouteSellOnNetworkIntakeDeps{
		Parcels: parcels, Resolutions: resolutions, Terms: terms, Accounts: accounts, SellPrices: sellPrices,
		ParcelAdoptions: parcelAdoptions, ShipmentAdoptions: shipmentAdoptions, Pictures: picture, Cards: paths,
		Registry: shipmentRequests, Identity: identities, Downstream: handoff, Clock: clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: route sell on network intake: %w", err)
	}
	return router, nil
}

// sellPriceCardListProbe 装收寄改道在多范围上用的探路：在用价卡、按包裹造输入、补齐读数与按列表形成评价是同一套。
// 探评不入册。补齐读数只装一半会在探的时候被拒，所以序列与目录两对和正式评价一样成对装齐。
func sellPriceCardListProbe(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
	cards ppports.PriceCardInForceResolver,
) (*ppapplication.SellPriceCardProbe, error) {
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe inputs: %w", err)
	}
	measured, err := actualMeasurements(db)
	if err != nil {
		return nil, err
	}
	inputs, err := pptransport.NewParcelResolver(pptransport.ParcelResolverDeps{
		Declared: shipments, Addresses: shipments, Measured: measured,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe inputs: %w", err)
	}
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe evaluations: %w", err)
	}
	handoff, err := pppostgres.NewOutboxEvaluationHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe handoff: %w", err)
	}
	seriesVersions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe series: %w", err)
	}
	seriesReviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe series: %w", err)
	}
	catalogueVersions, err := pppostgres.NewReferenceCatalogueVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe catalogues: %w", err)
	}
	catalogueReviews, err := pppostgres.NewReferenceCatalogueReviews(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe catalogues: %w", err)
	}
	probe, err := ppapplication.NewSellPriceCardProbe(cards, inputs, ppapplication.NewEvaluatePricingHandler(ppapplication.EvaluatePricingDeps{
		Store: evaluations, Downstream: handoff, Clock: clock,
		InForce: seriesReviews, SeriesVersions: seriesVersions,
		CatalogueInForce: catalogueReviews, Catalogues: catalogueVersions,
	}))
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: shipment sell price probe: %w", err)
	}
	return probe, nil
}

func sellChainReads(db *bentopg.DB) (
	resolutions *saparcelshipment.ParcelCommercialResolutions,
	terms *sapartycommercial.AdoptedSettlementTerms,
	accounts *sapostgres.SettlementAccounts,
	adoptions *sapostgres.SellBillingMomentAdoptions,
	sellPrices *sapartycommercial.AdoptedSellPriceArrangement,
	err error,
) {
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: parcel commercial resolution source: %w", err)
	}
	resolutions, err = saparcelshipment.NewParcelCommercialResolutions(shipments)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: parcel commercial resolutions: %w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: commercial closures for settlement terms: %w", err)
	}
	terms, err = sapartycommercial.NewAdoptedSettlementTerms(closures)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: adopted settlement terms: %w", err)
	}
	sellPriceRows, err := pcpostgres.NewContractSellPriceArrangements(db)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: contract sell price arrangements: %w", err)
	}
	sellPrices, err = sapartycommercial.NewAdoptedSellPriceArrangement(closures, sellPriceRows)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: adopted sell price arrangement: %w", err)
	}
	accounts, err = sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: settlement accounts: %w", err)
	}
	adoptions, err = sapostgres.NewSellBillingMomentAdoptions(db)
	if err != nil {
		return nil, nil, nil, nil, nil, fmt.Errorf("parcel-dispatch: sell billing moment adoptions: %w", err)
	}
	return resolutions, terms, accounts, adoptions, sellPrices, nil
}

// requestSellEvaluationOnFinalOutcomeConsumer 接「有效交付已终局」那一拍：PS 终局信封 → SA 消费门 → 按终局采用键回读
// PS 终局记录（只认已终局的有效交付）→ 发起编排。
func requestSellEvaluationOnFinalOutcomeConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	requester, err := sellEvaluationRequester(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcomes for sell evaluation: %w", err)
	}
	processing, err := saparcelshipment.NewRequestOnFinalOutcomeAdapter(finals, requester)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: request sell evaluation on final outcome: %w", err)
	}
	consumer, err := sainbox.NewFinalOutcomeFormedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation on final outcome consumer: %w", err)
	}
	return consumer, nil
}

// requestBuyEvaluationOnChargeOccurrenceFormedConsumer 接 ADR-0208：TF 发生项已形成信封 → SA 消费门 → 按键回读 TF 发生项
// → BUY 触发编排（触发册取费用项目、PC 取协议的商业范围）→ 登记请求并交信封给计价。跨上下文翻译只在 SA 的
// `adapters/transportfulfillment` 与 `adapters/partycommercial`。各口都接真册：空触发册答未配置，那是真话，演示租户的
// 触发行由种子登。
func requestBuyEvaluationOnChargeOccurrenceFormedConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	trigger, err := buyEvaluationOnOccurrenceTrigger(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	occurrences, err := tfpostgres.NewChargeOccurrences(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge occurrences for buy evaluation: %w", err)
	}
	processing, err := satransport.NewRequestOnChargeOccurrenceFormedAdapter(occurrences, trigger)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: request buy evaluation on charge occurrence formed: %w", err)
	}
	rederive, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating rederives: %w", err)
	}
	processing.WithSegmentRederive(rederive, clock)
	consumer, err := sainbox.NewChargeOccurrenceFormedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: buy evaluation on charge occurrence formed consumer: %w", err)
	}
	return consumer, nil
}

// parcelFinalAdoption 是终局采用那条链装好之后交回的几样：编排本身，以及两只消费者各自还要接的
// 只读口（包裹反查、取消视图、声明读口）。
type parcelFinalAdoption struct {
	handler       *psapplication.FormParcelFinalHandler
	requests      *pspostgres.ShipmentRequests
	cancellations *pspostgres.ParcelCancellations
	declared      *pspartycommercial.DeclaredStageContent
}

// parcelFinalAdoptionChain 装终局采用编排（UC-PS-004 的采用路径）。有效交付与面单交易判断两条链各调一次它、
// 各得一份 handler；两条链**共用的是 FinalOutcomeStore 那一处当前有效终局**（judge_label_service_final.go 头注），
// 不是 handler 本体——委托完成派生、取消前核验与继续尝试判断读的都是那一张表，handler 有几份不影响它们看见几处。
func parcelFinalAdoptionChain(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (parcelFinalAdoption, error) {
	none := parcelFinalAdoption{}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: shipment requests: %w", err)
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: final outcomes: %w", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: parcel cancellations: %w", err)
	}
	identities, err := psidentity.NewFinalOutcomeVersions()
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: final outcome versions: %w", err)
	}
	downstream, err := pspostgres.NewOutboxFinalOutcomeHandoff(db, outboxStore, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: final outcome handoff: %w", err)
	}
	// 与 parcel-api 的取消编排、本进程的收寄采用与面单终局判断同一把锁：既有终局分派在读已成立的取消之前按包裹排队。有效交付
	// 与面单判断两条链都经这只编排；面单判断已在判断前取过，同一事务里再取是重入。装 nil 时分派停在 FINAL_STORE_UNAVAILABLE、
	// 回滚重投，终局永远形不成。
	boundaryLocks, err := pspostgres.NewCancellationBoundaryLocks(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: cancellation boundary locks: %w", err)
	}

	stageContent, err := pcpostgres.NewStageContentDeclarations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: stage content declarations: %w", err)
	}
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: commercial resolutions: %w", err)
	}
	owners, err := pspartycommercial.NewResolvedAdoptedStageOwner(requests, resolutions)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: adopted stage owner: %w", err)
	}
	declared := pspartycommercial.NewDeclaredStageContent(
		stageContent, stageContent, stageContent, owners,
	)
	// 第四个入参是取消请求方的格映射，取消编排才用得到；终局这条路径只走 final 一口。
	// 第五个入参是硬资格证据口：终局判断不走它，但仍要显式未配置——nil 会在非空清单上
	// 变成依赖错误。不得为变绿去种 PAR-COM-17 终局声明行。
	//
	// 这一格与采用链那一格不一样，且必须不一样，不是漏改。终局链把这个适配器当
	// FinalRuleView 用，该接口只有 JudgeFinalOutcome；读证据口的是 JudgeIntakeEligibility，
	// 属 IntakeEligibilityView。终局链在类型上就到不了这一格——所以即使采用链那边已经接上
	// 真的节点权威口，这里仍然留白。在这里配上权威段与节点执行事实，等于替终局链写下一条
	// 它并不需要的依赖，读的人会以为终局也在判收寄资格。
	//
	// 两道实例墙分开登也是这个道理：收寄停在 INTAKE_QUALIFICATION_UNPROVEN（PAR-COM-16），
	// 终局停在 FINAL_RULE_UNCONFIGURED（PAR-COM-17）。接进来就是拿前者去顶后者的停点，
	// 两条链的停点不再各自诚实。
	//
	// 「反正行为一样」不构成留白的理由：一样只在 FinalRuleView 单方法这个静态事实成立时
	// 成立。哪天它不成立——接口长出第二个方法，或有人在本链上把这个适配器当
	// IntakeEligibilityView 用——显式未配置答未证明是安全的那一边，真适配器会默默给出一个
	// 没人要的判断。
	rules := pspartycommercial.NewServiceStageRulesAdapter(
		declared, declared, declared, nil,
		pspartycommercial.UnconfiguredIntakeQualificationEvidence{},
	)

	handler := psapplication.NewFormParcelFinalHandler(psapplication.FormParcelFinalDeps{
		Requests:      requests,
		Rules:         rules,
		Finals:        finals,
		Cancellations: cancellations,
		Identities:    identities,
		Downstream:    downstream,
		Clock:         clock,
		BoundaryLock:  boundaryLocks,
	})
	return parcelFinalAdoption{
		handler:       handler,
		requests:      requests,
		cancellations: cancellations,
		declared:      declared,
	}, nil
}

// nodeQualificationAuthority 是「本部署把哪一段收寄硬资格交给 node-operations 作证」的
// 实例配置：认领的权威段前缀，加上该段下每条引用由哪一件节点执行事实来证。
//
// 两个字段同属实例半边——段怎么起名、哪条引用算数，都由租户的资格声明决定，没有租户就
// 一个也说不出，因此生产装配交进来的是零值。零值读作「本部署没认领任何段」，不是「忘了
// 填」：后者要有人去补，前者是今天的真话。
type nodeQualificationAuthority struct {
	prefix     string
	qualifying map[string]psnodeops.QualifyingNodeExecution
}

// intakeQualificationEvidence 按实例配置交回收寄硬资格证据口（ADR-0063）。
//
// 未认领时交回诚实未配置口，恒答未证明——这是首发唯一走得到的分支。这里不替它猜一个
// 前缀：认领哪一段取决于租户声明怎么起名，猜错的表现是真段永远路由不到，而那与「证据
// 还没到」在判断结果上完全一样，现场分不出该去补配置还是该去等证据。
//
// 认领了才建节点口，登记键取 view.AuthorityPrefix() 而不在这里另写一份——两处各写一份
// 就会有写岔的那一天，写岔同样只表现为恒答未证明。
//
// 选这个形状而不是干脆留着 UnconfiguredIntakeQualificationEvidence{}，图的是恢复动作看
// 得见：两种取值行为完全相同（都恒答未证明），但租户出现那天，要补的东西就在参数表
// 上——一个前缀与一张表，而不必先读一遍适配器包才认出「原来还有个节点权威口可以接」。
//
// 还剩一道机制拦不住的事：prefix 若声明成 node-operations 说不了的那种段（正式关务判断
// 归 customs-compliance，ADR-0063 决定五），再把该段的引用登进 qualifying，构造期两道
// 校验都会放行——它们只比两者是否同段，不知道那一段该归谁。那正是 ADR-0063 Consequences
// 点名的「为了变绿拆出一个假关务身份」，填这个值的人自己守住。
func intakeQualificationEvidence(
	db *bentopg.DB,
	authority nodeQualificationAuthority,
) (psports.IntakeQualificationEvidenceView, error) {
	if authority.prefix == "" {
		// 填了表却没认领段：两个字段要一起才立得住。放过去就是一张永远问不到的表，
		// 判断结果与真的没配置一模一样，而要人做的事相反。
		if len(authority.qualifying) > 0 {
			return nil, fmt.Errorf(
				"parcel-dispatch: intake qualification registry has %d entries but claims no authority prefix",
				len(authority.qualifying))
		}
		return pspartycommercial.UnconfiguredIntakeQualificationEvidence{}, nil
	}
	facts, err := nopostgres.NewExecutionFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: node execution facts: %w", err)
	}
	view, err := psnodeops.NewNodeExecutionQualificationEvidence(facts, authority.prefix, authority.qualifying)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: node intake qualification evidence: %w", err)
	}
	return pspartycommercial.NewKnownPrefixIntakeQualificationEvidence(
		map[string]psports.IntakeQualificationEvidenceView{view.AuthorityPrefix(): view},
	), nil
}

// networkIntakeAdoption 是两条采用消费链共用的编排与委托仓储。
//
// 与 acceptanceConsumer / networkIntakeConsumer 各建各的仓储不同，这一份刻意共用：里面
// 每个 nil 与「未配置」都是判断，而两条链必须给出同一个答案。采用规则版本从已接受委托
// 的解析标识回指提供方闭包（ADR-0062），因此装 ResolvedAdoptedStageOwner：身份上仍取不
// 到规则对象（ADR-0058 第三条），但已接受快照上的 ResolutionID 可以回指。PC 解析库没有
// 那一行时 found=false，资格视图答未配置——不要默认一个规则包，也不要为纵向变绿去种。
// 各写一份的坏处很具体：日后有人只给一条链换上真实规则包，另一条会静默停在未决，
// 而两条本该同时越过同一道闸。
type networkIntakeAdoptionGraph struct {
	// requests 同时满足聚合仓储与包裹反查两个口：反查读的是 ADR-0060 的当前投影列，与
	// 聚合写在同一张表上，拆两个对象等于让两处各自决定读哪些列。
	requests *pspostgres.ShipmentRequests
	handler  *psapplication.AdoptNetworkIntakeHandler
}

func networkIntakeAdoption(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (networkIntakeAdoptionGraph, error) {
	none := networkIntakeAdoptionGraph{}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: shipment requests: %w", err)
	}
	adoptionStore, err := pspostgres.NewIntakeAdoptions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: intake adoptions: %w", err)
	}
	// 取消决定库是真实的：取消边界核验按业务时间裁决（AT-PS-044/080/081），装 nil 会
	// 让「收寄前已取消」的包裹被照常采用，而那条判断的机制半边已经做完了。
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: parcel cancellations: %w", err)
	}
	// 取消已提交之后才到、发生不晚于取消的收寄是事实冲突（ADR-0254）：冲突先记进册、消费门再入账。
	// 装 nil 时编排把冲突答成依赖未决、回滚重投，冲突永远入不了账。
	conflicts, err := pspostgres.NewCancellationOrderConflicts(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: cancellation order conflicts: %w", err)
	}
	// 冲突的解开决定（ADR-0295）：被认定「边界事实有误、交来源方更正」的那一代来源不停在冲突上。装 nil 时决定面等于没接入，已决定的冲突
	// 仍入账等候。
	conflictDecisions, err := pspostgres.NewCancellationOrderConflictDecisions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: cancellation order conflict decisions: %w", err)
	}
	// 与 parcel-api 的取消编排、本进程的面单渠道终局判断同一把锁：采用在读取消之前按包裹排队。装 nil 时边界核验停在
	// CANCELLATION_VIEW_UNAVAILABLE、回滚重投，采用永远形不成。
	boundaryLocks, err := pspostgres.NewCancellationBoundaryLocks(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: cancellation boundary locks: %w", err)
	}
	identities, err := psidentity.NewCommitmentVersions()
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: commitment versions: %w", err)
	}
	downstream, err := pspostgres.NewOutboxNetworkIntakeHandoff(db, outboxStore, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: network intake handoff: %w", err)
	}

	stageContent, err := pcpostgres.NewStageContentDeclarations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: stage content declarations: %w", err)
	}
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: commercial resolutions: %w", err)
	}
	owners, err := pspartycommercial.NewResolvedAdoptedStageOwner(requests, resolutions)
	if err != nil {
		return none, fmt.Errorf("parcel-dispatch: adopted stage owner: %w", err)
	}
	declared := pspartycommercial.NewDeclaredStageContent(
		stageContent, stageContent, stageContent, owners,
	)
	// 第四个入参是取消请求方的格映射，取消编排才用得到；采用这条路径只走 intake 一口。
	// 给它一个能答的替身会假装映射已配置，而没有租户时谁也说不出某个引用是客户还是运营。
	// 第五个入参是硬资格证据口（ADR-0063）：交零值即本部署未认领任何权威段，答未证明；
	// nil 会在非空清单上变成依赖错误，两者都不得默认 ESTABLISHED。
	evidence, err := intakeQualificationEvidence(db, nodeQualificationAuthority{})
	if err != nil {
		return none, err
	}
	eligibility := pspartycommercial.NewServiceStageRulesAdapter(
		declared, declared, declared, nil, evidence,
	)

	return networkIntakeAdoptionGraph{
		requests: requests,
		handler: psapplication.NewAdoptNetworkIntakeHandler(psapplication.AdoptNetworkIntakeDeps{
			Requests:      requests,
			Eligibility:   eligibility,
			Adoptions:     adoptionStore,
			Identities:    identities,
			Downstream:    downstream,
			Clock:         clock,
			Cancellations: cancellations,
			Conflicts:     conflicts,
			BoundaryLock:  boundaryLocks,
			Decisions:     conflictDecisions,
		}),
	}, nil
}

// operationalPositionRaisedHandoff 装「运营余额或信用状况已上调」的交接口：本进程里重算余额的每一处（费用确认收口、取消份额释放、
// 复重调整、仓储费用调整）都接同一只，余额头一回立起或往上推时同事务交信。
func operationalPositionRaisedHandoff(db *bentopg.DB) (*sapostgres.OutboxOperationalPositionRaisedHandoff, error) {
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement outbox store: %w", err)
	}
	handoff, err := sapostgres.NewOutboxOperationalPositionRaisedHandoff(db, store, systemClock{})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: operational position raised handoff: %w", err)
	}
	return handoff, nil
}
