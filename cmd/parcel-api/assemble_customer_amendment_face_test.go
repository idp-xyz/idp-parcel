package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	pgpostgres "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/postgres"
	pgdomain "go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件证资料修订口经首方渠道在 parcel-api 装配点接通（票 first-party-api/10；ADR-0311）。合成主体、账户只记 `S`。

const amendmentPath = "/v1/shipment-requests/source-data-amendments"

// registerAmendmentAdmission 给 SYN-TENANT-01 在资料修订口上登准入范围对照与权威区间，登法同种子。
func registerAmendmentAdmission(t *testing.T, db *bentopg.DB, authority string) {
	t.Helper()
	mappings, err := aipg.NewAdmissionScopeMappings(db)
	if err != nil {
		t.Fatal(err)
	}
	intervals, err := pgpostgres.NewAuthorityIntervals(db)
	if err != nil {
		t.Fatal(err)
	}
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	validity, err := accessidentity.NewEffectiveInterval(from, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	requirement := accessidentity.AdmissionRequirement{
		Capability: accessidentity.CustomerCommandAdmissionCapability,
		FactKind:   accessidentity.CustomerCapabilitySourceDataAmendment.String(),
	}
	mapping, err := accessidentity.NewAdmissionScopeMapping("SYN-TENANT-01", "SYN-MAP-CC-AMENDMENT", requirement, customerCommandScope, validity, "SYN-BASIS-MAPPING")
	if err != nil {
		t.Fatal(err)
	}
	err = db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		outcome, err := mappings.RegisterAdmissionScopeMapping(txCtx, mapping)
		if err != nil {
			return err
		}
		if outcome != accessidentity.AdmissionScopeMappingRecorded {
			return errors.New("admission scope mapping: " + string(outcome))
		}
		return intervals.Append(txCtx, pgdomain.AuthorityInterval{
			ObjectScope: customerCommandScope, Capability: requirement.Capability, FactKind: requirement.FactKind,
			Authority: authority, From: from,
		})
	})
	if err != nil {
		t.Fatalf("登修订口对照与区间：%v", err)
	}
}

// amendmentBody 是对 customerDraftBody 那一单的一次收件地址更正：只带邮编。extra 追加在末尾供自报字段用。
func amendmentBody(accessRequestID, originalID, shipmentRequestID, basis, postalCode, extra string) string {
	return `{
  "accessRequestId": "` + accessRequestID + `",
  "originalAccessRequestId": "` + originalID + `",
  "shipmentRequestId": "` + shipmentRequestID + `",
  "basisVersionId": "` + basis + `",
  "dataGroup": "DELIVERY_PLACE",
  "intent": "CORRECTION",
  "reason": "SYN-REASON-ADDRESS-FIX",
  "postalCode": "` + postalCode + `"` + extra + `
}`
}

// rulePackageOf 是 synAdoptedRulePackage 按租户展开：规则包版本属哪个租户由调用方定。
func rulePackageOf(t *testing.T, tenant string) pcdomain.CommercialVersion {
	t.Helper()
	approvedAt := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	interval, err := pcdomain.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	approval, err := pcdomain.NewApprovalBasis(
		mustValue(t, pcdomain.NewApprovalReference, "SYN-APPROVAL-RULES-1"),
		mustValue(t, pcdomain.NewCommercialSourceReference, "SYN-SOURCE-RULES-1"), approvedAt)
	if err != nil {
		t.Fatal(err)
	}
	live, err := pcdomain.RehydrateCommercialVersion(pcdomain.RehydrateCommercialVersionSpec{
		TenantID: mustValue(t, pcdomain.NewTenantID, tenant), Kind: pcdomain.AcceptanceRulePackageObject,
		ObjectID: mustValue(t, pcdomain.NewCommercialObjectID, "SYN-RULES-1"), Version: mustValue(t, pcdomain.NewCommercialVersionLabel, "v1"),
		Scope:         mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-PC-SCOPE-1"),
		ContentDigest: mustValue(t, pcdomain.NewCommercialContentDigest, "sha256:SYN-RULES-1"),
		Effective:     interval, Status: pcdomain.CommercialVersionEffective, Approval: approval,
		PublishedAt: approvedAt, EffectiveAt: approvedAt.Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	return live
}

// seedClosureFor 是 seedAdoptedClosure 按来源身份展开：接受时固定的解析 SYN-RES-1 回指到规则包版本。
func seedClosureFor(t *testing.T, db *bentopg.DB, identity domain.SourceIdentity, rules pcdomain.CommercialVersion) {
	t.Helper()
	anchor, err := pcdomain.NewSelectionAnchor(time.Date(2026, 8, 21, 10, 0, 0, 0, time.UTC), mustValue(t, pcdomain.NewAnchorPolicyVersion, "SYN-ANCHOR-POLICY-1"))
	if err != nil {
		t.Fatal(err)
	}
	closure, err := pcdomain.RehydrateCommercialClosure(pcdomain.RehydrateCommercialClosureSpec{
		Outcome: pcdomain.UniquelyResolved, ResolutionID: mustValue(t, pcdomain.NewResolutionID, "SYN-RES-1"),
		Key: pcdomain.ClosureResolutionKey{
			TenantID:             mustValue(t, pcdomain.NewTenantID, identity.TenantID().String()),
			CustomerAccountID:    mustValue(t, pcdomain.NewCustomerAccountID, identity.CustomerAccountID().String()),
			LegalEntityCandidate: mustValue(t, pcdomain.NewLegalEntityReference, "SYN-LE-01"),
			Scope:                mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-PC-SCOPE-1"),
			Purpose:              pcdomain.AcceptanceControlPurpose, Anchor: anchor,
			RequiredBases: []pcdomain.CommercialObjectKind{pcdomain.AcceptanceRulePackageObject},
		},
		Anchor: anchor, ViewRevision: mustValue(t, pcdomain.NewAuthorityViewRevision, "SYN-VIEW-1"),
		Adopted: []pcdomain.RehydrateAdoptedBasisSpec{{Kind: pcdomain.AcceptanceRulePackageObject, Version: rules}},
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

// registerSelfServiceKey 登记 SYN-TENANT-01 / SYN-ACCOUNT-01 的解析键行（与种子 resolution-key-syn-account-01 同值的最小形）：
// 直客坐标映射的法人与范围取自它。
func registerSelfServiceKey(t *testing.T, db *bentopg.DB) {
	t.Helper()
	keys, err := pspostgres.NewCommercialResolutionKeyStore(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		outcome, err := keys.RegisterResolutionKey(txCtx, pspartycommercial.ResolutionKeyRow{
			TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-ACCOUNT-01", Scope: "SYN-SCOPE-01", LegalEntity: "SYN-LE-01",
			AnchorPolicy: pspartycommercial.SubmissionOccurrenceAnchorPolicy, RequiredBases: []string{"ACCEPTANCE_RULE_PACKAGE"},
		}, pspartycommercial.ResolutionKeyRevision{})
		if err == nil && outcome != pspartycommercial.ResolutionKeySaved {
			err = errors.New("resolution key: " + outcome.String())
		}
		return err
	}); err != nil {
		t.Fatalf("登解析键：%v", err)
	}
}

// seedSelfServiceGrant 为 SYN-TENANT-01 登一条与演示种子同形的授予（SYN-AUTH-SOURCE-AMEND-01：SOURCE_DATA_AMENDMENT × CUSTOMER_SELF_SERVICE，
// 法人与范围对着解析键），走票 first-party-api/13 的发布授予通道（CommercialPublications.SaveAuthorityGrant，ADR-0312）的持久化口，
// 不再绕过它直写授权册。
func seedSelfServiceGrant(t *testing.T, db *bentopg.DB) {
	t.Helper()
	approvedAt := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	interval, err := pcdomain.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	approval, err := pcdomain.NewApprovalBasis(
		mustValue(t, pcdomain.NewApprovalReference, "SYN-APPROVAL-SELF-SERVICE"),
		mustValue(t, pcdomain.NewCommercialSourceReference, "SYN-SOURCE-SELF-SERVICE"), approvedAt)
	if err != nil {
		t.Fatal(err)
	}
	version, err := pcdomain.RehydrateCommercialVersion(pcdomain.RehydrateCommercialVersionSpec{
		TenantID: mustValue(t, pcdomain.NewTenantID, "SYN-TENANT-01"), Kind: pcdomain.AuthorizationRuleObject,
		ObjectID:      mustValue(t, pcdomain.NewCommercialObjectID, "SYN-AUTH-SOURCE-AMEND-01"),
		Version:       mustValue(t, pcdomain.NewCommercialVersionLabel, "v1"),
		Scope:         mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-SCOPE-01"),
		ContentDigest: mustValue(t, pcdomain.NewCommercialContentDigest, "sha256:SYN-AUTH-SOURCE-AMEND-01"),
		Effective:     interval, Status: pcdomain.CommercialVersionEffective, Approval: approval,
		PublishedAt: approvedAt, EffectiveAt: approvedAt.Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := pcdomain.NewAuthorityGrant(version, pcdomain.SourceDataAmendmentAction,
		mustValue(t, pcdomain.NewLegalEntityReference, "SYN-LE-01"),
		mustValue(t, pcdomain.NewAuthorityLevel, pspartycommercial.CustomerSelfServiceAuthorityLevel),
		mustValue(t, pcdomain.NewCommercialScopeReference, "SYN-SCOPE-01"), interval)
	if err != nil {
		t.Fatal(err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		outcome, err := publications.SaveAuthorityGrant(txCtx, grant)
		if err == nil && outcome != pcports.DeclarationSaved {
			err = errors.New("grant: " + outcome.String())
		}
		return err
	}); err != nil {
		t.Fatalf("登授予：%v", err)
	}
}

// Covers: AT-PS-143 与票 first-party-api/10 完成判据——真库上经生产装配的同一组构造函数：演示形态客户端经首方提交口交一单、(测试里)接受之后，
// 经 `/v1/shipment-requests/source-data-amendments` 更正收件邮编。解析键没登记答 200 UNDECIDED 停在授权不可用；登了解析键而授权册
// 没有 CUSTOMER_SELF_SERVICE 授予答 UNDECIDED 停在授权规则未配置（租户没放行，如实）；登了授予之后**同一修订请求原样重放**形成版本答 201
// RECORDED（code/44 的接着办），再重放答 200 ALREADY_HANDLED 同一版本；同一请求标识改内容答 SOURCE_CONFLICT；他账户指名这份委托与指名
// 不存在的委托同答 404 同字节；委托号对不上答 404；只持提交授予的客户端答 403 CUSTOMER_CLIENT_NOT_GRANTED；载荷自报账户 400。
// 授予经票 13 的发布授予通道落库、矩阵取与演示种子同形的 DELIVERY_PLACE 两格；播下已固定的申报提交版本之后同一资料组的更正答 DISALLOWED。
// firstPartyAmendmentLine 是真库上经生产装配的同一组构造函数接起来的首方提交口与资料修订口，客户端照演示形态登记：
// SYN-CUSTOMER-CLIENT-01 持提交与修订两项授予，02 是他账户，03 只持提交授予。
type firstPartyAmendmentLine struct {
	pool     *pgxpool.Pool
	db       *bentopg.DB
	requests *pspostgres.ShipmentRequests
	submit   http.Handler
	amend    http.Handler
	post     func(endpoint http.Handler, path, subject, body string) *httptest.ResponseRecorder
}

func newFirstPartyAmendmentLine(t *testing.T) firstPartyAmendmentLine {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	appendIsolatedAuthorityInterval(t, db)
	registerAmendmentAdmission(t, db, isolatedSelfAuthority)
	registry, err := aipg.NewCustomerClientRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	submission, amendCap := accessidentity.CustomerCapabilityShipmentRequestSubmission, accessidentity.CustomerCapabilitySourceDataAmendment
	registerPreAdviceClient(t, db, registry, syntheticCustomerSubject, syntheticCustomerAccount,
		map[accessidentity.CustomerCapability]string{submission: "SYN-GRANT-AM-SUBMISSION-01", amendCap: "SYN-GRANT-AM-AMENDMENT-01"})
	registerPreAdviceClient(t, db, registry, "SYN-CUSTOMER-CLIENT-02", "SYN-ACCOUNT-02",
		map[accessidentity.CustomerCapability]string{submission: "SYN-GRANT-AM-SUBMISSION-02", amendCap: "SYN-GRANT-AM-AMENDMENT-02"})
	registerPreAdviceClient(t, db, registry, "SYN-CUSTOMER-CLIENT-03", "SYN-ACCOUNT-03",
		map[accessidentity.CustomerCapability]string{submission: "SYN-GRANT-AM-SUBMISSION-03"})

	issuer := newCustomerIssuerDouble(t)
	verifier, _, err := buildCustomerClientCredentialVerifier(fakeGetenv(issuer.environment()))
	if err != nil {
		t.Fatal(err)
	}
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	minter, err := buildCustomerClientMinter(verifier, registry, admission)
	if err != nil {
		t.Fatal(err)
	}
	isolated := isolatedWriteAdmissionForTest(t)
	ownership, err := buildProductionOwnership(db, isolated, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	submissionIntake, err := buildCustomerSubmissionIntake(minter, ownership)
	if err != nil {
		t.Fatal(err)
	}
	submissionOrchestration, err := buildSubmissionOrchestration(db, isolated, isolatedSelfAuthority, documentAssignerForTest(t, db))
	if err != nil {
		t.Fatal(err)
	}
	amendmentIntake, err := buildCustomerAmendmentIntake(minter)
	if err != nil {
		t.Fatal(err)
	}
	amendmentOrchestration, err := buildCustomerAmendmentOrchestration(db)
	if err != nil {
		t.Fatal(err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	submit := shipmenthttp.NewSubmitShipmentRequestEndpoint(submissionIntake, submissionOrchestration)
	amend := shipmenthttp.NewAmendCustomerSourceDataEndpoint(amendmentIntake, shipmenthttp.NewCustomerAmendmentHandler(requests, amendmentOrchestration))
	post := func(endpoint http.Handler, path, subject, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+issuer.token(t, syntheticCustomerAudience, subject))
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, request)
		return response
	}
	return firstPartyAmendmentLine{pool: pool, db: db, requests: requests, submit: submit, amend: amend, post: post}
}

func TestACustomerClientAmendsThroughTheFirstPartyLineAgainstARealDatabase(t *testing.T) {
	line := newFirstPartyAmendmentLine(t)
	pool, db, requests, submit, amend, post := line.pool, line.db, line.requests, line.submit, line.amend, line.post

	const original = "SYN-ACCESS-REQUEST-AM-0001"
	first := post(submit, "/v1/shipment-requests", syntheticCustomerSubject, customerDraftBody(original))
	if first.Code != http.StatusCreated || outcomeOf(t, first) != "SUBMITTED" {
		t.Fatalf("首方提交 = %d %s, want 201 SUBMITTED", first.Code, first.Body.String())
	}
	requestID, basis, parcelID := receiptOf(t, first)

	// 委托的接受不在首方面内：测试里经领域 Decide 推到已接受，并给它固定一份回指规则包的闭包与允许声明。
	identity, err := domain.NewSourceIdentity(
		mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), mustValue(t, domain.NewCustomerAccountID, syntheticCustomerAccount),
		mustValue(t, domain.NewSource, syntheticCustomerIssuer+"#"+syntheticCustomerSubject), mustValue(t, domain.NewSourceRequestKey, original))
	if err != nil {
		t.Fatal(err)
	}
	stored, found, err := requests.FindBySourceIdentity(t.Context(), identity)
	if err != nil || !found {
		t.Fatalf("读回委托：err=%v found=%v", err, found)
	}
	acceptAndSave(t, db, requests, shipmentapp.SubmitShipmentRequestCommand{
		Identity: identity, DeclaredParcelIDs: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, parcelID)},
	}, stored)
	rules := rulePackageOf(t, "SYN-TENANT-01")
	seedClosureFor(t, db, identity, rules)
	// 与演示种子同形的 DELIVERY_PLACE 两格：收寄前更正允许，提交关务后更正不允许。
	declareAmendmentAllowance(t, db, rules, false,
		amendmentCell(t, "DELIVERY_PLACE", pcdomain.DeclaredAcceptedNotYetReceived, pcdomain.DeclaredCorrectionIntent, pcdomain.AmendmentAllowed),
		amendmentCell(t, "DELIVERY_PLACE", pcdomain.DeclaredCustomsSubmitted, pcdomain.DeclaredCorrectionIntent, pcdomain.AmendmentDisallowed))

	const amendmentID = "SYN-ACCESS-REQUEST-AM-0002"
	body := amendmentBody(amendmentID, original, requestID, basis, "SYN-POSTAL-NEW", "")
	reasonOf := func(response *httptest.ResponseRecorder) string {
		t.Helper()
		var decoded struct {
			PendingReason string `json:"pendingReason"`
		}
		if err := jsonUnmarshal(response, &decoded); err != nil {
			t.Fatal(err)
		}
		return decoded.PendingReason
	}

	// 解析键没登记：坐标折不出来，授权不可用，如实停下。
	unkeyed := post(amend, amendmentPath, syntheticCustomerSubject, body)
	if unkeyed.Code != http.StatusOK || outcomeOf(t, unkeyed) != "UNDECIDED" || reasonOf(unkeyed) != "SOURCE_DATA_AMENDMENT_AUTHORITY_UNAVAILABLE" {
		t.Fatalf("未登记解析键 = %d %s, want 200 UNDECIDED 授权不可用", unkeyed.Code, unkeyed.Body.String())
	}
	// 登了解析键而授权册没有授予：租户没放行，答授权规则未配置。
	registerSelfServiceKey(t, db)
	ungranted := post(amend, amendmentPath, syntheticCustomerSubject, body)
	if outcomeOf(t, ungranted) != "UNDECIDED" || reasonOf(ungranted) != "SOURCE_DATA_AMENDMENT_AUTHORITY_RULES_NOT_CONFIGURED" {
		t.Fatalf("无授予 = %d %s, want UNDECIDED 授权规则未配置", ungranted.Code, ungranted.Body.String())
	}
	// 登了授予：同一请求原样重放接着办，形成版本。
	seedSelfServiceGrant(t, db)
	recorded := post(amend, amendmentPath, syntheticCustomerSubject, body)
	if recorded.Code != http.StatusCreated || outcomeOf(t, recorded) != "RECORDED" {
		t.Fatalf("登授予后重放 = %d %s, want 201 RECORDED", recorded.Code, recorded.Body.String())
	}
	formed := sourceDataVersionOf(t, recorded)
	if formed == "" {
		t.Fatal("RECORDED 没带版本号")
	}
	if got := envelopeCountOfType(t, db, sourceDataVersionEnvelopeType); got != 1 {
		t.Fatalf("「资料版本已形成」意图 = %d 封, want 1", got)
	}
	// 再重放：已有结果，同一版本。
	again := post(amend, amendmentPath, syntheticCustomerSubject, body)
	if again.Code != http.StatusOK || outcomeOf(t, again) != "ALREADY_HANDLED" || sourceDataVersionOf(t, again) != formed {
		t.Fatalf("重放 = %d %s, want 200 ALREADY_HANDLED 版本 %s", again.Code, again.Body.String(), formed)
	}
	// 同一修订请求标识改内容：来源冲突。
	conflict := post(amend, amendmentPath, syntheticCustomerSubject, amendmentBody(amendmentID, original, requestID, basis, "SYN-POSTAL-OTHER", ""))
	if outcomeOf(t, conflict) != "SOURCE_CONFLICT" {
		t.Fatalf("改内容 = %d %s, want SOURCE_CONFLICT", conflict.Code, conflict.Body.String())
	}

	// 他账户：指名这份委托与指名不存在的委托同答 404 同字节。
	foreign := post(amend, amendmentPath, "SYN-CUSTOMER-CLIENT-02", amendmentBody("SYN-ACCESS-REQUEST-AM-0003", original, requestID, basis, "SYN-POSTAL-X", ""))
	absent := post(amend, amendmentPath, "SYN-CUSTOMER-CLIENT-02", amendmentBody("SYN-ACCESS-REQUEST-AM-0004", "SYN-ACCESS-REQUEST-NO-SUCH", requestID, basis, "SYN-POSTAL-X", ""))
	if foreign.Code != http.StatusNotFound || absent.Code != http.StatusNotFound ||
		problemCode(t, foreign) != problemCode(t, absent) || withoutRequestID(t, foreign) != withoutRequestID(t, absent) {
		t.Fatalf("他账户 = %d %s；不存在 = %d %s；want 同为 404 同字节", foreign.Code, foreign.Body.String(), absent.Code, absent.Body.String())
	}
	// 委托号与找到的委托不符：按找不到答。
	wrongID := post(amend, amendmentPath, syntheticCustomerSubject, amendmentBody("SYN-ACCESS-REQUEST-AM-0005", original, "SHR-SOMEONE-ELSES", basis, "SYN-POSTAL-X", ""))
	if wrongID.Code != http.StatusNotFound || withoutRequestID(t, wrongID) != withoutRequestID(t, absent) {
		t.Fatalf("委托号不符 = %d %s, want 404 同字节", wrongID.Code, wrongID.Body.String())
	}
	// 只持提交授予：未授予。
	notGranted := post(amend, amendmentPath, "SYN-CUSTOMER-CLIENT-03", amendmentBody("SYN-ACCESS-REQUEST-AM-0006", original, requestID, basis, "SYN-POSTAL-X", ""))
	if notGranted.Code != http.StatusForbidden || problemCode(t, notGranted) != "CUSTOMER_CLIENT_NOT_GRANTED" {
		t.Fatalf("未授予 = %d %s, want 403 CUSTOMER_CLIENT_NOT_GRANTED", notGranted.Code, notGranted.Body.String())
	}
	// 载荷自报账户 / 租户 / 来源：整份拒。
	for _, field := range []string{`"customerAccountId": "SYN-ACCOUNT-02"`, `"tenantId": "SYN-TENANT-02"`, `"source": "SYN-SOURCE-X"`} {
		selfReported := post(amend, amendmentPath, syntheticCustomerSubject, amendmentBody("SYN-ACCESS-REQUEST-AM-0007", original, requestID, basis, "SYN-POSTAL-X", ",\n  "+field))
		if selfReported.Code != http.StatusBadRequest || problemCode(t, selfReported) != "MALFORMED_REQUEST" {
			t.Fatalf("自报 %s = %d %s, want 400 MALFORMED_REQUEST", field, selfReported.Code, selfReported.Body.String())
		}
	}
	// 他账户与未授予的失败没有形成任何版本。
	if got := envelopeCountOfType(t, db, sourceDataVersionEnvelopeType); got != 1 {
		t.Fatalf("失败请求之后意图 = %d 封, want 仍是 1", got)
	}

	// 阶段推进到已提交关务：同一资料组的更正按矩阵答不允许（业务拒绝，不是未决），版本与意图都不多。
	seedCustomsSubmittedFor(t, pool, "SYN-TENANT-01", parcelID)
	submitted := post(amend, amendmentPath, syntheticCustomerSubject, amendmentBody("SYN-ACCESS-REQUEST-AM-0008", original, requestID, basis, "SYN-POSTAL-LATE", ""))
	if outcomeOf(t, submitted) != "DISALLOWED" {
		t.Fatalf("已提交关务后更正 = %d %s, want DISALLOWED", submitted.Code, submitted.Body.String())
	}
	if got := envelopeCountOfType(t, db, sourceDataVersionEnvelopeType); got != 1 {
		t.Fatalf("不允许之后意图 = %d 封, want 仍是 1", got)
	}
}

func jsonUnmarshal(response *httptest.ResponseRecorder, target any) error {
	return json.Unmarshal(response.Body.Bytes(), target)
}

func sourceDataVersionOf(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		SourceDataVersionID string `json:"sourceDataVersionId"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	return body.SourceDataVersionID
}

// seedCustomsSubmittedFor 在关务自己的表里落一个已固定提交版本的申报单元，包裹是它的成员：关务读面据此答「在固定提交版本里」，
// 编排判出已提交关务阶段。
func seedCustomsSubmittedFor(t *testing.T, pool *pgxpool.Pool, tenant, parcel string) {
	t.Helper()
	seedCustomsUnitFor(t, pool, tenant, parcel)
	if _, err := pool.Exec(t.Context(),
		`INSERT INTO customs_compliance.declaration_submission
			(tenant_id, unit_id, procedure_ref, version_id, content_digest, members, dossier_ref, roles_ref, readiness_basis, authority_ref, fixed_at, recorded_at, is_current)
		 VALUES ($1, 'SYN-UNIT-1', 'SYN-PROC-1', 'SYN-SUBMISSION-V1', 'sha256:syn', jsonb_build_array($2::text),
		         'SYN-DOSSIER-1', 'SYN-ROLES-1', 'SYN-READINESS-1', 'SYN-AUTH-1', $3, $3, true)`,
		tenant, parcel, time.Date(2026, 8, 21, 12, 0, 0, 0, time.UTC)); err != nil {
		t.Fatalf("播种申报提交版本：%v", err)
	}
}

// Covers: 票 declared-goods-lines/06 完成判据「真库测试：修订后委托视图读到新版本的货物明细」与 AT-PS-185——真库上经生产装配的
// 同一组构造函数：客户经首方提交口交一单两行货，接受之后经资料修订口以更正交来整组新货物明细（基准取提交回执的
// submissionVersionId，只剩一行、改了品名、带这一件的装箱分配），答 201 RECORDED、直接采用，并回显新版本的行数与分配条数；
// 委托视图随即读到新版本的那一份，旧的两行不再在用。
func TestACustomerClientReplacesTheGoodsDetailsThroughTheFirstPartyLineAgainstARealDatabase(t *testing.T) {
	line := newFirstPartyAmendmentLine(t)
	const original = "SYN-ACCESS-REQUEST-GD-0001"
	withGoods := strings.Replace(customerDraftBody(original), `"parcels": [`, `"goods": {"contentCategory": "SALE_OF_GOODS", "lines": [
    {"descriptions": [{"lang": "en", "text": "T-shirt"}], "quantity": "3"},
    {"descriptions": [{"lang": "en", "text": "Cap"}], "quantity": "1"}]},
  "parcels": [`, 1)
	first := line.post(line.submit, "/v1/shipment-requests", syntheticCustomerSubject, withGoods)
	if first.Code != http.StatusCreated || outcomeOf(t, first) != "SUBMITTED" {
		t.Fatalf("首方提交 = %d %s, want 201 SUBMITTED", first.Code, first.Body.String())
	}
	requestID, basis, parcelID := receiptOf(t, first)

	identity, err := domain.NewSourceIdentity(
		mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), mustValue(t, domain.NewCustomerAccountID, syntheticCustomerAccount),
		mustValue(t, domain.NewSource, syntheticCustomerIssuer+"#"+syntheticCustomerSubject), mustValue(t, domain.NewSourceRequestKey, original))
	if err != nil {
		t.Fatal(err)
	}
	stored, found, err := line.requests.FindBySourceIdentity(t.Context(), identity)
	if err != nil || !found {
		t.Fatalf("读回委托：err=%v found=%v", err, found)
	}
	acceptAndSave(t, line.db, line.requests, shipmentapp.SubmitShipmentRequestCommand{
		Identity: identity, DeclaredParcelIDs: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, parcelID)},
	}, stored)
	rules := rulePackageOf(t, "SYN-TENANT-01")
	seedClosureFor(t, line.db, identity, rules)
	declareAmendmentAllowance(t, line.db, rules, false,
		amendmentCell(t, "GOODS_DETAILS", pcdomain.DeclaredAcceptedNotYetReceived, pcdomain.DeclaredCorrectionIntent, pcdomain.AmendmentAllowed),
		amendmentCell(t, "GOODS_DETAILS", pcdomain.DeclaredAcceptedNotYetReceived, pcdomain.DeclaredExplicitClearIntent, pcdomain.AmendmentAllowed))
	registerSelfServiceKey(t, line.db)
	seedSelfServiceGrant(t, line.db)

	recorded := line.post(line.amend, amendmentPath, syntheticCustomerSubject, `{
  "accessRequestId": "SYN-ACCESS-REQUEST-GD-0002",
  "originalAccessRequestId": "`+original+`",
  "shipmentRequestId": "`+requestID+`",
  "dataGroup": "GOODS_DETAILS",
  "basisVersionId": "`+basis+`",
  "intent": "CORRECTION",
  "reason": "SYN-REASON-CUSTOMS-RETURN",
  "goods": {"contentCategory": "SALE_OF_GOODS", "lines": [{"descriptions": [{"lang": "en", "text": "Cotton T-shirt"}], "quantity": "3"}]},
  "packing": [{"parcelId": "`+parcelID+`", "line": 1, "quantity": "3"}]
}`)
	var answer struct {
		Outcome                string `json:"outcome"`
		AdoptionOutcome        string `json:"adoptionOutcome"`
		GoodsLineCount         *int   `json:"goodsLineCount"`
		PackingAllocationCount *int   `json:"packingAllocationCount"`
	}
	if err := jsonUnmarshal(recorded, &answer); err != nil {
		t.Fatal(err)
	}
	if recorded.Code != http.StatusCreated || answer.Outcome != "RECORDED" || answer.AdoptionOutcome != "ADOPTED" ||
		answer.GoodsLineCount == nil || *answer.GoodsLineCount != 1 || answer.PackingAllocationCount == nil || *answer.PackingAllocationCount != 1 {
		t.Fatalf("货物明细更正 = %d %s, want 201 RECORDED ADOPTED、1 行 1 条分配", recorded.Code, recorded.Body.String())
	}

	views, err := pspostgres.NewShipmentRequestViews(line.db)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewAuthorizedQueryScope(mustValue(t, domain.NewQueryScopeReference, "SYN-SCOPE-GD"),
		mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), []domain.CustomerAccountID{mustValue(t, domain.NewCustomerAccountID, syntheticCustomerAccount)})
	if err != nil {
		t.Fatal(err)
	}
	detail, visible, err := views.FindVisibleByID(t.Context(), scope, mustValue(t, domain.NewShipmentRequestID, requestID))
	if err != nil || !visible {
		t.Fatalf("查阅详情：visible=%v err=%v", visible, err)
	}
	lines := detail.Goods.Lines()
	if detail.GoodsStanding != domain.GoodsDetailsOnAdoptedVersion || len(lines) != 1 ||
		lines[0].Descriptions()[0].Text().Value() != "Cotton T-shirt" || len(detail.Goods.Packing()) != 1 {
		t.Fatalf("视图里的货物明细：standing = %v、%d 行，want 资料修订后的那一版 1 行 Cotton T-shirt", detail.GoodsStanding, len(lines))
	}

	// 显式清空整组：照样回显 0 行 0 条（与误删到一行不剩分得开），视图答已采用那一版、货物明细如实缺席，不回退到提交时那两行。
	cleared := line.post(line.amend, amendmentPath, syntheticCustomerSubject, `{
  "accessRequestId": "SYN-ACCESS-REQUEST-GD-0003",
  "originalAccessRequestId": "`+original+`",
  "shipmentRequestId": "`+requestID+`",
  "dataGroup": "GOODS_DETAILS",
  "basisVersionId": "`+sourceDataVersionOf(t, recorded)+`",
  "intent": "EXPLICIT_CLEAR",
  "reason": "SYN-REASON-CUSTOMS-RETURN"
}`)
	answer.GoodsLineCount, answer.PackingAllocationCount = nil, nil
	if err := jsonUnmarshal(cleared, &answer); err != nil {
		t.Fatal(err)
	}
	if cleared.Code != http.StatusCreated || answer.AdoptionOutcome != "ADOPTED" || answer.GoodsLineCount == nil || *answer.GoodsLineCount != 0 ||
		answer.PackingAllocationCount == nil || *answer.PackingAllocationCount != 0 {
		t.Fatalf("显式清空 = %d %s, want 201 ADOPTED、回显 0 行 0 条", cleared.Code, cleared.Body.String())
	}
	detail, _, err = views.FindVisibleByID(t.Context(), scope, mustValue(t, domain.NewShipmentRequestID, requestID))
	if err != nil || detail.GoodsStanding != domain.GoodsDetailsOnAdoptedVersion || detail.Goods.Declared() {
		t.Fatalf("清空后的视图：err=%v standing=%v declared=%v, want 已采用那一版且货物明细缺席", err, detail.GoodsStanding, detail.Goods.Declared())
	}
}
