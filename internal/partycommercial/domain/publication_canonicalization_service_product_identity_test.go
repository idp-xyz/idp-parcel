package domain_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件证服务产品的名称与形态随发布稿走：录在正文里、进摘要、折得回；没录的版本一个字节都不变。

func serviceProductBody(t *testing.T, name string, form domain.ServiceProductForm) *domain.ServiceProductBody {
	t.Helper()
	body := &domain.ServiceProductBody{Form: form}
	if name != "" {
		body.Name = commercialValue(t, domain.NewServiceProductName, name)
	}
	return body
}

// Covers: 带名称或形态的服务产品文档写成 PCC-7；两格各是一键、缺的那格整键省掉；换名称、换形态、少一格各是另一个串，
// 批的人批的是哪一份从摘要上分得出。名称首尾的空白不进正文，与补登那条路同一写法。
func TestAServiceProductWithANameOrFormIsCanonicalizedAsPCC7(t *testing.T) {
	both := canonicalServiceProductWith(t, serviceProductBody(t, "合成美国专线", domain.LabelChannelServiceForm))
	if both.Canonicalization() != "PCC-7" || !strings.HasPrefix(both.Digest().String(), "PCC-7:") {
		t.Fatalf("canonicalization = %q, digest = %s; want PCC-7", both.Canonicalization(), both.Digest())
	}
	const document = `{"canonicalization":"PCC-7","kind":"SERVICE_PRODUCT","serviceProduct":{"name":"合成美国专线","form":"LABEL_CHANNEL_SERVICE"}}`
	if string(both.Document()) != document {
		t.Fatalf("document = %s\nwant %s", both.Document(), document)
	}

	padded := canonicalServiceProductWith(t, serviceProductBody(t, "  合成美国专线 ", domain.LabelChannelServiceForm))
	if padded.Digest() != both.Digest() {
		t.Fatal("首尾空白改了摘要")
	}

	nameOnly := canonicalServiceProductWith(t, serviceProductBody(t, "合成美国专线", domain.ServiceProductFormInvalid))
	formOnly := canonicalServiceProductWith(t, serviceProductBody(t, "", domain.LabelChannelServiceForm))
	var fields struct {
		ServiceProduct map[string]json.RawMessage `json:"serviceProduct"`
	}
	if err := json.Unmarshal(formOnly.Document(), &fields); err != nil || len(fields.ServiceProduct) != 1 {
		t.Fatalf("只录形态的一节 = %s (%v)", formOnly.Document(), err)
	}
	seen := map[string]string{}
	for name, canonical := range map[string]domain.CanonicalPublicationContent{
		"两格都录":  both,
		"只录名称":  nameOnly,
		"只录形态":  formOnly,
		"换名称":   canonicalServiceProductWith(t, serviceProductBody(t, "合成英国专线", domain.LabelChannelServiceForm)),
		"换形态":   canonicalServiceProductWith(t, serviceProductBody(t, "合成美国专线", domain.NetworkServiceForm)),
		"什么都没录": canonicalServiceProduct(t),
	} {
		digest := canonical.Digest().String()
		if other, taken := seen[digest]; taken {
			t.Fatalf("%s 与 %s 同一个摘要 %s", name, other, digest)
		}
		seen[digest] = name
	}
}

// Covers: 不带名称与形态的服务产品仍按 PCC-1 写、逐字节不变——已经发布的版本与待批准发布上存着的摘要都不用动。两份文档与
// 摘要是这两格还不存在时算出来的。
func TestAServiceProductWithoutNameOrFormStaysByteIdenticalUnderPCC1(t *testing.T) {
	terms := domain.DeliveryConditionTerms{
		RecipientScopeRule:  commercialValue(t, domain.NewDeliveryRuleReference, "RULE/recipient-scope-1"),
		ProofOfDeliveryRule: commercialValue(t, domain.NewDeliveryRuleReference, "RULE/proof-1"),
	}
	for _, method := range []string{"METHOD/in-person", "METHOD/safe-drop", "METHOD/locker"} {
		terms.Methods = append(terms.Methods, commercialValue(t, domain.NewDeliveryMethodReference, method))
	}
	for name, tc := range map[string]struct {
		body     *domain.ServiceProductBody
		document string
		digest   string
	}{
		"没有正文": {nil, `{"canonicalization":"PCC-1","kind":"SERVICE_PRODUCT"}`,
			"PCC-1:fd0683ea642de60ddd1faee0d037dff9994f72bd2049155aa7b699c3fab9a641"},
		"正文是零值": {&domain.ServiceProductBody{}, `{"canonicalization":"PCC-1","kind":"SERVICE_PRODUCT"}`,
			"PCC-1:fd0683ea642de60ddd1faee0d037dff9994f72bd2049155aa7b699c3fab9a641"},
		"只有交付条件": {&domain.ServiceProductBody{DeliveryConditions: &domain.DeliveryConditionBody{Terms: terms}},
			`{"canonicalization":"PCC-1","kind":"SERVICE_PRODUCT","serviceProduct":{"deliveryConditions":{"methods":["METHOD/in-person","METHOD/locker","METHOD/safe-drop"],"recipientScopeRule":"RULE/recipient-scope-1","proofOfDeliveryRule":"RULE/proof-1"}}}`,
			"PCC-1:47f07b0ec1fed4e0565ba6f1f90d5a11c83c7ad0b0f99ec3ff31442ac02f7bc7"},
	} {
		t.Run(name, func(t *testing.T) {
			canonical, err := domain.CanonicalizePublicationContent(domain.PublicationContent{Kind: domain.ServiceProductObject, ServiceProduct: tc.body})
			if err != nil {
				t.Fatalf("canonicalize: %v", err)
			}
			if string(canonical.Document()) != tc.document || canonical.Digest().String() != tc.digest {
				t.Fatalf("document = %s\ndigest = %s\nwant %s\n     %s", canonical.Document(), canonical.Digest(), tc.document, tc.digest)
			}
		})
	}
}

// Covers: PCC-7 的文档折得回同一份正文，名称、形态与交付条件三格各归各位，再算一遍与列上摘要相等。标签与形状对不上的文档不是
// 本构建写下的：带名称却标 PCC-1、不带却标 PCC-7、别的册标 PCC-7，都答不认这一版。集外的形态不当成没录。
func TestAServiceProductDocumentWithNameAndFormRehydratesToTheSameBody(t *testing.T) {
	body := serviceProductBody(t, "合成美国专线", domain.LabelChannelServiceForm)
	body.DeliveryConditions = productDeliveryConditions(t, "METHOD/in-person")
	written := canonicalServiceProductWith(t, body)

	content, err := domain.RehydratePublicationContent(written.Canonicalization(), written.Document())
	if err != nil {
		t.Fatalf("rehydrate: %v", err)
	}
	folded := content.ServiceProduct
	if folded == nil || folded.Name.String() != "合成美国专线" || folded.Form != domain.LabelChannelServiceForm ||
		folded.DeliveryConditions == nil || len(folded.DeliveryConditions.Terms.Methods) != 1 {
		t.Fatalf("rehydrated body = %#v", folded)
	}
	again, err := domain.CanonicalizePublicationContent(content)
	if err != nil || again.Digest() != written.Digest() {
		t.Fatalf("rehydrated body digests to %s (%v), column says %s", again.Digest(), err, written.Digest())
	}

	relabel := func(canonical domain.CanonicalPublicationContent, version string) []byte {
		return []byte(strings.Replace(string(canonical.Document()),
			`"canonicalization":"`+canonical.Canonicalization()+`"`, `"canonicalization":"`+version+`"`, 1))
	}
	bare := canonicalServiceProduct(t)
	conditionsOnly := canonicalServiceProductWith(t, &domain.ServiceProductBody{DeliveryConditions: productDeliveryConditions(t, "METHOD/in-person")})
	credit := creditPolicyBody(t, "freight", creditAmount(t, 100), time.Time{})
	foreign, err := domain.CanonicalizePublicationContent(domain.PublicationContent{Kind: domain.CreditPolicyObject, CreditPolicy: &credit})
	if err != nil {
		t.Fatalf("canonicalize credit policy: %v", err)
	}
	for name, tc := range map[string]struct {
		version  string
		document []byte
	}{
		"带名称却标 PCC-1":    {"PCC-1", relabel(written, "PCC-1")},
		"没有正文却标 PCC-7":   {"PCC-7", relabel(bare, "PCC-7")},
		"只有交付条件却标 PCC-7": {"PCC-7", relabel(conditionsOnly, "PCC-7")},
		"信用政策标 PCC-7":    {"PCC-7", relabel(foreign, "PCC-7")},
	} {
		if _, err := domain.RehydratePublicationContent(tc.version, tc.document); !errors.Is(err, domain.ErrCanonicalizationUnsupported) {
			t.Errorf("%s: err = %v, want ErrCanonicalizationUnsupported", name, err)
		}
	}

	unknown := []byte(strings.Replace(string(written.Document()), `"LABEL_CHANNEL_SERVICE"`, `"SOMETHING_ELSE"`, 1))
	if _, err := domain.RehydratePublicationContent("PCC-7", unknown); !errors.Is(err, domain.ErrInvalidServiceProduct) {
		t.Fatalf("集外的形态: err = %v, want ErrInvalidServiceProduct", err)
	}
}

// Covers: 同一版重录，名称或形态变了是另一份提交（要重新批），没变是重放。
func TestChangingTheNameOrFormOfAServiceProductDraftIsARevision(t *testing.T) {
	submit := func(body *domain.ServiceProductBody) domain.PublicationDraft {
		t.Helper()
		draft, err := domain.SubmitPublicationDraft(serviceProductShell(t, "scope-1", nil),
			domain.PublicationContent{Kind: domain.ServiceProductObject, ServiceProduct: body},
			commercialValue(t, domain.NewOperatorSubjectReference, "op-1"), time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC))
		if err != nil {
			t.Fatalf("submit: %v", err)
		}
		return draft
	}
	original := submit(serviceProductBody(t, "合成美国专线", domain.LabelChannelServiceForm))
	if !original.SameSubmissionAs(submit(serviceProductBody(t, "合成美国专线", domain.LabelChannelServiceForm))) {
		t.Fatal("同样的名称与形态再录一次不是重放")
	}
	for name, body := range map[string]*domain.ServiceProductBody{
		"换名称":  serviceProductBody(t, "合成英国专线", domain.LabelChannelServiceForm),
		"换形态":  serviceProductBody(t, "合成美国专线", domain.NetworkServiceForm),
		"去掉名称": serviceProductBody(t, "", domain.LabelChannelServiceForm),
	} {
		if original.SameSubmissionAs(submit(body)) {
			t.Errorf("%s之后仍被当成同一份提交", name)
		}
	}
}

// Covers: 名称只有空白等于没起名，不收；形态按原词反查，集外与空串答不认。
func TestServiceProductNameAndFormAreRefusedWhenTheySayNothing(t *testing.T) {
	if _, err := domain.NewServiceProductName(" \t "); !errors.Is(err, domain.ErrBlankValue) {
		t.Fatalf("空白名称: err = %v, want ErrBlankValue", err)
	}
	for _, form := range []domain.ServiceProductForm{domain.NetworkServiceForm, domain.LabelChannelServiceForm} {
		if named, known := domain.ServiceProductFormNamed(form.String()); !known || named != form {
			t.Fatalf("%s 反查 = %v / %v", form, named, known)
		}
	}
	for _, name := range []string{"", "network_service", "PARTNER_SERVICE"} {
		if _, known := domain.ServiceProductFormNamed(name); known {
			t.Errorf("%q 不该认得", name)
		}
	}
}
