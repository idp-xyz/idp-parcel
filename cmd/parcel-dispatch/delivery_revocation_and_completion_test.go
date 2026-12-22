package main

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/postgres/outbox"

	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件对真实 PostgreSQL 经生产 wireDispatcher 证签收撤销那条链，以及撤销之后处置收尾：签收形成终局 → 运输撤销签收 → 终局失效、对客退回
// 未终局 → 定退运并登记退到 → 包裹以退件完成重新到终局。终局规则按真声明种进规则包，不用替身。

// declareSYNFinalRules 给接受时采用的规则包种终局声明。规则包没有内容时照样可以种：声明只认规则包版本。
func declareSYNFinalRules(t *testing.T, fixture *synVerticalFixture, outcomes ...string) {
	t.Helper()
	seedSYNPCEligibility(t, fixture)
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		executor, err := fixture.db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		if _, err := executor.Exec(txCtx,
			`INSERT INTO party_commercial.final_rule_content (tenant_id, object_kind, object_id, version_label)
			 SELECT tenant_id, object_kind, object_id, version_label FROM party_commercial.intake_qualification_content
			 ON CONFLICT DO NOTHING`); err != nil {
			return err
		}
		for _, outcome := range outcomes {
			if _, err := executor.Exec(txCtx,
				`INSERT INTO party_commercial.final_rule_declaration (tenant_id, object_kind, object_id, version_label, outcome, final_kind)
				 SELECT tenant_id, object_kind, object_id, version_label, $1, 'SYN-FINAL-' || $1 FROM party_commercial.final_rule_content`, outcome); err != nil {
				return err
			}
		}
		return nil
	})
}

func (fixture *synVerticalFixture) currentFinalKind(t *testing.T) string {
	t.Helper()
	finals, err := pspostgres.NewFinalOutcomes(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	record, found, err := finals.FindCurrentFinal(t.Context(), fixture.identity.TenantID(), mustPS(t, psdomain.NewDeclaredParcelID, effectiveDeliveryObject))
	if err != nil {
		t.Fatal(err)
	}
	if !found {
		return ""
	}
	return record.Key.Kind.String()
}

// currentFactKinds 是这件包裹当前投影里各事实的类型。
func (fixture *synVerticalFixture) currentFactKinds(t *testing.T) (map[string]int, bool) {
	t.Helper()
	projections, err := vepostgres.NewProjections(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	projection, found, err := projections.FindCurrent(t.Context(),
		mustVE(t, vedomain.NewTenantID, fixture.identity.TenantID().String()),
		mustVE(t, vedomain.NewTrackedParcelReference, effectiveDeliveryObject))
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]int{}
	if !found {
		return kinds, false
	}
	for _, entry := range projection.Entries() {
		kinds[entry.Fact().Kind().String()]++
	}
	return kinds, projection.CarriesCustomerServiceFinal()
}

func (fixture *synVerticalFixture) revokeDelivery(t *testing.T, version string, revokedAt time.Time) tfapp.RevokeEffectiveDeliveryResult {
	t.Helper()
	deliveries, err := tfpostgres.NewEffectiveDeliveries(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	store, err := outbox.NewStore(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := tfpostgres.NewOutboxEffectiveDeliveryHandoff(fixture.db, store, systemClock{})
	if err != nil {
		t.Fatal(err)
	}
	handler, err := tfapp.NewRevokeEffectiveDeliveryHandler(tfapp.RevokeEffectiveDeliveryDeps{
		Deliveries: deliveries, Revocations: deliveries, Downstream: handoff, Clock: systemClock{},
	})
	if err != nil {
		t.Fatal(err)
	}
	var result tfapp.RevokeEffectiveDeliveryResult
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		var handleErr error
		result, handleErr = handler.Handle(txCtx, tfapp.RevokeEffectiveDeliveryCommand{
			TenantID: mustTF(t, tfdomain.NewTenantID, fixture.identity.TenantID().String()),
			Attempt:  effectiveDeliveryAttempt, Object: effectiveDeliveryObject, Version: version,
			RevokedAt: revokedAt, Reason: "SYN-RECIPIENT-DENIES", Original: "SYN-DISPUTE-01", RevokedBy: "SYN-OPERATOR-01",
		})
		return handleErr
	})
	return result
}

// arriveAtADeliveredFinal 带包裹走到「签收形成终局、对客已终局」。
func arriveAtADeliveredFinal(t *testing.T, outcomes ...string) *synVerticalFixture {
	t.Helper()
	fixture := acceptedSYNFixture(t)
	declareSYNFinalRules(t, fixture, append([]string{"EFFECTIVE_DELIVERY"}, outcomes...)...)
	recordRegisteredEffectiveDelivery(t, fixture)
	fixture.beatUntil(t, "签收形成终局并进投影", func() bool {
		_, final := fixture.currentFactKinds(t)
		return final && fixture.currentFinalKind(t) == "EFFECTIVE_DELIVERY"
	})
	return fixture
}

// Covers: 签收撤销的整条链。依据它的终局失效但那一版留在账上，投影里妥投与终局都退出当前有效集；重放撤销不多一笔、不多一封信。
func TestRevokingADeliveryTakesItsFinalOutOfForceEverywhere(t *testing.T) {
	fixture := arriveAtADeliveredFinal(t)

	if moved := fixture.revokeDelivery(t, "SYN-DELIVERY-V9", time.Now()); moved.Outcome() != tfapp.DeliveryRevocationVersionMoved {
		t.Fatalf("指名别的版本撤销 = %s, want 版本已变", moved.Outcome())
	}
	if early := fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now().Add(-time.Hour)); early.Outcome() != tfapp.DeliveryRevocationTimeNotAccepted {
		t.Fatalf("早于签收的撤销 = %s, want 时间不收", early.Outcome())
	}
	if revoked := fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now()); revoked.Outcome() != tfapp.DeliveryRevocationRecorded {
		t.Fatalf("撤销 = %s", revoked.Outcome())
	}
	if again := fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now()); again.Outcome() != tfapp.DeliveryAlreadyRevoked {
		t.Fatalf("再撤一次 = %s, want 已撤销过", again.Outcome())
	}
	fixture.beatUntil(t, "终局失效并退出投影", func() bool {
		kinds, final := fixture.currentFactKinds(t)
		return !final && kinds["final-outcome-revoked"] == 1 && fixture.currentFinalKind(t) == ""
	})
	kinds, _ := fixture.currentFactKinds(t)
	if kinds["effective-delivery"] != 0 || kinds["final-outcome-adopted"] != 0 || kinds["effective-delivery-revoked"] != 1 {
		t.Fatalf("撤销之后的当前投影 = %v, want 妥投与终局都被取代", kinds)
	}
	if n := fixture.countSQL(t, `SELECT count(*) FROM parcel_shipment.final_outcome WHERE finalized`); n != 1 {
		t.Fatalf("终局账上 %d 份已采用终局, want 原来那一份留着", n)
	}
	if n := fixture.countOutboxOfType(t, "transport-fulfillment.effective-delivery.revoked"); n != 1 {
		t.Fatalf("撤销信封 %d 封, want 1", n)
	}
}

// Covers: 处置收尾。签收还在时登记退到答`终局成立`、不留不采用记录；撤销签收之后同一笔登记进得来，包裹以退件完成到终局，登记留痕指回处置
// 版本；原样重登答已登记过；换了原件是更正，终局重派生、两笔登记都留着。
func TestAReturnIsCompletedOnlyAfterTheMistakenDeliveryIsRevoked(t *testing.T) {
	fixture := arriveAtADeliveredFinal(t, "RETURN_COMPLETED")
	dispositions, err := pspostgres.NewPostIntakeDispositions(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	parcel := mustPS(t, psdomain.NewDeclaredParcelID, effectiveDeliveryObject)
	decidedAt := time.Now().UTC().Add(-time.Minute)
	disposition, err := psdomain.DecidePostIntakeDisposition(psdomain.PostIntakeDispositionSpec{
		Tenant: fixture.identity.TenantID(), Parcel: parcel, Version: 1,
		Direction: psdomain.PostIntakeReturn, Source: psdomain.PostIntakeOperatorInitiated,
		ResponsibilityStart: mustPS(t, psdomain.NewSourceResultVersion, "SYN-INTAKE-V1"),
		Decider:             mustPS(t, psdomain.NewPostIntakeDispositionDeciderReference, "SYN-OPERATOR-01"),
		Basis:               mustPS(t, psdomain.NewPostIntakeDispositionBasis, "SYN-BASIS"),
		DecidedAt:           decidedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		_, appendErr := dispositions.AppendPostIntakeDisposition(txCtx, disposition)
		return appendErr
	})

	handler := completionHandler(t, fixture)
	complete := func(evidence string) psapplication.CompletePostIntakeDispositionResult {
		t.Helper()
		var result psapplication.CompletePostIntakeDispositionResult
		mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
			var handleErr error
			result, handleErr = handler.Handle(txCtx, psapplication.CompletePostIntakeDispositionCommand{
				Tenant: fixture.identity.TenantID(), Parcel: parcel, DispositionVersion: 1, Outcome: psdomain.ReturnCompletedOutcome,
				Evidence: mustPS(t, psdomain.NewExecutionEvidenceReference, evidence), OccurredAt: decidedAt.Add(30 * time.Second),
				RegisteredBy: mustPS(t, psdomain.NewPostIntakeDispositionDeciderReference, "SYN-OPERATOR-02"),
			})
			return handleErr
		})
		return result
	}

	if standing := complete("SYN-RETURN-RECEIPT-01"); standing.Outcome() != psapplication.PostIntakeCompletionFinalStands {
		t.Fatalf("签收还在时登记退到 = %s, want 终局成立", standing.Outcome())
	}
	if n := fixture.countSQL(t, `SELECT count(*) FROM parcel_shipment.final_outcome`); n != 1 {
		t.Fatalf("终局账 %d 行, want 1——登不进的收尾不留不采用记录", n)
	}

	fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now())
	fixture.beatUntil(t, "终局失效", func() bool { return fixture.currentFinalKind(t) == "" })

	if registered := complete("SYN-RETURN-RECEIPT-01"); registered.Outcome() != psapplication.PostIntakeCompletionRegistered {
		t.Fatalf("撤销之后登记退到 = %s, want 已登记", registered.Outcome())
	}
	if again := complete("SYN-RETURN-RECEIPT-01"); again.Outcome() != psapplication.PostIntakeCompletionAlreadyRegistered {
		t.Fatalf("原样重登 = %s, want 已登记过", again.Outcome())
	}
	if corrected := complete("SYN-RETURN-RECEIPT-02"); corrected.Outcome() != psapplication.PostIntakeCompletionCorrected {
		t.Fatalf("换原件重登 = %s, want 已更正", corrected.Outcome())
	}
	if back := complete("SYN-RETURN-RECEIPT-01"); back.Outcome() != psapplication.PostIntakeCompletionCorrected {
		t.Fatalf("改回头一份原件 = %s, want 已更正", back.Outcome())
	} else if final, _ := back.Final(); final.Final.Source().Execution().String() != "SYN-RETURN-RECEIPT-01" {
		t.Fatalf("改回之后当前终局凭 %s", final.Final.Source().Execution())
	}
	if again := complete("SYN-RETURN-RECEIPT-01"); again.Outcome() != psapplication.PostIntakeCompletionAlreadyRegistered {
		t.Fatalf("改回之后原样重登 = %s, want 已登记过", again.Outcome())
	}
	if kind := fixture.currentFinalKind(t); kind != "RETURN_COMPLETED" {
		t.Fatalf("当前终局 = %q, want 退件完成", kind)
	}
	fixture.beatUntil(t, "退件完成进投影", func() bool {
		_, final := fixture.currentFactKinds(t)
		return final
	})
	scope, err := psdomain.NewOperatorCustomerVisibilityScope(mustPS(t, psdomain.NewQueryScopeReference, "SYN-WHOLE-TENANT"), fixture.identity.TenantID(), true, nil)
	if err != nil {
		t.Fatal(err)
	}
	completions, err := dispositions.ListVisiblePostIntakeCompletions(t.Context(), scope, parcel)
	if err != nil || len(completions) != 3 || completions[0].DecisionVersion != 1 ||
		!strings.HasPrefix(completions[0].Evidence, "SYN-RETURN-RECEIPT") || completions[0].RegisteredBy.String() != "SYN-OPERATOR-02" {
		t.Fatalf("收尾登记 = %+v err=%v, want 三笔都指回处置第 1 版", completions, err)
	}
}

// Covers: 第二次签收登错又撤销，头一次签收仍有效：终局回到头一次，对客仍已终局；再撤头一次才没有终局。
func TestRevokingAMistakenSecondDeliveryFallsBackToTheFirst(t *testing.T) {
	fixture := arriveAtADeliveredFinal(t)
	finals, err := pspostgres.NewFinalOutcomes(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	parcel := mustPS(t, psdomain.NewDeclaredParcelID, effectiveDeliveryObject)
	first, _, err := finals.FindCurrentFinal(t.Context(), fixture.identity.TenantID(), parcel)
	if err != nil {
		t.Fatal(err)
	}
	mistaken := mustPS(t, psdomain.NewResponsibilityDecisionReference, "SYN-SECOND-DELIVERY")
	outcome, err := psdomain.NewResponsibilityOutcome(psdomain.ResponsibilityOutcomeSpec{
		Kind: psdomain.EffectiveDeliveryOutcome, Parcel: parcel, Decision: mistaken,
		Execution:  mustPS(t, psdomain.NewExecutionEvidenceReference, "SYN-POD-SECOND"),
		Version:    mustPS(t, psdomain.NewResponsibilityOutcomeVersion, "SYN-SECOND-V1"),
		OccurredAt: time.Now().UTC().Add(-time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := first.Final.Rederive(mustPS(t, psdomain.NewFinalOutcomeVersionID, "SYN-FIN-SECOND"), outcome,
		mustPS(t, psdomain.NewRederivationReason, "SYN-SECOND"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := outbox.NewStore(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	downstream, err := pspostgres.NewOutboxFinalOutcomeHandoff(fixture.db, store, systemClock{})
	if err != nil {
		t.Fatal(err)
	}
	record := psports.FinalOutcomeRecord{
		Key:           psports.FinalAdoptionKey{TenantID: fixture.identity.TenantID(), Parcel: parcel, Kind: outcome.Kind(), Version: outcome.Version()},
		ContentDigest: "SYN-SECOND", Finalized: true, Final: second, AdoptedAt: time.Now(),
	}
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		if _, saveErr := finals.Save(txCtx, record); saveErr != nil {
			return saveErr
		}
		return downstream.HandOffFinalOutcome(txCtx, psports.FinalOutcomeHandoffIntent{Record: record})
	})
	locks, err := pspostgres.NewCancellationBoundaryLocks(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	identities, err := psidentity.NewFinalOutcomeVersions()
	if err != nil {
		t.Fatal(err)
	}
	revoke, err := psapplication.NewRevokeDeliveryFinalHandler(psapplication.RevokeDeliveryFinalDeps{
		Finals: finals, Revocations: finals, Downstream: downstream, Identities: identities, Restored: downstream, BoundaryLock: locks, Clock: systemClock{},
	})
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		_, handleErr := revoke.Handle(txCtx, psapplication.RevokeDeliveryFinalCommand{
			Tenant: fixture.identity.TenantID(), Parcel: parcel, Decision: mistaken, Reason: "SYN-MISTAKE", RevokedAt: time.Now(),
		})
		return handleErr
	})
	current, found, err := finals.FindCurrentFinal(t.Context(), fixture.identity.TenantID(), parcel)
	if err != nil || !found || current.Final.Source().Decision() != first.Final.Source().Decision() {
		t.Fatalf("撤销第二次之后的当前终局 = %+v found=%v err=%v, want 回到头一次签收", current.Key, found, err)
	}
	fixture.beatUntil(t, "失效与恢复都进投影", func() bool {
		kinds, final := fixture.currentFactKinds(t)
		return final && kinds["final-outcome-revoked"] == 1
	})

	fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now())
	fixture.beatUntil(t, "头一次也撤销之后没有终局", func() bool {
		_, final := fixture.currentFactKinds(t)
		return !final && fixture.currentFinalKind(t) == ""
	})
}

// Covers: 终止服务的收尾登错了种类能改；新种类规则没声明时照实答、原来的终局不动。
func TestAMistakenCompletionKindCanBeCorrected(t *testing.T) {
	fixture := arriveAtADeliveredFinal(t, "SERVICE_TERMINATED", "PARCEL_LOST")
	fixture.revokeDelivery(t, effectiveDeliveryVersion, time.Now())
	fixture.beatUntil(t, "终局失效", func() bool { return fixture.currentFinalKind(t) == "" })
	dispositions, err := pspostgres.NewPostIntakeDispositions(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	parcel := mustPS(t, psdomain.NewDeclaredParcelID, effectiveDeliveryObject)
	decidedAt := time.Now().UTC().Add(-time.Minute)
	disposition, err := psdomain.DecidePostIntakeDisposition(psdomain.PostIntakeDispositionSpec{
		Tenant: fixture.identity.TenantID(), Parcel: parcel, Version: 1,
		Direction: psdomain.PostIntakeTerminateService, Source: psdomain.PostIntakeOperatorInitiated,
		ResponsibilityStart: mustPS(t, psdomain.NewSourceResultVersion, "SYN-INTAKE-V1"),
		Decider:             mustPS(t, psdomain.NewPostIntakeDispositionDeciderReference, "SYN-OPERATOR-01"),
		Basis:               mustPS(t, psdomain.NewPostIntakeDispositionBasis, "SYN-BASIS"),
		DecidedAt:           decidedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		_, appendErr := dispositions.AppendPostIntakeDisposition(txCtx, disposition)
		return appendErr
	})
	handler := completionHandler(t, fixture)
	complete := func(kind psdomain.ResponsibilityOutcomeKind) string {
		t.Helper()
		var result psapplication.CompletePostIntakeDispositionResult
		mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
			var handleErr error
			result, handleErr = handler.Handle(txCtx, psapplication.CompletePostIntakeDispositionCommand{
				Tenant: fixture.identity.TenantID(), Parcel: parcel, DispositionVersion: 1, Outcome: kind,
				Evidence: mustPS(t, psdomain.NewExecutionEvidenceReference, "SYN-REPORT-01"), OccurredAt: decidedAt.Add(30 * time.Second),
				RegisteredBy: mustPS(t, psdomain.NewPostIntakeDispositionDeciderReference, "SYN-OPERATOR-02"),
			})
			return handleErr
		})
		return result.Outcome().String()
	}
	for _, step := range []struct {
		kind psdomain.ResponsibilityOutcomeKind
		want string
	}{
		{psdomain.ServiceTerminatedOutcome, "COMPLETION_REGISTERED"},
		{psdomain.ParcelLostOutcome, "COMPLETION_CORRECTED"},
		{psdomain.ParcelLostOutcome, "ALREADY_REGISTERED"},
		{psdomain.ServiceTerminatedOutcome, "COMPLETION_CORRECTED"},
		{psdomain.ParcelLostOutcome, "COMPLETION_CORRECTED"},
	} {
		if got := complete(step.kind); got != step.want {
			t.Fatalf("登成 %s = %s, want %s", step.kind, got, step.want)
		}
		if kind := fixture.currentFinalKind(t); kind != step.kind.String() {
			t.Fatalf("当前终局 = %s, want %s", kind, step.kind)
		}
	}
	fixture.beatUntil(t, "改后的终局进投影", func() bool {
		_, final := fixture.currentFactKinds(t)
		return final
	})

	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		executor, execErr := fixture.db.RequireExecutor(txCtx)
		if execErr != nil {
			return execErr
		}
		_, execErr = executor.Exec(txCtx, `DELETE FROM party_commercial.final_rule_declaration WHERE outcome = 'SERVICE_TERMINATED'`)
		return execErr
	})
	if got := complete(psdomain.ServiceTerminatedOutcome); got != "FINAL_RULE_NOT_DECLARED" || fixture.currentFinalKind(t) != "PARCEL_LOST" {
		t.Fatalf("没声明的种类 = %s，当前终局 %s, want 照实答且不动原来的", got, fixture.currentFinalKind(t))
	}
}

func completionHandler(t *testing.T, fixture *synVerticalFixture) *psapplication.CompletePostIntakeDispositionHandler {
	t.Helper()
	db := fixture.db
	fail := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	store, err := outbox.NewStore(db)
	fail(err)
	chain, err := parcelFinalAdoptionChain(db, store, systemClock{})
	fail(err)
	dispositions, err := pspostgres.NewPostIntakeDispositions(db)
	fail(err)
	finals, err := pspostgres.NewFinalOutcomes(db)
	fail(err)
	completions, err := pspostgres.NewPostIntakeCompletions(db)
	fail(err)
	locks, err := pspostgres.NewCancellationBoundaryLocks(db)
	fail(err)
	downstream, err := pspostgres.NewOutboxFinalOutcomeHandoff(db, store, systemClock{})
	fail(err)
	handler, err := psapplication.NewCompletePostIntakeDispositionHandler(psapplication.CompletePostIntakeDispositionDeps{
		Dispositions: dispositions, Targets: chain.requests, Finals: finals, Form: chain.handler,
		Completions: completions, Revocations: finals, Downstream: downstream, BoundaryLock: locks, Clock: systemClock{},
	})
	fail(err)
	return handler
}
