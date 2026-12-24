package main

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psparty "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 生产装配的处置授权——付款检查没过、停在等处置的委托，这个范围一条授权都没登答`授权规则未配置`；只登了复核与拒绝
// 的答`不允许`，处置权不由那两种权蕴含；登了 `AUTHORIZED_DISPOSITION` × 产品等级的授予，处置落库，决定上的授权引用是那一版
// 规则。前两格什么也不落库。测试输入是合成数据，只记 `S`。
func TestTheProductionDispositionAssemblyNeedsItsOwnGrantAtTheProductLevel(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	version := awaitingDispositionOnRealAssembly(t, db)
	registerOperatorDecisionKey(t, db)
	disposition, err := buildDispositionOrchestration(db)
	if err != nil {
		t.Fatalf("装配授权处置编排：%v", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		t.Fatalf("构造委托仓储：%v", err)
	}
	command := submissionCommand(t)
	dispose := func() shipmentapp.DisposeShipmentRequestResult {
		t.Helper()
		result, err := disposition.Handle(t.Context(), shipmentapp.DisposeShipmentRequestCommand{
			Identity:          command.Identity,
			ShipmentRequestID: command.ShipmentRequestID,
			SubmissionVersion: version,
			Disposer:          mustValue(t, domain.NewDisposerReference, "syn-disposer-1"),
			Choice:            domain.DisposeByRejection,
			Reason:            mustValue(t, domain.NewDispositionReasonReference, "SYN-DISPOSITION-REASON-1"),
			Evidence:          mustValue(t, domain.NewDispositionEvidenceReference, "syn-disposition-evidence-1"),
		})
		if err != nil {
			t.Fatalf("处置：%v", err)
		}
		return result
	}
	stored := func() domain.ShipmentRequest {
		t.Helper()
		request, found, err := requests.FindBySourceIdentity(t.Context(), command.Identity)
		if err != nil || !found {
			t.Fatalf("读回委托：err=%v found=%v", err, found)
		}
		return request
	}
	untouched := func(when string) {
		t.Helper()
		request := stored()
		if _, recorded := request.AcceptanceDecisionTask().AuthorizedDisposition(); recorded || request.State() != domain.ShipmentRequestSubmitted {
			t.Fatalf("%s：库里 state = %q recorded=%v，没拿到授权的处置落了库", when, request.State(), recorded)
		}
	}

	if got := dispose().Outcome(); got != shipmentapp.AuthorizedDispositionAuthorityRulesNotConfigured {
		t.Fatalf("一条都没登时 outcome = %q，应为 AUTHORITY_RULES_NOT_CONFIGURED", got)
	}
	untouched("一条都没登")

	seedSYNGrant(t, db, pcdomain.ManualReviewAction, psparty.OperationDecisionHolderLevel, synOperatorDecisionScope, synOperatorReviewRuleObject)
	seedSYNGrant(t, db, pcdomain.ActiveRejectionAction, psparty.OperationDecisionHolderLevel, synOperatorDecisionScope, synOperatorRejectRuleObject)
	if got := dispose().Outcome(); got != shipmentapp.AuthorizedDispositionNotAuthorized {
		t.Fatalf("只登了复核与拒绝时 outcome = %q，应为 NOT_AUTHORIZED", got)
	}
	untouched("只登了复核与拒绝")

	const ruleObject = "SYN-OPERATOR-DISPOSITION-RULE-1"
	seedSYNGrant(t, db, pcdomain.AuthorizedDispositionAction, psparty.OperationDecisionHolderLevel, synOperatorDecisionScope, ruleObject)
	if got := dispose(); got.Outcome() != shipmentapp.AuthorizedDispositionRecorded || got.State() != domain.ShipmentRequestRejected {
		t.Fatalf("登了处置授予之后答 %q / %q，应为 RECORDED 的拒绝", got.Outcome(), got.State())
	}
	recorded, present := stored().AcceptanceDecisionTask().AuthorizedDisposition()
	if !present || recorded.Authority().String() != ruleObject+"/"+synReviewRuleVersion {
		t.Fatalf("落库的处置 present=%v 授权引用 %q，应为 %s/%s", present, recorded.Authority(), ruleObject, synReviewRuleVersion)
	}
}

// synRDispositionAuthorizer 是处置授权口替身：一律已授权并签发固定的合成授权引用。只证已授权之后那一段的
// 用例用它，不必先把授权册与接单依据登齐。
type synRDispositionAuthorizer struct{ t *testing.T }

func (double synRDispositionAuthorizer) AuthorizeDisposition(
	context.Context,
	psports.AuthorizedDispositionAuthorizationQuery,
) (psports.AuthorizedDispositionAuthorization, error) {
	double.t.Helper()
	return psports.AuthorizedDispositionAuthorization{
		Outcome:   psports.AuthorizationGranted,
		Authority: mustValue(double.t, domain.NewDispositionAuthorityReference, "SYN-DISPOSE-RULE-1/v1"),
	}, nil
}

// awaitingDispositionOnRealAssembly 把真提交装出的那份`已提交`委托停到`等待授权处置`并落库：经领域 Decide，适用组只有
// 接受前财务控制，那一项是`无法判定`+ 续办路径「授权处置」。走完整接受链停到这一格由 cmd/parcel-dispatch 的处置闭环
// 取证；这里要证的是处置口在真库上的答复，直接落等待态是取证捷径，不是生产路径。交回读回的当前提交版本。
func awaitingDispositionOnRealAssembly(t *testing.T, db *bentopg.DB) domain.SubmissionVersionID {
	t.Helper()
	version := submittedRequestOnRealAssembly(t, db)
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		t.Fatalf("构造委托仓储：%v", err)
	}
	command := submissionCommand(t)
	request, found, err := requests.FindBySourceIdentity(t.Context(), command.Identity)
	if err != nil || !found {
		t.Fatalf("读回委托：err=%v found=%v", err, found)
	}
	applicable, err := domain.NewApplicableCheckGroups(domain.PreAcceptanceFinancialControlCheck)
	if err != nil {
		t.Fatalf("new applicable check groups: %v", err)
	}
	basis, err := domain.NewCommercialBasisSnapshot(domain.CommercialBasisSnapshotSpec{
		ResolutionID: mustValue(t, domain.NewCommercialResolutionID, "SYN-RES-1"),
		RulePackage:  mustValue(t, domain.NewRulePackageReference, "SYN-RULES-1/v1"),
		ViewRevision: mustValue(t, domain.NewCommercialViewRevision, "SYN-VIEW-1"),
		Applicable:   applicable,
		ManualReview: domain.ManualReviewNotRequiredByRules,
	})
	if err != nil {
		t.Fatalf("new commercial basis snapshot: %v", err)
	}
	control, err := domain.NewUndeterminedAcceptanceCheck(
		domain.PreAcceptanceFinancialControlCheck,
		domain.DeclaredParcelID{},
		mustValue(t, domain.NewCheckReason, "SYN-CREDIT-CHECK-INSUFFICIENT"),
		domain.ResumeByAuthorizedDisposition,
	)
	if err != nil {
		t.Fatalf("形成等处置的校验：%v", err)
	}
	waiting, err := request.Decide(domain.AcceptanceDecisionSpec{
		DecisionID: mustValue(t, domain.NewAcceptanceDecisionID, "SYN-DECISION-1"),
		Checks:     []domain.AcceptanceCheck{control},
		Basis:      basis,
		DecidedAt:  time.Date(2026, 8, 21, 10, 30, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("decide: %v", err)
	}
	if path, present := waiting.AcceptanceDecisionTask().WaitingOn(); !present || path != domain.ResumeByAuthorizedDisposition {
		t.Fatalf("夹具 waitingOn = %q（present=%v），want AUTHORIZED_DISPOSITION", path, present)
	}
	err = db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		saved, err := requests.Save(txCtx, command.Identity, waiting)
		if err != nil {
			return err
		}
		if saved != psports.ShipmentRequestSaved {
			return fmt.Errorf("save outcome = %v", saved)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("落等待授权处置：%v", err)
	}
	return version
}

// Covers: 票 operator-channel/36 与 ADR-0132 决定二——`拒绝`去向经生产的操作者 Intake 与真库原样重放，答 200
// `TASK_ALREADY_CLOSED` 并回显决定种类与首份的实际决定方、结构化原因（处置`拒绝`形成的决定带主动拒绝留痕）。处置授权
// 只有授权器是合成替身，理由见 synRDispositionAuthorizer。测试输入是合成数据，只记 `S`。
func TestARejectionDispositionReplayEchoesTheFirstDeciderThroughTheOperatorIntake(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	version := awaitingDispositionOnRealAssembly(t, db)
	disposition, err := dispositionOrchestrationWith(db, synRDispositionAuthorizer{t: t})
	if err != nil {
		t.Fatalf("装配授权处置编排：%v", err)
	}
	views, err := pspostgres.NewShipmentRequestViews(db)
	if err != nil {
		t.Fatalf("构造委托查阅读口：%v", err)
	}
	command := submissionCommand(t)
	intake, err := shipmenthttp.NewOperatorDecisionIntake(
		channelOperatorAuthenticator{tenant: command.Identity.TenantID(), decision: shipmenthttp.OperatorDecisionAuthorizedDisposition},
		views, unwiredDecisionTargets{})
	if err != nil {
		t.Fatalf("构造操作者 Intake：%v", err)
	}
	endpoint := shipmenthttp.NewDisposeShipmentRequestEndpoint(intake, disposition)
	const path = "/shipment-requests/authorized-dispositions"
	body := `{"shipmentRequestId": "` + command.ShipmentRequestID.String() + `", "submissionVersionId": "` + version.String() +
		`", "choice": "REJECT", "reason": "SYN-DISPOSITION-REASON-1"}`

	if status, first := postDecision(t, endpoint, path, "SYN-OPERATOR-01", body); status != http.StatusCreated || first.Outcome != "RECORDED" {
		t.Fatalf("首次处置答 %d %+v，want 201 RECORDED", status, first)
	}
	status, replay := postDecision(t, endpoint, path, "SYN-OPERATOR-01", body)
	if status != http.StatusOK || replay.Outcome != "TASK_ALREADY_CLOSED" || replay.DecisionKind != "REJECTED" {
		t.Fatalf("重放答 %d %+v，want 200 TASK_ALREADY_CLOSED REJECTED", status, replay)
	}
	if replay.Decider != synFirstDecider || replay.RejectionReason != "SYN-DISPOSITION-REASON-1" {
		t.Fatalf("重放回显决定方 %q 原因 %q，want %q / SYN-DISPOSITION-REASON-1", replay.Decider, replay.RejectionReason, synFirstDecider)
	}
}
