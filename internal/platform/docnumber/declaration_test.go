package docnumber

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// Covers: ADR-0355 决定六——各上下文的声明经 NewCatalogue 汇总；同一类型只许声明一次，类型代码只收一种写法，时区来路
// 必须声明，默认模板过与租户登记同一道模板检查，且不许用加扰（加扰密钥是租户取值、无默认）。
func TestCatalogueRefusesInconsistentDeclarations(t *testing.T) {
	valid := TypeDeclaration{Code: "SHIPMENT", DefaultTemplate: "P{yyyy}{mm}{dd}{seq:6}", DateTimeZone: DateTimeZoneFromTenant}
	cases := []struct {
		name   string
		groups [][]TypeDeclaration
	}{
		{"declared twice across contexts", [][]TypeDeclaration{{valid}, {valid}}},
		{"lower case code", [][]TypeDeclaration{{{Code: "shipment", DefaultTemplate: valid.DefaultTemplate, DateTimeZone: DateTimeZoneFromTenant}}}},
		{"blank code", [][]TypeDeclaration{{{Code: "", DefaultTemplate: valid.DefaultTemplate, DateTimeZone: DateTimeZoneFromTenant}}}},
		{"no time zone source", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: valid.DefaultTemplate}}}},
		{"default without sequence", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: "P{yyyy}{mm}{dd}{rand:6}", DateTimeZone: DateTimeZoneFromTenant}}}},
		{"default with scrambled sequence", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: "P{yyyy}{seqx:6}", DateTimeZone: DateTimeZoneFromTenant}}}},
		{"default split by a context token", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: "P{owner}{seq:6}", DateTimeZone: DateTimeZoneFromTenant, Context: []ContextToken{ContextOwner}}}}},
		{"unknown context token", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: valid.DefaultTemplate, DateTimeZone: DateTimeZoneFromTenant, Context: []ContextToken{"region"}}}}},
		{"context token declared twice", [][]TypeDeclaration{{{Code: "SHIPMENT", DefaultTemplate: valid.DefaultTemplate, DateTimeZone: DateTimeZoneFromTenant, Context: []ContextToken{ContextOwner, ContextOwner}}}}},
		{"nothing declared", nil},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if _, err := NewCatalogue(testCase.groups...); !errors.Is(err, ErrInvalidDeclaration) {
				t.Fatalf("want ErrInvalidDeclaration, got %v", err)
			}
		})
	}

	catalogue, err := NewCatalogue(testDeclarations[:1], testDeclarations[1:])
	if err != nil {
		t.Fatalf("valid declarations refused: %v", err)
	}
	if got := catalogue.Declarations(); len(got) != len(testDeclarations) || got[0].Code != "SHIPMENT" || got[2].Code != "CUSTOMER_STATEMENT" {
		t.Fatalf("declarations not kept in aggregation order: %+v", got)
	}
	if _, found := catalogue.Declaration("CLAIM"); found {
		t.Fatal("an undeclared type was found")
	}
}

// Covers: ADR-0355 决定五、八——模板须能被平台 Parse、含流水令牌；这类单据的开立方交不出取值的部件、没配算法的
// 校验位、渲染出空白或过长的号都拒；在两个重置周期能出同一个号的模板拒（缺年、缺月，加扰换了键也一样）；加扰与其余令牌照收，并
// 认得出用了加扰。
func TestTemplateCheck(t *testing.T) {
	cases := []struct {
		template  string
		want      error
		scrambled bool
	}{
		{"P{yyyy}{mm}{dd}{seq:6}", nil, false},
		{"{type}-{yy}{q}-{seq36:4}-{rand:2}", nil, false},
		{"FY{fyyy}/{seq}", nil, false},
		{"X{yyyy}{seqx:6}", nil, true},
		{"X{seqx36:1}", nil, true},
		{"X{seqx:1}", nil, true},
		{"", ErrTemplateUnparseable, false},
		{"P{yyyy}{bogus}{seq}", ErrTemplateUnparseable, false},
		{"P{yyyy}{mm}{dd}", ErrTemplateWithoutSequence, false},
		{"P{rand:8}", ErrTemplateWithoutSequence, false},
		{"{site}-{seq:5}", ErrTemplateNeedsUnsuppliedValue, false},
		{"{le}{seq:5}", ErrTemplateNeedsUnsuppliedValue, false},
		{"{region}{seq:5}", ErrTemplateNeedsUnsuppliedValue, false},
		{"P{seq:6}{check}", ErrCheckDigitIncomplete, false},
		{"P {seq:6}", ErrTemplateUnrenderable, false},
		{"P\t{seq:6}", ErrTemplateUnrenderable, false},
		{"P{seq:50}", ErrTemplateUnrenderable, false},
		{"P{seqx:30}", ErrTemplateUnrenderable, false},
		{"M{mm}-{seq:2}", ErrTemplateRepeatsAcrossPeriods, false},
		{"{dd}{seq}", ErrTemplateRepeatsAcrossPeriods, false},
		{"D{yyyy}{dd}-{seq:4}", ErrTemplateRepeatsAcrossPeriods, false},
		{"Q{q}-{seq:4}", ErrTemplateRepeatsAcrossPeriods, false},
		{"S{mm}{seqx:6}", ErrTemplateRepeatsAcrossPeriods, false},
		{"H{mm}{dd}{hh}{seq:3}", ErrTemplateRepeatsAcrossPeriods, false},
		{"Y{yy}{mm}-{seq:4}", nil, false},
		{"T{yyyy}{mm}{dd}{hh}{mi}-{seq:3}", nil, false},
		{"S{yyyy}{mm}{seqx:6}", nil, true},
	}
	for _, testCase := range cases {
		t.Run(testCase.template, func(t *testing.T) {
			checked, err := checkTemplate(testDeclarations[0], testCase.template, CheckNone)
			if testCase.want == nil {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				if checked.scrambled != testCase.scrambled {
					t.Fatalf("scrambled = %v, want %v", checked.scrambled, testCase.scrambled)
				}
				return
			}
			if !errors.Is(err, testCase.want) {
				t.Fatalf("want %v, got %v", testCase.want, err)
			}
		})
	}
}

// Covers: 加扰密钥由租户生成、无默认（用户 2026-12-03 定，ADR-0355 决定五的「无默认」不变）——没生成就是没有；生成由服务端
// 出随机值、落一次，再生成答已存在且那一把不换；登记事实答谁在什么时刻生成的，不带密钥；缺租户或登记人即拒；出的密钥
// 短于下限不落。
func TestScrambleSecretIsGeneratedOnceByTheTenant(t *testing.T) {
	book := &memorySecretBook{}
	at := time.Date(2026, time.December, 3, 1, 0, 0, 123456789, time.UTC)
	drawn := []string{testSecret, testSecret + "-second"}
	generator, err := NewSecretGenerator(SecretGeneratorDeps{Book: book, Clock: fixedClock{at: at}, NewSecret: func() (string, error) {
		next := drawn[0]
		drawn = drawn[1:]
		return next, nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	if standing, err := book.ScrambleSecretStanding(t.Context(), testTenant); err != nil || standing.Established {
		t.Fatalf("a secret appeared before anyone generated one: %+v %v", standing, err)
	}

	first, err := generator.Generate(t.Context(), GenerateScrambleSecretCommand{Tenant: testTenant, RegisteredBy: "OPERATOR/syn#1"})
	if err != nil || first.Outcome != ScrambleSecretGenerated || !first.Standing.Established || first.Standing.RegisteredBy != "OPERATOR/syn#1" {
		t.Fatalf("first generation: %+v %v", first, err)
	}
	if !first.Standing.RegisteredAt.Equal(at.Truncate(time.Microsecond)) {
		t.Fatalf("the registration moment is the server clock at storage precision: %v", first.Standing.RegisteredAt)
	}
	second, err := generator.Generate(t.Context(), GenerateScrambleSecretCommand{Tenant: testTenant, RegisteredBy: "OPERATOR/syn#2"})
	if err != nil || second.Outcome != ScrambleSecretExisting || second.Standing != first.Standing {
		t.Fatalf("a second generation must answer the standing one: %+v %v", second, err)
	}
	if secret, found, err := book.ScrambleSecret(t.Context(), testTenant); err != nil || !found || secret != testSecret {
		t.Fatalf("the secret was replaced: %q %v %v", secret, found, err)
	}
	if _, found, _ := book.ScrambleSecret(t.Context(), "SYN-TENANT-02"); found {
		t.Fatal("another tenant got a secret")
	}

	for _, command := range []GenerateScrambleSecretCommand{{Tenant: " ", RegisteredBy: "OPERATOR/syn#1"}, {Tenant: "SYN-TENANT-02"}} {
		if _, err := generator.Generate(t.Context(), command); !errors.Is(err, ErrRegistrationRejected) || !errors.Is(err, ErrRegistrationIncomplete) {
			t.Errorf("%+v accepted: %v", command, err)
		}
	}

	short, err := NewSecretGenerator(SecretGeneratorDeps{Book: book, Clock: fixedClock{at: at}, NewSecret: func() (string, error) { return "short", nil }})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := short.Generate(t.Context(), GenerateScrambleSecretCommand{Tenant: "SYN-TENANT-02", RegisteredBy: "OPERATOR/syn#1"}); err == nil {
		t.Fatal("a secret shorter than the floor was stored")
	}
	if standing, _ := book.ScrambleSecretStanding(t.Context(), "SYN-TENANT-02"); standing.Established {
		t.Fatal("the short secret landed")
	}
	if _, err := NewSecretGenerator(SecretGeneratorDeps{Clock: fixedClock{at: at}}); err == nil {
		t.Fatal("a generator without a book was built")
	}
}

// Covers: 生成的密钥是密码学随机值——够下限长度，两次不同。
func TestRandomScrambleSecretsAreLongEnoughAndDiffer(t *testing.T) {
	first, err := RandomScrambleSecret()
	if err != nil {
		t.Fatal(err)
	}
	second, err := RandomScrambleSecret()
	if err != nil {
		t.Fatal(err)
	}
	if len(first) < minScrambleSecretLength || first == second {
		t.Fatalf("drawn secrets: %d characters, equal %v", len(first), first == second)
	}
}

// Covers: 原先那一项密钥文件配置已停用——不设照常起；还设着就交回错误，进程带原因退出，错误里点出变量名。
func TestTheRetiredScrambleSecretsFileSettingStopsStartup(t *testing.T) {
	if err := RejectRetiredScrambleSecretsFile(func(string) string { return "" }); err != nil {
		t.Fatalf("unset: %v", err)
	}
	if err := RejectRetiredScrambleSecretsFile(func(string) string { return "  " }); err != nil {
		t.Fatalf("blank: %v", err)
	}
	err := RejectRetiredScrambleSecretsFile(func(name string) string {
		if name == RetiredScrambleSecretsFileEnv {
			return "/secrets/document-numbers.json"
		}
		return ""
	})
	if !errors.Is(err, ErrRetiredScrambleSecretsFile) || !strings.Contains(err.Error(), RetiredScrambleSecretsFileEnv) {
		t.Fatalf("still set: %v", err)
	}
}

// Covers: 内存密钥表只答有没有——在表里的租户有密钥，别的租户没有，零值一个也没有。
func TestSecretTableAnswersOnlyWhetherATenantHasOne(t *testing.T) {
	table := SecretTable{testTenant: testSecret}
	if secret, found, err := table.ScrambleSecret(t.Context(), testTenant); err != nil || !found || secret != testSecret {
		t.Fatalf("listed tenant: %q %v %v", secret, found, err)
	}
	if standing, err := table.ScrambleSecretStanding(t.Context(), testTenant); err != nil || !standing.Established {
		t.Fatalf("listed tenant standing: %+v %v", standing, err)
	}
	if _, found, _ := table.ScrambleSecret(t.Context(), "SYN-TENANT-02"); found {
		t.Fatal("another tenant got a secret")
	}
	if standing, _ := (SecretTable{}).ScrambleSecretStanding(t.Context(), testTenant); standing.Established {
		t.Fatal("the zero table has a secret")
	}
}
