package main

import "testing"

// Covers: 受控批文的合同正文带得了可用产品；缺键是不限产品，写了空列表照实交给领域去拒，翻译层不把它折成缺键。
func TestContractServiceProductsTranslate(t *testing.T) {
	item := func(products string) string {
		return `{"items": [{"tenantId": "t", "kind": "CUSTOMER_CONTRACT", "objectId": "o", "version": "v1",
			"scope": "s", "contentDigest": "d", "effectiveStartsAt": "2026-01-01T00:00:00Z",
			"approval": {"reference": "a", "source": "s", "approvedAt": "2026-01-02T00:00:00Z"},
			"approvalRoleStanding": "CONFIRMED",
			"declarations": {"contractContent": {"customerAccount": "customer-1"` + products + `}}}]}`
	}
	for products, want := range map[string]int{``: -1, `, "serviceProducts": []`: 0, `, "serviceProducts": ["SYN-PROD-A", "SYN-PROD-B"]`: 2} {
		commands, err := publishCommandsFromJSON([]byte(item(products)))
		if err != nil {
			t.Fatalf("翻译 %q：%v", products, err)
		}
		declared := commands[0].Declarations.ContractContent.ServiceProducts
		if (want == -1) != (declared == nil) || (want >= 0 && len(declared) != want) {
			t.Errorf("%q → %v", products, declared)
		}
	}
	if _, err := publishCommandsFromJSON([]byte(item(`, "serviceProducts": [" "]`))); err == nil {
		t.Fatal("空白产品翻过去了")
	}
}
