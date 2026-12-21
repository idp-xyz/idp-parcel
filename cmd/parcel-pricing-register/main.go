// parcel-pricing-register 是计价配置的受控登记口（票 07/08 的进程级件④）：运营方
// 操作员在数据库网络内手跑，不监听任何端口。价卡与序列登记另有在线口——按 ADR-0085
// 进 parcel-api 端点表、带未配置格等真渠道证据；本工具保留为受控批量口，两口消费
// 同一登记用例，答案代数一致。
//
// 输入是领域折装的登记快照 JSON（价卡：MarshalPriceCardRegistration 的产物；序列：
// MarshalReferenceSeriesRegistration 的产物），由受控管道从源文件产出。装载时执行
// 领域重建门：规范化形状不被本构建支持、内容摘要自校不过、登记立不住，都在入库前
// 拒绝。本工具不携带任何默认取值——实例内容全属实例半边（PAR-SET-02/03/11 待提供），
// 机制先行。
//
// 第三种登记 reference-series-review 是序列版本复核（ADR-0099 决定二）：输入不是折装
// 快照而是一份复核文档（租户、序列标识、版本号、复核责任方、结论、依据、可选的复核
// 时刻），在册与否与租户的参考复核职责规则由复核用例判。这一路走的是与操作者面同一道门：
// 复核者是文档里的 reviewer 串、授予集为空——规则要求不同主体时照比登记者，要求某一格授予时
// 一律答复核者不合格（ADR-0262 决定一）。种子与补录历史复核走这里；在线口另按 ADR-0085
// 进端点表。参考目录复核（reference-catalogue-review）同一道门。
//
// reference-review-duty-rule 登记那一条规则本身（一租户一条，同内容重放、异内容冲突）：规则
// 未登记时人工复核一律答未配置，种子在复核之前先登它。
//
// 另两种登记 price-card-cut 与 price-card-retirement 是价卡收尾（ADR-0234）：输入是一份收尾文档（租户、定价方案、旧版、
// 后继、依据），截止点与退役时刻由服务端定；收尾同笔交「参数已登记」。在线口另进端点表。
//
// 本工具假设业务 schema 已由迁移作业施加，不自行迁移。
//
// 价卡的方案若记着基础版（PPC-5）之外的规范化版本（今天是 PPC-6 与 PPC-7），登记要部署开关：环境变量
// IDP_PARCEL_PRICING_REGISTER_NEWER_CANONICALIZATION=true 才登，缺省或别的值一律答
// NEWER_CANONICALIZATION_NOT_ENABLED、什么都不写（ADR-0352）。先把所有读价卡的进程升级到认这一版的构建，
// 再在跑本工具的那一次设上它；与 parcel-api 的同名开关各读各的。
//
// 退出码：0 = 已登记/幂等重放；1 = 用法或输入不合法（含重建门拒绝）；2 = 治理答案（版本内容冲突/
// 规范化形状不同/引用的价格方向授权不在册或未发布、已到期或已收尾、方向不符/复核的版本不在册/
// 须换人复核/复核职责规则未配置/复核者不合格/规则内容冲突/收尾不成立——原行未被顶替，人工续办）；
// 3 = 未决（依赖故障，登记与否未知）；4 = 较新规范化版本的价卡未启用登记（部署开关没开，什么都没写；
// 开关打开后原样重跑）。
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement"
	ppaccess "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/accessidentity"
	ppcommercial "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/partycommercial"
	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

const (
	exitRegistered = 0
	exitUsage      = 1
	exitGovernance = 2
	exitUndecided  = 3
	// exitNotEnabled 单列一个码而不并进 2：2 是登记册的治理答案、续办靠人裁；这一格什么都没问登记册，续办是运维开开关后
	// 原样重跑，种子与批量脚本要能把两者分开处理。
	exitNotEnabled = 4
)

// newerCanonicalizationEnv 与 parcel-api 的同名开关同一个名字、同一套语义（ADR-0352）：只有恰为 `true` 才开。
const newerCanonicalizationEnv = "IDP_PARCEL_PRICING_REGISTER_NEWER_CANONICALIZATION"

func newerCanonicalizationEnabled(getenv func(string) string) bool {
	return strings.TrimSpace(getenv(newerCanonicalizationEnv)) == "true"
}

const (
	kindPriceCard                = "price-card"
	kindReferenceSeries          = "reference-series"
	kindReferenceSeriesReview    = "reference-series-review"
	kindReferenceCatalogue       = "reference-catalogue"
	kindReferenceCatalogueReview = "reference-catalogue-review"
)

// priceCardRegistrar、referenceSeriesRegistrar 与 referenceSeriesReviewer 把三个用例
// 收窄成本工具消费的形状，测试用替身顶上。
type priceCardRegistrar interface {
	Handle(ctx context.Context, command application.RegisterPriceCardCommand) (application.RegisterPriceCardOutcome, error)
}

type referenceSeriesRegistrar interface {
	Handle(ctx context.Context, command application.RegisterReferenceSeriesCommand) (application.RegisterReferenceSeriesOutcome, error)
}

type referenceSeriesReviewer interface {
	Handle(ctx context.Context, command application.ReviewReferenceSeriesCommand) (application.ReviewReferenceSeriesOutcome, error)
}

// catalogueRegistrars 是计价参考目录（ADR-0109）的登记与复核两个用例在本工具里的形状。第四、五种登记
// 与序列那两种同形：目录输入是 MarshalReferenceCatalogueRegistration 的折装快照（万行级映射由受控管道
// 从源表产出，不在这里逐字段组），复核输入是复核文档。
type catalogueRegistrars struct {
	register interface {
		Handle(ctx context.Context, command application.RegisterReferenceCatalogueCommand) (application.RegisterReferenceCatalogueOutcome, error)
	}
	review interface {
		Handle(ctx context.Context, command application.ReviewReferenceCatalogueCommand) (application.ReviewReferenceCatalogueOutcome, error)
	}
}

// catalogueReviewDocument 是目录复核文档的线格式，与序列复核文档只差键名。
type catalogueReviewDocument struct {
	Tenant           string `json:"tenant"`
	CatalogueID      string `json:"catalogueId"`
	CatalogueVersion string `json:"catalogueVersion"`
	Reviewer         string `json:"reviewer"`
	Decision         string `json:"decision"`
	Basis            string `json:"basis"`
	ReviewedAt       string `json:"reviewedAt,omitempty"`
}

// parseCatalogueReviewDocument 与 parseReviewDocument 同一判据：封闭解码，只做形状翻译。
func parseCatalogueReviewDocument(raw []byte) (application.ReviewReferenceCatalogueCommand, error) {
	var document catalogueReviewDocument
	if err := decodeReviewDocument(raw, &document); err != nil {
		return application.ReviewReferenceCatalogueCommand{}, err
	}
	tenant, err := domain.NewTenantID(document.Tenant)
	if err != nil {
		return application.ReviewReferenceCatalogueCommand{}, fmt.Errorf("复核文档 tenant：%w", err)
	}
	command := application.ReviewReferenceCatalogueCommand{
		Tenant:           tenant,
		CatalogueID:      document.CatalogueID,
		CatalogueVersion: document.CatalogueVersion,
		Reviewer:         document.Reviewer,
		Decision:         domain.SeriesReviewDecision(document.Decision),
		Basis:            document.Basis,
	}
	if document.ReviewedAt != "" {
		reviewedAt, err := time.Parse(time.RFC3339, document.ReviewedAt)
		if err != nil {
			return application.ReviewReferenceCatalogueCommand{}, fmt.Errorf("复核文档 reviewedAt 须为 RFC 3339：%w", err)
		}
		command.ReviewedAt = reviewedAt
	}
	return command, nil
}

// decodeReviewDocument 封闭解码一份复核文档：未知键与尾随内容答用法错，不是被忽略。「免复核声明下的系统代写」那一格
// 尤其如此——它只由来源喂价在免复核分支上置位，批文里写了它而被静默丢掉，登记方会以为自己免了复核职责规则。
func decodeReviewDocument(raw []byte, document any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(document); err != nil {
		return fmt.Errorf("复核文档不是合法 JSON 或带了未知键：%w", err)
	}
	// 再解一次必须见到文件尾：decoder.More 对尾随的 `}`、`]` 答假，那样的文档会被当成合法的放过去。
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf("复核文档有尾随内容")
	}
	return nil
}

type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

// reviewDocument 是复核文档的线格式。reviewedAt 可缺：缺时由用例取时钟当下。
type reviewDocument struct {
	Tenant        string `json:"tenant"`
	SeriesID      string `json:"seriesId"`
	SeriesVersion string `json:"seriesVersion"`
	Reviewer      string `json:"reviewer"`
	Decision      string `json:"decision"`
	Basis         string `json:"basis"`
	ReviewedAt    string `json:"reviewedAt,omitempty"`
}

// parseReviewDocument 把复核文档译成用例命令。只做形状翻译（时刻按 RFC 3339 解），
// 四件齐不齐、结论在不在封闭集、复核职责规则都留给用例与领域判。授予集不在文档里：批文
// 证明不了复核者持有什么，这一路的授予集恒为空。
func parseReviewDocument(raw []byte) (application.ReviewReferenceSeriesCommand, error) {
	var document reviewDocument
	if err := decodeReviewDocument(raw, &document); err != nil {
		return application.ReviewReferenceSeriesCommand{}, err
	}
	tenant, err := domain.NewTenantID(document.Tenant)
	if err != nil {
		return application.ReviewReferenceSeriesCommand{}, fmt.Errorf("复核文档 tenant：%w", err)
	}
	command := application.ReviewReferenceSeriesCommand{
		Tenant:        tenant,
		SeriesID:      document.SeriesID,
		SeriesVersion: document.SeriesVersion,
		Reviewer:      document.Reviewer,
		Decision:      domain.SeriesReviewDecision(document.Decision),
		Basis:         document.Basis,
	}
	if document.ReviewedAt != "" {
		reviewedAt, err := time.Parse(time.RFC3339, document.ReviewedAt)
		if err != nil {
			return application.ReviewReferenceSeriesCommand{}, fmt.Errorf("复核文档 reviewedAt 须为 RFC 3339：%w", err)
		}
		command.ReviewedAt = reviewedAt
	}
	return command, nil
}

func main() {
	kind := flag.String("kind", "", "登记种类：price-card、price-card-cut、price-card-retirement、reference-series、reference-series-review、reference-catalogue、reference-catalogue-review、reference-review-duty-rule 或 charge-code")
	file := flag.String("file", "", "登记快照 JSON 路径")
	flag.Usage = usage
	flag.Parse()

	dsn := os.Getenv("IDP_PARCEL_POSTGRES_DSN")
	if dsn == "" {
		fmt.Fprintln(os.Stderr, "IDP_PARCEL_POSTGRES_DSN 未设置——登记口不猜连接串")
		os.Exit(exitUsage)
	}
	if *file == "" {
		fmt.Fprintln(os.Stderr, "-file 未指定")
		os.Exit(exitUsage)
	}
	raw, err := os.ReadFile(*file)
	if err != nil {
		fmt.Fprintf(os.Stderr, "读取登记快照：%v\n", err)
		os.Exit(exitUsage)
	}

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "连接数据库：%v\n", err)
		os.Exit(exitUndecided)
	}
	defer pool.Close()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		fmt.Fprintf(os.Stderr, "构造框架 DB：%v\n", err)
		os.Exit(exitUndecided)
	}
	wired, err := assemble(db, newerCanonicalizationEnabled(os.Getenv))
	if err != nil {
		fmt.Fprintf(os.Stderr, "%v\n", err)
		os.Exit(exitUndecided)
	}

	var message string
	var code int
	switch {
	case isClosureKind(*kind):
		message, code = executeClosure(ctx, *kind, raw, wired.closer, db.Transactor())
	case *kind == kindReferenceReviewDutyRule:
		message, code = executeReviewDutyRule(ctx, raw, wired.rules, db.Transactor())
	case *kind == kindChargeCode:
		message, code = executeChargeCode(ctx, raw, wired.chargeCodes, db.Transactor())
	default:
		message, code = execute(ctx, *kind, raw, wired.cards, wired.series, wired.reviewer, wired.catalogues, db.Transactor())
	}
	fmt.Println(message)
	if code == exitNotEnabled {
		fmt.Fprintf(os.Stderr, "这张价卡用了基础版之外的规范化版本，本次未登记。先确认所有读价卡的进程都已升级到认这一版的构建，再设 %s=true 重跑。\n",
			newerCanonicalizationEnv)
	}
	os.Exit(code)
}

// usage 把环境变量与退出码也印进 -h：较新规范化版本的开关是唯一一个「答了却没写、开了就能原样重跑」的格，操作员在
// 帮助里就该看得到怎么开。
func usage() {
	out := flag.CommandLine.Output()
	fmt.Fprintln(out, "用法：parcel-pricing-register -kind <登记种类> -file <JSON 路径>")
	flag.PrintDefaults()
	fmt.Fprintf(out, `
环境变量：
  IDP_PARCEL_POSTGRES_DSN  登记册所在库的连接串（必填）
  %s
                           设为 true 才允许登记方案记着基础版（%s）之外规范化版本的价卡；缺省或别的值一律不登，
                           答 NEWER_CANONICALIZATION_NOT_ENABLED。先把所有读价卡的进程升级到认这一版的构建，再设它。

退出码：0 已登记或幂等重放；1 用法或输入不合法；2 登记册治理答案；3 未决；4 较新规范化版本未启用登记（什么都没写）
`, newerCanonicalizationEnv, domain.CurrentCanonicalizationVersion())
}

// assembly 是本工具消费的各用例，装配与 main 分开，真库用例拿同一份装配走随产品发出的那条接线。
type assembly struct {
	cards       *application.RegisterPriceCardHandler
	series      *application.RegisterReferenceSeriesHandler
	reviewer    *application.ReviewReferenceSeriesHandler
	catalogues  catalogueRegistrars
	closer      *application.ClosePriceCardVersionHandler
	rules       *application.RegisterReferenceReviewDutyRuleHandler
	chargeCodes *application.RegisterChargeCodeHandler
}

// assemble 在一只 db 上装各用例。「参数已登记」交接口与登记册同一只 db：价卡登记与序列、目录复核通过的那一行与信封落在
// execute 给的同一笔事务里，结算那一侧停着的评价请求等的就是这封信（ADR-0229 决定五）。序列与目录两只复核读同一本参考
// 复核职责规则册，也是规则登记写的那一本。
func assemble(db *bentopg.DB, newerCanonicalization bool) (assembly, error) {
	cards, err := adapter.NewPriceCards(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造价卡仓储：%w", err)
	}
	series, err := adapter.NewReferenceSeriesVersions(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造序列登记册：%w", err)
	}
	reviews, err := adapter.NewReferenceSeriesReviews(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造序列复核册：%w", err)
	}
	catalogues, err := adapter.NewReferenceCatalogueVersions(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造目录登记册：%w", err)
	}
	catalogueReviews, err := adapter.NewReferenceCatalogueReviews(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造目录复核册：%w", err)
	}
	dutyRules, err := adapter.NewReferenceReviewDutyRules(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造参考复核职责规则册：%w", err)
	}
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造 Outbox Store：%w", err)
	}
	registered, err := adapter.NewOutboxEvaluationResumptionHandoffs(db, outboxStore, systemClock{})
	if err != nil {
		return assembly{}, fmt.Errorf("构造参数已登记交接口：%w", err)
	}
	closer, err := application.NewClosePriceCardVersionHandler(application.ClosePriceCardVersionDeps{
		Registry: cards, Registered: registered, Clock: systemClock{},
	})
	if err != nil {
		return assembly{}, fmt.Errorf("构造价卡收尾用例：%w", err)
	}
	rules, err := application.NewRegisterReferenceReviewDutyRuleHandler(dutyRules, ppaccess.HoldableOperatorGrants{})
	if err != nil {
		return assembly{}, fmt.Errorf("构造规则登记用例：%w", err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造商业发布册：%w", err)
	}
	authorizations, err := ppcommercial.NewDirectionAuthorizations(publications)
	if err != nil {
		return assembly{}, fmt.Errorf("构造价格方向授权读口：%w", err)
	}
	// 启用范围管住新登记：价卡与金额参考序列的币种得是租户此刻启用着的，与在线登记口同一道门。灌卡之前先启用用到的币种
	// （parcel-commercial register-reference-enablements）。
	gate, err := enablement.Gate(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造启用范围的门：%w", err)
	}
	currencies, err := ppcommercial.NewEnabledCurrencies(gate)
	if err != nil {
		return assembly{}, fmt.Errorf("构造启用范围的门：%w", err)
	}
	// 价卡只收计价费用代码目录里有的码，与在线登记口同一道门；灌卡之前先用 -kind charge-code 登用到的码。
	codes, err := adapter.NewChargeCodes(db)
	if err != nil {
		return assembly{}, fmt.Errorf("构造计价费用代码目录：%w", err)
	}
	chargeCodes, err := application.NewRegisterChargeCodeHandler(codes, systemClock{})
	if err != nil {
		return assembly{}, fmt.Errorf("构造代码登记用例：%w", err)
	}
	return assembly{
		cards: application.NewRegisterPriceCardHandler(application.RegisterPriceCardDeps{
			Catalog: cards, Registered: registered, NewerCanonicalizationEnabled: newerCanonicalization,
			DirectionAuthorizations: authorizations, RegisteredContent: cards, Clock: systemClock{},
			EnabledCurrencies: currencies, ChargeCodes: codes,
		}),
		series: application.NewRegisterReferenceSeriesHandler(application.RegisterReferenceSeriesDeps{
			Register: series, EnabledCurrencies: currencies, RegisteredVersions: series,
		}),
		reviewer: application.NewReviewReferenceSeriesHandler(application.ReviewReferenceSeriesDeps{
			Versions: series, Reviews: reviews, DutyRules: dutyRules, Clock: systemClock{}, Registered: registered, PricedScopes: cards,
		}),
		catalogues: catalogueRegistrars{
			register: application.NewRegisterReferenceCatalogueHandler(application.RegisterReferenceCatalogueDeps{Register: catalogues}),
			review: application.NewReviewReferenceCatalogueHandler(application.ReviewReferenceCatalogueDeps{
				Versions: catalogues, Reviews: catalogueReviews, DutyRules: dutyRules, Clock: systemClock{}, Registered: registered,
				PricedScopes: cards,
			}),
		},
		closer:      closer,
		rules:       rules,
		chargeCodes: chargeCodes,
	}, nil
}

// execute 把一份登记快照推进到登记册答案：按种类走重建门，再在事务内交给登记用例，
// 最后把应用答案译成退出码。治理答案（冲突/形状不同）不是失败——原行未被顶替，
// 操作者拿答案续办。
func execute(
	ctx context.Context,
	kind string,
	raw []byte,
	cards priceCardRegistrar,
	series referenceSeriesRegistrar,
	reviewer referenceSeriesReviewer,
	catalogues catalogueRegistrars,
	transactor bentoapp.Transactor,
) (string, int) {
	switch kind {
	case kindReferenceCatalogue:
		registration, err := domain.RehydrateReferenceCatalogueRegistration(raw)
		if err != nil {
			return fmt.Sprintf("reference-catalogue: 快照重建被拒：%v", err), exitUsage
		}
		var outcome application.RegisterReferenceCatalogueOutcome
		err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			result, err := catalogues.register.Handle(txCtx, application.RegisterReferenceCatalogueCommand{Registration: registration})
			outcome = result
			return err
		})
		if err != nil {
			return fmt.Sprintf("reference-catalogue: 未决：%v", err), exitUndecided
		}
		return "reference-catalogue: " + outcome.String(), referenceCatalogueExitCode(outcome)
	case kindReferenceCatalogueReview:
		command, err := parseCatalogueReviewDocument(raw)
		if err != nil {
			return fmt.Sprintf("reference-catalogue-review: %v", err), exitUsage
		}
		var outcome application.ReviewReferenceCatalogueOutcome
		err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			result, err := catalogues.review.Handle(txCtx, command)
			outcome = result
			return err
		})
		if err != nil {
			return fmt.Sprintf("reference-catalogue-review: 未决：%v", err), exitUndecided
		}
		return "reference-catalogue-review: " + outcome.String(), referenceCatalogueReviewExitCode(outcome)
	case kindPriceCard:
		registration, err := domain.RehydratePriceCardRegistration(raw)
		if err != nil {
			return fmt.Sprintf("price-card: 快照重建被拒：%v", err), exitUsage
		}
		var outcome application.RegisterPriceCardOutcome
		err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			result, err := cards.Handle(txCtx, application.RegisterPriceCardCommand{Registration: registration})
			outcome = result
			return err
		})
		if err != nil {
			return fmt.Sprintf("price-card: 未决：%v", err), exitUndecided
		}
		return "price-card: " + outcome.String(), priceCardExitCode(outcome)
	case kindReferenceSeries:
		registration, err := domain.RehydrateReferenceSeriesRegistration(raw)
		if err != nil {
			return fmt.Sprintf("reference-series: 快照重建被拒：%v", err), exitUsage
		}
		var outcome application.RegisterReferenceSeriesOutcome
		err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			result, err := series.Handle(txCtx, application.RegisterReferenceSeriesCommand{Registration: registration})
			outcome = result
			return err
		})
		if err != nil {
			return fmt.Sprintf("reference-series: 未决：%v", err), exitUndecided
		}
		return "reference-series: " + outcome.String(), referenceSeriesExitCode(outcome)
	case kindReferenceSeriesReview:
		command, err := parseReviewDocument(raw)
		if err != nil {
			return fmt.Sprintf("reference-series-review: %v", err), exitUsage
		}
		var outcome application.ReviewReferenceSeriesOutcome
		err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			result, err := reviewer.Handle(txCtx, command)
			outcome = result
			return err
		})
		if err != nil {
			return fmt.Sprintf("reference-series-review: 未决：%v", err), exitUndecided
		}
		return "reference-series-review: " + outcome.String(), referenceSeriesReviewExitCode(outcome)
	default:
		return fmt.Sprintf("未知登记种类 %q（支持 %s / %s / %s / %s / %s / %s / %s / %s）", kind,
			kindPriceCard, kindPriceCardCut, kindPriceCardRetirement, kindReferenceSeries, kindReferenceSeriesReview,
			kindReferenceCatalogue, kindReferenceCatalogueReview, kindReferenceReviewDutyRule), exitUsage
	}
}

func referenceCatalogueExitCode(outcome application.RegisterReferenceCatalogueOutcome) int {
	switch outcome {
	case application.ReferenceCatalogueRecorded, application.ReferenceCatalogueAlreadyOnRegister:
		return exitRegistered
	case application.ReferenceCatalogueRegistrationConflict, application.ReferenceCatalogueRegistrationIncomparable:
		return exitGovernance
	case application.ReferenceCatalogueRegistrationNotAccepted:
		return exitUsage
	default:
		return exitUndecided
	}
}

func referenceCatalogueReviewExitCode(outcome application.ReviewReferenceCatalogueOutcome) int {
	switch outcome {
	case application.CatalogueReviewRecorded, application.CatalogueReviewAlreadyOnRegister:
		return exitRegistered
	case application.CatalogueReviewConflict, application.CatalogueReviewVersionUnknown, application.CatalogueReviewNeedsAnotherReviewer,
		application.CatalogueReviewNotConfigured, application.CatalogueReviewReviewerNotQualified:
		return exitGovernance
	case application.CatalogueReviewNotAccepted:
		return exitUsage
	default:
		return exitUndecided
	}
}

// referenceSeriesReviewExitCode：版本不在册、旧版已被替代、须换人、复核职责规则未配置与复核者不合格都是治理答案——什么都没被写、
// 也不是本工具用错了，操作者拿答案去登记、换人、先登规则，或改走操作者面带着授予复核。
func referenceSeriesReviewExitCode(outcome application.ReviewReferenceSeriesOutcome) int {
	switch outcome {
	case application.SeriesReviewRecorded, application.SeriesReviewAlreadyOnRegister:
		return exitRegistered
	case application.SeriesReviewConflict, application.SeriesReviewVersionUnknown, application.SeriesReviewSuperseded,
		application.SeriesReviewNeedsAnotherReviewer,
		application.SeriesReviewNotConfigured, application.SeriesReviewReviewerNotQualified:
		return exitGovernance
	case application.SeriesReviewNotAccepted:
		return exitUsage
	default:
		return exitUndecided
	}
}

func priceCardExitCode(outcome application.RegisterPriceCardOutcome) int {
	switch outcome {
	case application.PriceCardRecorded, application.PriceCardAlreadyOnRegister:
		return exitRegistered
	case application.PriceCardRegistrationConflict, application.PriceCardRegistrationIncomparable,
		application.PriceCardRegistrationDirectionAuthorizationNotPublished,
		application.PriceCardRegistrationDirectionAuthorizationNotInForce,
		application.PriceCardRegistrationDirectionAuthorizationDirectionMismatch,
		// 币种租户没启用：卡没入册，续办是先去启用这个币种，与授权没过同归治理格。
		application.PriceCardRegistrationCurrencyNotEnabled,
		// 卡上有目录里没有的码：续办是先在目录里登这个码，同归治理格。
		application.PriceCardRegistrationChargeCodeNotCatalogued:
		return exitGovernance
	case application.PriceCardRegistrationNotAccepted:
		return exitUsage
	case application.PriceCardRegistrationNewerCanonicalizationNotEnabled:
		return exitNotEnabled
	default:
		return exitUndecided
	}
}

func referenceSeriesExitCode(outcome application.RegisterReferenceSeriesOutcome) int {
	switch outcome {
	case application.ReferenceSeriesRecorded, application.ReferenceSeriesAlreadyOnRegister:
		return exitRegistered
	case application.ReferenceSeriesRegistrationConflict, application.ReferenceSeriesRegistrationIncomparable,
		application.ReferenceSeriesRegistrationCurrencyNotEnabled:
		return exitGovernance
	case application.ReferenceSeriesRegistrationNotAccepted:
		return exitUsage
	default:
		return exitUndecided
	}
}

// 静态钉住三个真实用例满足登记口的窄接口——接口漂移在编译期暴露。
var (
	_ priceCardRegistrar       = (*application.RegisterPriceCardHandler)(nil)
	_ referenceSeriesRegistrar = (*application.RegisterReferenceSeriesHandler)(nil)
	_ referenceSeriesReviewer  = (*application.ReviewReferenceSeriesHandler)(nil)
)
