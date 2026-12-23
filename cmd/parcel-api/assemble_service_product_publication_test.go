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

// Covers: 服务产品的发布稿一并录名称与形态，接真库走完预览、录入、批准、发布：同一笔里名称与形态都登上，目录行带得出，不必
// 发布完再回来补登；批的那一份就是预览的那一份。没录这两格的稿照旧只登版本，两格仍可补登。测试输入是隔离合成，只记 `S`。
func TestAServiceProductIsPublishedWithItsNameAndFormInOnePass(t *testing.T) {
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

	// 录入的人可以自己批准：本用例看的是名称与形态，不是职责分离。
	ctx := t.Context()
	rules, err := pcpostgres.NewApprovalDutyRules(db)
	if err != nil {
		t.Fatalf("规则册：%v", err)
	}
	rule, err := commercialdomain.NewApprovalDutyRule(pcSynthetic(t, commercialdomain.NewTenantID, "SYN-TENANT-01"), false, commercialdomain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := rules.SaveApprovalDutyRule(txCtx, rule)
		return err
	}); err != nil {
		t.Fatalf("登记审批职责规则：%v", err)
	}

	payload := func(objectID, body string) string {
		return `{"kind": "SERVICE_PRODUCT", "objectId": "` + objectID + `", "version": "v1", "scope": "SYN-SCOPE-PRODUCT",
		  "effectiveStartsAt": "2026-01-01T00:00:00Z"` + body + `}`
	}
	release := func(objectID, body string) *httptest.ResponseRecorder {
		t.Helper()
		var seen, stored struct {
			Outcome       string `json:"outcome"`
			ContentDigest string `json:"contentDigest"`
			ShellDigest   string `json:"shellDigest"`
		}
		if response := post(preview, payload(objectID, body)); response.Code != http.StatusOK ||
			json.Unmarshal(response.Body.Bytes(), &seen) != nil || seen.Outcome != "PREVIEWED" {
			t.Fatalf("预览 = %d %s", response.Code, response.Body.String())
		}
		if response := post(submit, payload(objectID, body)); response.Code != http.StatusCreated ||
			json.Unmarshal(response.Body.Bytes(), &stored) != nil || stored.ContentDigest != seen.ContentDigest {
			t.Fatalf("录入 = %d %s，预览的摘要 %s", response.Code, response.Body.String(), seen.ContentDigest)
		}
		reference := `{"kind": "SERVICE_PRODUCT", "objectId": "` + objectID + `", "version": "v1", "expectedDigest": "` +
			stored.ContentDigest + `", "expectedShellDigest": "` + stored.ShellDigest + `"}`
		if response := post(approve, reference); response.Code != http.StatusOK || answeredOutcome(t, response) != "DRAFT_APPROVED" {
			t.Fatalf("批准 = %d %s", response.Code, response.Body.String())
		}
		published := post(publish, reference)
		if published.Code != http.StatusCreated || answeredOutcome(t, published) != "DRAFT_PUBLISHED" {
			t.Fatalf("发布 = %d %s", published.Code, published.Body.String())
		}
		return published
	}

	refused := post(preview, payload("SYN-PRODUCT-1", `, "serviceProduct": {"name": "合成美国专线", "form": "PARTNER_SERVICE"}`))
	if refused.Code != http.StatusOK || answeredOutcome(t, refused) != "NOT_ACCEPTED" ||
		!strings.Contains(refused.Body.String(), `"field":"serviceProduct.form"`) {
		t.Fatalf("集外的形态 = %d %s", refused.Code, refused.Body.String())
	}

	published := release("SYN-PRODUCT-1", `, "serviceProduct": {"name": "合成美国专线", "form": "LABEL_CHANNEL_SERVICE"}`)
	for _, report := range []string{
		`"channel":"SERVICE_PRODUCT_FORM","outcome":"SAVED"`,
		`"channel":"SERVICE_PRODUCT_NAME","outcome":"SAVED"`,
	} {
		if !strings.Contains(published.Body.String(), report) {
			t.Fatalf("发布的答复里没有 %s：%s", report, published.Body.String())
		}
	}
	release("SYN-PRODUCT-2", "")

	catalogue, err := pcpostgres.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("目录：%v", err)
	}
	listed := getAsOperator(commercialhttp.NewQueryServiceProductsEndpoint(registries.commercialOperationsRead, catalogue), "/service-products")
	var list struct {
		Products []struct {
			ObjectID    string `json:"objectId"`
			DisplayName string `json:"displayName"`
			Form        string `json:"form"`
		} `json:"products"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil || listed.Code != http.StatusOK || len(list.Products) != 2 {
		t.Fatalf("服务产品目录 = %d %s (%v)", listed.Code, listed.Body.String(), err)
	}
	for _, row := range list.Products {
		named, formed := "", ""
		if row.ObjectID == "SYN-PRODUCT-1" {
			named, formed = "合成美国专线", "LABEL_CHANNEL_SERVICE"
		}
		if row.DisplayName != named || row.Form != formed {
			t.Fatalf("%s 的名称 %q、形态 %q，want %q / %q", row.ObjectID, row.DisplayName, row.Form, named, formed)
		}
	}
}
