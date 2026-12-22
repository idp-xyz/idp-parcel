package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	customsdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	customsports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: dox/decisions.md「产品形态」——外部舱单引用的手工首登与版本推进在真库上经生产装配走一遍：持「录入外部舱单
// 引用」授予的操作员照承运商的材料首登一版（没有候选对象，保持待关联入册）、再推进一版；两版各有一条留痕；原样重录答
// 已在册、不多一条留痕；同一版换了范围答内容冲突；对不在册的舱单推进答不在册；持别的授予的人答未授予。只记 `S`。
func TestManuallyEnteredManifestReferencesRunThroughTheProductionAssembly(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	operators, err := aipg.NewOperatorRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	const clerk, outsider = "SYN-MANIFEST-CLERK", "SYN-MANIFEST-OUTSIDER"
	registerOperatorIn(t, db, operators, customsDecisionTenant, clerk, interval, accessidentity.DecisionExternalManifestEntry)
	registerOperatorIn(t, db, operators, customsDecisionTenant, outsider, interval, accessidentity.DecisionCustomsCaseClosure)
	minter, err := buildOperatorMinter(tokenSubjectVerifier{}, operators, admitAll{})
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	const receiveFace, reviseFace = "/customs-external-manifest-reference-manual-registrations", "/customs-external-manifest-reference-revision-manual-registrations"
	endpoints := map[string]http.Handler{}
	for _, feature := range endpointRegistry {
		if feature.wiringKey != any((*manualExternalFactsWiring)(nil)) {
			continue
		}
		mounted, err := feature.production(endpointSources{db: db}, endpointChannels{operatorDecisions: decisions})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		for _, candidate := range mounted {
			endpoints[candidate.Pattern] = candidate.Handler
		}
	}
	if endpoints[receiveFace] == nil || endpoints[reviseFace] == nil {
		t.Fatal("手工录入两口没按登记处挂上")
	}
	post := func(face, operator, body string) (int, map[string]any) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, face, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+operator)
		response := httptest.NewRecorder()
		endpoints[face].ServeHTTP(response, request)
		var answer map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
			t.Fatalf("答复不是 JSON：%s", response.Body.String())
		}
		return response.Code, answer
	}
	first := `{"manifestId":"SYN-MANIFEST-MANUAL-1","version":"v1","procedure":"SYN-PROC-CN-EXPORT","direction":"EXPORT","scope":"SYN-MOVEMENT-1","carrier":"SYN-CARRIER-X","original":"SYN-CARRIER-MANIFEST-MAIL-1"}`

	if status, answer := post(receiveFace, outsider, first); status != http.StatusForbidden {
		t.Fatalf("持别的授予的人录入 = %d %v，想要 403", status, answer)
	}
	status, answer := post(receiveFace, clerk, first)
	if status != http.StatusCreated || answer["outcome"] != "PENDING_ASSOCIATION" {
		t.Fatalf("人工首登 = %d %v", status, answer)
	}
	if status, answer = post(receiveFace, clerk, first); status != http.StatusOK || answer["outcome"] != "EXISTING" {
		t.Fatalf("原样重录 = %d %v", status, answer)
	}
	if status, answer = post(receiveFace, clerk, strings.Replace(first, "SYN-MOVEMENT-1", "SYN-MOVEMENT-OTHER", 1)); status != http.StatusOK || answer["outcome"] != "CONTENT_CONFLICT" {
		t.Fatalf("同一版换了范围 = %d %v", status, answer)
	}
	if status, answer = post(reviseFace, clerk, `{"manifestId":"SYN-MANIFEST-NOWHERE","version":"v2","scope":"SYN-MOVEMENT-2","carrier":"SYN-CARRIER-X","original":"SYN-CARRIER-MANIFEST-MAIL-2"}`); status != http.StatusOK ||
		answer["outcome"] != "NOT_FOUND" {
		t.Fatalf("对不在册的舱单推进 = %d %v", status, answer)
	}
	if status, answer = post(reviseFace, clerk, `{"manifestId":"SYN-MANIFEST-MANUAL-1","version":"v2","scope":"SYN-MOVEMENT-2","carrier":"SYN-CARRIER-X","original":"SYN-CARRIER-MANIFEST-MAIL-2"}`); status != http.StatusCreated ||
		answer["outcome"] != "REVISED" {
		t.Fatalf("人工版本推进 = %d %v", status, answer)
	}

	// 同一版再推进而范围不同：内容冲突，不答已在册。推回先前录过的版本号是又一次录入，不撞留痕的键。
	if status, answer = post(reviseFace, clerk, `{"manifestId":"SYN-MANIFEST-MANUAL-1","version":"v2","scope":"SYN-MOVEMENT-OTHER","carrier":"SYN-CARRIER-X","original":"SYN-CARRIER-MANIFEST-MAIL-2"}`); status != http.StatusOK ||
		answer["outcome"] != "CONTENT_CONFLICT" {
		t.Fatalf("同一版换了范围再推进 = %d %v", status, answer)
	}
	if status, answer = post(reviseFace, clerk, `{"manifestId":"SYN-MANIFEST-MANUAL-1","version":"v1","scope":"SYN-MOVEMENT-1","carrier":" SYN-CARRIER-X ","original":"SYN-CARRIER-MANIFEST-MAIL-3"}`); status != http.StatusCreated ||
		answer["outcome"] != "REVISED" {
		t.Fatalf("推回先前的版本号 = %d %v", status, answer)
	}
	if status, answer = post(reviseFace, clerk, `{"manifestId":"SYN-MANIFEST-MANUAL-1","version":"v2","scope":"SYN-MOVEMENT-2","carrier":"SYN-CARRIER-X","original":"SYN-CARRIER-MANIFEST-MAIL-2"}`); status != http.StatusCreated ||
		answer["outcome"] != "REVISED" {
		t.Fatalf("再推进到 v2 = %d %v", status, answer)
	}

	rows, err := pool.Query(t.Context(),
		`SELECT version_id || '|' || entered_by || '|' || original_ref FROM customs_compliance.external_manifest_manual_entry
		  WHERE tenant_id = $1 AND carrier_ref = 'SYN-CARRIER-X' AND manifest_id = 'SYN-MANIFEST-MANUAL-1' ORDER BY entered_at`, customsDecisionTenant)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var trail []string
	for rows.Next() {
		var row string
		if err := rows.Scan(&row); err != nil {
			t.Fatal(err)
		}
		trail = append(trail, row)
	}
	who := "OPERATOR/" + customsDecisionIssuer + "#" + clerk
	if len(trail) != 4 || trail[0] != "v1|"+who+"|SYN-CARRIER-MANIFEST-MAIL-1" || trail[1] != "v2|"+who+"|SYN-CARRIER-MANIFEST-MAIL-2" ||
		trail[2] != "v1|"+who+"|SYN-CARRIER-MANIFEST-MAIL-3" || trail[3] != "v2|"+who+"|SYN-CARRIER-MANIFEST-MAIL-2" {
		t.Fatalf("留痕 = %v", trail)
	}
	var references int
	var current string
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*), min(version_id) FROM customs_compliance.external_manifest_reference WHERE tenant_id = $1 AND manifest_id = 'SYN-MANIFEST-MANUAL-1'`,
		customsDecisionTenant).Scan(&references, &current); err != nil {
		t.Fatal(err)
	}
	if references != 1 || current != "v2" {
		t.Fatalf("引用 %d 条、当前版本 %q，想要 1 条 v2", references, current)
	}
}

// Covers: 人先录了一版、承运商系统随后送来同一版而范围不同——在真库上以承运商系统为准：引用换成它的，读面不再说是人工录入，
// 被取代的那一份（谁、凭哪份原件、当时录的范围）照样读得到，并多交一份意图。
func TestACarrierDeclarationSupersedesTheHandEnteredManifestAndKeepsWhatWasEntered(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	manifests, err := buildManifestReferencesOrchestration(db)
	if err != nil {
		t.Fatal(err)
	}
	command := func(scope string, at time.Time) customsapp.ReceiveManifestCommand {
		return customsapp.ReceiveManifestCommand{
			TenantID: mustValue(t, customsdomain.NewTenantID, "SYN-TENANT-1"),
			Spec: customsdomain.ExternalManifestReferenceSpec{
				Manifest:  mustValue(t, customsdomain.NewExternalManifestID, "SYN-MANIFEST-SUPERSEDED"),
				Version:   mustValue(t, customsdomain.NewManifestSourceVersion, "V1"),
				Carrier:   mustValue(t, customsdomain.NewCarrierResponsibilityReference, "SYN-CARRIER-X"),
				Procedure: mustValue(t, customsdomain.NewCustomsProcedureReference, "SYN-EXPORT/GENERAL"),
				Direction: customsdomain.ExportManifest,
				Scope:     mustValue(t, customsdomain.NewDecisionScopeReference, scope), SourceFact: "SYN-FACT-" + scope, AcceptedAt: at,
			},
		}
	}
	// 纳秒尾数落库时会被截短，认「在册的就是人录的那一次」不能因此认不出。
	enteredAt := time.Date(2026, 12, 22, 2, 0, 0, 123456789, time.UTC)
	byHand := command("SYN-MOVEMENT-WRONG", enteredAt)
	byHand.EnteredBy, byHand.Original = "OPERATOR/https://issuer#alice", "SYN-CARRIER-MAIL-1"
	declared := command("SYN-MOVEMENT-1", enteredAt.Add(time.Hour))
	for step, probe := range []struct {
		command customsapp.ReceiveManifestCommand
		want    customsapp.ManifestOutcome
	}{
		{byHand, customsapp.ManifestPendingAssociation}, {declared, customsapp.ManifestPendingAssociation},
		{declared, customsapp.ManifestExisting}, {byHand, customsapp.ManifestContentConflict},
	} {
		if result, err := manifests.Receive(t.Context(), probe.command); err != nil || result.Outcome() != probe.want {
			t.Fatalf("第 %d 步：%v %q，想要 %q", step, err, result.Outcome(), probe.want)
		}
	}
	views, err := ccpostgres.NewOperationsRecordViews(db)
	if err != nil {
		t.Fatal(err)
	}
	query, err := customsports.ExternalManifestReferencePages.DecodeRaw("")
	if err != nil {
		t.Fatal(err)
	}
	listed, err := views.ListExternalManifestReferences(t.Context(), byHand.TenantID, customerscope.All(), 10, query)
	if err != nil || len(listed.Rows) != 1 {
		t.Fatalf("上列：%v %+v", err, listed)
	}
	row := listed.Rows[0]
	if row.Scope != "SYN-MOVEMENT-1" || row.EnteredBy != "" || row.Superseded == nil || row.Superseded.EnteredBy != "OPERATOR/https://issuer#alice" ||
		row.Superseded.Original != "SYN-CARRIER-MAIL-1" || row.Superseded.Scope != "SYN-MOVEMENT-WRONG" || row.Superseded.Version != "V1" ||
		!row.Superseded.SupersededAt.Equal(row.AcceptedAt) {
		t.Fatalf("在册行 %+v，被取代的 %+v", row, row.Superseded)
	}
	var intents int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE event_type = 'customs-compliance.manifest.recorded'`).Scan(&intents); err != nil || intents != 2 {
		t.Fatalf("意图 %d 份（%v），想要人录一份、取代一份", intents, err)
	}
}

// Covers: 承运商系统有没有完整声明过这份舱单，决定它的首登取不取代在册的。人录后又由人推进过的照样取代；承运商只送了版本推进的，
// 程序仍是人录的，它随后送来完整的同一版取代得掉，送来更早的一版是迟到、不退回；承运商确认过人录的那一版之后，重发不退版本。
func TestWhetherTheCarrierEverDeclaredTheManifestDecidesWhatItsRegistrationReplaces(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	manifests, err := buildManifestReferencesOrchestration(db)
	if err != nil {
		t.Fatal(err)
	}
	const wrong, right = "SYN-IMPORT/WRONG", "SYN-EXPORT/GENERAL"
	type step struct {
		revise, byHand     bool
		version, procedure string
		want               customsapp.ManifestOutcome
	}
	const pending, revised, existing, conflict = customsapp.ManifestPendingAssociation, customsapp.ManifestRevised, customsapp.ManifestExisting, customsapp.ManifestVersionConflict
	for name, probe := range map[string]struct {
		steps                          []step
		version, procedure, superseded string
	}{
		"HAND-ADVANCED": {[]step{{byHand: true, version: "V1", procedure: wrong, want: pending}, {revise: true, byHand: true, version: "V2", want: revised},
			{version: "V3", procedure: right, want: pending}}, "V3", right, "V2"},
		"CARRIER-REVISED": {[]step{{byHand: true, version: "V1", procedure: wrong, want: pending}, {revise: true, version: "V2", want: revised},
			{version: "V1", procedure: right, want: conflict}, {version: "V2", procedure: right, want: pending}}, "V2", right, "V1"},
		"CARRIER-CONFIRMED": {[]step{{byHand: true, version: "V1", procedure: right, want: pending}, {version: "V1", procedure: right, want: existing},
			{revise: true, byHand: true, version: "V2", want: revised}, {version: "V1", procedure: right, want: conflict}}, "V2", right, ""},
	} {
		tenant := mustValue(t, customsdomain.NewTenantID, "SYN-TENANT-1")
		carrier := mustValue(t, customsdomain.NewCarrierResponsibilityReference, "SYN-CARRIER-X")
		manifest := mustValue(t, customsdomain.NewExternalManifestID, name)
		for index, step := range probe.steps {
			at := time.Date(2026, 12, 22, 2+index, 0, 0, 0, time.UTC)
			version, scope := mustValue(t, customsdomain.NewManifestSourceVersion, step.version), mustValue(t, customsdomain.NewDecisionScopeReference, "SYN-MOVEMENT-1")
			var enteredBy, original string
			if step.byHand {
				enteredBy, original = "OPERATOR/https://issuer#alice", "SYN-MAIL"
			}
			var result customsapp.ManifestResult
			var err error
			if step.revise {
				result, err = manifests.Revise(t.Context(), customsapp.ReviseManifestCommand{TenantID: tenant, Carrier: carrier, Manifest: manifest,
					Version: version, Scope: scope, SourceFact: "SYN-FACT", At: at, EnteredBy: enteredBy, Original: original})
			} else {
				result, err = manifests.Receive(t.Context(), customsapp.ReceiveManifestCommand{TenantID: tenant, EnteredBy: enteredBy, Original: original,
					Spec: customsdomain.ExternalManifestReferenceSpec{Manifest: manifest, Version: version, Carrier: carrier,
						Procedure: mustValue(t, customsdomain.NewCustomsProcedureReference, step.procedure), Direction: customsdomain.ExportManifest,
						Scope: scope, SourceFact: "SYN-FACT", AcceptedAt: at}})
			}
			if err != nil || result.Outcome() != step.want {
				t.Fatalf("%s 第 %d 步：%v %q，想要 %q", name, index, err, result.Outcome(), step.want)
			}
		}
		var version, procedure, superseded string
		if err := pool.QueryRow(t.Context(), `SELECT m.version_id, m.procedure_ref, COALESCE((SELECT string_agg(e.version_id, ',')
			FROM customs_compliance.external_manifest_manual_entry e WHERE e.manifest_id = m.manifest_id AND e.superseded_at IS NOT NULL), '')
			FROM customs_compliance.external_manifest_reference m WHERE m.manifest_id = $1`, name).Scan(&version, &procedure, &superseded); err != nil ||
			version != probe.version || procedure != probe.procedure || superseded != probe.superseded {
			t.Fatalf("%s 在册 %s %s，被取代的 %q（%v）", name, version, procedure, superseded, err)
		}
	}
}
