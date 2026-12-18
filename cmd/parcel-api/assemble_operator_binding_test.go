package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

// Covers: 查阅员、首位管理员与只持独立审批权限的人都能看到自己绑定的租户。查询串里自报的租户不算数。
func TestOperatorBindingAnswersFromTheOperatorChannel(t *testing.T) {
	if identityhttp.OperatorBindingPath != "/operator-binding" {
		t.Fatalf("路径常量 = %s，端点表字面量对不上", identityhttp.OperatorBindingPath)
	}

	issue := func(verifier accessidentity.OperatorCredentialVerifier, registry accessidentity.OperatorRegistry) *accessidentity.OperatorMinter {
		t.Helper()
		minter, err := buildOperatorMinter(verifier, registry, admissionScopeUnset())
		if err != nil {
			t.Fatal(err)
		}
		return minter
	}
	granted := issue(acceptingVerifier{}, operationsReaderRegister{})
	admin := issue(acceptingVerifier{}, accessAdministratorRegister{})
	approver := func(face accessidentity.CapabilityFace) *accessidentity.OperatorMinter {
		return issue(acceptingVerifier{}, grantsRegister{specs: []grantSpec{{face: face}}})
	}
	expired := issue(acceptingVerifier{}, grantsRegister{specs: []grantSpec{{face: accessidentity.CapabilityOperatorAccessAdministration, expired: true}}})
	ungranted := issue(acceptingVerifier{}, registryWriterRegister{})
	unconfigured := issue(accessidentity.UnconfiguredOperatorCredentialVerifier{}, operationsReaderRegister{})

	cases := []struct {
		name   string
		minter *accessidentity.OperatorMinter
		token  string
		status int
		code   string
	}{
		{"issuer unconfigured", unconfigured, "presented.operator.token", http.StatusForbidden, "ACCESS_CHANNEL_NOT_CONFIGURED"},
		{"no bearer token", granted, "", http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
		{"write grant is not a read grant", ungranted, "presented.operator.token", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"no grants", issue(acceptingVerifier{}, grantsRegister{}), "presented.operator.token", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"expired administrator grant", expired, "presented.operator.token", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"registry unavailable", issue(acceptingVerifier{}, failingRegister{}), "presented.operator.token", http.StatusServiceUnavailable, "IDENTITY_DEPENDENCY_UNAVAILABLE"},
		{"read grant answers the binding", granted, "presented.operator.token", http.StatusOK, ""},
		{"first administrator sees own tenant without operations read", admin, "presented.operator.token", http.StatusOK, ""},
		{"commercial approver", approver(accessidentity.CapabilityCommercialApproval), "presented.operator.token", http.StatusOK, ""},
		{"price card approver", approver(accessidentity.CapabilityPriceCardApproval), "presented.operator.token", http.StatusOK, ""},
		{"reference reviewer", approver(accessidentity.CapabilityReferenceReview), "presented.operator.token", http.StatusOK, ""},
		{"expired approval", issue(acceptingVerifier{}, grantsRegister{specs: []grantSpec{{face: accessidentity.CapabilityCommercialApproval, expired: true}}}), "presented.operator.token", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			handler, err := buildOperatorBinding(testCase.minter)
			if err != nil {
				t.Fatal(err)
			}
			request := httptest.NewRequest(http.MethodGet, "/operator-binding?tenant=SYN-TENANT-02", nil)
			if testCase.token != "" {
				request.Header.Set("Authorization", "Bearer "+testCase.token)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != testCase.status {
				t.Fatalf("status %d body %s", response.Code, response.Body.String())
			}
			if testCase.code != "" {
				if problemCode(t, response) != testCase.code {
					t.Fatalf("code %s body %s", problemCode(t, response), response.Body.String())
				}
				return
			}
			var body struct {
				Outcome  string `json:"outcome"`
				TenantID string `json:"tenantId"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			// 账号都绑在 SYN-TENANT-01，查询串里带的是另一家。
			if body.Outcome != "OPERATOR_BINDING_RESOLVED" || body.TenantID != "SYN-TENANT-01" {
				t.Fatalf("body %s", response.Body.String())
			}
		})
	}

	if _, err := buildOperatorBinding(nil); err == nil {
		t.Fatal("nil minter was accepted")
	}
}
