package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

const (
	claimsDesk    = "SYN-CLAIMS-DESK"
	claimsClerk   = "SYN-CLAIMS-CLERK"
	claimsBlind   = "SYN-CLAIMS-BLIND"
	claimsForeign = "SYN-CLAIMS-FOREIGN"
	claimDeskPath = "/claim-handling?"
)

// Covers: UC-VE-007 受理之后各步的生产装配（真库）——客服替客户登记一项索赔，系统核五件事，核不了的由人逐件裁定，资格通过后认定责任、
// 复核维持与改判，一路记下谁凭什么办的；一份规则都没登记的租户照样办得到头。各步认各自的授予；代登记与撤回只办看得见的客户；交给
// 结算的只有新结论，维持不再交一份。测试输入是隔离合成，只记 `S`。
func TestAClaimIsHandledFromEntryToReviewThroughTheProductionFaces(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	router := claimHandlingRouter(t, db)
	call := func(method, path, operator string, payload map[string]string) (int, map[string]any) {
		t.Helper()
		body := ""
		if payload != nil {
			encoded, err := json.Marshal(payload)
			if err != nil {
				t.Fatal(err)
			}
			body = string(encoded)
		}
		response := warehouseRequest(router, method, path, operator, body)
		var answer map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
			t.Fatalf("%s 的答复不是 JSON：%s", path, response.Body.String())
		}
		return response.Code, answer
	}
	expect := func(what string, status int, answer map[string]any, wantStatus int, wantOutcome, wantReason string) {
		t.Helper()
		reason, _ := answer["reason"].(string)
		if status != wantStatus || answer["outcome"] != wantOutcome || reason != wantReason {
			t.Fatalf("%s = %d %v，want %d %s/%s", what, status, answer, wantStatus, wantOutcome, wantReason)
		}
	}

	// 登记之前先看这件包裹能怎么登。
	status, options := call(http.MethodGet, "/claim-entry-options?parcel="+claimParcel, claimsDesk, nil)
	if contracts, _ := options["contracts"].([]any); status != http.StatusOK || options["customer"] != syntheticCustomerAccount || len(contracts) != 1 {
		t.Fatalf("登记选项 = %d %v", status, options)
	}
	entry := map[string]string{
		"entryId": "SYN-ENTRY-1", "parcel": claimParcel, "contract": claimOwnContract, "kind": "LOSS", "applicant": "SYN-APPLICANT-01",
		"submittedAt": time.Now().Add(-48 * time.Hour).UTC().Format(time.RFC3339), "original": "SYN-MAIL-1",
	}
	status, answer := call(http.MethodPost, "/claim-manual-entries", claimsBlind, entry)
	expect("看不见这个客户的人登记", status, answer, http.StatusOK, "NOT_ACCEPTED", "PARCEL_NOT_ATTRIBUTED")
	status, answer = call(http.MethodPost, "/claim-manual-entries", claimsDesk, entry)
	expect("登记", status, answer, http.StatusCreated, "CLAIM_RECEIVED", "")
	if number, _ := answer["documentNumber"].(string); !strings.HasPrefix(number, "CLM-") {
		t.Fatalf("没带回索赔单据号：%v", answer)
	}
	batch, item := answer["batch"].(string), answer["item"].(string)
	status, answer = call(http.MethodPost, "/claim-manual-entries", claimsDesk, entry)
	expect("重发同一份", status, answer, http.StatusOK, "CLAIM_EXISTING_RESULT", "")

	step := func(path, operator string, more map[string]string) (int, map[string]any) {
		t.Helper()
		payload := map[string]string{"batch": batch, "item": item}
		for key, value := range more {
			payload[key] = value
		}
		return call(http.MethodPost, path, operator, payload)
	}
	describe := func() map[string]any {
		t.Helper()
		status, answer := call(http.MethodGet, claimDeskPath+url.Values{"batch": {batch}, "item": {item}}.Encode(), claimsDesk, nil)
		if status != http.StatusOK || answer["outcome"] != "CLAIM_DESCRIBED" {
			t.Fatalf("读全貌 = %d %v", status, answer)
		}
		return answer
	}
	stageOf := func(description map[string]any) any { return description["claim"].(map[string]any)["stage"] }

	before := describe()
	if checks, _ := before["checks"].([]any); stageOf(before) != "AWAITING_SCREEN" || len(checks) != 5 {
		t.Fatalf("登记之后的全貌 = %v", before)
	}
	status, answer = step("/claim-eligibility-screens", claimsDesk, nil)
	expect("规则都没登时核资格", status, answer, http.StatusOK, "UNDECIDED", "ELIGIBILITY_FILING_DEADLINE_NOT_REGISTERED")
	if status, answer = step("/claim-eligibility-rulings", claimsClerk, map[string]string{"ruling": "WITHIN_DEADLINE", "reason": "当天来信"}); status != http.StatusForbidden {
		t.Fatalf("只能核资格的人裁定 = %d %v，want 403", status, answer)
	}
	for _, ruling := range []string{"WITHIN_DEADLINE", "MATERIALS_SUFFICIENT", "APPLICANT_VERIFIED"} {
		status, answer = step("/claim-eligibility-rulings", claimsDesk, map[string]string{"ruling": ruling, "reason": "SYN-REASON-" + ruling})
		expect("裁定 "+ruling, status, answer, http.StatusCreated, "RULING_RECORDED", "")
	}
	if screening, _ := answer["screening"].(map[string]any); screening["outcome"] != "CLAIM_SCREENED" || screening["screen"] != "ELIGIBLE" {
		t.Fatalf("最后一件裁完没有当场核出资格通过：%v", answer)
	}

	conclusion := map[string]string{"conclusion": "PARTIALLY_ESTABLISHED", "basis": "内件少一件，外箱完好"}
	status, answer = step("/claim-liability-conclusions", claimsDesk, conclusion)
	expect("没有复核期限就认定责任", status, answer, http.StatusOK, "UNDECIDED", "CONCLUSION_REVIEW_DEADLINE_NOT_REGISTERED")
	conclusion["reviewBy"] = time.Now().Add(30 * 24 * time.Hour).UTC().Format(time.RFC3339)
	status, answer = step("/claim-liability-conclusions", claimsDesk, conclusion)
	expect("认定责任", status, answer, http.StatusCreated, "CLAIM_CONCLUDED", "")
	handedOff := func() int {
		t.Helper()
		var rows int
		if err := pool.QueryRow(t.Context(),
			`SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE event_type = 'visibility-exception.claim-liability.concluded'`).Scan(&rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	status, answer = step("/claim-liability-reviews", claimsDesk, map[string]string{"conclusion": "PARTIALLY_ESTABLISHED", "basis": "没有新证据"})
	expect("复核维持", status, answer, http.StatusCreated, "CONCLUSION_UPHELD", "")
	if got := handedOff(); got != 1 {
		t.Fatalf("维持之后交给结算 %d 份，want 1", got)
	}
	status, answer = step("/claim-liability-reviews", claimsDesk, map[string]string{"conclusion": "FULLY_ESTABLISHED", "basis": "监控显示装车前跌落"})
	expect("复核改判", status, answer, http.StatusCreated, "CLAIM_REVIEWED", "")
	if got := handedOff(); got != 2 {
		t.Fatalf("改判之后交给结算 %d 份，want 2", got)
	}
	status, answer = step("/claim-withdrawals", claimsDesk, map[string]string{"original": "SYN-MAIL-2"})
	expect("有结论之后撤回", status, answer, http.StatusOK, "CONCLUSION_ALREADY_RECORDED", "")

	after := describe()
	var actions []string
	for _, record := range after["records"].([]any) {
		entry := record.(map[string]any)
		if entry["recordedBy"] != customsDecisionIssuer+"#"+claimsDesk {
			t.Fatalf("办理记录没写清是谁办的：%v", entry)
		}
		actions = append(actions, entry["action"].(string))
	}
	want := []string{"RECORDED_ON_BEHALF", "DIMENSION_RULED", "DIMENSION_RULED", "DIMENSION_RULED", "ELIGIBILITY_SCREENED",
		"LIABILITY_CONCLUDED", "LIABILITY_REVIEWED", "LIABILITY_REVIEWED"}
	if stageOf(after) != "AWAITING_COMPENSATION" || !reflect.DeepEqual(actions, want) {
		t.Fatalf("stage = %v，经过 = %v，want %v", stageOf(after), actions, want)
	}
	claim := after["claim"].(map[string]any)
	if claim["conclusion"] != "FULLY_ESTABLISHED" || claim["priorConclusion"] != "PARTIALLY_ESTABLISHED" || claim["conclusionVersion"] != float64(2) {
		t.Fatalf("改判之后的结论 = %v", claim)
	}

	status, answer = call(http.MethodGet, claimDeskPath+url.Values{"batch": {batch}, "item": {item}}.Encode(), claimsForeign, nil)
	if status != http.StatusOK || answer["outcome"] != "CLAIM_NOT_FOUND" || len(answer) != 1 {
		t.Fatalf("另一个租户读这一项 = %d %v", status, answer)
	}
}

// 租户自己的索赔类型：人只写名称，代码由系统生成；重发同一个名称答原来那个，改名不换代码。
func TestClaimTermsAreNamedByPeopleAndCodedByTheSystem(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	router := claimHandlingRouter(t, db)
	type term struct{ Kind, Ref, Name string }
	save := func(body string, wantStatus int, wantOutcome string) term {
		t.Helper()
		response := warehouseRequest(router, http.MethodPost, "/claim-term-registrations", claimsDesk, body)
		var answer struct {
			Outcome string
			Term    term
		}
		if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != wantStatus || answer.Outcome != wantOutcome {
			t.Fatalf("登记 %s = %d %s，want %d %s", body, response.Code, response.Body, wantStatus, wantOutcome)
		}
		return answer.Term
	}
	first := save(`{"kind":"CLAIM_KIND","name":"受潮"}`, http.StatusCreated, "TERM_REGISTERED")
	if first.Ref == "" || first.Name != "受潮" {
		t.Fatalf("登记交回 %+v", first)
	}
	if again := save(`{"kind":"CLAIM_KIND","name":" 受潮 "}`, http.StatusOK, "TERM_ALREADY_REGISTERED"); again != first {
		t.Fatalf("重登交回 %+v，want %+v", again, first)
	}
	if renamed := save(`{"kind":"CLAIM_KIND","ref":"`+first.Ref+`","name":"受潮变质"}`, http.StatusCreated, "TERM_RENAMED"); renamed.Ref != first.Ref {
		t.Fatalf("改名换了代码：%+v", renamed)
	}
	save(`{"kind":"CLAIM_KIND","ref":"SYN-NOWHERE","name":"别的"}`, http.StatusOK, "TERM_NOT_FOUND")
	if response := warehouseRequest(router, http.MethodPost, "/claim-term-registrations", claimsDesk, `{"kind":"CLAIM_KIND","name":" "}`); response.Code != http.StatusBadRequest {
		t.Fatalf("空名称 = %d，want 400", response.Code)
	}
	tooLong := `{"kind":"CLAIM_KIND","name":"` + strings.Repeat("长", 61) + `"}`
	if response := warehouseRequest(router, http.MethodPost, "/claim-term-registrations", claimsDesk, tooLong); response.Code != http.StatusBadRequest {
		t.Fatalf("过长的名称 = %d，want 400", response.Code)
	}
	if response := warehouseRequest(router, http.MethodPost, "/claim-term-registrations", claimsClerk, `{"kind":"CLAIM_KIND","name":"别的"}`); response.Code != http.StatusForbidden {
		t.Fatalf("没有登记册写授予 = %d，want 403", response.Code)
	}
	var listed struct{ Terms []term }
	response := warehouseRequest(router, http.MethodGet, "/claim-terms", claimsDesk, "")
	if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil || len(listed.Terms) != 1 || listed.Terms[0] != (term{"CLAIM_KIND", first.Ref, "受潮变质"}) {
		t.Fatalf("目录 = %s（%v）", response.Body, err)
	}
}

// claimHandlingRouter 经生产登记处与编排挂起索赔这一特性：一件已接受委托的包裹、它那个客户的可索赔范围、单据编号时区，以及四个授予
// 各不相同的操作员。
func claimHandlingRouter(t *testing.T, db *bentopg.DB) http.Handler {
	t.Helper()
	ctx := t.Context()
	command := trackingViewSubmissionCommand(t, claimParcel)
	submitOnRealAssembly(t, db, command)
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	request, found, err := requests.FindBySourceIdentity(ctx, command.Identity)
	if err != nil || !found {
		t.Fatalf("读回委托：err=%v found=%v", err, found)
	}
	acceptAndSave(t, db, requests, command, request)
	seedContractOnlyClosure(t, db)

	registrar, err := vepostgres.NewCatalogRegistrar(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := registrar.RegisterClaimEligibility(txCtx, mustValue(t, vedomain.NewTenantID, "SYN-TENANT-01"), veports.ClaimEligibilityRegistration{
			Header:       veports.CatalogApprovalHeader{Version: "SYN-CLAIM-RULES-1", ApprovedBy: "SYN-OPERATOR-1"},
			Contract:     mustValue(t, vedomain.NewContractScopeReference, claimOwnContract),
			Customer:     mustValue(t, vedomain.NewCustomerAccountReference, syntheticCustomerAccount),
			CoveredKinds: []vedomain.ClaimKindReference{mustValue(t, vedomain.NewClaimKindReference, "LOSS")},
		})
		return err
	}); err != nil {
		t.Fatalf("登记可索赔范围：%v", err)
	}
	numbers := documentNumberingComponents(t, db)
	if registered, err := numbers.Registrations.RegisterTimeZone(ctx, docnumber.RegisterTimeZoneCommand{
		Tenant: "SYN-TENANT-01", TimeZone: "Asia/Shanghai", EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), RegisteredBy: "SYN-TEST",
	}); err != nil || registered.Outcome != docnumber.VersionRegistered {
		t.Fatalf("登单据编号时区：%+v %v", registered, err)
	}

	operators, err := aipg.NewOperatorRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	registerOperatorIn(t, db, operators, "SYN-TENANT-01", claimsDesk, interval, accessidentity.DecisionClaimRecordOnBehalf,
		accessidentity.DecisionClaimEligibilityScreening, accessidentity.DecisionClaimEligibilityRuling,
		accessidentity.DecisionClaimLiabilityConclusion, accessidentity.DecisionClaimLiabilityReview)
	registerOperatorIn(t, db, operators, "SYN-TENANT-01", claimsClerk, interval, accessidentity.DecisionClaimEligibilityScreening)
	registerOperatorSeeing(t, db, operators, "SYN-TENANT-01", claimsBlind, interval, claimOtherAccount, accessidentity.DecisionClaimRecordOnBehalf)
	registerOperatorIn(t, db, operators, "SYN-TENANT-02", claimsForeign, interval, accessidentity.DecisionClaimEligibilityScreening)
	grantFace := func(tenant, subject string, face accessidentity.CapabilityFace) {
		t.Helper()
		operator, err := accessidentity.NewOperatorSubject(customsDecisionIssuer, subject)
		if err != nil {
			t.Fatal(err)
		}
		grant, err := accessidentity.NewOperatorGrant(tenant, "SYN-GRANT-"+subject+"-"+face.String(), operator, face, interval, "SYN-BASIS-GRANT")
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			_, err := operators.RegisterGrant(txCtx, grant)
			return err
		}); err != nil {
			t.Fatalf("登授予：%v", err)
		}
	}
	grantFace("SYN-TENANT-01", claimsDesk, accessidentity.CapabilityMasterDataAndOperationsRead)
	grantFace("SYN-TENANT-01", claimsDesk, accessidentity.CapabilityRegistryConfigurationWrite)
	grantFace("SYN-TENANT-02", claimsForeign, accessidentity.CapabilityMasterDataAndOperationsRead)

	minter, err := buildOperatorMinter(tokenSubjectVerifier{}, operators, admitAll{})
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	registries, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	reads, err := buildOperatorOperationsReads(minter)
	if err != nil {
		t.Fatal(err)
	}
	registries.visibilityOperationsRead = reads.visibilityOperationsRead
	claims, err := buildClaimsOrchestration(db, numbers)
	if err != nil {
		t.Fatalf("装配索赔编排：%v", err)
	}
	terms, termRegistrar, err := buildClaimTerms(db)
	if err != nil {
		t.Fatalf("装配索赔目录：%v", err)
	}
	for _, feature := range endpointRegistry {
		if feature.wiringKey == any((*claimsWiring)(nil)) {
			return httpapi.NewWithEndpoints(buildinfo.Info{}, feature.mountWith(
				endpointChannels{operatorDecisions: decisions, operatorRegistries: registries},
				claimsWiring{claims: claims, desk: claims, handling: claims, entryOptions: claims, terms: terms, termRegistrar: termRegistrar}))
		}
	}
	t.Fatal("登记处没有索赔这一特性")
	return nil
}

// seedContractOnlyClosure 给已接受委托回指的那次商业解析配上一份只采用了客户合同的闭包：没有客户服务规则，期限与最低材料就都没登。
func seedContractOnlyClosure(t *testing.T, db *bentopg.DB) {
	t.Helper()
	tenant := mustValue(t, pcdomain.NewTenantID, "SYN-TENANT-01")
	scope := mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-PC-SCOPE-1")
	anchor, err := pcdomain.NewSelectionAnchor(time.Date(2026, 8, 21, 10, 0, 0, 0, time.UTC),
		mustValue(t, pcdomain.NewAnchorPolicyVersion, "SYN-ANCHOR-POLICY-1"))
	if err != nil {
		t.Fatal(err)
	}
	closure, err := pcdomain.RehydrateCommercialClosure(pcdomain.RehydrateCommercialClosureSpec{
		Outcome: pcdomain.UniquelyResolved, ResolutionID: mustValue(t, pcdomain.NewResolutionID, "SYN-RES-1"),
		Key: pcdomain.ClosureResolutionKey{
			TenantID:             tenant,
			CustomerAccountID:    mustValue(t, pcdomain.NewCustomerAccountID, syntheticCustomerAccount),
			LegalEntityCandidate: mustValue(t, pcdomain.NewLegalEntityReference, "SYN-LE-01"),
			Scope:                scope,
			Purpose:              pcdomain.AcceptanceControlPurpose, Anchor: anchor,
			RequiredBases: []pcdomain.CommercialObjectKind{pcdomain.CustomerContractObject},
		},
		Anchor: anchor, ViewRevision: mustValue(t, pcdomain.NewAuthorityViewRevision, "SYN-VIEW-1"),
		Adopted: []pcdomain.RehydrateAdoptedBasisSpec{{
			Kind:    pcdomain.CustomerContractObject,
			Version: effectiveCommercialShell(t, tenant, pcdomain.CustomerContractObject, claimOwnContract, scope),
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		outcome, err := resolutions.Save(txCtx, closure)
		if err == nil && outcome != pcports.ResolutionSaved {
			err = errors.New("resolution: " + outcome.String())
		}
		return err
	}); err != nil {
		t.Fatalf("落闭包：%v", err)
	}
}
