package commercialhttp_test

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

const serviceProductWithIdentityPayload = `{
  "kind": "SERVICE_PRODUCT",
  "objectId": "product-1",
  "version": "v2",
  "scope": "SYN-SCOPE-PC02C",
  "effectiveStartsAt": "2026-08-01T00:00:00Z",
  "serviceProduct": {"name": " 合成美国专线 ", "form": "LABEL_CHANNEL_SERVICE"}
}`

// Covers: serviceProduct 格里的名称与形态折成领域正文；预览算出的摘要与直接用领域值算出的同一个；一格都没给的正文格仍是壳。
func TestServiceProductPayloadCarriesNameAndForm(t *testing.T) {
	tenant := pcNew(t, domain.NewTenantID, pcTenant)
	_, content, err := decodePublication(t, serviceProductWithIdentityPayload).Publication(tenant)
	if err != nil {
		t.Fatalf("publication: %v", err)
	}
	if body := content.ServiceProduct; body == nil || body.Name.String() != "合成美国专线" ||
		body.Form != domain.LabelChannelServiceForm || body.DeliveryConditions != nil {
		t.Fatalf("content = %#v", content.ServiceProduct)
	}
	previewed, _ := previewOf(t, serviceProductWithIdentityPayload).Canonical()
	direct, err := domain.CanonicalizePublicationContent(content)
	if err != nil || previewed.Digest() != direct.Digest() || previewed.Canonicalization() != "PCC-7" {
		t.Fatalf("预览 %s，领域算出 %s (%v)", previewed.Digest(), direct.Digest(), err)
	}

	empty := strings.Replace(serviceProductWithIdentityPayload, `{"name": " 合成美国专线 ", "form": "LABEL_CHANNEL_SERVICE"}`, `{}`, 1)
	bare, _ := previewOf(t, empty).Canonical()
	shell, _ := previewOf(t, serviceProductPayload).Canonical()
	if bare.Digest() != shell.Digest() || bare.Canonicalization() != "PCC-1" {
		t.Fatalf("空的正文格 = %s，壳 = %s", bare.Digest(), shell.Digest())
	}
}

// Covers: 名称只有空白、形态在集外，各点名自己那一格；形态那一格带集合外的码与收到的值，管理台据此说人话。
func TestServiceProductPayloadNamesTheBrokenNameAndForm(t *testing.T) {
	broken := strings.NewReplacer(`" 合成美国专线 "`, `"  "`, `"LABEL_CHANNEL_SERVICE"`, `"PARTNER_SERVICE"`).Replace(serviceProductWithIdentityPayload)
	_, _, err := decodePublication(t, broken).Publication(pcNew(t, domain.NewTenantID, pcTenant))
	var problems *commercialhttp.PublicationPayloadProblems
	if !errors.As(err, &problems) || len(problems.Problems) != 2 {
		t.Fatalf("err = %v, want two problems", err)
	}
	name, form := problems.Problems[0], problems.Problems[1]
	if name.Field != "serviceProduct.name" || form.Field != "serviceProduct.form" ||
		form.Code != commercialhttp.ProblemCodeNotInSet || form.Params["value"] != "PARTNER_SERVICE" {
		t.Fatalf("problems = %#v", problems.Problems)
	}
}

// Covers: 预览口在接口上答出带名称与形态的那一份，规范化版本是 PCC-7。
func TestPreviewingAServiceProductWithNameAndForm(t *testing.T) {
	command, err := decodePublication(t, serviceProductWithIdentityPayload).PreviewCommand(pcNew(t, domain.NewTenantID, pcTenant))
	if err != nil {
		t.Fatalf("preview command: %v", err)
	}
	response := serve(commercialhttp.NewPreviewCommercialPublicationEndpoint(draftIntakeDouble{preview: command}, application.NewPreviewCommercialPublicationHandler()), http.MethodPost)
	if body := decodeDraftAnswer(t, response); response.Code != http.StatusOK || body.Outcome != "PREVIEWED" || body.Canonicalization != "PCC-7" {
		t.Fatalf("preview = %d %s", response.Code, response.Body.Bytes())
	}
}
