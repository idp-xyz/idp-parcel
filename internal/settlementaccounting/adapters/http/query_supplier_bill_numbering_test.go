package settlementhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type stubSupplierBillVersions struct {
	found ports.SupplierBillVersions
	err   error

	gotTenant, gotSupplier, gotNumber string
}

func (stub *stubSupplierBillVersions) SupplierBillVersions(
	_ context.Context, tenant domain.TenantID, supplier domain.SupplierPartyReference, number domain.SupplierBillNumber,
) (ports.SupplierBillVersions, error) {
	stub.gotTenant, stub.gotSupplier, stub.gotNumber = tenant.String(), supplier.String(), number.String()
	return stub.found, stub.err
}

type supplierBillNumberingBody struct {
	Outcome            string   `json:"outcome"`
	Supplier           string   `json:"supplier"`
	SupplierBillNumber string   `json:"supplierBillNumber"`
	Claim              *string  `json:"claim"`
	NextVersion        string   `json:"nextVersion"`
	TakenVersions      []string `json:"takenVersions"`
}

// Covers: 登记过的账单号答它标识的主张与下一版；租户只取自接入面。
func TestSupplierBillNumberingContinuesTheRegisteredClaim(t *testing.T) {
	stub := &stubSupplierBillVersions{found: ports.SupplierBillVersions{Claim: "SYN-CLM-01", Versions: []string{"1", "2"}}}
	response := serveGet(settlementhttp.NewQuerySupplierBillNumberingEndpoint(grantedIntake(), stub),
		"/settlement-supplier-bill-numbering?supplier=SYN-SUP-01&billNumber=INV-1&tenant=TENANT-9")
	var body supplierBillNumberingBody
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || body.Outcome != "SUPPLIER_BILL_NUMBERING_READ" || body.Claim == nil || *body.Claim != "SYN-CLM-01" ||
		body.NextVersion != "3" || len(body.TakenVersions) != 2 || body.Supplier != "SYN-SUP-01" || body.SupplierBillNumber != "INV-1" {
		t.Fatalf("answer = %d %s", response.Code, response.Body.String())
	}
	if stub.gotTenant != "TENANT-1" || stub.gotSupplier != "SYN-SUP-01" || stub.gotNumber != "INV-1" {
		t.Fatalf("asked = %q %q %q", stub.gotTenant, stub.gotSupplier, stub.gotNumber)
	}
}

// Covers: 没登记过的号是新账单——不出主张、头一版是 1、已有各版是空数组而不是 null。
func TestSupplierBillNumberingStartsANewBillAtTheFirstVersion(t *testing.T) {
	response := serveGet(settlementhttp.NewQuerySupplierBillNumberingEndpoint(grantedIntake(), &stubSupplierBillVersions{}),
		"/settlement-supplier-bill-numbering?supplier=SYN-SUP-01&billNumber=INV-NEW")
	var body supplierBillNumberingBody
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || body.Claim != nil || body.NextVersion != "1" || arrayAt(t, response, "takenVersions") != "[]" {
		t.Fatalf("answer = %d %s", response.Code, response.Body.String())
	}
}

// Covers: 供应商或账单号立不起来答坏请求、不去读；读不回是答案未形成，不伪装成新账单。
func TestSupplierBillNumberingRefusesWhatItCannotAnswer(t *testing.T) {
	for _, target := range []string{
		"/settlement-supplier-bill-numbering",
		"/settlement-supplier-bill-numbering?supplier=SYN-SUP-01",
		"/settlement-supplier-bill-numbering?billNumber=INV-1",
		"/settlement-supplier-bill-numbering?supplier=SYN-SUP-01&billNumber=%20INV-1",
	} {
		stub := &stubSupplierBillVersions{}
		response := serveGet(settlementhttp.NewQuerySupplierBillNumberingEndpoint(grantedIntake(), stub), target)
		if response.Code != http.StatusBadRequest || stub.gotSupplier != "" {
			t.Fatalf("%s: answer = %d, asked %q", target, response.Code, stub.gotSupplier)
		}
	}
	failing := &stubSupplierBillVersions{err: errors.New("库不可达")}
	response := serveGet(settlementhttp.NewQuerySupplierBillNumberingEndpoint(grantedIntake(), failing),
		"/settlement-supplier-bill-numbering?supplier=SYN-SUP-01&billNumber=INV-1")
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("读失败 = %d", response.Code)
	}
}
