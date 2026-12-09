package main

import (
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	visibilitydomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// Covers: 手工登记异常经生产装配在真实 PostgreSQL 上走同一个分诊——租户登了「派送失败 · 承运商确认 → 自动建案」，照一份原件
// 登进来就开一期、按规则建案；同一份原件再登只记一次命中、不再建案；换一份原件另开一期；本上下文没有追踪记录的包裹什么也
// 不记。事实依据记成「操作员登记」，读回照样立得起来。测试输入是隔离合成，只记 `S`。
func TestTheWiredOperatorSignalIsTriagedByTheTenantRulesAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	numbers, err := docnumbering.Build(db)
	if err != nil {
		t.Fatal(err)
	}
	recorder, err := buildOperatorSignalRecorder(db, numbers)
	if err != nil {
		t.Fatalf("装配手工登记异常：%v", err)
	}
	const tenant, parcel = "SYN-TENANT-1", "SYN-PARCEL-1"
	for _, statement := range []string{
		`INSERT INTO visibility_exception.tracking_projection_version (tenant_id, parcel_ref, version_id, derived_at, entries)
		 VALUES ('SYN-TENANT-1', 'SYN-PARCEL-1', 'SYN-PV-1', now(), '[{}]'::jsonb)`,
		`INSERT INTO visibility_exception.tracking_projection_current (tenant_id, parcel_ref, version_id)
		 VALUES ('SYN-TENANT-1', 'SYN-PARCEL-1', 'SYN-PV-1')`,
		`INSERT INTO visibility_exception.triage_rule_version (tenant_id, rule_version, effective_from, approved_by)
		 VALUES ('SYN-TENANT-1', 'SYN-TRIAGE-V1', '2026-01-01T00:00:00Z', 'SYN-LEAD')`,
		`INSERT INTO visibility_exception.triage_rule_entry (tenant_id, rule_version, signal_kind, confidence_ref, outcome, responsible_team)
		 VALUES ('SYN-TENANT-1', 'SYN-TRIAGE-V1', 'DELIVERY_FAILED', 'CARRIER_CONFIRMED', 'AUTO_ESTABLISH', 'SYN-TEAM-EXC')`,
	} {
		if _, err := pool.Exec(t.Context(), statement); err != nil {
			t.Fatalf("准备：%v", err)
		}
	}
	command := func(parcelRef, original string) visibilityapp.RecordOperatorSignalCommand {
		return visibilityapp.RecordOperatorSignalCommand{
			TenantID:   mustValue(t, visibilitydomain.NewTenantID, tenant),
			Parcel:     mustValue(t, visibilitydomain.NewTrackedParcelReference, parcelRef),
			Kind:       mustValue(t, visibilitydomain.NewExceptionSignalKindReference, "DELIVERY_FAILED"),
			Confidence: mustValue(t, visibilitydomain.NewConfidenceReference, "CARRIER_CONFIRMED"),
			Original:   mustValue(t, visibilitydomain.NewSourceFactReference, original),
			Account:    "承运商来电：收件人不在，改日再派",
			Operator:   "https://issuer#alice",
		}
	}

	first, err := recorder.Handle(t.Context(), command(parcel, "SYN-CARRIER-NOTICE-1"))
	if err != nil || first.Outcome() != visibilityapp.OperatorSignalRecorded {
		t.Fatalf("首登：outcome = %v err = %v", first.Outcome(), err)
	}
	if conclusion, present := first.Raised().TriageConclusion(); !present || conclusion.Outcome() != visibilitydomain.AutoEstablishCase {
		t.Fatalf("首登的分诊 = %v %v, want 自动建案", present, conclusion.Outcome())
	}
	if _, present := first.Raised().Case(); !present {
		t.Fatal("规则说自动建案，却没建案")
	}

	again, err := recorder.Handle(t.Context(), command(parcel, "SYN-CARRIER-NOTICE-1"))
	if err != nil || again.Outcome() != visibilityapp.OperatorSignalHitRecorded {
		t.Fatalf("同一份原件再登：outcome = %v err = %v, want HIT_RECORDED", again.Outcome(), err)
	}
	other, err := recorder.Handle(t.Context(), command(parcel, "SYN-CARRIER-NOTICE-2"))
	if err != nil || other.Outcome() != visibilityapp.OperatorSignalRecorded {
		t.Fatalf("另一份原件：outcome = %v err = %v", other.Outcome(), err)
	}
	unknown, err := recorder.Handle(t.Context(), command("SYN-PARCEL-TYPO", "SYN-CARRIER-NOTICE-3"))
	if err != nil || unknown.Outcome() != visibilityapp.OperatorSignalParcelNotTracked {
		t.Fatalf("认不出的包裹：outcome = %v err = %v", unknown.Outcome(), err)
	}

	var cases, episodes int
	if err := pool.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM visibility_exception.exception_case),
	                                             (SELECT count(*) FROM visibility_exception.signal_episode)`).Scan(&cases, &episodes); err != nil {
		t.Fatal(err)
	}
	if cases != 2 || episodes != 2 {
		t.Fatalf("案件 %d 期 %d, want 各 2（同一份原件不另开期、不另建案；认不出的包裹什么也不记）", cases, episodes)
	}

	store, err := vepostgres.NewSignalEpisodes(db)
	if err != nil {
		t.Fatal(err)
	}
	cause, err := visibilitydomain.OperatorRecordCausalCondition(mustValue(t, visibilitydomain.NewSourceFactReference, "SYN-CARRIER-NOTICE-1"))
	if err != nil {
		t.Fatal(err)
	}
	episode, found, err := store.FindLatestForCause(t.Context(), mustValue(t, visibilitydomain.NewTenantID, tenant),
		mustValue(t, visibilitydomain.NewTrackedParcelReference, parcel),
		mustValue(t, visibilitydomain.NewExceptionSignalKindReference, "DELIVERY_FAILED"), cause)
	if err != nil || !found {
		t.Fatalf("读回那一期：found = %v err = %v", found, err)
	}
	basis := episode.Basis()
	if episode.Hits() != 2 || len(basis) != 1 || basis[0].Source != visibilitydomain.SourceOperatorRecord ||
		basis[0].Fact.String() != "SYN-CARRIER-NOTICE-1" || basis[0].Version.String() != "https://issuer#alice" {
		t.Fatalf("读回的期：hits = %d basis = %+v", episode.Hits(), basis)
	}
}
