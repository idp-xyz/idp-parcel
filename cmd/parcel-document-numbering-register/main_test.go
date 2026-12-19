package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber/docnumberpg"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件证单据编号规则册的受控登记口（ADR-0085 决定一；ADR-0355 决定六、七）：演示种子那一版单据编号时区照 seed.sh
// 原样登进真库；退出码按恢复动作分格；与 parcel-api 的登记口是同一个编排、同一本册。夹具全是 SYN 合成值（S 级）。

var demoTimeZoneSeed = filepath.Join("..", "..", "scripts", "demo-seeds", "data", "document-numbering", "01-numbering-time-zone-syn-tenant-01.json")

func newRegistrar(t *testing.T) (registrar, *bentopg.DB) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	built, err := buildRegistrar(db)
	if err != nil {
		t.Fatalf("装配登记口：%v", err)
	}
	return built, db
}

// Covers: 演示判据——种子里演示租户那一版单据编号时区照 seed.sh 原样登进真库答已登记、重灌答已有结果（退出码都是 0，
// seed.sh 重跑不断）；登进去的那一版按时点读得回，登记人记的是本口。证据层级只记 S。
func TestTheDemoTimeZoneSeedRegistersOnARealDatabase(t *testing.T) {
	built, db := newRegistrar(t)
	raw, err := os.ReadFile(demoTimeZoneSeed)
	if err != nil {
		t.Fatalf("读演示种子：%v", err)
	}
	ctx := t.Context()
	if message, code := execute(ctx, kindTimeZone, raw, built); code != exitRegistered || !strings.Contains(message, "VERSION_REGISTERED") {
		t.Fatalf("首灌答 %q（%d）", message, code)
	}
	if message, code := execute(ctx, kindTimeZone, raw, built); code != exitRegistered || !strings.Contains(message, "VERSION_EXISTING") {
		t.Fatalf("重灌答 %q（%d）", message, code)
	}

	store, err := docnumberpg.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	version, found, err := store.EffectiveTimeZoneVersion(ctx, "SYN-TENANT-01", time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC))
	if err != nil || !found || version.TimeZone != "Asia/Shanghai" || version.RegisteredBy != registeredBy {
		t.Fatalf("登进去的那一版 = %+v %v %v", version, found, err)
	}
	if _, found, _ := store.EffectiveTimeZoneVersion(ctx, "SYN-TENANT-01", time.Date(2025, 12, 31, 15, 59, 0, 0, time.UTC)); found {
		t.Fatal("生效时刻之前就读得到这一版")
	}
}

// Covers: ADR-0029 退出码分格——同一生效时刻改登另一个时区答 2（版本只增不改，要人另选生效时刻）；不认识的时区、缺生效
// 时刻、未知字段、未知登记族答 1；规则族：首登 0，下一年同期会撞上今年号的模板答 1，用加扰而该租户还没有密钥答 1，生成之后
// 答 0。加扰密钥族：输入只有租户，首次生成与再跑都答 0，缺租户或带了别的键答 1。
func TestExitCodesFollowTheRecoveryAction(t *testing.T) {
	built, _ := newRegistrar(t)
	ctx := t.Context()

	cases := []struct {
		name string
		kind string
		raw  string
		code int
	}{
		{"time zone", kindTimeZone, `{"tenantId":"SYN-TENANT-01","timeZone":"Asia/Shanghai","effectiveFrom":"2026-01-01T00:00:00+08:00"}`, exitRegistered},
		{"another zone at the same moment", kindTimeZone, `{"tenantId":"SYN-TENANT-01","timeZone":"Asia/Singapore","effectiveFrom":"2026-01-01T00:00:00+08:00"}`, exitTaken},
		{"unknown zone", kindTimeZone, `{"tenantId":"SYN-TENANT-01","timeZone":"Mars/Olympus","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitUsage},
		{"no effective moment", kindTimeZone, `{"tenantId":"SYN-TENANT-01","timeZone":"Asia/Shanghai"}`, exitUsage},
		{"unknown field", kindTimeZone, `{"tenantId":"SYN-TENANT-01","timeZone":"Asia/Shanghai","effectiveFrom":"2026-02-01T00:00:00Z","zone":"x"}`, exitUsage},
		{"no tenant", kindTimeZone, `{"timeZone":"Asia/Shanghai","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitUsage},
		{"rule", kindRule, `{"tenantId":"SYN-TENANT-01","documentType":"BOOKING","template":"SYN-BK-{yyyy}{mm}-{seq:5}","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitRegistered},
		{"repeats in the next year", kindRule, `{"tenantId":"SYN-TENANT-01","documentType":"BOOKING","template":"BK-{mm}-{seq:3}","effectiveFrom":"2026-03-01T00:00:00Z"}`, exitUsage},
		{"undeclared type", kindRule, `{"tenantId":"SYN-TENANT-01","documentType":"INVOICE","template":"INV-{seq:5}","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitUsage},
		{"scrambled without a secret", kindRule, `{"tenantId":"SYN-TENANT-01","documentType":"CLAIM","template":"CLM-{seqx:6}","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitUsage},
		{"scramble secret", kindScrambleSecret, `{"tenantId":"SYN-TENANT-02"}`, exitRegistered},
		{"scramble secret again", kindScrambleSecret, `{"tenantId":"SYN-TENANT-02"}`, exitRegistered},
		{"scramble secret without a tenant", kindScrambleSecret, `{}`, exitUsage},
		{"scramble secret typed by hand", kindScrambleSecret, `{"tenantId":"SYN-TENANT-03","secret":"syn-scramble-secret-0123456789abcdef"}`, exitUsage},
		{"scrambled with a secret", kindRule, `{"tenantId":"SYN-TENANT-02","documentType":"CLAIM","template":"CLM-{seqx:6}","effectiveFrom":"2026-02-01T00:00:00Z"}`, exitRegistered},
		{"unknown kind", "invoice", `{}`, exitUsage},
	}
	for _, testCase := range cases {
		if message, code := execute(ctx, testCase.kind, []byte(testCase.raw), built); code != testCase.code {
			t.Errorf("%s: 答 %q（%d），要 %d", testCase.name, message, code, testCase.code)
		}
	}
}

// Covers: 加扰密钥族的输出只说生成了没有——首次答已生成、再跑答已存在，哪一次都不把密钥打出来；落进库里的那一把够下限长度，
// 登记人记的是本口。
func TestTheScrambleSecretKindNeverPrintsTheSecret(t *testing.T) {
	built, db := newRegistrar(t)
	ctx := t.Context()
	raw := []byte(`{"tenantId":"SYN-TENANT-01"}`)
	first, code := execute(ctx, kindScrambleSecret, raw, built)
	if code != exitRegistered || !strings.Contains(first, "SCRAMBLE_SECRET_GENERATED") {
		t.Fatalf("首次答 %q（%d）", first, code)
	}
	again, code := execute(ctx, kindScrambleSecret, raw, built)
	if code != exitRegistered || !strings.Contains(again, "SCRAMBLE_SECRET_EXISTING") {
		t.Fatalf("再跑答 %q（%d）", again, code)
	}

	store, err := docnumberpg.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	secret, found, err := store.ScrambleSecret(ctx, "SYN-TENANT-01")
	if err != nil || !found || len(secret) < 32 {
		t.Fatalf("落库的密钥：%d 个字符 %v %v", len(secret), found, err)
	}
	if strings.Contains(first, secret) || strings.Contains(again, secret) {
		t.Fatal("输出里带着密钥")
	}
	if standing, err := store.ScrambleSecretStanding(ctx, "SYN-TENANT-01"); err != nil || standing.RegisteredBy != registeredBy {
		t.Fatalf("登记事实 = %+v %v", standing, err)
	}
}

func TestWithdrawalIsACompletedChange(t *testing.T) {
	if _, code := answer(kindRule, "VERSION_WITHDRAWN", "SYN"); code != exitRegistered {
		t.Fatalf("withdrawal exit: %d", code)
	}
}
