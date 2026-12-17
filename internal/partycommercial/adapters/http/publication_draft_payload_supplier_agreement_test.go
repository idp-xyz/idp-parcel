package commercialhttp_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件证供应商协议册在运营操作者面载荷上的那一格（票 admin-write-faces/11）：同一份载荷过预览与过录入逐字节
// 同摘要、逐格问题按 supplierAgreement.* 路径收齐、正文里没有方向键（出现即按未知键拒）、正文挂错类别在预览上答`未受理`。

const supplierAgreementPayload = `{
  "kind": "SUPPLIER_AGREEMENT",
  "objectId": "agreement-1",
  "version": "v1",
  "scope": "SYN-SCOPE-PC02C",
  "effectiveStartsAt": "2026-08-01T00:00:00Z",
  "supplierAgreement": {
    "supplier": "supplier-1",
    "legalEntity": "legal-1",
    "scope": "scope-procurement",
    "purchasePlan": "plan-buy-1",
    "effectiveStartsAt": "2026-08-01T00:00:00Z",
    "effectiveEndsAt": "2026-12-31T16:00:00Z"
  }
}`

// Covers: ADR-0126 Decision 四 — 供应商协议载荷过预览与过录入从同一个 Publication 出发，摘要只在领域一处算、逐字节
// 相同；载体的类别与正文是供应商协议，采购方案只作引用串到达领域。
func TestSupplierAgreementPreviewAndSubmissionShareTheDigest(t *testing.T) {
	payload := decodePublication(t, supplierAgreementPayload)
	tenant := pcNew(t, domain.NewTenantID, pcTenant)

	previewCommand, err := payload.PreviewCommand(tenant)
	if err != nil {
		t.Fatalf("preview command: %v", err)
	}
	preview, err := application.NewPreviewCommercialPublicationHandler().Handle(context.Background(), previewCommand)
	if err != nil || preview.Outcome() != application.CommercialPublicationPreviewed {
		t.Fatalf("preview = %q, %v", preview.Outcome(), err)
	}
	previewed, _ := preview.Canonical()
	if !strings.HasPrefix(previewed.Digest().String(), "PCC-1:") {
		t.Fatalf("digest %s does not carry PCC-1", previewed.Digest())
	}

	submitCommand, err := payload.SubmitCommand(tenant, pcNew(t, domain.NewOperatorSubjectReference, "op-submitter"))
	if err != nil {
		t.Fatalf("submit command: %v", err)
	}
	submitted, err := application.NewSubmitPublicationDraftHandler(newDraftStore(), pcClock{at: pcNow}).Handle(context.Background(), submitCommand)
	if err != nil || submitted.Outcome() != application.PublicationDraftSubmitted {
		t.Fatalf("submit = %q, %v", submitted.Outcome(), err)
	}
	draft, _ := submitted.Draft()
	if draft.Canonical().Digest() != previewed.Digest() {
		t.Fatalf("preview digest %s ≠ submitted digest %s", previewed.Digest(), draft.Canonical().Digest())
	}
	if draft.Kind() != domain.SupplierAgreementObject {
		t.Fatalf("draft kind = %s, want SUPPLIER_AGREEMENT", draft.Kind())
	}
	if submitCommand.Content.SupplierAgreement == nil || submitCommand.Content.SupplierAgreement.PurchasePlan.String() != "plan-buy-1" {
		t.Fatalf("content = %#v", submitCommand.Content)
	}
	if endsAt, bounded := submitCommand.Content.SupplierAgreement.Effective.EndsAt(); !bounded || endsAt.IsZero() {
		t.Fatal("effectiveEndsAt did not travel into the interval")
	}
}

// Covers: ADR-0126 Decision 四「逐格问题」— 供应商协议正文的每一格问题按 supplierAgreement.<键> 路径收齐再答，
// 不撞第一格就停；立得住的格不被报。
func TestSupplierAgreementPayloadCollectsEveryFieldProblem(t *testing.T) {
	raw := `{
	  "kind": "SUPPLIER_AGREEMENT",
	  "objectId": "agreement-1",
	  "version": "v1",
	  "scope": "SYN-SCOPE-PC02C",
	  "effectiveStartsAt": "2026-08-01T00:00:00Z",
	  "supplierAgreement": {
	    "supplier": "",
	    "legalEntity": " ",
	    "scope": "scope-procurement",
	    "purchasePlan": "",
	    "effectiveStartsAt": "2026-08-01T00:00:00Z",
	    "effectiveEndsAt": "2026-07-01T00:00:00Z"
	  }
	}`
	_, _, err := decodePublication(t, raw).Publication(pcNew(t, domain.NewTenantID, pcTenant))
	var problems *commercialhttp.PublicationPayloadProblems
	if !errors.As(err, &problems) || !errors.Is(err, commercialhttp.ErrMalformedRequest) {
		t.Fatalf("err = %v (%T), want *PublicationPayloadProblems", err, err)
	}
	fields := map[string]bool{}
	for _, problem := range problems.Problems {
		fields[problem.Field] = true
	}
	for _, want := range []string{"supplierAgreement.supplier", "supplierAgreement.legalEntity",
		"supplierAgreement.purchasePlan", "supplierAgreement.effectiveEndsAt"} {
		if !fields[want] {
			t.Errorf("problem for %q missing; got %v", want, fields)
		}
	}
	if fields["supplierAgreement.scope"] || fields["supplierAgreement.effectiveStartsAt"] || fields["scope"] {
		t.Fatalf("a valid field was reported: %v", fields)
	}

	unparsable := strings.Replace(raw, `"effectiveStartsAt": "2026-08-01T00:00:00Z",
	    "effectiveEndsAt"`, `"effectiveStartsAt": "next monday",
	    "effectiveEndsAt"`, 1)
	_, _, err = decodePublication(t, unparsable).Publication(pcNew(t, domain.NewTenantID, pcTenant))
	if !errors.As(err, &problems) {
		t.Fatalf("err = %v", err)
	}
	found := false
	for _, problem := range problems.Problems {
		found = found || problem.Field == "supplierAgreement.effectiveStartsAt"
	}
	if !found {
		t.Fatalf("unparsable start not reported: %v", problems.Problems)
	}
}

// Covers: 供应商协议正文没有方向键——领域把方向钉死为 BUY，载荷里出现 direction 按未知键拒（判据同受控批文的
// supplierAgreementBodyDocument）；正文挂在别的类别下由领域答`正文与类别不符`，预览口把它答成`未受理`带成因。
func TestSupplierAgreementPayloadHasNoDirectionAndMustMatchItsKind(t *testing.T) {
	withDirection := strings.Replace(supplierAgreementPayload, `"supplier": "supplier-1",`, `"direction": "BUY", "supplier": "supplier-1",`, 1)
	if _, err := commercialhttp.DecodeCommercialPublicationPayload(strings.NewReader(withDirection)); !errors.Is(err, commercialhttp.ErrMalformedRequest) {
		t.Fatalf("payload with direction: err = %v, want ErrMalformedRequest", err)
	}

	underCreditKind := strings.Replace(supplierAgreementPayload, `"kind": "SUPPLIER_AGREEMENT"`, `"kind": "CREDIT_POLICY"`, 1)
	command, err := decodePublication(t, underCreditKind).PreviewCommand(pcNew(t, domain.NewTenantID, pcTenant))
	if err != nil {
		t.Fatalf("preview command: %v", err)
	}
	preview, err := application.NewPreviewCommercialPublicationHandler().Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	if preview.Outcome() != application.CommercialPublicationPreviewNotAccepted || !errors.Is(preview.RefusalCause(), domain.ErrPublicationContentKindMismatch) {
		t.Fatalf("preview = %q, cause = %v; want NOT_ACCEPTED / ErrPublicationContentKindMismatch", preview.Outcome(), preview.RefusalCause())
	}
}

// Covers: AT-PC-053——表单载荷的收费发生条件一节（ADR-0209）与批文同键：带条件的正文预览出 PCC-2 的串、录入得到同一个
// 串；每一条的问题落在 supplierAgreement.chargeConditions[<序>] 上，整节立不住落在 supplierAgreement.chargeConditions 上。
func TestSupplierAgreementPayloadCarriesChargeConditions(t *testing.T) {
	withConditions := strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
		`"effectiveEndsAt": "2026-12-31T16:00:00Z",
    "chargeConditions": [
      {"reason": "ACTUAL_FULFILLMENT", "charged": true, "quantityForm": "PER_SEGMENT"},
      {"reason": "FAILED_ATTEMPT", "charged": false}
    ]`, 1)
	payload := decodePublication(t, withConditions)
	tenant := pcNew(t, domain.NewTenantID, pcTenant)
	previewCommand, err := payload.PreviewCommand(tenant)
	if err != nil {
		t.Fatalf("preview command: %v", err)
	}
	preview, err := application.NewPreviewCommercialPublicationHandler().Handle(context.Background(), previewCommand)
	if err != nil || preview.Outcome() != application.CommercialPublicationPreviewed {
		t.Fatalf("preview = %q, %v", preview.Outcome(), err)
	}
	previewed, _ := preview.Canonical()
	if !strings.HasPrefix(previewed.Digest().String(), "PCC-2:") {
		t.Fatalf("digest %s does not carry PCC-2", previewed.Digest())
	}
	conditions := previewCommand.Content.SupplierAgreement.ChargeConditions
	if conditions == nil {
		t.Fatal("条件没有到达领域")
	}
	if fulfillment, declared := conditions.For(domain.ActualFulfillmentChargeReason); !declared {
		t.Fatal("实际履约没声明")
	} else if form, _ := fulfillment.QuantityForm(); form != domain.PerSegmentQuantity {
		t.Fatalf("数量形 = %s", form)
	}

	broken := strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
		`"effectiveEndsAt": "2026-12-31T16:00:00Z",
    "chargeConditions": [
      {"reason": "ACTUAL_FULFILLMENT", "quantityForm": "PER_SEGMENT"},
      {"reason": "FAILED_ATTEMPT", "charged": true, "quantityForm": "PER_SEGMENT"}
    ]`, 1)
	_, _, err = decodePublication(t, broken).Publication(tenant)
	var problems *commercialhttp.PublicationPayloadProblems
	if !errors.As(err, &problems) {
		t.Fatalf("err = %v (%T), want *PublicationPayloadProblems", err, err)
	}
	fields := map[string]bool{}
	for _, problem := range problems.Problems {
		fields[problem.Field] = true
	}
	if !fields["supplierAgreement.chargeConditions[0].charged"] || !fields["supplierAgreement.chargeConditions[1]"] {
		t.Fatalf("逐条问题没收齐：%v", fields)
	}

	empty := strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
		`"effectiveEndsAt": "2026-12-31T16:00:00Z", "chargeConditions": []`, 1)
	_, _, err = decodePublication(t, empty).Publication(tenant)
	if !errors.As(err, &problems) || len(problems.Problems) != 1 || problems.Problems[0].Field != "supplierAgreement.chargeConditions" {
		t.Fatalf("空清单 err = %v", err)
	}
}

// 表单载荷的另约定采购价卡与批文同键：带卡的正文预览出 PCC-4 的串，卡按声明顺序到达领域；重复的卡与同主卡的卡各落在
// supplierAgreement.additionalPurchasePlans[<序>] 上。
func TestSupplierAgreementPayloadCarriesAdditionalPurchasePlans(t *testing.T) {
	withPlans := strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
		`"effectiveEndsAt": "2026-12-31T16:00:00Z", "additionalPurchasePlans": ["plan-buy-ups", "plan-buy-fedex"]`, 1)
	tenant := pcNew(t, domain.NewTenantID, pcTenant)
	previewCommand, err := decodePublication(t, withPlans).PreviewCommand(tenant)
	if err != nil {
		t.Fatalf("preview command: %v", err)
	}
	preview, err := application.NewPreviewCommercialPublicationHandler().Handle(context.Background(), previewCommand)
	if err != nil || preview.Outcome() != application.CommercialPublicationPreviewed {
		t.Fatalf("preview = %q, %v", preview.Outcome(), err)
	}
	if previewed, _ := preview.Canonical(); !strings.HasPrefix(previewed.Digest().String(), "PCC-4:") {
		t.Fatalf("digest %s does not carry PCC-4", previewed.Digest())
	}
	if plans := previewCommand.Content.SupplierAgreement.AdditionalPurchasePlans; len(plans) != 2 || plans[1].String() != "plan-buy-fedex" {
		t.Fatalf("卡没有照序到达领域：%v", plans)
	}

	repeated := strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
		`"effectiveEndsAt": "2026-12-31T16:00:00Z", "additionalPurchasePlans": ["plan-buy-1", "plan-buy-ups", "plan-buy-ups"]`, 1)
	_, _, err = decodePublication(t, repeated).Publication(tenant)
	var problems *commercialhttp.PublicationPayloadProblems
	if !errors.As(err, &problems) {
		t.Fatalf("err = %v (%T), want *PublicationPayloadProblems", err, err)
	}
	fields := map[string]string{}
	for _, problem := range problems.Problems {
		fields[problem.Field] = problem.Code
	}
	if len(fields) != 2 || fields["supplierAgreement.additionalPurchasePlans[0]"] != commercialhttp.ProblemCodeListEmptyOrDuplicate ||
		fields["supplierAgreement.additionalPurchasePlans[2]"] != commercialhttp.ProblemCodeListEmptyOrDuplicate {
		t.Fatalf("逐条问题 = %v", fields)
	}
}

// 责任条款逐格点名：哪一行哪一格不行、为什么，客户端查得到自己的话术；立得住的到达领域正文。
func TestSupplierAgreementPayloadNamesTheLiabilityCellAtFault(t *testing.T) {
	payload := func(liability string) string {
		return strings.Replace(supplierAgreementPayload, `"effectiveEndsAt": "2026-12-31T16:00:00Z"`,
			`"effectiveEndsAt": "2026-12-31T16:00:00Z", "liability": `+liability, 1)
	}
	tenant := pcNew(t, domain.NewTenantID, pcTenant)
	const good = `{"startsFrom": "DELIVERY", "claimDays": 30, "calendar": "NATURAL-DAYS:Asia/Shanghai", "countsWhen": "SENT"}`
	for name, refused := range map[string]struct{ liability, field, code string }{
		"没说从哪天数起": {`{"claimLimits": [{"claimDays": 30, "calendar": "NATURAL-DAYS:Asia/Shanghai", "countsWhen": "SENT"}]}`, "claimLimits[0].startsFrom", "NOT_IN_SET"},
		"天数没填":    {`{"claimLimits": [{"startsFrom": "DELIVERY", "calendar": "NATURAL-DAYS:Asia/Shanghai", "countsWhen": "SENT"}]}`, "claimLimits[0].claimDays", "DAYS_NOT_POSITIVE"},
		"通知排在后面": {`{"claimLimits": [{"startsFrom": "DELIVERY", "noticeDays": 40, "claimDays": 30, "calendar": "NATURAL-DAYS:Asia/Shanghai", "countsWhen": "SENT"}]}`,
			"claimLimits[0].noticeDays", "NOTICE_AFTER_CLAIM"},
		"没选时区":   {`{"claimLimits": [{"startsFrom": "DELIVERY", "claimDays": 30, "calendar": "WORKDAYS", "countsWhen": "SENT"}]}`, "claimLimits[0].calendar", "DEADLINE_CALENDAR_NOT_COMPUTABLE"},
		"赔付没写比例": {`{"compensations": [{"basis": "DECLARED_VALUE"}]}`, "compensations[0].ratioBasisPoints", "SHARE_OUT_OF_RANGE"},
		"同类两行":   {`{"claimLimits": [` + good + `, ` + good + `]}`, "", "LIST_EMPTY_OR_DUPLICATE"},
		"空的一节":   {`{}`, "", "LIST_EMPTY_OR_DUPLICATE"},
	} {
		_, _, err := decodePublication(t, payload(refused.liability)).Publication(tenant)
		var problems *commercialhttp.PublicationPayloadProblems
		if !errors.As(err, &problems) {
			t.Fatalf("%s：err = %v", name, err)
		}
		field := "supplierAgreement.liability"
		if refused.field != "" {
			field += "." + refused.field
		}
		if len(problems.Problems) != 1 || problems.Problems[0].Field != field || problems.Problems[0].Code != refused.code {
			t.Fatalf("%s：problems = %+v, want %s %s", name, problems.Problems, field, refused.code)
		}
	}
	_, content, err := decodePublication(t, payload(`{"claimLimits": [`+good+`],
		"compensations": [{"claimKind": "loss", "basis": "PROVEN_VALUE", "ratioBasisPoints": 10000, "currency": "USD", "parcelCapMinor": 10000}]}`)).Publication(tenant)
	if err != nil {
		t.Fatalf("立得住的责任条款：%v", err)
	}
	liability := content.SupplierAgreement.Liability
	if liability == nil || len(liability.Limits()) != 1 || len(liability.Compensations()) != 1 ||
		liability.Compensations()[0].Terms().ParcelCapMinor != 10_000 {
		t.Fatalf("责任条款没有到达领域：%+v", liability)
	}
}
