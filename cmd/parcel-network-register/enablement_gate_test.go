package main

import (
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement/enablementtest"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 启用范围管住新登记（用户 2026-12-03 定）在受控登记口上的那一面，对真实 PostgreSQL、走 main 走的那一份装配——服务区域
// 覆盖的国家租户没启用，登记答 REFUSED(COVERAGE_COUNTRY_NOT_ENABLED)、归用法格；没登覆盖的版本不带国家，照常登得进；
// 启用之后同一行登得上。输入是隔离合成，只记 `S`。
func TestTheControlledServiceAreaRegistrationNeedsItsCoverageCountryEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := catalogRegistrationOn(db)
	if err != nil {
		t.Fatalf("装配目录登记：%v", err)
	}
	run := func(raw string) (string, int) {
		return execute(t.Context(), kindServiceArea, []byte(raw), registrars{catalog: registration}, db.Transactor())
	}

	covered := `{"tenant_id":"SYN-TENANT-NR-GATE","code":"SYN-AREA-GATE","version":1,
		"effective_from":"2026-08-20T12:00:00Z","coverage":{"country":"SG"}}`
	if message, code := run(covered); code != exitUsage || !strings.Contains(message, "COVERAGE_COUNTRY_NOT_ENABLED") {
		t.Fatalf("国家没启用：%q code=%d，想要 REFUSED(COVERAGE_COUNTRY_NOT_ENABLED)/%d", message, code, exitUsage)
	}

	bare := `{"tenant_id":"SYN-TENANT-NR-GATE","code":"SYN-AREA-BARE","version":1,"effective_from":"2026-08-20T12:00:00Z"}`
	if message, code := run(bare); code != exitRegistered {
		t.Fatalf("没登覆盖的版本：%q code=%d，想要照常登得进", message, code)
	}

	enablementtest.Enable(t, db, "SYN-TENANT-NR-GATE", []string{"SG"}, nil)
	if message, code := run(covered); code != exitRegistered {
		t.Fatalf("启用之后：%q code=%d，想要登得上", message, code)
	}
}
