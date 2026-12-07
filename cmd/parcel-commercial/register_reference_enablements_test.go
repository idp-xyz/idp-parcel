package main

import (
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// 本文件证启用范围登记进程口的两半，以及本进程里各登记子命令都装上了启用范围的门（用户 2026-12-03 定）：
// 翻译纪律——批文逐格过领域构造门，未知字段、集外种类与状态、缺修订或缺生效时点在触库前拒收，一格不代填；
// 批推进——对真库端到端跑 register-reference-enablements，证登记、整批重放、同修订异内容冲突与目录外的码报请人看；
// 门——没启用的国家登不进注册号类型、法人与法人资料，启用之后登得上，停用之后新登记又被拒。

// enableReferencesForTest 经受控登记口给租户启用几个国家 / 地区与币种（修订 1，2026-01-01 起）。启用范围管住新登记之后，
// 本包里铺注册号类型、参与方与资料的用例都要先有它。
func enableReferencesForTest(t *testing.T, dsn, tenant string, countries, currencies []string) {
	t.Helper()
	var items []string
	for kind, codes := range map[string][]string{"COUNTRY": countries, "CURRENCY": currencies} {
		for _, code := range codes {
			items = append(items, fmt.Sprintf(
				`{"kind": %q, "code": %q, "revision": 1, "status": "ENABLED", "effectiveFrom": "2026-01-01T00:00:00Z", "source": "SYN-ENABLE"}`, kind, code))
		}
	}
	batch := batchFile(t, fmt.Sprintf(`{"tenantId": %q, "enablements": [%s]}`, tenant, strings.Join(items, ",")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", batch); code != exitLanded {
		t.Fatalf("启用 %v %v exit = %d, want %d", countries, currencies, code, exitLanded)
	}
}

func referenceEnablementBatch(items ...string) string {
	return `{"tenantId": "tenant-1", "enablements": [` + strings.Join(items, ",") + `]}`
}

func referenceEnablementItem(kind, code string, revision int, status, effectiveFrom string) string {
	return fmt.Sprintf(`{"kind": %q, "code": %q, "revision": %d, "status": %q, "effectiveFrom": %q}`, kind, code, revision, status, effectiveFrom)
}

// Covers: 翻译产物按批内次序排列；缺件与形状错在触库之前拒收，绝不代填默认——没有「默认启用」「默认修订 1」「当前时刻」
// 这回事，登记责任方不从批文里收。
func TestReferenceEnablementBatchTranslationRefusesBeforeTouchingTheDatabase(t *testing.T) {
	commands, err := referenceEnablementCommandsFromJSON([]byte(referenceEnablementBatch(
		referenceEnablementItem("COUNTRY", "CN", 1, "ENABLED", "2026-01-01T00:00:00Z"),
		referenceEnablementItem("CURRENCY", "CNY", 1, "ENABLED", "2026-01-01T00:00:00Z"),
	)))
	if err != nil || len(commands) != 2 {
		t.Fatalf("翻译完整批 = %d 项, %v", len(commands), err)
	}
	if commands[0].Code.String() != "CN" || commands[1].Code.String() != "CNY" || commands[0].Registrant.String() != referenceEnablementRegistrant {
		t.Fatalf("次序或登记责任方不对：%+v", commands)
	}

	valid := referenceEnablementItem("COUNTRY", "CN", 1, "ENABLED", "2026-01-01T00:00:00Z")
	cases := map[string]string{
		"未知字段":    referenceEnablementBatch(strings.Replace(valid, `"revision": 1,`, `"revision": 1, "extra": 1,`, 1)),
		"自报登记责任方": referenceEnablementBatch(strings.Replace(valid, `"revision": 1,`, `"revision": 1, "registeredBy": "someone",`, 1)),
		"集外种类":    referenceEnablementBatch(referenceEnablementItem("UNIT", "KG", 1, "ENABLED", "2026-01-01T00:00:00Z")),
		"集外状态":    referenceEnablementBatch(referenceEnablementItem("COUNTRY", "CN", 1, "ON", "2026-01-01T00:00:00Z")),
		"空码":      referenceEnablementBatch(referenceEnablementItem("COUNTRY", "", 1, "ENABLED", "2026-01-01T00:00:00Z")),
		"缺修订":     referenceEnablementBatch(strings.Replace(valid, `"revision": 1, `, ``, 1)),
		"缺生效时点":   referenceEnablementBatch(strings.Replace(valid, `, "effectiveFrom": "2026-01-01T00:00:00Z"`, ``, 1)),
		"缺租户":     `{"enablements": [` + valid + `]}`,
		"空批":      `{"tenantId": "tenant-1"}`,
	}
	for name, body := range cases {
		if _, err := referenceEnablementCommandsFromJSON([]byte(body)); err == nil {
			t.Fatalf("%s：翻译应在触库前拒收", name)
		}
	}
}

// Covers: 启用范围登记面的进程口半边，端到端于真库——整批落定，登记责任方记本入口；重放整批以原结果回答不追加行；
// 同修订异内容报请人看；目录外的码报请人看、不落行；停用是下一修订。
func TestRegisterReferenceEnablementsBatchLandsRepliesAndRefuses(t *testing.T) {
	dsn := freshMigratedDSN(t)

	batch := batchFile(t, referenceEnablementBatch(
		referenceEnablementItem("COUNTRY", "CN", 1, "ENABLED", "2026-01-01T00:00:00Z"),
		referenceEnablementItem("CURRENCY", "CNY", 1, "ENABLED", "2026-01-01T00:00:00Z"),
	))
	for _, round := range []string{"首批", "重放批"} {
		if code := runCLI(t, dsn, "register-reference-enablements", "-input", batch); code != exitLanded {
			t.Fatalf("%s exit = %d, want %d", round, code, exitLanded)
		}
	}
	conflicted := batchFile(t, referenceEnablementBatch(referenceEnablementItem("COUNTRY", "CN", 1, "DISABLED", "2026-01-01T00:00:00Z")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", conflicted); code != exitAttention {
		t.Fatalf("同修订异内容 exit = %d, want %d", code, exitAttention)
	}
	unlisted := batchFile(t, referenceEnablementBatch(referenceEnablementItem("COUNTRY", "ZZ", 1, "ENABLED", "2026-01-01T00:00:00Z")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", unlisted); code != exitAttention {
		t.Fatalf("目录外的码 exit = %d, want %d", code, exitAttention)
	}
	disabled := batchFile(t, referenceEnablementBatch(referenceEnablementItem("CURRENCY", "CNY", 2, "DISABLED", "2026-02-01T00:00:00Z")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", disabled); code != exitLanded {
		t.Fatalf("停用批 exit = %d, want %d", code, exitLanded)
	}

	pool, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatalf("开池核对：%v", err)
	}
	defer pool.Close()
	rows, err := pool.Query(t.Context(),
		`SELECT kind, code, revision, status, registered_by FROM party_commercial.reference_enablement_registration
		  WHERE tenant_id = 'tenant-1' ORDER BY kind, code, revision`)
	if err != nil {
		t.Fatalf("读册：%v", err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var kind, code, status, registeredBy string
		var revision int
		if err := rows.Scan(&kind, &code, &revision, &status, &registeredBy); err != nil {
			t.Fatalf("读行：%v", err)
		}
		got = append(got, fmt.Sprintf("%s/%s r%d %s by %s", kind, code, revision, status, registeredBy))
	}
	want := []string{
		"COUNTRY/CN r1 ENABLED by " + referenceEnablementRegistrant,
		"CURRENCY/CNY r1 ENABLED by " + referenceEnablementRegistrant,
		"CURRENCY/CNY r2 DISABLED by " + referenceEnablementRegistrant,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("册上的行 =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// Covers: 本进程里登记注册号类型、参与方与法人资料的三个子命令都装上了启用范围的门，读的是同一本册——门是 With… 装上去的，
// 漏装一个编译器看不见。国家没启用时注册号类型登不进；启用之后类型与法人登得上；再停用，新的法人与法人资料又登不进；
// 重新启用之后资料登得上。
func TestTheRegistrationSubcommandsOnlyTakeCountriesTheTenantEnabled(t *testing.T) {
	dsn := freshMigratedDSN(t)
	types := batchFile(t, registrationNumberTypeBatchJSON)
	if code := runCLI(t, dsn, "register-registration-number-types", "-input", types); code != exitAttention {
		t.Fatalf("国家没启用时登注册号类型 exit = %d, want %d", code, exitAttention)
	}
	if got := countRegistrationNumberTypeRows(t, dsn, "SYN-LIFETIME"); got != 0 {
		t.Fatalf("被拒的类型落了 %d 行", got)
	}

	enableReferencesForTest(t, dsn, "tenant-1", []string{"CN"}, nil)
	if code := runCLI(t, dsn, "register-registration-number-types", "-input", types); code != exitLanded {
		t.Fatalf("启用之后登注册号类型 exit = %d, want %d", code, exitLanded)
	}
	entity := func(suffix string) string {
		return `{
  "tenantId": "tenant-1",
  "businessParties": [
    {"partyId": "party-` + suffix + `", "name": "合成运营法人参与方 ` + suffix + `", "revision": 1, "basis": "REG/party-` + suffix + `", "effectiveFrom": "2026-01-01T00:00:00Z"}
  ],
  "legalEntities": [
    {"legalEntityId": "le-` + suffix + `", "partyId": "party-` + suffix + `", "revision": 1, "basis": "REG/le-` + suffix + `", "effectiveFrom": "2026-01-02T00:00:00Z",
     "registrationCountry": "CN", "lifetimeRegistrationNumbers": [{"typeCode": "SYN-LIFETIME", "number": "SYN-00000` + suffix + `"}]}
  ]
}`
	}
	if code := runCLI(t, dsn, "register-parties", "-input", batchFile(t, entity("1"))); code != exitLanded {
		t.Fatalf("启用之后登法人 exit = %d, want %d", code, exitLanded)
	}

	disable := batchFile(t, referenceEnablementBatch(referenceEnablementItem("COUNTRY", "CN", 2, "DISABLED", "2026-01-03T00:00:00Z")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", disable); code != exitLanded {
		t.Fatalf("停用 CN exit = %d, want %d", code, exitLanded)
	}
	if code := runCLI(t, dsn, "register-parties", "-input", batchFile(t, entity("2"))); code != exitAttention {
		t.Fatalf("国家停用后登新法人 exit = %d, want %d", code, exitAttention)
	}
	profile := batchFile(t, `{
  "tenantId": "tenant-1",
  "profiles": [
    {"legalEntityId": "le-1", "revision": 1, "basis": "PROFILE/le-1", "effectiveFrom": "2026-01-02T00:00:00Z",
     "registeredAddress": {"country": "CN", "lines": ["SYN 一号路 1 号"]}}
  ]
}`)
	if code := runCLI(t, dsn, "register-legal-entity-profiles", "-input", profile); code != exitAttention {
		t.Fatalf("国家停用后登法人资料 exit = %d, want %d", code, exitAttention)
	}

	enableAgain := batchFile(t, referenceEnablementBatch(referenceEnablementItem("COUNTRY", "CN", 3, "ENABLED", "2026-01-04T00:00:00Z")))
	if code := runCLI(t, dsn, "register-reference-enablements", "-input", enableAgain); code != exitLanded {
		t.Fatalf("重新启用 CN exit = %d, want %d", code, exitLanded)
	}
	if code := runCLI(t, dsn, "register-legal-entity-profiles", "-input", profile); code != exitLanded {
		t.Fatalf("重新启用后登法人资料 exit = %d, want %d", code, exitLanded)
	}
}
