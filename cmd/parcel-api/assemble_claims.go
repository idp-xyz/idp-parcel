package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	veidentity "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/identity"
	veparcelshipment "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/parcelshipment"
	vepartycommercial "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/partycommercial"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// transactionalClaims 把索赔编排的入口各包进一笔事务，理由随 transactionalCancellation：
// 索赔库的写口（UPSERT 与只增历史）按框架合同无事务即拒，事务边界归装配点。编排交回
// 业务答案（含未决与已有项）时事务提交；返回错误时整笔回滚。
//
// 客户提交面（`/v1/claims`）只见 ClaimReceiver：审核、裁定、结论与复核由内部授权的人走各自的运营决定口，客户那一面连形状都看不见
// （CONTEXT 三判分步）。两面用的是同一个处理器，代登记进来的索赔与客户自己提交的走同一条审核。
type transactionalClaims struct {
	transactor bentoapp.Transactor
	inner      *visibilityapp.HandleClaimHandler
	entry      *visibilityapp.ClaimEntryHandler
	receipts   veports.ClaimReceiptLedger
}

var (
	_ visibilityhttp.ClaimReceiver           = transactionalClaims{}
	_ visibilityhttp.ClaimHandlingDesk       = transactionalClaims{}
	_ visibilityhttp.ClaimHandlingReader     = transactionalClaims{}
	_ visibilityhttp.ClaimEntryOptionsReader = transactionalClaims{}
)

// errClaimStepRolledBack 只在 inClaimTransaction 里流转：答复要求不提交时回调交它，逼事务回滚，答案照交。取到了索赔单据号却没落下
// 索赔（DiscardIssuing）时提交，就把那个号留成空号（ADR-0355 决定三）。
var errClaimStepRolledBack = errors.New("parcel-api: the claim step answered without committing, roll the transaction back")

// ReceiveClaim 是索赔受理的开立事务：取号与落索赔同一笔（ADR-0355 决定三），编排说本轮取了号却没落单时回滚。
func (claims transactionalClaims) ReceiveClaim(
	ctx context.Context,
	command visibilityapp.ReceiveClaimCommand,
) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.ReceiveClaim, command)
}

func (claims transactionalClaims) RecordOnBehalf(ctx context.Context, command visibilityapp.RecordClaimOnBehalfCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.entry.RecordOnBehalf, command)
}

func (claims transactionalClaims) ScreenClaim(ctx context.Context, command visibilityapp.ScreenClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.ScreenClaim, command)
}

func (claims transactionalClaims) RuleClaim(ctx context.Context, command visibilityapp.RuleClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.RuleClaim, command)
}

func (claims transactionalClaims) ExtendClaimSupplement(ctx context.Context, command visibilityapp.ExtendClaimSupplementCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.ExtendClaimSupplement, command)
}

func (claims transactionalClaims) ConcludeClaim(ctx context.Context, command visibilityapp.ConcludeClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.ConcludeClaim, command)
}

func (claims transactionalClaims) ReviewClaim(ctx context.Context, command visibilityapp.ReviewClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.ReviewClaim, command)
}

func (claims transactionalClaims) WithdrawClaim(ctx context.Context, command visibilityapp.WithdrawClaimCommand) (visibilityapp.HandleClaimResult, error) {
	return inClaimTransaction(ctx, claims.transactor, claims.inner.WithdrawClaim, command)
}

// DescribeClaim 与 Options 只读，不开事务。
func (claims transactionalClaims) DescribeClaim(
	ctx context.Context,
	tenant vedomain.TenantID,
	claim vedomain.ClaimReference,
) (visibilityapp.ClaimDescription, bool, error) {
	return claims.inner.DescribeClaim(ctx, claims.receipts, tenant, claim)
}

func (claims transactionalClaims) Options(
	ctx context.Context,
	tenant vedomain.TenantID,
	parcel vedomain.TrackedParcelReference,
) (visibilityapp.ClaimEntryOptions, bool, error) {
	return claims.entry.Options(ctx, tenant, parcel)
}

// inClaimTransaction 办一步、按答复决定提交还是回滚。两种答复照交而事务回滚：取了单据号却没落单；索赔在这期间被别人先改过——那时
// 这一步什么都不该留下，裁定那一步已经写进去的办理记录也在其内。
func inClaimTransaction[Command any](
	ctx context.Context,
	transactor bentoapp.Transactor,
	handle func(context.Context, Command) (visibilityapp.HandleClaimResult, error),
	command Command,
) (visibilityapp.HandleClaimResult, error) {
	var result visibilityapp.HandleClaimResult
	err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		if handled.DiscardIssuing() || handled.Outcome() == visibilityapp.ClaimConcurrentlyChanged {
			return errClaimStepRolledBack
		}
		return nil
	})
	if err != nil && !errors.Is(err, errClaimStepRolledBack) {
		return visibilityapp.HandleClaimResult{}, err
	}
	return result, nil
}

// buildClaimsOrchestration 装配 `/claims` 的真编排（UC-VE-007；接线票
// `.scratch/parcel-api-remaining-endpoint-wiring/issues/04`）。
//
// 七条缝全部接真：索赔库、追偿库、追偿标识签发、责任结论的 Outbox 意图交付、生产
// 时钟、资格规则目录与材料证据。资格缝走多租户读适配器（租户从查询来，票
// ve-claims-read-seams/01）：未登记租户答「声明不在场」的业务格，编排停在
// ELIGIBILITY_CATALOGUE_NOT_CONFIGURED——那是待登记的实例参数，不再是接线未决。
// 材料证据缝读收讫减撤销的现存集（归集面由票 ve-claims-read-seams/02 建起，登记走
// `/claim-material-receipt-registrations` 或受控 CLI `parcel-ve-register`）：零行是「查过了，一件都没收到」的有效事实，差集
// 成立、限期补充可以推进——「无从查起」那一格随显式未配置桩退役。办理记录与索赔写在同一个 db 上，
// 一步一笔事务。
//
// 资格缝的三种索赔期限与最低材料由消费侧适配器叠在 VE 自己的册上、从 PC 客户服务
// 规则正文读（票 ve-claims-read-seams/03）；按哪一版读，由目标包裹所属委托接受时固定的商业
// 解析回指决定（ADR-0136），装配见 buildClaimEligibilityRules。首次索赔期限从哪一刻起算由
// buildClaimStartFacts 那一口答。
//
// 索赔单据号经 numbers 的取号编排取（ADR-0355 决定四）：numbers 必须是在同一个 db 上装的那一套，受理事务由 db 的
// 事务器开，取号在里面才认得出事务归属。
func buildClaimsOrchestration(db *bentopg.DB, numbers docnumbering.Components) (transactionalClaims, error) {
	claimStore, err := vepostgres.NewClaims(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim store: %w", err)
	}
	if numbers.Assigner == nil {
		return transactionalClaims{}, errors.New("parcel-api: claims need the document numbering components")
	}
	claimNumbers, err := vepostgres.NewDocumentNumbers(db, numbers.Assigner)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim document numbers: %w", err)
	}
	clock := systemClock{}
	eligibility, err := buildClaimEligibilityRules(db)
	if err != nil {
		return transactionalClaims{}, err
	}
	startFacts, err := buildClaimStartFacts(db)
	if err != nil {
		return transactionalClaims{}, err
	}
	evidence, err := vepostgres.NewClaimMaterialReceipts(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim material receipts: %w", err)
	}
	handling, err := vepostgres.NewClaimHandling(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim handling records: %w", err)
	}
	recoveries, err := vepostgres.NewRecoveries(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: recovery store: %w", err)
	}
	identities, err := veidentity.NewRecoveryMatters()
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: recovery identities: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	settlement, err := vepostgres.NewOutboxLiabilityHandoff(db, store, clock)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: liability handoff: %w", err)
	}
	compensations, err := vepostgres.NewClaimCompensations(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim compensations: %w", err)
	}
	handler := visibilityapp.NewHandleClaimHandler(visibilityapp.HandleClaimDeps{
		Claims:        claimStore,
		ClaimNumbers:  claimNumbers,
		Eligibility:   eligibility,
		StartFacts:    startFacts,
		Evidence:      evidence,
		Compensations: compensations,
		Handling:      handling,
		Recoveries:    recoveries,
		Identities:    identities,
		Settlement:    settlement,
		Clock:         clock,
	})
	accounts, err := buildCustomerTrackingViewAttributions(db)
	if err != nil {
		return transactionalClaims{}, err
	}
	contracts, err := vepostgres.NewMultiTenantClaimEligibilityRules(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim contract ownership: %w", err)
	}
	catalogue, err := vepostgres.NewClaimTerms(db)
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim entry catalogue: %w", err)
	}
	entry, err := visibilityapp.NewClaimEntryHandler(visibilityapp.ClaimEntryDeps{
		Claims: handler, Accounts: accounts, Contracts: contracts, Catalogue: catalogue,
	})
	if err != nil {
		return transactionalClaims{}, fmt.Errorf("parcel-api: claim entry: %w", err)
	}
	return transactionalClaims{transactor: db.Transactor(), inner: handler, entry: entry, receipts: evidence}, nil
}

// transactionalClaimTerms 是索赔类型与索赔材料目录的登记口：查重名与写入在同一笔事务里。
type transactionalClaimTerms struct {
	transactor bentoapp.Transactor
	inner      *visibilityapp.ClaimTermHandler
}

func (terms transactionalClaimTerms) Register(
	ctx context.Context,
	command visibilityapp.RegisterClaimTermCommand,
) (veports.ClaimTerm, veports.ClaimTermSaveOutcome, error) {
	var (
		term    veports.ClaimTerm
		outcome veports.ClaimTermSaveOutcome
	)
	err := terms.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var err error
		term, outcome, err = terms.inner.Register(txCtx, command)
		return err
	})
	return term, outcome, err
}

func buildClaimTerms(db *bentopg.DB) (*vepostgres.ClaimTerms, transactionalClaimTerms, error) {
	terms, err := vepostgres.NewClaimTerms(db)
	if err != nil {
		return nil, transactionalClaimTerms{}, fmt.Errorf("parcel-api: claim terms: %w", err)
	}
	refs, err := veidentity.NewClaimTermRefs()
	if err != nil {
		return nil, transactionalClaimTerms{}, fmt.Errorf("parcel-api: claim term references: %w", err)
	}
	handler, err := visibilityapp.NewClaimTermHandler(terms, refs, systemClock{})
	if err != nil {
		return nil, transactionalClaimTerms{}, err
	}
	return terms, transactionalClaimTerms{transactor: db.Transactor(), inner: handler}, nil
}

// buildClaimStartFacts 装配首次索赔期限的起算时刻读面：签收与我方收到取 VE 自己已接受的事实，接单取 PS 委托的接受决定。
func buildClaimStartFacts(db *bentopg.DB) (veports.ClaimStartFactView, error) {
	facts, err := vepostgres.NewAcceptedFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: accepted facts: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	startFacts, err := veparcelshipment.NewClaimStartFacts(facts, requests)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: claim start facts: %w", err)
	}
	return startFacts, nil
}

// buildClaimEligibilityRules 装配资格规则读面：VE 自己的册（合同责任范围 + 申请人授权目录，多租户
// 形状）在下，PC 客户服务规则正文的三种期限与最低材料叠在上（ADR-0104 Consequences；适配器
// vepartycommercial.ClaimServiceRules）。
//
// 它们按哪一版规则读，由目标包裹所属委托接受时固定的商业解析回指决定（ADR-0136 决定一 / 二）：
// 回指由 PS 的委托仓储按（租户，包裹身份）答（它兼实现 PS 的回指读口），闭包由 PC 的解析库按
// （租户，回指）交回，正文经点读口。这里没有解析编排、没有时钟、没有键——VE 不自己解析商业依据，
// 选用时点已固定在闭包里；不在任何一处拿系统时间或默认范围顶一个键，那会把「租户还没登记」变成
// 一次有依据的解析。实例半边落在 PS 的解析键登记面（那一行的必需依据要含客户服务规则与客户合同，
// ADR-0136 决定三 / 四），VE 侧没有键登记面。机制接上而登记面尚未让闭包形成时，PS 那一头对每个
// 对象都答「没有」、这几维停在未登记——与本票之前键来源留 nil 的可观察行为一字不变（ADR-0136
// Consequences）。协作方缺一即装配失败（ADR-0079 决定八），没有可选的一半。
//
// 闭包采纳挂合同的那一版时，这几维经 PC 层次读口取合同版与继承底座两层、按行拼（ADR-0176 决定二）。底座随接受时
// 的闭包固定（ADR-0268 决定一），层次读口按闭包上那一版经同一只点读口读正文；商业权威（发布库之上的
// CommercialAuthority）只为没有底座一格的旧快照现选（决定三），与闭包回落层同一处选法读同一份权威，这里不另接
// 一条取底座的路。
func buildClaimEligibilityRules(db *bentopg.DB) (veports.EligibilityRuleView, error) {
	own, err := vepostgres.NewMultiTenantClaimEligibilityRules(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: claim eligibility rules: %w", err)
	}
	references, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: commercial resolutions: %w", err)
	}
	contents, err := pcpostgres.NewCustomerServiceRuleContents(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: customer service rule contents: %w", err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: commercial publications: %w", err)
	}
	authority, err := pcpostgres.NewCommercialAuthority(publications)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: commercial authority: %w", err)
	}
	layers, err := pcapplication.NewCustomerServiceRuleLayerReader(authority, contents)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: customer service rule layers: %w", err)
	}
	eligibility, err := vepartycommercial.NewClaimServiceRules(vepartycommercial.ClaimServiceRulesDeps{
		Rules:      own,
		References: references,
		Closures:   closures,
		Contents:   contents,
		Layers:     layers,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: claim service rules: %w", err)
	}
	return eligibility, nil
}
