package main

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pscommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证面单渠道写链的组合根（票 label-channel/28 判据 4）：生产装配下链在择优那一格如实停在
// 「未配置」，不建立交易、不写决定记录；把缝配上合成替身后，择优落定 → 翻译 → Establish → 发往渠道答未配置、停在出向缝
// → 手工 Submit，每个停点断言到具名错误或结果格。测试输入全是隔离合成，只记 `S`，不进生产装配。

var labelChannelSelectionAt = time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC)

func labelChannelTestDB(t *testing.T) *bentopg.DB {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	return db
}

func labelChannelCommand(t *testing.T, tenant, transaction string) shipmentapp.EstablishSelectedLabelTransactionCommand {
	t.Helper()
	return shipmentapp.EstablishSelectedLabelTransactionCommand{
		Tenant:        mustValue(t, shipmentdomain.NewTenantID, tenant),
		TransactionID: mustValue(t, shipmentdomain.NewLabelTransactionID, transaction),
		CoveredParcels: []shipmentdomain.DeclaredParcelID{
			mustValue(t, shipmentdomain.NewDeclaredParcelID, "SYN-PARCEL-LC28-1"),
		},
		Selection: shipmentports.ChannelSelectionQuery{
			Tenant:  mustValue(t, shipmentdomain.NewTenantID, tenant),
			Scope:   mustValue(t, shipmentdomain.NewCommercialScopeReference, "SYN-SCOPE-LC28"),
			Mapping: mustValue(t, shipmentdomain.NewProductChannelMappingReference, "SYN-MAPPING-LC28"),
			At:      labelChannelSelectionAt,
		},
	}
}

// Covers: 判据 4 前半——这个商业范围没登渠道择优取数时链在择优装配那一格停在「未配置」：错误既是前置步的择优段标，又是装配适配器
// 具名的 ErrChannelConstraintNotConfigured（约束先问、先停）；库里没有决定记录、没有交易。
func TestTheProductionLabelChannelChainStopsHonestlyAtTheUnconfiguredSources(t *testing.T) {
	db := labelChannelTestDB(t)
	chain, err := buildLabelChannelOrchestration(db)
	if err != nil {
		t.Fatalf("装配面单渠道链：%v", err)
	}
	command := labelChannelCommand(t, "SYN-TENANT-LC28-UNCONFIGURED", "SYN-LT-LC28-1")

	_, err = chain.Flow.Establish(t.Context(), command)
	if !errors.Is(err, shipmentapp.ErrChannelSelectionStopped) || !errors.Is(err, pscommercial.ErrChannelConstraintNotConfigured) {
		t.Fatalf("error = %v, want 择优段标 + ErrChannelConstraintNotConfigured", err)
	}
	assertNoDecisionAndNoTransaction(t, db, command)
}

// Covers: 判据 4 后半——缝配上合成替身：择优落定（决定记录 SELECTED 落库）→ 翻译 → Establish（交易 ESTABLISHED 落库）
// → 渠道账号没登渠道端点时「发往渠道」答未配置、交易不动（ADR-0090 决定五：未配置即不得发起）→ 手工 Submit（SUBMITTED）；
// 以及两个中途停点——翻译停下时决定记录仍在、交易不建立；并列冲突记 TIED、不建立。
func TestTheLabelChannelChainWalksToTheOutboundSeamOnceTheSeamsAreConfigured(t *testing.T) {
	db := labelChannelTestDB(t)
	tenant := "SYN-TENANT-LC28"
	winner := pricedChannelCandidate(t, "SYN-CAND-LC28-A", "9.00", "SYN-EVAL-LC28-A")
	winner, err := winner.WithRate(mustValue(t, shipmentdomain.NewChannelRateReference, "SYN-BUY-PLAN-LC28/v1"))
	if err != nil {
		t.Fatalf("赢家带费率：%v", err)
	}
	runnerUp := pricedChannelCandidate(t, "SYN-CAND-LC28-B", "12.00", "SYN-EVAL-LC28-B")
	basis := labelChannelBasis(t)

	t.Run("selected → translated → established → outbound unconfigured → submitted by hand", func(t *testing.T) {
		chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
			Assembly:   labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{winner.Candidate(), runnerUp.Candidate()}},
			Costs:      labelChannelCostsDouble{costs: []shipmentdomain.ChannelCandidateCost{winner, runnerUp}},
			Translator: labelChannelTranslatorDouble{basis: basis},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		command := labelChannelCommand(t, tenant, "SYN-LT-LC28-WALK")

		result, err := chain.Flow.Establish(t.Context(), command)
		if err != nil {
			t.Fatalf("前置步：%v", err)
		}
		if result.Outcome() != shipmentapp.SelectedLabelTransactionEstablished {
			t.Fatalf("outcome = %q, want ESTABLISHED", result.Outcome())
		}
		if selected, present := result.Selected(); !present || selected.Candidate() != winner.Candidate() {
			t.Fatalf("选中 = %v/%v，want %s", selected, present, winner.Candidate())
		}
		establishment, present := result.Establishment()
		if !present || establishment.Outcome() != shipmentapp.LabelTransactionApplied {
			t.Fatalf("建立 = %v/%v，want APPLIED", establishment.Outcome(), present)
		}
		decisions := decisionsFor(t, db, command)
		if len(decisions) != 1 || decisions[0].Conclusion() != shipmentdomain.ChannelSelectionConcludedSelected {
			t.Fatalf("决定记录 = %d 条 / %v，want 一条 SELECTED", len(decisions), conclusionsOf(decisions))
		}
		stored := transactionFor(t, db, command)
		if stored.State() != shipmentdomain.LabelTransactionEstablished || stored.Rate() != basis.Rate() {
			t.Fatalf("库里的交易 state = %q rate = %q，want ESTABLISHED / 择优结果里的费率", stored.State(), stored.Rate())
		}

		dispatched, err := chain.Channel.Dispatch(t.Context(), shipmentapp.DispatchLabelToChannelCommand{
			Tenant: command.Tenant, TransactionID: command.TransactionID,
		})
		if err != nil || dispatched.Outcome() != shipmentapp.LabelDispatchChannelNotConfigured {
			t.Fatalf("发往渠道 = %v / %v，want CHANNEL_NOT_CONFIGURED——链停在出向缝", dispatched.Outcome(), err)
		}
		if transactionFor(t, db, command).State() != shipmentdomain.LabelTransactionEstablished {
			t.Fatal("未配置的发往渠道动了交易状态")
		}

		submitted, err := chain.Transactions.SubmitToChannel(t.Context(), shipmentapp.SubmitLabelTransactionCommand{
			Tenant: command.Tenant, TransactionID: command.TransactionID,
		})
		if err != nil || submitted.Outcome() != shipmentapp.LabelTransactionApplied {
			t.Fatalf("提交渠道 = %v / %v，want APPLIED", submitted.Outcome(), err)
		}
		if transactionFor(t, db, command).State() != shipmentdomain.LabelTransactionSubmitted {
			t.Fatal("提交渠道没落库成 SUBMITTED")
		}
	})

	// Covers: 票 35 完成判据 2（裁决 1 取甲）——同 TransactionID 调两次 Flow.Establish：第二次交易已在，直接答重放
	// （建立结果 ALREADY_APPLIED、既有交易带回、这一次没有择优所以选中候选缺席），决定册仍只一条 SELECTED；
	// 真库钉的是「一笔交易一条 SELECTED」，那正是 lc/28 评审 ③ 点名对不上账的那一格。
	t.Run("a replay of the same transaction leaves a single SELECTED decision", func(t *testing.T) {
		chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
			Assembly:   labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{winner.Candidate(), runnerUp.Candidate()}},
			Costs:      labelChannelCostsDouble{costs: []shipmentdomain.ChannelCandidateCost{winner, runnerUp}},
			Translator: labelChannelTranslatorDouble{basis: basis},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		command := labelChannelCommand(t, tenant+"-REPLAY", "SYN-LT-LC35-REPLAY")

		first, err := chain.Flow.Establish(t.Context(), command)
		if err != nil || first.Outcome() != shipmentapp.SelectedLabelTransactionEstablished {
			t.Fatalf("首次 = %q / %v，want ESTABLISHED", first.Outcome(), err)
		}
		replay, err := chain.Flow.Establish(t.Context(), command)
		if err != nil || replay.Outcome() != shipmentapp.SelectedLabelTransactionEstablished {
			t.Fatalf("重放 = %q / %v，want ESTABLISHED（建立步的现名）", replay.Outcome(), err)
		}
		establishment, present := replay.Establishment()
		if !present || establishment.Outcome() != shipmentapp.LabelTransactionAlreadyApplied {
			t.Fatalf("重放的建立结果 = %v/%v，want ALREADY_APPLIED", establishment.Outcome(), present)
		}
		if replayed, ok := establishment.Transaction(); !ok || replayed.ID() != command.TransactionID {
			t.Fatal("重放没带回既有那一笔")
		}
		if _, present := replay.Selected(); present {
			t.Fatal("重放时没有这一次的择优，选中候选该缺席")
		}
		decisions := decisionsFor(t, db, command)
		if len(decisions) != 1 || decisions[0].Conclusion() != shipmentdomain.ChannelSelectionConcludedSelected {
			t.Fatalf("重放后决定记录 = %d 条 / %v，want 仍是一条 SELECTED", len(decisions), conclusionsOf(decisions))
		}
	})

	t.Run("a translation stop keeps the decision and establishes nothing", func(t *testing.T) {
		refused := errors.New("synthetic: acceptance resolution source not configured")
		chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
			Assembly:   labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{winner.Candidate()}},
			Costs:      labelChannelCostsDouble{costs: []shipmentdomain.ChannelCandidateCost{winner}},
			Translator: labelChannelTranslatorDouble{err: refused},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		command := labelChannelCommand(t, tenant+"-TRANSLATION", "SYN-LT-LC28-T")

		_, err = chain.Flow.Establish(t.Context(), command)
		if !errors.Is(err, shipmentapp.ErrChannelBasisTranslationStopped) || !errors.Is(err, refused) {
			t.Fatalf("error = %v, want 翻译段标 + 成因", err)
		}
		if decisions := decisionsFor(t, db, command); len(decisions) != 1 {
			t.Fatalf("翻译停下应保留择优留痕：决定记录 %d 条", len(decisions))
		}
		if _, found := findTransaction(t, db, command); found {
			t.Fatal("翻译停下还建立了交易")
		}
	})

	t.Run("a tie is recorded and establishes nothing", func(t *testing.T) {
		tiedA := pricedChannelCandidate(t, "SYN-CAND-LC28-T1", "10.00", "SYN-EVAL-LC28-T1")
		tiedB := pricedChannelCandidate(t, "SYN-CAND-LC28-T2", "10.00", "SYN-EVAL-LC28-T2")
		chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
			Assembly:   labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{tiedA.Candidate(), tiedB.Candidate()}},
			Costs:      labelChannelCostsDouble{costs: []shipmentdomain.ChannelCandidateCost{tiedA, tiedB}},
			Translator: labelChannelTranslatorDouble{basis: basis},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		command := labelChannelCommand(t, tenant+"-TIED", "SYN-LT-LC28-TIED")

		result, err := chain.Flow.Establish(t.Context(), command)
		if err != nil || result.Outcome() != shipmentapp.ChannelSelectionTied {
			t.Fatalf("outcome = %q / %v，want SELECTION_TIED", result.Outcome(), err)
		}
		decisions := decisionsFor(t, db, command)
		if len(decisions) != 1 || decisions[0].Conclusion() != shipmentdomain.ChannelSelectionConcludedTied {
			t.Fatalf("决定记录 = %d 条 / %v，want 一条 TIED", len(decisions), conclusionsOf(decisions))
		}
		if _, found := findTransaction(t, db, command); found {
			t.Fatal("并列冲突还建立了交易")
		}
	})
}

func assertNoDecisionAndNoTransaction(t *testing.T, db *bentopg.DB, command shipmentapp.EstablishSelectedLabelTransactionCommand) {
	t.Helper()
	if decisions := decisionsFor(t, db, command); len(decisions) != 0 {
		t.Fatalf("未配置停点写了决定记录：%d 条", len(decisions))
	}
	if _, found := findTransaction(t, db, command); found {
		t.Fatal("未配置停点建立了交易")
	}
}

func decisionsFor(t *testing.T, db *bentopg.DB, command shipmentapp.EstablishSelectedLabelTransactionCommand) []shipmentdomain.ChannelSelectionDecision {
	t.Helper()
	registry, err := pspostgres.NewChannelSelectionDecisions(db)
	if err != nil {
		t.Fatalf("构造决定登记册：%v", err)
	}
	subject, err := shipmentdomain.NewChannelSelectionSubject(command.Selection.Scope, command.Selection.Mapping)
	if err != nil {
		t.Fatalf("造对象引用：%v", err)
	}
	decisions, err := registry.ListBySubject(t.Context(), command.Tenant, subject)
	if err != nil {
		t.Fatalf("读决定记录：%v", err)
	}
	return decisions
}

func conclusionsOf(decisions []shipmentdomain.ChannelSelectionDecision) []string {
	conclusions := make([]string, 0, len(decisions))
	for _, decision := range decisions {
		conclusions = append(conclusions, decision.Conclusion().String())
	}
	return conclusions
}

func findTransaction(t *testing.T, db *bentopg.DB, command shipmentapp.EstablishSelectedLabelTransactionCommand) (shipmentdomain.LabelTransaction, bool) {
	t.Helper()
	repository, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		t.Fatalf("构造交易仓储：%v", err)
	}
	transaction, found, err := repository.FindByID(t.Context(), command.Tenant, command.TransactionID)
	if err != nil {
		t.Fatalf("读交易：%v", err)
	}
	return transaction, found
}

func transactionFor(t *testing.T, db *bentopg.DB, command shipmentapp.EstablishSelectedLabelTransactionCommand) shipmentdomain.LabelTransaction {
	t.Helper()
	transaction, found := findTransaction(t, db, command)
	if !found {
		t.Fatalf("交易 %s 没落库", command.TransactionID)
	}
	return transaction
}

func labelChannelBasis(t *testing.T) shipmentdomain.SelectedChannelBasis {
	t.Helper()
	basis, err := shipmentdomain.NewSelectedChannelBasis(shipmentdomain.SelectedChannelBasisSpec{
		Candidate:              mustValue(t, shipmentdomain.NewChannelCandidateID, "SYN-CAND-LC28-A"),
		ChannelAccount:         mustValue(t, shipmentdomain.NewChannelAccountReference, "SYN-ACCT-LC28"),
		AccountHolder:          mustValue(t, shipmentdomain.NewChannelAccountHolderReference, "SYN-HOLDER-LC28"),
		ServiceProvider:        mustValue(t, shipmentdomain.NewChannelServiceProviderReference, "SYN-PROVIDER-LC28"),
		SettlementCounterparty: mustValue(t, shipmentdomain.NewSettlementCounterpartyReference, "SYN-COUNTERPARTY-LC28"),
		Contract:               mustValue(t, shipmentdomain.NewChannelContractReference, "SYN-CONTRACT-LC28"),
		Rate:                   mustValue(t, shipmentdomain.NewChannelRateReference, "SYN-BUY-PLAN-LC28/v1"),
		ResponsibilityBasis:    mustValue(t, shipmentdomain.NewResponsibilityBasisSnapshotReference, "SYN-RESOLUTION-LC28"),
	})
	if err != nil {
		t.Fatalf("造择优结果：%v", err)
	}
	return basis
}

// 端口级合成替身：只给测试用（labelChannelSeams 头注），不进生产装配。

type labelChannelAssemblyDouble struct {
	candidates []shipmentdomain.ChannelCandidateID
}

func (double labelChannelAssemblyDouble) AssembleChannelCandidates(
	context.Context, shipmentports.ChannelSelectionQuery,
) ([]shipmentdomain.ChannelCandidateID, error) {
	return double.candidates, nil
}

type labelChannelCostsDouble struct {
	costs []shipmentdomain.ChannelCandidateCost
}

func (double labelChannelCostsDouble) ChannelCandidateCosts(
	context.Context, shipmentports.ChannelSelectionQuery, []shipmentdomain.ChannelCandidateID,
) ([]shipmentdomain.ChannelCandidateCost, error) {
	return double.costs, nil
}

type labelChannelTranslatorDouble struct {
	basis shipmentdomain.SelectedChannelBasis
	err   error
}

// Covers: 生产装配把接受时解析回指直接装上。账号与协议的选法配上之后，翻译读到已接受决定上的解析，
// 停在授权登记册取不到那一条——不是「源没装」，也不是「回指未形成」。
func TestProductionAssemblyReadsTheAcceptedDecisionResolution(t *testing.T) {
	db := labelChannelTestDB(t)
	identity, parcel := saveAcceptedLabelChannelRequest(t, db)
	winner := pricedChannelCandidate(t, "SYN-CAND-LC-RES", "9.00", "SYN-EVAL-LC-RES")
	winner, err := winner.WithRate(mustValue(t, shipmentdomain.NewChannelRateReference, "SYN-BUY-PLAN-LC-RES/v1"))
	if err != nil {
		t.Fatalf("赢家带费率：%v", err)
	}
	pcTenant := mustValue(t, pcdomain.NewTenantID, "SYN-TENANT-LC-RES")
	pcScope := mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-SCOPE-LC-RES")
	agreement := effectiveCommercialShell(t, pcTenant, pcdomain.SupplierAgreementObject, "SYN-AGREE-LC-RES", pcScope)

	chain, err := buildLabelChannelOrchestrationWith(db, labelChannelSeams{
		labelChannelSources: labelChannelSources{
			Accounts: labelChannelAccountDouble{selection: pscommercial.ChannelAccountUseSelection{
				Authorization: mustValue(t, pcdomain.NewChannelAccountUseAuthorizationID, "SYN-AUTH-LC-RES"),
				Grantee:       mustValue(t, pcdomain.NewPartyID, "SYN-PARTY-LC-RES"),
			}},
			Agreements: labelChannelAgreementDouble{version: agreement},
		},
		Assembly: labelChannelAssemblyDouble{candidates: []shipmentdomain.ChannelCandidateID{winner.Candidate()}},
		Costs:    labelChannelCostsDouble{costs: []shipmentdomain.ChannelCandidateCost{winner}},
	})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	command := labelChannelCommand(t, "SYN-TENANT-LC-RES", "SYN-LT-LC-RES")
	command.Selection.Shipment = identity
	command.Selection.Parcel = parcel

	_, err = chain.Flow.Establish(t.Context(), command)
	if errors.Is(err, pscommercial.ErrAcceptanceResolutionNotConfigured) || errors.Is(err, pscommercial.ErrAcceptanceResolutionNotFormed) {
		t.Fatalf("回指没从接受决定上读到：%v", err)
	}
	if !errors.Is(err, pscommercial.ErrChannelAccountUseNotRegistered) {
		t.Fatalf("error = %v，want 授权登记册取不到——解析已经读过", err)
	}
}

func saveAcceptedLabelChannelRequest(t *testing.T, db *bentopg.DB) (shipmentdomain.SourceIdentity, shipmentdomain.DeclaredParcelID) {
	t.Helper()
	return saveAcceptedLabelChannelRequestFor(t, db, "SYN-TENANT-LC-RES", nil)
}

// saveAcceptedLabelChannelRequestFor 在给定租户下种一份真接受的委托：成员是 SYN-PARCEL-LC-RES 加 extraParcels；shape 非 nil
// 时在建单输入上多带几段（成员画像、地址要素）——出向编排的面单内容就从这几段读。
func saveAcceptedLabelChannelRequestFor(
	t *testing.T,
	db *bentopg.DB,
	tenant string,
	shape func(*shipmentdomain.SubmitShipmentRequestSpec),
	extraParcels ...string,
) (shipmentdomain.SourceIdentity, shipmentdomain.DeclaredParcelID) {
	t.Helper()
	identity, err := shipmentdomain.NewSourceIdentity(
		mustValue(t, shipmentdomain.NewTenantID, tenant),
		mustValue(t, shipmentdomain.NewCustomerAccountID, "SYN-CUSTOMER-LC-RES"),
		mustValue(t, shipmentdomain.NewSource, "portal"),
		mustValue(t, shipmentdomain.NewSourceRequestKey, "SYN-KEY-LC-RES"),
	)
	if err != nil {
		t.Fatalf("来源身份：%v", err)
	}
	parcel := mustValue(t, shipmentdomain.NewDeclaredParcelID, "SYN-PARCEL-LC-RES")
	members := []shipmentdomain.DeclaredParcelID{parcel}
	for _, extra := range extraParcels {
		members = append(members, mustValue(t, shipmentdomain.NewDeclaredParcelID, extra))
	}
	scope, err := shipmentdomain.NewAdmissionScope(
		mustValue(t, shipmentdomain.NewAdmissionScopeReference, "SYN-SCOPE-REF-LC-RES"),
		mustValue(t, shipmentdomain.NewAdmissionScopeDigest, "SYN-SCOPE-LC-RES"),
	)
	if err != nil {
		t.Fatalf("准入范围：%v", err)
	}
	validity, err := shipmentdomain.NewOwnershipValidityInterval(
		labelChannelSelectionAt.Add(-24*time.Hour),
		labelChannelSelectionAt.Add(24*time.Hour),
	)
	if err != nil {
		t.Fatalf("有效区间：%v", err)
	}
	ownership, err := shipmentdomain.NewProductionOwnershipDecision(shipmentdomain.ProductionOwnershipDecisionSpec{
		DecisionID:       mustValue(t, shipmentdomain.NewProductionOwnershipDecisionID, "SYN-OWN-LC-RES"),
		Scope:            scope,
		Authority:        shipmentdomain.ProductionAuthorityIDPParcel,
		AdmissionControl: shipmentdomain.AdmissionControlOpen,
		RuleVersion:      mustValue(t, shipmentdomain.NewProductionOwnershipRuleVersion, "SYN-RULE-LC-RES"),
		AsOf:             labelChannelSelectionAt,
		Validity:         validity,
		Revision:         mustValue(t, shipmentdomain.NewProductionOwnershipRevision, "SYN-REV-LC-RES"),
		DecisionAt:       labelChannelSelectionAt,
	})
	if err != nil {
		t.Fatalf("归属决定：%v", err)
	}
	gate, err := shipmentdomain.EvaluateFutureSubmissionGate(
		ownership, scope.Digest(),
		mustValue(t, shipmentdomain.NewProductionOwnershipRevision, "SYN-REV-LC-RES"), labelChannelSelectionAt)
	if err != nil {
		t.Fatalf("建单门禁：%v", err)
	}
	fingerprint, err := shipmentdomain.NewSourceSubmissionFingerprint(
		identity,
		mustValue(t, shipmentdomain.NewPayloadDigest, "syn-lc-res-digest"),
		labelChannelSelectionAt.Add(-time.Hour),
		labelChannelSelectionAt.Add(-time.Hour+time.Second),
	)
	if err != nil {
		t.Fatalf("来源指纹：%v", err)
	}
	candidate, err := shipmentdomain.NewSubmissionCandidate(
		fingerprint,
		mustValue(t, shipmentdomain.NewSubmissionBatchID, "SYN-BATCH-LC-RES"),
		mustValue(t, shipmentdomain.NewShipmentRequestID, "SYN-REQUEST-LC-RES"),
		members,
	)
	if err != nil {
		t.Fatalf("提交候选：%v", err)
	}
	spec := shipmentdomain.SubmitShipmentRequestSpec{
		Candidate:   candidate,
		Gate:        gate,
		VersionID:   mustValue(t, shipmentdomain.NewSubmissionVersionID, "SYN-VERSION-LC-RES"),
		TaskID:      mustValue(t, shipmentdomain.NewAcceptanceDecisionTaskID, "SYN-TASK-LC-RES"),
		SubmittedAt: labelChannelSelectionAt,
	}
	if shape != nil {
		shape(&spec)
	}
	request, err := shipmentdomain.SubmitShipmentRequest(spec)
	if err != nil {
		t.Fatalf("建单：%v", err)
	}
	applicable, err := shipmentdomain.NewApplicableCheckGroups(shipmentdomain.NetworkReachabilityCheck)
	if err != nil {
		t.Fatalf("适用校验组：%v", err)
	}
	basis, err := shipmentdomain.NewCommercialBasisSnapshot(shipmentdomain.CommercialBasisSnapshotSpec{
		ResolutionID: mustValue(t, shipmentdomain.NewCommercialResolutionID, "SYN-RES-LC-RES"),
		RulePackage:  mustValue(t, shipmentdomain.NewRulePackageReference, "SYN-RULES-LC-RES/v1"),
		ViewRevision: mustValue(t, shipmentdomain.NewCommercialViewRevision, "SYN-VIEW-LC-RES"),
		Applicable:   applicable,
		ManualReview: shipmentdomain.ManualReviewNotRequiredByRules,
	})
	if err != nil {
		t.Fatalf("商业依据：%v", err)
	}
	checks := make([]shipmentdomain.AcceptanceCheck, 0, len(members))
	for _, member := range members {
		check, err := shipmentdomain.NewAcceptanceCheck(shipmentdomain.NetworkReachabilityCheck, member, shipmentdomain.CheckPassed, shipmentdomain.CheckReason{})
		if err != nil {
			t.Fatalf("接受校验：%v", err)
		}
		checks = append(checks, check)
	}
	repository, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		t.Fatalf("构造委托仓储：%v", err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		inserted, insertErr := repository.Insert(txCtx, identity, request)
		if insertErr != nil {
			return insertErr
		}
		if inserted != shipmentports.ShipmentRequestInserted {
			return errors.New("insert outcome")
		}
		return nil
	}); err != nil {
		t.Fatalf("种单：%v", err)
	}
	loaded, found, err := repository.FindBySourceIdentity(t.Context(), identity)
	if err != nil || !found {
		t.Fatalf("取回委托：err=%v found=%v", err, found)
	}
	accepted, err := loaded.Decide(shipmentdomain.AcceptanceDecisionSpec{
		DecisionID: mustValue(t, shipmentdomain.NewAcceptanceDecisionID, "SYN-ACCEPT-LC-RES"),
		Checks:     checks,
		Basis:      basis,
		DecidedAt:  labelChannelSelectionAt.Add(time.Hour),
	})
	if err != nil {
		t.Fatalf("形成接受：%v", err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		saved, saveErr := repository.Save(txCtx, identity, accepted)
		if saveErr != nil {
			return saveErr
		}
		if saved != shipmentports.ShipmentRequestSaved {
			return errors.New("save outcome")
		}
		return nil
	}); err != nil {
		t.Fatalf("存已接受的委托：%v", err)
	}
	return identity, parcel
}

type labelChannelAccountDouble struct {
	selection pscommercial.ChannelAccountUseSelection
}

func (double labelChannelAccountDouble) AuthorizationFor(
	context.Context, shipmentports.ChannelSelectionQuery, shipmentdomain.ChannelCandidateID,
) (pscommercial.ChannelAccountUseSelection, bool, error) {
	return double.selection, true, nil
}

type labelChannelAgreementDouble struct {
	version pcdomain.CommercialVersion
}

func (double labelChannelAgreementDouble) AgreementFor(
	context.Context, shipmentports.ChannelSelectionQuery, shipmentdomain.ChannelCandidateID,
) (pcdomain.CommercialVersion, bool, error) {
	return double.version, true, nil
}

func (double labelChannelTranslatorDouble) TranslateSelectedCandidate(
	context.Context, shipmentports.ChannelSelectionQuery, shipmentdomain.SelectedChannelCandidate,
) (shipmentdomain.SelectedChannelBasis, error) {
	return double.basis, double.err
}
