package main

import (
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement/enablementtest"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 口岸所在国过启用范围这道门，对真实 PostgreSQL、走 main 走的那一份装配——国家租户没启用，登记答 COUNTRY_NOT_ENABLED、
// 归用法格；启用之后同一行登得上。输入是隔离合成，只记 `S`。
func TestTheControlledCandidatePortRegistrationNeedsItsCountryEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrar, err := buildRegistrar(db)
	if err != nil {
		t.Fatalf("装配登记口：%v", err)
	}
	port := []byte(`{"tenantId": "SYN-TENANT-CC-GATE", "portRef": "SYN-PORT-LAX-01", "country": "US",
		"appliesFrom": "2026-08-24T01:00:00Z"}`)
	if message, code := execute(t.Context(), commandCandidatePort, port, registrar); code != exitUsage || !strings.Contains(message, "COUNTRY_NOT_ENABLED") {
		t.Fatalf("国家没启用：%q code=%d，想要 COUNTRY_NOT_ENABLED/%d", message, code, exitUsage)
	}
	enablementtest.Enable(t, db, "SYN-TENANT-CC-GATE", []string{"US"}, nil)
	if message, code := execute(t.Context(), commandCandidatePort, port, registrar); code != exitRegistered {
		t.Fatalf("启用之后：%q code=%d，想要登得上", message, code)
	}
}
