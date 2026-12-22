package main

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// Covers: 票 operator-channel/41 交接更正那一半在生产装配的交接编排与真库上成立——同一新版本原样重投答已有版本，
// 换内容答冲突且在册那一版不动。测试输入是隔离合成，只记 `S`。
func TestTheWiredHandoverCorrectionTellsReplayFromConflictAgainstARealDatabase(t *testing.T) {
	orchestrations, pool := wiredHandoverOrchestrations(t)
	registerPlainHandover(t, orchestrations, "SYN-PARCEL-41-H", "SYN-HANDOVER-41/v1", "SYN-EVIDENCE-RELEASE-1")
	command := refusingHandoverCorrection(t, "SYN-PARCEL-41-H", "SYN-HANDOVER-41/v1", "SYN-HANDOVER-41/v2", "SYN-BASIS-41-A")

	first, err := orchestrations.handover.Correct(t.Context(), command)
	if err != nil || first.Outcome() != tfapp.HandoverCorrected {
		t.Fatalf("更正 outcome = %v err = %v, want HANDOVER_CORRECTED", first.Outcome(), err)
	}
	replay, err := orchestrations.handover.Correct(t.Context(), command)
	if err != nil || replay.Outcome() != tfapp.HandoverExistingVersion {
		t.Fatalf("原样重投 outcome = %v err = %v, want EXISTING_VERSION", replay.Outcome(), err)
	}
	changed := command
	changed.Basis = "SYN-BASIS-41-B"
	conflict, err := orchestrations.handover.Correct(t.Context(), changed)
	if err != nil || conflict.Outcome() != tfapp.HandoverRegistrationConflict {
		t.Fatalf("同一新版本换依据 outcome = %v err = %v, want SOURCE_CONFLICT", conflict.Outcome(), err)
	}
	var basis string
	if err := pool.QueryRow(t.Context(),
		`SELECT basis_ref FROM transport_fulfillment.transport_handover
		  WHERE tenant_id = 'SYN-TENANT-1' AND object_ref = 'SYN-PARCEL-41-H' AND handover_version = 'SYN-HANDOVER-41/v2'`).Scan(&basis); err != nil {
		t.Fatalf("读回 v2：%v", err)
	}
	if basis != "SYN-BASIS-41-A" {
		t.Fatalf("在册 v2 依据 = %q，want SYN-BASIS-41-A（冲突不顶替）", basis)
	}
}

// 更正让一件货从没进过那一段：同一笔记下按段重算直接成本毛利，重算时这一段仍找得回它——它此后没有这一段的任何事实来带起重算，只列此刻
// 有效的参与就把它漏了，旧毛利一直留着。首登不记：它还要离段，离段那一侧会记。
func TestAHandoverCorrectionThatTakesTheParcelOffASegmentAsksForItsMarginAgain(t *testing.T) {
	orchestrations, pool := wiredHandoverOrchestrations(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	entering := registerHandoverCommand(t, "SYN-PARCEL-OFF-1", "SYN-SEGMENT-OFF-1", "")
	if entered, err := orchestrations.handover.Register(t.Context(), entering); err != nil || entered.Outcome() != tfapp.HandoverRegistered {
		t.Fatalf("进段：%v %v", entered.Outcome(), err)
	}
	if segmentRederiveRequested(t, db, "SYN-TENANT-1", "SYN-SEGMENT-OFF-1") {
		t.Fatal("首登不该记按段重算")
	}
	corrected, err := orchestrations.handover.Correct(t.Context(),
		refusingHandoverCorrection(t, "SYN-PARCEL-OFF-1", entering.Version, "SYN-HANDOVER-OFF/v2", "SYN-BASIS-OFF"))
	if err != nil || corrected.Outcome() != tfapp.HandoverCorrected {
		t.Fatalf("更正：%v %v", corrected.Outcome(), err)
	}
	if !segmentRederiveRequested(t, db, "SYN-TENANT-1", "SYN-SEGMENT-OFF-1") {
		t.Fatal("更正落册的那一笔应记下按段重算直接成本毛利的请求")
	}
	standings, err := tfpostgres.NewSegmentCostStandings(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := mustValue(t, tfdomain.NewTenantID, "SYN-TENANT-1")
	rows, err := standings.SegmentCostStandingsOfObjects(t.Context(), tenant, []string{"SYN-PARCEL-OFF-1"})
	if err != nil || len(rows) != 0 {
		t.Fatalf("更正之后它没走过任何一段 = %+v %v", rows, err)
	}
	participants, err := standings.SegmentParticipants(t.Context(), tenant, "SYN-SEGMENT-OFF-1")
	if err != nil || len(participants) == 0 || participants[0].Object != "SYN-PARCEL-OFF-1" {
		t.Fatalf("按段找回 = %+v %v", participants, err)
	}
}

// Covers: 票 operator-channel/41 附录 F-7「交接首登并发输家同版本异内容也答已有版本」——同一版本、异放行证据的两份首登
// 并发，多轮里每一轮恰好一份登上，另一份答冲突。
func TestConcurrentHandoverRegistrationsOfOneVersionWithDifferentContentConflictAgainstARealDatabase(t *testing.T) {
	orchestrations, _ := wiredHandoverOrchestrations(t)
	for round := range 6 {
		object := fmt.Sprintf("SYN-PARCEL-41-HR%d", round)
		outcomes := make([]tfapp.HandoverRegistrationOutcome, 2)
		var wait sync.WaitGroup
		for racer := range outcomes {
			wait.Add(1)
			go func() {
				defer wait.Done()
				command := plainHandoverCommand(t, object, "SYN-HANDOVER-41/v1", fmt.Sprintf("SYN-EVIDENCE-RELEASE-RACE-%d", racer))
				result, err := orchestrations.handover.Register(context.Background(), command)
				if err != nil {
					t.Errorf("%s 第 %d 份首登：%v", object, racer, err)
					return
				}
				outcomes[racer] = result.Outcome()
			}()
		}
		wait.Wait()
		registered, conflicts := 0, 0
		for _, outcome := range outcomes {
			switch outcome {
			case tfapp.HandoverRegistered:
				registered++
			case tfapp.HandoverRegistrationConflict:
				conflicts++
			}
		}
		if registered != 1 || conflicts != 1 {
			t.Fatalf("%s 两份并发首登答 %v，want 恰好一份 HANDOVER_REGISTERED、一份 SOURCE_CONFLICT", object, outcomes)
		}
	}
}

func wiredHandoverOrchestrations(t *testing.T) (controlFactOrchestrations, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	orchestrations, err := buildControlFactOrchestrations(db)
	if err != nil {
		t.Fatalf("装配控制事实编排：%v", err)
	}
	return orchestrations, pool
}

// plainHandoverCommand 是一份不带段引用的`已交接`首登：本文件只看交接登记册的代数，不看进段。
func plainHandoverCommand(t *testing.T, object, version, releasingEvidence string) tfapp.RegisterTransportHandoverCommand {
	command := registerHandoverCommand(t, object, "", "")
	command.Version = version
	command.ReleasingEvidence = releasingEvidence
	return command
}

func registerPlainHandover(t *testing.T, orchestrations controlFactOrchestrations, object, version, releasingEvidence string) {
	t.Helper()
	result, err := orchestrations.handover.Register(t.Context(), plainHandoverCommand(t, object, version, releasingEvidence))
	if err != nil || result.Outcome() != tfapp.HandoverRegistered {
		t.Fatalf("首登 %s outcome = %v err = %v", object, result.Outcome(), err)
	}
}

func refusingHandoverCorrection(t *testing.T, object, predecessor, newVersion, basis string) tfapp.CorrectTransportHandoverCommand {
	t.Helper()
	return tfapp.CorrectTransportHandoverCommand{
		TenantID:           mustValue(t, tfdomain.NewTenantID, "SYN-TENANT-1"),
		Object:             object,
		Scope:              "SYN-HANDOVER-SCOPE-1",
		PredecessorVersion: predecessor,
		Verdict:            tfdomain.HandoverRefused,
		Basis:              basis,
		NewVersion:         newVersion,
		CorrectedAt:        controlFactJudgedAt.Add(2 * time.Hour),
	}
}

// Covers: 票 tf-face-algebra/07——交接更正链线性。v1→v2 之后以 v1 作前版再更正成 v2-retry（换放行证据）答冲突，
// 范围汇总对单对象范围得 total=1；同一前版上两份更正并发，多轮里每轮恰好一份 201。测试输入是隔离合成，只记 `S`。
func TestTheWiredHandoverCorrectionChainStaysLinearAgainstARealDatabase(t *testing.T) {
	orchestrations, pool := wiredHandoverOrchestrations(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	handovers, err := tfpostgres.NewTransportHandovers(db)
	if err != nil {
		t.Fatalf("交接登记册读面：%v", err)
	}

	registerPlainHandover(t, orchestrations, "SYN-PARCEL-07", "SYN-HANDOVER-07/v1", "SYN-EVIDENCE-RELEASE-1")
	first := handedOverCorrection(t, "SYN-PARCEL-07", "SYN-HANDOVER-07/v2", "SYN-EVIDENCE-RELEASE-07-A")
	if result, err := orchestrations.handover.Correct(t.Context(), first); err != nil || result.Outcome() != tfapp.HandoverCorrected {
		t.Fatalf("v1→v2 outcome = %v err = %v", result.Outcome(), err)
	}
	retry := handedOverCorrection(t, "SYN-PARCEL-07", "SYN-HANDOVER-07/v2-retry", "SYN-EVIDENCE-RELEASE-07-B")
	if result, err := orchestrations.handover.Correct(t.Context(), retry); err != nil || result.Outcome() != tfapp.HandoverRegistrationConflict {
		t.Fatalf("v1→v2-retry outcome = %v err = %v, want SOURCE_CONFLICT（v1 已有后继）", result.Outcome(), err)
	}
	records, err := handovers.ListByScope(t.Context(), mustValue(t, tfdomain.NewTenantID, "SYN-TENANT-1"), customerscope.All(),
		mustValue(t, tfdomain.NewHandoverScopeReference, "SYN-HANDOVER-SCOPE-1"))
	if err != nil {
		t.Fatalf("按范围读交接：%v", err)
	}
	results := make([]tfdomain.TransportHandover, 0, len(records))
	for _, record := range records {
		results = append(results, record.Handover)
	}
	summary, err := tfdomain.SummarizeHandovers(results)
	if err != nil {
		t.Fatalf("汇总：%v", err)
	}
	if summary.Total() != 1 || summary.HandedOver() != 1 {
		t.Fatalf("单对象范围汇总 total=%d handedOver=%d，want 1/1", summary.Total(), summary.HandedOver())
	}

	for round := range 6 {
		object := fmt.Sprintf("SYN-PARCEL-07-R%d", round)
		registerPlainHandover(t, orchestrations, object, "SYN-HANDOVER-07/v1", "SYN-EVIDENCE-RELEASE-1")
		outcomes := make([]tfapp.HandoverRegistrationOutcome, 2)
		var wait sync.WaitGroup
		for racer := range outcomes {
			wait.Add(1)
			go func() {
				defer wait.Done()
				command := handedOverCorrection(t, object, fmt.Sprintf("SYN-HANDOVER-07/race-%d", racer), fmt.Sprintf("SYN-EVIDENCE-RELEASE-RACE-%d", racer))
				result, err := orchestrations.handover.Correct(context.Background(), command)
				if err != nil {
					t.Errorf("%s 第 %d 份更正：%v", object, racer, err)
					return
				}
				outcomes[racer] = result.Outcome()
			}()
		}
		wait.Wait()
		corrected, conflicts := 0, 0
		for _, outcome := range outcomes {
			switch outcome {
			case tfapp.HandoverCorrected:
				corrected++
			case tfapp.HandoverRegistrationConflict:
				conflicts++
			}
		}
		if corrected != 1 || conflicts != 1 {
			t.Fatalf("%s 同一前版两份并发更正答 %v，want 恰好一份 HANDOVER_CORRECTED、一份 SOURCE_CONFLICT", object, outcomes)
		}
	}
}

func handedOverCorrection(t *testing.T, object, newVersion, releasingEvidence string) tfapp.CorrectTransportHandoverCommand {
	t.Helper()
	return tfapp.CorrectTransportHandoverCommand{
		TenantID:           mustValue(t, tfdomain.NewTenantID, "SYN-TENANT-1"),
		Object:             object,
		Scope:              "SYN-HANDOVER-SCOPE-1",
		PredecessorVersion: "SYN-HANDOVER-07/v1",
		Verdict:            tfdomain.ObjectHandedOver,
		ReleasingEvidence:  releasingEvidence,
		ReceivingEvidence:  "SYN-EVIDENCE-RECEIVE-1",
		Rule:               "SYN-HANDOVER-RULE/v1",
		NewVersion:         newVersion,
		CorrectedAt:        controlFactJudgedAt.Add(2 * time.Hour),
	}
}
