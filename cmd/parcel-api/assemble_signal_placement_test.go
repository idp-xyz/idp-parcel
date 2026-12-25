package main

import (
	"net/url"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	visibilitydomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	visibilityports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// Covers: 归案两口经生产装配在真实 PostgreSQL 上——规则说人工复核的一条信号由人立案、立的人接着办：案件落成处理中、接单人就是他，
// 信号册上那一条从「要复核」走到「已在案件上」；再立答已归到案件。第二条并进同一件；同一家客户的另一件货也并得进，照那件货找得到
// 案件，别家客户的不收。规则当场立的案件自带对应，不再能另立。案件
// 引用一份证据：案件册数得出，证据读口交得出；案件不在册时证据不登。看不见这件包裹的客户范围读不到案件的证据。测试输入是隔离
// 合成，只记 `S`。
func TestSignalsArePlacedOnCasesAgainstARealDatabase(t *testing.T) {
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
		t.Fatal(err)
	}
	placer, err := buildSignalPlacementFaces(db, numbers)
	if err != nil {
		t.Fatalf("装配归案编排：%v", err)
	}
	evidence, err := buildEvidenceFaces(db)
	if err != nil {
		t.Fatal(err)
	}
	review, err := vepostgres.NewCaseReview(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO visibility_exception.tracking_projection_version (tenant_id, parcel_ref, version_id, derived_at, entries)
		 VALUES ('SYN-TENANT-1', 'SYN-PARCEL-1', 'SYN-PV-1', now(), '[{}]'::jsonb),
		        ('SYN-TENANT-1', 'SYN-PARCEL-2', 'SYN-PV-2', now(), '[{}]'::jsonb),
		        ('SYN-TENANT-1', 'SYN-PARCEL-3', 'SYN-PV-3', now(), '[{}]'::jsonb)`,
		`INSERT INTO visibility_exception.tracking_projection_current (tenant_id, parcel_ref, version_id)
		 VALUES ('SYN-TENANT-1', 'SYN-PARCEL-1', 'SYN-PV-1'), ('SYN-TENANT-1', 'SYN-PARCEL-2', 'SYN-PV-2'), ('SYN-TENANT-1', 'SYN-PARCEL-3', 'SYN-PV-3')`,
		`INSERT INTO visibility_exception.triage_rule_version (tenant_id, rule_version, effective_from, approved_by)
		 VALUES ('SYN-TENANT-1', 'SYN-TRIAGE-V1', '2026-01-01T00:00:00Z', 'SYN-LEAD')`,
		`INSERT INTO visibility_exception.triage_rule_entry (tenant_id, rule_version, signal_kind, confidence_ref, outcome, responsible_team)
		 VALUES ('SYN-TENANT-1', 'SYN-TRIAGE-V1', 'DELIVERY_FAILED', 'CARRIER_CONFIRMED', 'AUTO_ESTABLISH', 'SYN-TEAM-EXC'),
		        ('SYN-TENANT-1', 'SYN-TRIAGE-V1', 'DAMAGED', 'CUSTOMER_REPORTED', 'MANUAL_REVIEW', NULL)`,
	} {
		if _, err := pool.Exec(t.Context(), statement); err != nil {
			t.Fatalf("准备：%v", err)
		}
	}
	for owned, account := range map[string]string{"SYN-PARCEL-1": "SYN-ACC-1", "SYN-PARCEL-2": "SYN-ACC-1", "SYN-PARCEL-3": "SYN-ACC-2"} {
		if _, err := pool.Exec(t.Context(), `INSERT INTO parcel_shipment.shipment_request
			(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
			 current_submission_version_id, declared_parcel_ids, task_waiting_on)
			VALUES ('SYN-TENANT-1', $1, 'SYN-SOURCE', $2, $2, 1, 2, '{}', now(), 'SYN-V1', ARRAY[$2], 0)`, account, owned); err != nil {
			t.Fatalf("准备 %s 的归属：%v", owned, err)
		}
	}
	const alice = "https://issuer#alice"
	tenant := mustValue(t, visibilitydomain.NewTenantID, "SYN-TENANT-1")
	parcel := mustValue(t, visibilitydomain.NewTrackedParcelReference, "SYN-PARCEL-1")
	sibling, stranger := mustValue(t, visibilitydomain.NewTrackedParcelReference, "SYN-PARCEL-2"), mustValue(t, visibilitydomain.NewTrackedParcelReference, "SYN-PARCEL-3")
	raiseOn := func(parcel visibilitydomain.TrackedParcelReference, kind, confidence, original string) visibilitydomain.EpisodeID {
		t.Helper()
		result, err := recorder.Handle(t.Context(), visibilityapp.RecordOperatorSignalCommand{
			TenantID: tenant, Parcel: parcel,
			Kind:       mustValue(t, visibilitydomain.NewExceptionSignalKindReference, kind),
			Confidence: mustValue(t, visibilitydomain.NewConfidenceReference, confidence),
			Original:   mustValue(t, visibilitydomain.NewSourceFactReference, original),
			Account:    "电话记录", Operator: alice,
		})
		if err != nil || result.Outcome() != visibilityapp.OperatorSignalRecorded {
			t.Fatalf("登记 %s：%v %v", original, result.Outcome(), err)
		}
		episode, _ := result.Raised().Episode()
		return episode.ID()
	}
	raise := func(kind, confidence, original string) visibilitydomain.EpisodeID {
		t.Helper()
		return raiseOn(parcel, kind, confidence, original)
	}
	damaged, second, auto := raise("DAMAGED", "CUSTOMER_REPORTED", "SYN-CALL-1"), raise("DAMAGED", "CUSTOMER_REPORTED", "SYN-CALL-2"), raise("DELIVERY_FAILED", "CARRIER_CONFIRMED", "SYN-CALL-3")
	firstPage := func(catalogue *cataloguepage.Catalogue) cataloguepage.Query {
		t.Helper()
		query, err := catalogue.Decode(url.Values{})
		if err != nil {
			t.Fatal(err)
		}
		return query
	}
	steps := func() map[string]string {
		t.Helper()
		page, err := review.ListSignalEpisodes(t.Context(), tenant, customerscope.All(), 50, firstPage(visibilityports.SignalEpisodePages))
		if err != nil {
			t.Fatalf("读信号册：%v", err)
		}
		answer := map[string]string{}
		for _, row := range page.Rows {
			answer[row.EpisodeID] = row.Step
		}
		return answer
	}
	if got := steps(); got[damaged.String()] != "REVIEW" || got[second.String()] != "REVIEW" || got[auto.String()] != "ON_CASE" {
		t.Fatalf("登记之后各停在 %v", got)
	}

	kind := mustValue(t, visibilitydomain.NewExceptionSignalKindReference, "DAMAGED")
	establish := visibilityapp.EstablishCaseCommand{
		TenantID: tenant, Parcel: parcel, Kind: kind, Episode: damaged,
		Team: mustValue(t, visibilitydomain.NewResponsibleTeamReference, "SYN-TEAM-EXC"), Grounds: "客户拍了照", TakeUp: true, Operator: alice,
	}
	placed, err := placer.Establish(t.Context(), establish)
	if err != nil || placed.Outcome() != visibilityapp.SignalCaseEstablished {
		t.Fatalf("立案：%s %v", placed.Outcome(), err)
	}
	held, _ := placed.Case()
	if again, err := placer.Establish(t.Context(), establish); err != nil || again.Outcome() != visibilityapp.SignalAlreadyPlaced || again.Grounds() != "客户拍了照" {
		t.Fatalf("再立：%s %v", again.Outcome(), err)
	}
	automatic := establish
	automatic.Kind, automatic.Episode = mustValue(t, visibilitydomain.NewExceptionSignalKindReference, "DELIVERY_FAILED"), auto
	if again, err := placer.Establish(t.Context(), automatic); err != nil || again.Outcome() != visibilityapp.SignalAlreadyPlaced {
		t.Fatalf("规则当场立过的再立：%s %v", again.Outcome(), err)
	}
	attached, err := placer.Attach(t.Context(), visibilityapp.AttachSignalCommand{
		TenantID: tenant, Parcel: parcel, Kind: kind, Episode: second, Case: held.ID(), Grounds: "同一只箱子", Operator: alice,
	})
	if err != nil || attached.Outcome() != visibilityapp.SignalCaseAttached {
		t.Fatalf("并入：%s %v", attached.Outcome(), err)
	}

	if got := steps(); got[damaged.String()] != "ON_CASE" || got[second.String()] != "ON_CASE" {
		t.Fatalf("归案之后各停在 %v", got)
	}

	bySibling := func() int64 {
		t.Helper()
		query, err := visibilityports.ExceptionCasePages.Decode(url.Values{"parcel": {sibling.String()}})
		if err != nil {
			t.Fatal(err)
		}
		page, err := review.ListExceptionCases(t.Context(), tenant, customerscope.New(false, []string{"SYN-ACC-1"}), 50, query)
		if err != nil {
			t.Fatalf("照并进来的货读案件册：%v", err)
		}
		return page.Total
	}
	attachOf := func(parcel visibilitydomain.TrackedParcelReference, original string) visibilityapp.PlaceSignalOutcome {
		t.Helper()
		result, err := placer.Attach(t.Context(), visibilityapp.AttachSignalCommand{
			TenantID: tenant, Parcel: parcel, Kind: kind, Episode: raiseOn(parcel, "DAMAGED", "CUSTOMER_REPORTED", original), Case: held.ID(), Grounds: "同一只箱子", Operator: alice,
		})
		if err != nil {
			t.Fatalf("并 %s：%v", parcel, err)
		}
		return result.Outcome()
	}
	if got := attachOf(stranger, "SYN-CALL-4"); got != visibilityapp.PlacedCaseOfAnotherCustomer {
		t.Fatalf("别家客户的货并进来 = %s", got)
	}
	if before, got, after := bySibling(), attachOf(sibling, "SYN-CALL-5"), bySibling(); before != 0 || got != visibilityapp.SignalCaseAttached || after != 1 {
		t.Fatalf("同一家的另一件货 = %s，照它找案件前后 = %d %d", got, before, after)
	}

	submit := visibilityapp.SubmitEvidenceCommand{
		TenantID: tenant, Provider: mustValue(t, visibilitydomain.NewEvidenceProviderReference, "SYN-CUSTOMER-1"),
		Digest: mustValue(t, visibilitydomain.NewEvidenceContentDigest, "sha256:syn-photo"), Operator: alice,
		Case: mustValue(t, visibilitydomain.NewCaseID, "SYN-CASE-GONE"), Label: "破损照片",
	}
	if gone, err := evidence.SubmitEvidence(t.Context(), submit); err != nil || gone.Outcome() != visibilityapp.EvidenceCaseNotFound {
		t.Fatalf("案件不在册时登证据：%v %v", gone.Outcome(), err)
	}
	submit.Case = held.ID()
	if cited, err := evidence.SubmitEvidence(t.Context(), submit); err != nil || cited.Outcome() != visibilityapp.EvidenceSubmitted {
		t.Fatalf("登证据：%v %v", cited.Outcome(), err)
	}
	if cited, err := evidence.SubmitEvidence(t.Context(), submit); err != nil || cited.Outcome() != visibilityapp.EvidenceExistingResult {
		t.Fatalf("同一份再登：%v %v", cited.Outcome(), err)
	}

	cases, err := review.ListExceptionCases(t.Context(), tenant, customerscope.All(), 50, firstPage(visibilityports.ExceptionCasePages))
	if err != nil || len(cases.Rows) != 2 {
		t.Fatalf("案件册 = %+v %v", cases.Rows, err)
	}
	for _, row := range cases.Rows {
		if row.Founding == nil {
			t.Fatalf("案件 %s 没有为之而立的信号", row.CaseID)
		}
		if row.CaseID != held.ID().String() {
			if row.Phase != "AWAITING_RESPONSE" || row.Founding.Linkage != "AUTO_ESTABLISHED" || row.Founding.LinkedBy != "" {
				t.Fatalf("规则立的案件 = %+v %+v", row, row.Founding)
			}
			continue
		}
		if row.Phase != "IN_PROGRESS" || row.FirstResponseBy != alice || row.Signals != 3 || row.Evidence != 1 ||
			row.Founding.EpisodeID != damaged.String() || row.Founding.Linkage != "ESTABLISHED" || row.Founding.Grounds != "客户拍了照" ||
			len(row.Notices) != 1 || row.Notices[0] != "NOT_JUDGED" {
			t.Fatalf("人立的案件 = %+v %+v", row, row.Founding)
		}
	}

	items, found, err := review.ListCaseEvidence(t.Context(), tenant, customerscope.All(), held.ID())
	if err != nil || !found || len(items) != 1 || items[0].Label != "破损照片" || items[0].CitedBy != alice || items[0].Appraisal != "RECEIVED" {
		t.Fatalf("案件的证据 = %+v %v %v", items, found, err)
	}
	if _, found, err := review.ListCaseEvidence(t.Context(), tenant, customerscope.New(false, []string{"SYN-OTHER-ACCOUNT"}), held.ID()); err != nil || found {
		t.Fatalf("看不见这件包裹的客户范围读到了证据：%v %v", found, err)
	}
}
