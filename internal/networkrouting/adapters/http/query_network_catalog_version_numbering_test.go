package networkhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

type stubVersionNumbers struct {
	taken   []int32
	err     error
	tenant  string
	subject ports.VersionNumberingSubject
	calls   int
}

func (stub *stubVersionNumbers) TakenCatalogVersions(
	_ context.Context, tenant domain.TenantID, subject ports.VersionNumberingSubject,
) ([]int32, error) {
	stub.calls++
	stub.tenant, stub.subject = tenant.String(), subject
	return stub.taken, stub.err
}

func numberingRequest(query string) *http.Request {
	return httptest.NewRequest(http.MethodGet, "/network-catalog/version-numbering?"+query, nil)
}

// Covers: 下一版号由服务端排——已占住的最大号加一；服务日历按适用对象问，其余各族按编码问；对象还没登过答第一版。
func TestCatalogVersionNumberingAnswersTheNextVersion(t *testing.T) {
	cases := []struct {
		query   string
		taken   []int32
		subject ports.VersionNumberingSubject
		next    int32
	}{
		{"family=node&code=SYN-NODE-A", []int32{1, 2}, ports.VersionNumberingSubject{Family: ports.NumberedNode, Code: "SYN-NODE-A"}, 3},
		{"family=connection&code=SYN-CONN-A-B", nil, ports.VersionNumberingSubject{Family: ports.NumberedConnection, Code: "SYN-CONN-A-B"}, 1},
		{"family=service-calendar&code=SYN-CONN-A-B&targetKind=CONNECTION", []int32{1},
			ports.VersionNumberingSubject{Family: ports.NumberedServiceCalendar, Code: "SYN-CONN-A-B", TargetKind: ports.TargetConnection}, 2},
		{"family=availability-adjustment&code=SYN-ADJ-1", []int32{4}, ports.VersionNumberingSubject{Family: ports.NumberedAvailabilityAdjustment, Code: "SYN-ADJ-1"}, 5},
	}
	for _, test := range cases {
		reader := &stubVersionNumbers{taken: test.taken}
		response := httptest.NewRecorder()
		networkhttp.NewQueryCatalogVersionNumberingEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 50}, reader).
			ServeHTTP(response, numberingRequest(test.query))
		if response.Code != http.StatusOK {
			t.Fatalf("%s：status = %d（%s）", test.query, response.Code, response.Body.String())
		}
		var body struct {
			Outcome       string  `json:"outcome"`
			NextVersion   int32   `json:"nextVersion"`
			TakenVersions []int32 `json:"takenVersions"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Outcome != "NETWORK_CATALOG_VERSION_NUMBERING_READ" || body.NextVersion != test.next || body.TakenVersions == nil {
			t.Fatalf("%s：答复 = %s", test.query, response.Body.String())
		}
		if reader.tenant != "TENANT-1" || reader.subject != test.subject {
			t.Fatalf("%s：读口收到 %s %+v，want %+v", test.query, reader.tenant, reader.subject, test.subject)
		}
	}
}

// Covers: 查询串封闭——缺族、族名不认、缺编码、编码带首尾空白、服务日历缺适用对象、别的族带适用对象、多一个键，
// 都答 400 且不读册；读不回答 500。
func TestCatalogVersionNumberingRefusesAnOpenQuery(t *testing.T) {
	for _, query := range []string{
		"code=SYN-NODE-A",
		"family=warehouse&code=SYN-NODE-A",
		"family=node",
		"family=node&code=%20SYN-NODE-A",
		"family=node&code=SYN-NODE-A&code=SYN-NODE-B",
		"family=service-calendar&code=SYN-NODE-A",
		"family=service-calendar&code=SYN-NODE-A&targetKind=DEPOT",
		"family=node&code=SYN-NODE-A&targetKind=NODE",
		"family=node&code=SYN-NODE-A&version=3",
	} {
		reader := &stubVersionNumbers{}
		response := httptest.NewRecorder()
		networkhttp.NewQueryCatalogVersionNumberingEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 50}, reader).
			ServeHTTP(response, numberingRequest(query))
		if response.Code != http.StatusBadRequest || reader.calls != 0 {
			t.Fatalf("%s：status = %d calls=%d，want 400 且不读册", query, response.Code, reader.calls)
		}
	}
	response := httptest.NewRecorder()
	networkhttp.NewQueryCatalogVersionNumberingEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 50},
		&stubVersionNumbers{err: errors.New("db down")}).ServeHTTP(response, numberingRequest("family=node&code=SYN-NODE-A"))
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("读不回：status = %d，want 500", response.Code)
	}
}
