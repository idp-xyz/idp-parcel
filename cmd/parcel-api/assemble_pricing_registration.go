package main

import (
	"context"
	"fmt"
	"strings"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	ppcommercial "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/partycommercial"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	pricingdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	pricingports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	platformidentity "go.idp.xyz/idp-parcel/internal/platform/identity"
)

// transactionalPriceCardRegistration 把价卡登记用例包进一笔事务，理由随
// transactionalClaims：登记册的写口按框架合同无事务即拒，事务边界归装配点，形状照
// 登记 CLI 的 execute——在线口与 CLI 消费同一登记用例，答案代数一致（ADR-0085）。
// 用例交回业务答案（含幂等重放与治理答案）时事务提交；返回错误时整笔回滚，端点按
// ADR-0022 答「没形成答案」。
type transactionalPriceCardRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterPriceCardHandler
}

var _ pricinghttp.PriceCardRegistrar = transactionalPriceCardRegistration{}

func (registration transactionalPriceCardRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterPriceCardCommand,
) (pricingapp.RegisterPriceCardOutcome, error) {
	var outcome pricingapp.RegisterPriceCardOutcome
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := registration.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		outcome = handled
		return nil
	})
	if err != nil {
		return pricingapp.RegisterPriceCardOutcomeInvalid, err
	}
	return outcome, nil
}

// transactionalReferenceSeriesRegistration 同上，为序列登记包事务。两个包装不合并：
// 两端点各有自己的命令与答案代数，合并就得把两组 Handle 挤进一个类型再按命令分派，
// 装配测试会盖不住「一格接错编排」。
type transactionalReferenceSeriesRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterReferenceSeriesHandler
}

var _ pricinghttp.ReferenceSeriesRegistrar = transactionalReferenceSeriesRegistration{}

func (registration transactionalReferenceSeriesRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterReferenceSeriesCommand,
) (pricingapp.RegisterReferenceSeriesOutcome, error) {
	var outcome pricingapp.RegisterReferenceSeriesOutcome
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := registration.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		outcome = handled
		return nil
	})
	if err != nil {
		return pricingapp.RegisterReferenceSeriesOutcomeInvalid, err
	}
	return outcome, nil
}

// transactionalReferenceSeriesReview 为序列版本复核包事务，判据同上两个包装。
//
// 它不并进 transactionalReferenceSeriesRegistration：登记与复核是两种命令、两套答案代数，
// 而**参考复核职责规则只在复核那一侧**（ADR-0262 决定一）。合成一个类型之后装配点可以把
// 登记那一格的编排接到复核端点上而编译仍绿，装配测试也盖不住。
type transactionalReferenceSeriesReview struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.ReviewReferenceSeriesHandler
}

var _ pricinghttp.ReferenceSeriesReviewer = transactionalReferenceSeriesReview{}

func (review transactionalReferenceSeriesReview) Handle(
	ctx context.Context,
	command pricingapp.ReviewReferenceSeriesCommand,
) (pricingapp.ReviewReferenceSeriesOutcome, error) {
	var outcome pricingapp.ReviewReferenceSeriesOutcome
	err := review.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := review.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		outcome = handled
		return nil
	})
	if err != nil {
		return pricingapp.ReviewReferenceSeriesOutcomeInvalid, err
	}
	return outcome, nil
}

// transactionalReferenceCatalogueRegistration 为计价参考目录登记包事务（ADR-0109 Decision 二），判据同上。
type transactionalReferenceCatalogueRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterReferenceCatalogueHandler
}

var _ pricinghttp.ReferenceCatalogueRegistrar = transactionalReferenceCatalogueRegistration{}

func (registration transactionalReferenceCatalogueRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterReferenceCatalogueCommand,
) (pricingapp.RegisterReferenceCatalogueOutcome, error) {
	var outcome pricingapp.RegisterReferenceCatalogueOutcome
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := registration.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		outcome = handled
		return nil
	})
	if err != nil {
		return pricingapp.RegisterReferenceCatalogueOutcomeInvalid, err
	}
	return outcome, nil
}

// buildReferenceCatalogueRegistrationOrchestration 装配 `/pricing-reference-catalogue-registrations` 的真编排。
func buildReferenceCatalogueRegistrationOrchestration(db *bentopg.DB) (transactionalReferenceCatalogueRegistration, error) {
	register, err := pppostgres.NewReferenceCatalogueVersions(db)
	if err != nil {
		return transactionalReferenceCatalogueRegistration{}, fmt.Errorf("parcel-api: reference catalogue register: %w", err)
	}
	handler := pricingapp.NewRegisterReferenceCatalogueHandler(pricingapp.RegisterReferenceCatalogueDeps{Register: register})
	return transactionalReferenceCatalogueRegistration{transactor: db.Transactor(), inner: handler}, nil
}

// pricingRegisterNewerCanonicalizationEnv 是登记较新规范化版本价卡的部署开关（ADR-0352）：与权威串、发行方参数同属
// 随部署走的那一类，但它不是租户取值，而是「这一次部署里所有读价卡的进程是不是都已升级」的运维断言。产品给的缺省是关；
// 只有恰为 `true` 才开——拼错、`1`、`yes` 都按关读，开错的代价（旧进程读到新卡整笔失败）远大于没开（登记答未启用、可重试）。
const pricingRegisterNewerCanonicalizationEnv = "IDP_PARCEL_PRICING_REGISTER_NEWER_CANONICALIZATION"

// pricingRegisterNewerCanonicalization 在进程里只读一次：登记口与草稿发布口装同一个值，同一张卡在各口得到同一个答案。
func directionAuthorizationReader(db *bentopg.DB) (pricingports.DirectionAuthorizationReader, error) {
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: commercial publications: %w", err)
	}
	reader, err := ppcommercial.NewDirectionAuthorizations(publications)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: direction authorization reader: %w", err)
	}
	return reader, nil
}

// pricingEnabledCurrencies 装计价这一侧的启用范围门：价卡预览、价卡登记、草稿发布与参考序列登记四处装同一只，同一张卡在各口
// 得到同一个答案。门本身与别的上下文装的是同一只（enablement.Gate）。
func pricingEnabledCurrencies(db *bentopg.DB) (pricingports.EnabledCurrencies, error) {
	gate, err := enablement.Gate(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: pricing enabled currencies: %w", err)
	}
	enabled, err := ppcommercial.NewEnabledCurrencies(gate)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: pricing enabled currencies: %w", err)
	}
	return enabled, nil
}

func pricingRegisterNewerCanonicalization(getenv func(string) string) bool {
	return strings.TrimSpace(getenv(pricingRegisterNewerCanonicalizationEnv)) == "true"
}

// buildPriceCardRegistrationOrchestration 装配 `/pricing-price-card-registrations`
// 的真编排（ADR-0085 首切片，票 admin-write-faces/01）。接真不等墙降：未配置 Intake
// 拒在编排之前，接入渠道就位前编排一次也不会被调到——墙降那笔工作换的只是 Intake。
func buildPriceCardRegistrationOrchestration(db *bentopg.DB, newerCanonicalization bool) (transactionalPriceCardRegistration, error) {
	catalog, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return transactionalPriceCardRegistration{}, fmt.Errorf("parcel-api: price card catalog: %w", err)
	}
	registered, err := pricingParameterRegisteredHandoff(db)
	if err != nil {
		return transactionalPriceCardRegistration{}, err
	}
	authorizations, err := directionAuthorizationReader(db)
	if err != nil {
		return transactionalPriceCardRegistration{}, err
	}
	currencies, err := pricingEnabledCurrencies(db)
	if err != nil {
		return transactionalPriceCardRegistration{}, err
	}
	codes, err := pppostgres.NewChargeCodes(db)
	if err != nil {
		return transactionalPriceCardRegistration{}, fmt.Errorf("parcel-api: charge code catalogue: %w", err)
	}
	handler := pricingapp.NewRegisterPriceCardHandler(pricingapp.RegisterPriceCardDeps{
		Catalog: catalog, Registered: registered, NewerCanonicalizationEnabled: newerCanonicalization,
		DirectionAuthorizations: authorizations, RegisteredContent: catalog, Clock: systemClock{},
		EnabledCurrencies: currencies, ChargeCodes: codes,
	})
	return transactionalPriceCardRegistration{transactor: db.Transactor(), inner: handler}, nil
}

// buildReferenceSeriesRegistrationOrchestration 装配 `/pricing-reference-series-registrations`
// 的真编排，判据同上。
func buildReferenceSeriesRegistrationOrchestration(db *bentopg.DB) (transactionalReferenceSeriesRegistration, error) {
	register, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return transactionalReferenceSeriesRegistration{}, fmt.Errorf("parcel-api: reference series register: %w", err)
	}
	currencies, err := pricingEnabledCurrencies(db)
	if err != nil {
		return transactionalReferenceSeriesRegistration{}, err
	}
	handler := pricingapp.NewRegisterReferenceSeriesHandler(pricingapp.RegisterReferenceSeriesDeps{
		Register: register, EnabledCurrencies: currencies, RegisteredVersions: register,
	})
	return transactionalReferenceSeriesRegistration{transactor: db.Transactor(), inner: handler}, nil
}

// buildReferenceSeriesReviewOrchestration 装配 `/pricing-reference-series-reviews` 的真编排
// （ADR-0099 决定二、ADR-0262 决定一，票 pricing-reference-series-operations/04）。
//
// 版本读口与复核写口是两只适配器：读回一版登记走 ReferenceSeriesVersions（复核职责规则要比
// 登记责任方，而 domain.NewSeriesReview 以登记为入参），追加复核走 ReferenceSeriesReviews。它们
// 落在两张表上，分设不是为了对称。规则读口与目录复核口、受控登记口读的是同一本规则册。
func buildReferenceSeriesReviewOrchestration(db *bentopg.DB) (transactionalReferenceSeriesReview, error) {
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return transactionalReferenceSeriesReview{}, fmt.Errorf("parcel-api: reference series version loader: %w", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return transactionalReferenceSeriesReview{}, fmt.Errorf("parcel-api: reference series review register: %w", err)
	}
	dutyRules, err := pppostgres.NewReferenceReviewDutyRules(db)
	if err != nil {
		return transactionalReferenceSeriesReview{}, fmt.Errorf("parcel-api: reference review duty rule view: %w", err)
	}
	registered, err := pricingParameterRegisteredHandoff(db)
	if err != nil {
		return transactionalReferenceSeriesReview{}, err
	}
	// 信封按绑了这条序列的卡各交一面，读卡册问是哪几张。
	cards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return transactionalReferenceSeriesReview{}, fmt.Errorf("parcel-api: price card catalog: %w", err)
	}
	handler := pricingapp.NewReviewReferenceSeriesHandler(pricingapp.ReviewReferenceSeriesDeps{
		Versions:     versions,
		Reviews:      reviews,
		DutyRules:    dutyRules,
		Clock:        systemClock{},
		Registered:   registered,
		PricedScopes: cards,
	})
	return transactionalReferenceSeriesReview{transactor: db.Transactor(), inner: handler}, nil
}

// pricingParameterRegisteredHandoff 装计价的「参数已登记」交接口（ADR-0229 决定五）。与登记册同一只 db，信封因此落在
// 事务包装给的同一笔环境事务里：停在没卡或缺在用序列上的评价请求等的就是这封信。
func pricingParameterRegisteredHandoff(db *bentopg.DB) (*pppostgres.OutboxEvaluationResumptionHandoffs, error) {
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: pricing outbox store: %w", err)
	}
	handoff, err := pppostgres.NewOutboxEvaluationResumptionHandoffs(db, store, systemClock{})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: pricing parameter registered handoff: %w", err)
	}
	return handoff, nil
}

// buildReferenceSeriesPreviewOrchestration 装配 `/pricing-reference-series-previews` 的真编排（票
// pricing-reference-series-operations/08）。**没有事务包装**：预览只从版本读口取对照那一版，不写
// 任何一张表；给它包一笔事务等于在装配点上宣称它会写。它拿的是与复核编排同一只
// ReferenceSeriesVersions 适配器——读回门一处，对照版本经整版重验后才进领域比对。
func buildReferenceSeriesPreviewOrchestration(db *bentopg.DB) (*pricingapp.PreviewReferenceSeriesHandler, error) {
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: reference series version loader: %w", err)
	}
	return pricingapp.NewPreviewReferenceSeriesHandler(pricingapp.PreviewReferenceSeriesDeps{Versions: versions}), nil
}

var _ pricinghttp.ReferenceSeriesPreviewer = (*pricingapp.PreviewReferenceSeriesHandler)(nil)

type transactionalWarehousePlan struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.WarehousePlanHandler
}

var _ pricinghttp.WarehousePlanRegistrar = transactionalWarehousePlan{}

func (registration transactionalWarehousePlan) Register(ctx context.Context, tenant string, plan pricingdomain.WarehousePlan) (pricingapp.WarehousePlanOutcome, error) {
	var outcome pricingapp.WarehousePlanOutcome
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		registered, registerErr := registration.inner.Register(txCtx, tenant, plan)
		if registerErr != nil {
			return registerErr
		}
		outcome = registered
		return nil
	})
	if err != nil {
		return "", err
	}
	return outcome, nil
}

func buildWarehousePlanRegistrationOrchestration(db *bentopg.DB, newerCanonicalization bool) (transactionalWarehousePlan, error) {
	store, err := pppostgres.NewWarehousePlans(db)
	if err != nil {
		return transactionalWarehousePlan{}, fmt.Errorf("parcel-api: warehouse plans: %w", err)
	}
	identities, err := platformidentity.NewMinter("WEV")
	if err != nil {
		return transactionalWarehousePlan{}, fmt.Errorf("parcel-api: warehouse plans: %w", err)
	}
	codes, err := pppostgres.NewChargeCodes(db)
	if err != nil {
		return transactionalWarehousePlan{}, fmt.Errorf("parcel-api: charge code catalogue for warehouse plans: %w", err)
	}
	return transactionalWarehousePlan{
		transactor: db.Transactor(),
		inner:      pricingapp.NewWarehousePlanHandler(store, newerCanonicalization, identities).RequireCataloguedChargeCodes(codes),
	}, nil
}
