package postgres_test

import (
	"fmt"
	"net/url"
	"slices"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 16 证外部承运轨迹事实的查阅读口（label-channel/21）：按（租户，轨迹源）
// 上列当前版，待判断过滤只留 PENDING，被回指的旧版不上列，判断版本带依据与前版原样透出。
// 夹具全为合成登记（S 级），不含任何真实轨迹源。

// reviewFactRecord 与 trackingFactRecord 分开：这里要按源分组、按发生时间排序，两维都得可变。
func reviewFactRecord(
	t *testing.T,
	tenant, source, fact, version string,
	occurredAt time.Time,
) ports.ExternalTrackingFactRecord {
	t.Helper()
	spec := domain.ExternalTrackingFactSpec{
		TenantID:    segmentRef(t, domain.NewTenantID, tenant),
		Fact:        segmentRef(t, domain.NewExternalTrackingFactReference, fact),
		Version:     segmentRef(t, domain.NewExternalTrackingFactVersion, version),
		Source:      segmentRef(t, domain.NewTrackingSourceReference, source),
		Credential:  segmentRef(t, domain.NewExternalCarrierCredentialReference, "SYN-CARRIER/"+fact),
		Object:      segmentRef(t, domain.NewCarriedObjectReference, "SYN-PCL-"+fact),
		SourceEvent: segmentRef(t, domain.NewSourceEventReference, "evt-"+fact),
		Status:      segmentRef(t, domain.NewRawStatusReference, "IN_TRANSIT"),
		OccurredAt:  occurredAt,
		ReceivedAt:  occurredAt.Add(90 * time.Second),
		Effective:   domain.PendingEffectiveTime(),
	}
	adopted, err := domain.AdoptExternalCarrierTracking(spec)
	if err != nil {
		t.Fatalf("形成事实夹具：%v", err)
	}
	return ports.ExternalTrackingFactRecord{
		Key:        ports.ExternalTrackingFactKey{TenantID: spec.TenantID, Fact: spec.Fact, Version: spec.Version},
		Fact:       adopted,
		RecordedAt: spec.ReceivedAt.Add(time.Second),
	}
}

func TestListingCurrentFactsSeparatesPendingFromJudgedAndFollowsTheChain(t *testing.T) {
	repository, transactor, _ := newExternalTrackingFacts(t)
	ctx := t.Context()
	const tenant = "tenant-lc21-review"
	base := time.Date(2026, 9, 4, 6, 0, 0, 0, time.UTC)

	// 源 A：一条待判断（较晚发生）、一条已由所有者显式判断（首版被回指）；源 B：一条待判断。
	pendingA := reviewFactRecord(t, tenant, "syn-source-a", "RVF-A1", "RVV-A1", base.Add(2*time.Hour))
	judgedFirst := reviewFactRecord(t, tenant, "syn-source-a", "RVF-A2", "RVV-A2a", base)
	pendingB := reviewFactRecord(t, tenant, "syn-source-b", "RVF-B1", "RVV-B1", base.Add(time.Hour))
	for _, record := range []ports.ExternalTrackingFactRecord{pendingA, judgedFirst, pendingB} {
		if outcome := mustSaveTrackingFact(t, transactor, ctx, repository, record); outcome != ports.ExternalTrackingFactSaved {
			t.Fatalf("夹具 %s 落库 outcome = %s", record.Key.Fact, outcome)
		}
	}
	judgment, _ := domain.JudgeEffectiveTimeExplicitly(base.Add(10 * time.Minute))
	judgedFact, err := judgedFirst.Fact.JudgeEffectiveTime(judgment, segmentRef(t, domain.NewExternalTrackingFactVersion, "RVV-A2b"))
	if err != nil {
		t.Fatalf("判断：%v", err)
	}
	judgedSecond := ports.ExternalTrackingFactRecord{
		Key:        ports.ExternalTrackingFactKey{TenantID: judgedFirst.Key.TenantID, Fact: judgedFirst.Key.Fact, Version: judgedFact.Version()},
		Fact:       judgedFact,
		RecordedAt: judgedFirst.RecordedAt.Add(time.Minute),
	}
	if outcome := mustSaveTrackingFact(t, transactor, ctx, repository, judgedSecond); outcome != ports.ExternalTrackingFactSaved {
		t.Fatalf("判断版本落库 outcome = %s", outcome)
	}

	tenantID := segmentRef(t, domain.NewTenantID, tenant)
	sourceA := segmentRef(t, domain.NewTrackingSourceReference, "syn-source-a")

	pending, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), sourceA, ports.PendingEffectiveTimeOnly, 50, firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil {
		t.Fatalf("待判断上列：%v", err)
	}
	if len(pending) != 1 || pending[0].Fact != "RVF-A1" || pending[0].Version != "RVV-A1" {
		t.Fatalf("源 A 的待判断当前版应只有 RVF-A1：%+v", pending)
	}
	row := pending[0]
	if row.EffectiveBasis != "PENDING" || row.EffectiveAt != nil || row.EffectiveRule != "" || row.Supersedes != "" {
		t.Fatalf("待判断行不得带有效时间、规则或前版：%+v", row)
	}
	if row.Source != "syn-source-a" || row.Object != "SYN-PCL-RVF-A1" || row.Credential != "SYN-CARRIER/RVF-A1" ||
		row.SourceEvent != "evt-RVF-A1" || row.Status != "IN_TRANSIT" || row.Origin != "MATERIAL" {
		t.Fatalf("行的身份与源给的内容没有原样透出：%+v", row)
	}
	if !row.OccurredAt.Equal(base.Add(2*time.Hour)) || !row.ReceivedAt.Equal(base.Add(2*time.Hour+90*time.Second)) {
		t.Fatalf("发生/接收时间没有原样透出：%s / %s", row.OccurredAt, row.ReceivedAt)
	}

	current, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), sourceA, ports.EveryCurrentVersion, 50, firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil {
		t.Fatalf("全部当前版上列：%v", err)
	}
	if len(current) != 2 {
		t.Fatalf("源 A 应有两条当前版（一待判断、一已判断），被回指的 RVV-A2a 不上列：%+v", current)
	}
	// 按发生时间先后：RVF-A2（base）在 RVF-A1（base+2h）之前。
	if current[0].Fact != "RVF-A2" || current[0].Version != "RVV-A2b" || current[1].Fact != "RVF-A1" {
		t.Fatalf("排序应按发生时间先后且只列当前版：%+v", current)
	}
	judgedRow := current[0]
	if judgedRow.EffectiveBasis != "JUDGED_EXPLICITLY" || judgedRow.EffectiveAt == nil ||
		!judgedRow.EffectiveAt.Equal(base.Add(10*time.Minute)) || judgedRow.Supersedes != "RVV-A2a" || judgedRow.Origin != "JUDGMENT" {
		t.Fatalf("判断版本应带依据、有效时间、前版与判断来源：%+v", judgedRow)
	}

	sourceB := segmentRef(t, domain.NewTrackingSourceReference, "syn-source-b")
	pendingOfB, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), sourceB, ports.PendingEffectiveTimeOnly, 50, firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil || len(pendingOfB) != 1 || pendingOfB[0].Fact != "RVF-B1" {
		t.Fatalf("源 B 的待判断当前版应只有 RVF-B1：%v %+v", err, pendingOfB)
	}

	limited, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), sourceA, ports.EveryCurrentVersion, 1, firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil || len(limited) != 1 {
		t.Fatalf("页大小应被尊重：%v %+v", err, limited)
	}

	// 按源汇总：两家源各一条待判断，等得更久的源 B 在前；源 A 已判的那条与被回指的旧版都不计。别的租户什么都没有。
	sources, err := repository.ListPendingEffectiveTimeSources(ctx, tenantID, customerscope.All())
	if err != nil || len(sources) != 2 {
		t.Fatalf("应答出两家有待判断事实的源：%v %+v", err, sources)
	}
	if sources[0].Source != "syn-source-b" || sources[0].Pending != 1 || !sources[0].OldestReceivedAt.Equal(base.Add(time.Hour+90*time.Second)) {
		t.Fatalf("等得最久的源应在前，带条数与最早的接收时刻：%+v", sources[0])
	}
	if sources[1].Source != "syn-source-a" || sources[1].Pending != 1 || !sources[1].OldestReceivedAt.Equal(base.Add(2*time.Hour+90*time.Second)) {
		t.Fatalf("源 A 只该数还待判断的那一条：%+v", sources[1])
	}
	elsewhere, err := repository.ListPendingEffectiveTimeSources(ctx, segmentRef(t, domain.NewTenantID, "tenant-lc21-review-other"), customerscope.All())
	if err != nil || len(elsewhere) != 0 {
		t.Fatalf("别的租户不该看到这两家源：%v %+v", err, elsewhere)
	}
}

func TestListingCurrentFactsRefusesMeaninglessInput(t *testing.T) {
	repository, _, _ := newExternalTrackingFacts(t)
	ctx := t.Context()
	tenantID := segmentRef(t, domain.NewTenantID, "tenant-lc21-review")
	source := segmentRef(t, domain.NewTrackingSourceReference, "syn-source-a")

	if _, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), source, ports.EveryCurrentVersion, 0, firstPage(t, ports.ExternalTrackingFactPages))); err == nil {
		t.Fatal("非正页大小应被拒")
	}
	if _, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(), source, ports.EffectiveTimeReviewFilterInvalid, 10, firstPage(t, ports.ExternalTrackingFactPages))); err == nil {
		t.Fatal("封闭集外的过滤词应被拒，不得静默当成某一格")
	}
	empty, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, tenantID, customerscope.All(),
		segmentRef(t, domain.NewTrackingSourceReference, "syn-source-nobody"), ports.PendingEffectiveTimeOnly, 10, firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil || len(empty) != 0 {
		t.Fatalf("没有事实的源如实交回空列表：%v %+v", err, empty)
	}
}

// Covers: 人工录入的轨迹事实在读面上带出留痕；判过有效时间另成一版之后留痕仍跟着这条事实；轨迹源送来的整格缺席。
func TestListingCurrentFactsCarriesWhoEnteredAManualFactEvenAfterItWasJudged(t *testing.T) {
	repository, transactor, pool := newExternalTrackingFacts(t)
	ctx := t.Context()
	const tenant = "tenant-manual-provenance"
	base := time.Date(2026, 11, 13, 6, 0, 0, 0, time.UTC)

	manual := reviewFactRecord(t, tenant, "syn-source-m", "MPF-1", "MPV-1a", base)
	fromSource := reviewFactRecord(t, tenant, "syn-source-m", "MPF-2", "MPV-2", base.Add(time.Hour))
	for _, record := range []ports.ExternalTrackingFactRecord{manual, fromSource} {
		if outcome := mustSaveTrackingFact(t, transactor, ctx, repository, record); outcome != ports.ExternalTrackingFactSaved {
			t.Fatalf("夹具 %s 落库 outcome = %s", record.Key.Fact, outcome)
		}
	}
	enteredAt := base.Add(5 * time.Minute)
	if _, err := pool.Exec(ctx,
		`INSERT INTO transport_fulfillment.external_tracking_manual_entry
		     (tenant_id, fact_id, version_id, entered_by, original_ref, entered_at)
		 VALUES ($1, 'MPF-1', 'MPV-1a', 'SYN-OP-3', '承运商邮件 11-13.eml', $2)`, tenant, enteredAt); err != nil {
		t.Fatalf("落人工录入留痕：%v", err)
	}
	judgment, _ := domain.JudgeEffectiveTimeExplicitly(base.Add(10 * time.Minute))
	judgedFact, err := manual.Fact.JudgeEffectiveTime(judgment, segmentRef(t, domain.NewExternalTrackingFactVersion, "MPV-1b"))
	if err != nil {
		t.Fatalf("判断：%v", err)
	}
	if outcome := mustSaveTrackingFact(t, transactor, ctx, repository, ports.ExternalTrackingFactRecord{
		Key:        ports.ExternalTrackingFactKey{TenantID: manual.Key.TenantID, Fact: manual.Key.Fact, Version: judgedFact.Version()},
		Fact:       judgedFact,
		RecordedAt: manual.RecordedAt.Add(time.Minute),
	}); outcome != ports.ExternalTrackingFactSaved {
		t.Fatalf("判断版本落库 outcome = %s", outcome)
	}

	rows, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, segmentRef(t, domain.NewTenantID, tenant), customerscope.All(),
		segmentRef(t, domain.NewTrackingSourceReference, "syn-source-m"), ports.EveryCurrentVersion, 50,
		firstPage(t, ports.ExternalTrackingFactPages)))
	if err != nil || len(rows) != 2 {
		t.Fatalf("上列当前版：%v %+v", err, rows)
	}
	judged, plain := rows[0], rows[1]
	if judged.Fact != "MPF-1" || judged.Version != "MPV-1b" || judged.ManualEntry == nil ||
		judged.ManualEntry.EnteredBy != "SYN-OP-3" || judged.ManualEntry.Original != "承运商邮件 11-13.eml" ||
		!judged.ManualEntry.EnteredAt.Equal(enteredAt) {
		t.Fatalf("人工录入的事实判过之后应仍带留痕：%+v %+v", judged, judged.ManualEntry)
	}
	if plain.Fact != "MPF-2" || plain.ManualEntry != nil {
		t.Fatalf("轨迹源送来的事实不得带留痕：%+v", plain)
	}
}

// Covers: 不点名源即各家都列；object 点名几件就只列那几件的，与 q 同时给时两边认到哪边都算；q 认得承运凭证；分配方照凭证登记册带出，
// 凭证没登记过的留空。
func TestListingCurrentFactsAcrossSourcesByGoodsAndByCarrierNumber(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	repository, err := adapter.NewExternalTrackingFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	credentials, err := adapter.NewExternalCarrierCredentials(db, credentialClock{at: credentialNow})
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	base := time.Date(2026, 9, 4, 6, 0, 0, 0, time.UTC)
	for at, record := range []ports.ExternalTrackingFactRecord{
		reviewFactRecord(t, "tenant-1", "syn-source-a", "GF-1", "GV-1", base),
		reviewFactRecord(t, "tenant-1", "syn-source-b", "GF-2", "GV-2", base.Add(time.Hour)),
		reviewFactRecord(t, "tenant-1", "syn-source-b", "GF-3", "GV-3", base.Add(2*time.Hour)),
	} {
		if outcome := mustSaveTrackingFact(t, db.Transactor(), ctx, repository, record); outcome != ports.ExternalTrackingFactSaved {
			t.Fatalf("夹具 %d 落库 outcome = %s", at, outcome)
		}
	}
	mustSaveCredential(t, db.Transactor(), ctx, credentials, credentialRecord(t, credentialFixtureOptions{credential: "SYN-CARRIER/GF-2", version: "CV-1", reference: "SYN-PCL-GF-2"}))

	list := func(source domain.TrackingSourceReference, query url.Values) []string {
		t.Helper()
		decoded, err := ports.ExternalTrackingFactPages.Decode(query)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := rowsOf(repository.ListCurrentExternalTrackingFacts(ctx, segmentRef(t, domain.NewTenantID, "tenant-1"), customerscope.All(), source, ports.PendingEffectiveTimeOnly, 50, decoded))
		if err != nil {
			t.Fatal(err)
		}
		listed := make([]string, 0, len(rows))
		for _, row := range rows {
			listed = append(listed, row.Fact+" "+row.Assigner)
		}
		return listed
	}
	everySource := domain.TrackingSourceReference{}
	for name, test := range map[string]struct {
		source domain.TrackingSourceReference
		query  url.Values
		want   []string
	}{
		"各家都列":      {everySource, url.Values{}, []string{"GF-1 ", "GF-2 carrier-x", "GF-3 "}},
		"点名一家":      {segmentRef(t, domain.NewTrackingSourceReference, "syn-source-b"), url.Values{}, []string{"GF-2 carrier-x", "GF-3 "}},
		"点名两件货":     {everySource, url.Values{"object": {"SYN-PCL-GF-1", "SYN-PCL-GF-3"}}, []string{"GF-1 ", "GF-3 "}},
		"承运商单号搜得到":  {everySource, url.Values{"q": {"syn-carrier/gf-2"}}, []string{"GF-2 carrier-x"}},
		"词与货认到哪边都算": {everySource, url.Values{"q": {"syn-carrier/gf-2"}, "object": {"SYN-PCL-GF-1"}}, []string{"GF-1 ", "GF-2 carrier-x"}},
	} {
		if got := list(test.source, test.query); !slices.Equal(got, test.want) {
			t.Errorf("%s = %q, want %q", name, got, test.want)
		}
	}
}

// Covers: 各家轨迹源的现状——规则只带此刻在用的那一版，端点只带最新修订，等人判的在前、等得最久的更前；只登过规则或端点、还没有轨迹的也
// 在；条数与最近一条只数看得见的货，全都看不见又没登过东西的源不列；别的租户什么都没有。
func TestTrackingSourcesGatherRulesEndpointsAndWaitingFacts(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	facts, err := adapter.NewExternalTrackingFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := adapter.NewEffectiveTimeRuleCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	pulls, err := adapter.NewTrackingPulls(db)
	if err != nil {
		t.Fatal(err)
	}
	sources, err := adapter.NewTrackingSources(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx, transactor := t.Context(), db.Transactor()
	base := time.Date(2026, 9, 4, 6, 0, 0, 0, time.UTC)
	for _, record := range []ports.ExternalTrackingFactRecord{
		reviewFactRecord(t, "tenant-1", "syn-late", "SF-1", "SV-1", base.Add(3*time.Hour)),
		reviewFactRecord(t, "tenant-1", "syn-early", "SF-2", "SV-2", base),
		reviewFactRecord(t, "tenant-1", "syn-early", "SF-3", "SV-3", base.Add(4*time.Hour)),
	} {
		mustSaveTrackingFact(t, transactor, ctx, facts, record)
	}
	first := ruleRecord(t, ruleFixtureOptions{source: "syn-ruled", version: "R-1"})
	mustSaveRule(t, transactor, ctx, rules, first)
	revised, err := first.Rule.Revise(segmentRef(t, domain.NewEffectiveTimeRuleVersion, "R-2"), domain.EffectiveTimeRuleContent{
		SourceTimeMeaning: domain.SourceTimeIsSourceProcessing, Anchor: domain.AnchoredAtReception, Offset: time.Minute,
	})
	if err != nil {
		t.Fatal(err)
	}
	mustSaveRule(t, transactor, ctx, rules, ruleRecordOf(revised, ruleRecordedAt.Add(time.Hour)))
	fixture := trackingPullFixture{pulls: pulls, transactor: transactor}
	fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{source: "syn-early", address: "https://old.syn.example"}), base)
	fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{source: "syn-early", address: "https://new.syn.example"}), base.Add(time.Hour))

	list := func(tenant string, customers customerscope.Visibility) []string {
		t.Helper()
		listed, err := sources.ListTrackingSources(ctx, segmentRef(t, domain.NewTenantID, tenant), customers)
		if err != nil {
			t.Fatal(err)
		}
		lines := make([]string, 0, len(listed))
		for _, source := range listed {
			line := fmt.Sprintf("%s 等%d", source.Source, source.Pending)
			if source.OldestPendingAt != nil {
				line += " 最早" + source.OldestPendingAt.Format("15:04")
			}
			if source.LastReceivedAt != nil {
				line += " 最近" + source.LastReceivedAt.Format("15:04")
			}
			if source.Rule != nil {
				line += " 规则" + source.Rule.Rule.Version().String()
			}
			if source.Endpoint != nil {
				line += " 端点" + source.Endpoint.Endpoint.Endpoint()
			}
			lines = append(lines, line)
		}
		return lines
	}
	if got, want := list("tenant-1", customerscope.All()), []string{
		"syn-early 等2 最早06:01 最近10:01 端点https://new.syn.example",
		"syn-late 等1 最早09:01 最近09:01",
		"syn-ruled 等0 规则R-2",
	}; !slices.Equal(got, want) {
		t.Errorf("各家源 =\n%q\nwant\n%q", got, want)
	}
	if got, want := list("tenant-1", customerscope.Visibility{}), []string{"syn-early 等0 端点https://new.syn.example", "syn-ruled 等0 规则R-2"}; !slices.Equal(got, want) {
		t.Errorf("什么客户都看不见的 = %q, want %q", got, want)
	}
	if got := list("tenant-2", customerscope.All()); len(got) != 0 {
		t.Errorf("别的租户 = %q", got)
	}
}
