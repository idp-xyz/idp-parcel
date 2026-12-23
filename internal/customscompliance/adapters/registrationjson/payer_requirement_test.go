package registrationjson_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/customscompliance/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// Covers: 付款人要求译装——要与不要各自写明；缺那一格、写成别的形状、缺程序或多出不认识的键都拒，不替人当作「不要」。
func TestPayerRequirementTranslationHasNoDefault(t *testing.T) {
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	for raw, want := range map[string]domain.PayerRequirement{
		`{"procedureRef": "SYN-PROC-IMPORT", "payerRequired": true}`:  domain.PayerRequired,
		`{"procedureRef": "SYN-PROC-IMPORT", "payerRequired": false}`: domain.PayerNotRequired,
	} {
		command, err := registrationjson.PayerRequirementFromJSONForTenant([]byte(raw), tenant)
		if err != nil || command.TenantID != tenant || command.Procedure.String() != "SYN-PROC-IMPORT" || command.Requirement != want {
			t.Fatalf("%s：err=%v command=%+v", raw, err, command)
		}
	}
	for _, raw := range []string{
		`{"procedureRef": "SYN-PROC-IMPORT"}`,
		`{"procedureRef": "SYN-PROC-IMPORT", "payerRequired": null}`,
		`{"procedureRef": "SYN-PROC-IMPORT", "payerRequired": "true"}`,
		`{"payerRequired": true}`,
		`{"procedureRef": " ", "payerRequired": true}`,
		`{"procedureRef": "SYN-PROC-IMPORT", "payerRequired": true, "since": "2026-01-01T00:00:00Z"}`,
	} {
		if _, err := registrationjson.PayerRequirementFromJSONForTenant([]byte(raw), tenant); err == nil {
			t.Fatalf("%s 被接受了", raw)
		}
	}
}
