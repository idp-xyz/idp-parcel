package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

const operatorAuthorityGrantPayload = `{
  "kind": "AUTHORIZATION_RULE",
  "objectId": "SYN-AUTH-MANUAL-REVIEW-1",
  "version": "v1",
  "scope": "SYN-SCOPE-GRANT",
  "effectiveStartsAt": "2026-01-01T00:00:00Z",
  "authorizationRule": {
    "authorityGrant": {
      "action": "MANUAL_REVIEW",
      "legalEntity": "SYN-LE-GRANT",
      "level": "OPERATION_DECISION_HOLDER",
      "scope": "SYN-SCOPE-GRANT",
      "effectiveStartsAt": "2026-01-01T00:00:00Z"
    }
  }
}`

// Covers: 授权规则版本上的授予走运营操作者面的发布路径接真库——预览算出摘要、存为待批准、批准、发布之后，授予落进授予册，
// 授权规则目录的那一行带出它；授予与取消授权目录同版、动作在集外，预览都答未受理，后者点名那一格。测试输入是隔离
// 合成，只记 `S`。
func TestTheOperatorFacePublishesAnAuthorityGrantThroughTheDraftPath(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}
	minter, err := buildOperatorMinter(acceptingVerifier{}, grantsRegister{specs: []grantSpec{
		{face: accessidentity.CapabilityRegistryConfigurationWrite},
		{face: accessidentity.CapabilityMasterDataAndOperationsRead},
	}}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	registries, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	preview := commercialhttp.NewPreviewCommercialPublicationEndpoint(registries.commercial, registration.publicationPreview)
	submit := commercialhttp.NewSubmitPublicationDraftEndpoint(registries.commercial, registration.publicationDrafts)
	approve := commercialhttp.NewApprovePublicationDraftEndpoint(registries.commercial, registration.publicationDrafts)
	publish := commercialhttp.NewPublishPublicationDraftEndpoint(registries.commercial, registration.publicationDrafts)
	post := func(endpoint http.Handler, body string) *httptest.ResponseRecorder {
		return postAsOperator(endpoint, "/", presentedOperatorToken, body)
	}

	// 录入的人可以自己批准：本用例看的是授予，不是职责分离。
	ctx := t.Context()
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, "SYN-TENANT-01")
	rules, err := pcpostgres.NewApprovalDutyRules(db)
	if err != nil {
		t.Fatalf("规则册：%v", err)
	}
	rule, err := commercialdomain.NewApprovalDutyRule(tenant, false, commercialdomain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := rules.SaveApprovalDutyRule(txCtx, rule)
		return err
	}); err != nil {
		t.Fatalf("登记审批职责规则：%v", err)
	}

	// 动作在集外：预览答未受理，点名授予的那一格。
	unknownAction := post(preview, strings.Replace(operatorAuthorityGrantPayload, `"MANUAL_REVIEW"`, `"ANYTHING"`, 1))
	if unknownAction.Code != http.StatusOK || answeredOutcome(t, unknownAction) != "NOT_ACCEPTED" ||
		!strings.Contains(unknownAction.Body.String(), `"field":"authorizationRule.authorityGrant.action"`) {
		t.Fatalf("集外的动作 = %d %s", unknownAction.Code, unknownAction.Body.String())
	}
	// 授予与取消授权目录同版：预览答未受理。
	both := post(preview, strings.Replace(operatorAuthorityGrantPayload, `"authorityGrant": {`,
		`"cancellationAuthority": [{"party": "CUSTOMER", "rule": "SYN-CANCEL/customer"}], "authorityGrant": {`, 1))
	if both.Code != http.StatusOK || answeredOutcome(t, both) != "NOT_ACCEPTED" {
		t.Fatalf("授予与取消授权目录同版 = %d %s", both.Code, both.Body.String())
	}

	previewed := post(preview, operatorAuthorityGrantPayload)
	if previewed.Code != http.StatusOK || answeredOutcome(t, previewed) != "PREVIEWED" {
		t.Fatalf("预览 = %d %s", previewed.Code, previewed.Body.String())
	}
	submitted := post(submit, operatorAuthorityGrantPayload)
	var digests struct {
		ContentDigest string `json:"contentDigest"`
		ShellDigest   string `json:"shellDigest"`
	}
	if err := json.Unmarshal(submitted.Body.Bytes(), &digests); err != nil || submitted.Code != http.StatusCreated ||
		digests.ContentDigest == "" || digests.ShellDigest == "" {
		t.Fatalf("存为待批准 = %d %s (%v)", submitted.Code, submitted.Body.String(), err)
	}
	var previewedDigest struct {
		ContentDigest string `json:"contentDigest"`
	}
	if err := json.Unmarshal(previewed.Body.Bytes(), &previewedDigest); err != nil || previewedDigest.ContentDigest != digests.ContentDigest {
		t.Fatalf("预览的摘要 %q 与载体上的 %q 不是同一份", previewedDigest.ContentDigest, digests.ContentDigest)
	}
	reference := `{"kind": "AUTHORIZATION_RULE", "objectId": "SYN-AUTH-MANUAL-REVIEW-1", "version": "v1", "expectedDigest": "` +
		digests.ContentDigest + `", "expectedShellDigest": "` + digests.ShellDigest + `"}`
	if response := post(approve, reference); response.Code != http.StatusOK || answeredOutcome(t, response) != "DRAFT_APPROVED" {
		t.Fatalf("批准 = %d %s", response.Code, response.Body.String())
	}
	published := post(publish, reference)
	if published.Code != http.StatusCreated || answeredOutcome(t, published) != "DRAFT_PUBLISHED" ||
		!strings.Contains(published.Body.String(), `"channel":"AUTHORITY_GRANT","outcome":"SAVED"`) {
		t.Fatalf("发布 = %d %s", published.Code, published.Body.String())
	}

	var action, legalEntity, level, scope string
	if err := pool.QueryRow(ctx,
		`SELECT action, legal_entity_ref, authority_level, scope_ref FROM party_commercial.authorization_grant
		  WHERE tenant_id = 'SYN-TENANT-01' AND object_id = 'SYN-AUTH-MANUAL-REVIEW-1' AND version_label = 'v1'`,
	).Scan(&action, &legalEntity, &level, &scope); err != nil {
		t.Fatalf("授予册读回：%v", err)
	}
	if action != "MANUAL_REVIEW" || legalEntity != "SYN-LE-GRANT" || level != "OPERATION_DECISION_HOLDER" || scope != "SYN-SCOPE-GRANT" {
		t.Fatalf("授予册上的这一行 = %s / %s / %s / %s", action, legalEntity, level, scope)
	}

	// 授权规则目录带出这一版的授予。
	catalogue, err := pcpostgres.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("目录：%v", err)
	}
	listed := getAsOperator(commercialhttp.NewQueryCommercialPoliciesEndpoint(registries.commercialOperationsRead, catalogue),
		"/commercial-policies?kind=AUTHORIZATION_RULE")
	var list struct {
		Policies []struct {
			ObjectID                      string `json:"objectId"`
			CancellationAuthorityDeclared bool   `json:"cancellationAuthorityDeclared"`
			AuthorityGrant                *struct {
				Action            string `json:"action"`
				LegalEntity       string `json:"legalEntity"`
				Level             string `json:"level"`
				Scope             string `json:"scope"`
				EffectiveStartsAt string `json:"effectiveStartsAt"`
				EffectiveEndsAt   string `json:"effectiveEndsAt"`
			} `json:"authorityGrant"`
		} `json:"policies"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil || listed.Code != http.StatusOK || len(list.Policies) != 1 {
		t.Fatalf("授权规则目录 = %d %s (%v)", listed.Code, listed.Body.String(), err)
	}
	grant := list.Policies[0].AuthorityGrant
	if grant == nil || grant.Action != "MANUAL_REVIEW" || grant.LegalEntity != "SYN-LE-GRANT" || grant.Level != "OPERATION_DECISION_HOLDER" ||
		grant.Scope != "SYN-SCOPE-GRANT" || grant.EffectiveStartsAt != "2026-01-01T00:00:00Z" || grant.EffectiveEndsAt != "" ||
		list.Policies[0].CancellationAuthorityDeclared {
		t.Fatalf("目录行上的授予 = %s", listed.Body.String())
	}
}
