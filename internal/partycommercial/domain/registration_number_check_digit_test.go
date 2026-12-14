package domain_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// checkDigitCatalogue 造一本只有一个类型的目录：格式 pattern、校验位算法 checkDigit。
func checkDigitCatalogue(t *testing.T, pattern string, checkDigit domain.RegistrationNumberCheckDigit) domain.RegistrationNumberTypeCatalogue {
	t.Helper()
	tenant := commercialValue(t, domain.NewTenantID, "SYN-TENANT-01")
	lifecycle, err := domain.NewRegistrationNumberTypeLifecycle(registrationTypeEffectiveFrom)
	if err != nil {
		t.Fatalf("NewRegistrationNumberTypeLifecycle：%v", err)
	}
	format, err := domain.NewRegistrationNumberFormat(pattern)
	if err != nil {
		t.Fatalf("NewRegistrationNumberFormat(%q)：%v", pattern, err)
	}
	registration, err := domain.NewRegistrationNumberTypeRegistration(
		tenant, registrationCountry(t, "XA"), commercialValue(t, domain.NewRegistrationNumberTypeCode, "SYN-CHECKED"), 1,
		domain.RegistrationNumberTypeSpec{
			Name:       commercialValue(t, domain.NewRegistrationNumberTypeName, "合成类型（带校验位）"),
			Layer:      domain.RegistrationNumberIdentityLayer,
			Format:     format,
			CheckDigit: checkDigit,
			Basis:      commercialValue(t, domain.NewRegistrationNumberTypeBasisReference, "SYN-BASIS-CHECKED"),
		},
		lifecycle,
	)
	if err != nil {
		t.Fatalf("NewRegistrationNumberTypeRegistration：%v", err)
	}
	if registration.CheckDigit() != checkDigit {
		t.Fatalf("CheckDigit() = %s, want %s", registration.CheckDigit(), checkDigit)
	}
	catalogue, err := domain.NewRegistrationNumberTypeCatalogue(tenant, registrationCountry(t, "XA"),
		[]domain.RegistrationNumberTypeRegistration{registration})
	if err != nil {
		t.Fatalf("NewRegistrationNumberTypeCatalogue：%v", err)
	}
	return catalogue
}

func checkedOutcome(t *testing.T, catalogue domain.RegistrationNumberTypeCatalogue, number string) domain.RegistrationNumberCheckOutcome {
	t.Helper()
	check, err := catalogue.Check(
		commercialValue(t, domain.NewRegistrationNumberTypeCode, "SYN-CHECKED"),
		domain.RegistrationNumberIdentityLayer,
		commercialValue(t, domain.NewRegistrationNumber, number),
		registrationTypeEffectiveFrom.Add(time.Hour),
	)
	if err != nil {
		t.Fatalf("Check(%q)：%v", number, err)
	}
	return check.Outcome()
}

// Covers: 校验位算法的已知答案——三种算法各有合格与不合格的号。号都是合成的（行政区划码 000000 不存在、
// 法人番号其余 12 位全零或只有末位），校验位按公开算法另算出来；算法本身另拿公开的真号核对过，真号不进仓库。
// 统一社会信用代码里「910000000000000040」是余数为 0 的那一格：31 − 0 不在字符集里，规则取 0。
func TestRegistrationNumberCheckDigitKnownAnswers(t *testing.T) {
	cases := []struct {
		name       string
		pattern    string
		checkDigit domain.RegistrationNumberCheckDigit
		accepted   []string
		mistyped   []string
	}{
		{
			name:       "统一社会信用代码",
			pattern:    `[0-9A-HJ-NPQRTUWXY]{2}[0-9]{6}[0-9A-HJ-NPQRTUWXY]{10}`,
			checkDigit: domain.RegistrationNumberCheckDigitCNUnifiedSocialCredit,
			accepted:   []string{"91000000000000001N", "12000000MA0000000U", "9100000000000000AJ", "910000000000000040"},
			mistyped:   []string{"91000000000000001X", "91000000000000002N", "19000000000000001N", "910000000000000041"},
		},
		{
			name:       "日本法人番号",
			pattern:    `[0-9]{13}`,
			checkDigit: domain.RegistrationNumberCheckDigitJPCorporateNumber,
			accepted:   []string{"9000000000000", "8000000000001", "7000000000010"},
			mistyped:   []string{"0000000000000", "8000000000000", "9000000000001", "7000000000001"},
		},
		{
			name:       "卢恩算法",
			pattern:    `[0-9]{9,11}`,
			checkDigit: domain.RegistrationNumberCheckDigitLuhn,
			accepted:   []string{"79927398713", "000000018", "000000000"},
			mistyped:   []string{"79927398710", "79927398731", "000000019"},
		},
		{
			// 「0000000-0」是余 0 的一格；序号「0000006」余 1，这样的号不发，配哪个校验位都不合格。
			name:       "芬兰企业识别号",
			pattern:    `[0-9]{7}-[0-9]`,
			checkDigit: domain.RegistrationNumberCheckDigitFIBusinessID,
			accepted:   []string{"0000000-0", "0000001-9", "0000010-7", "0000100-3", "0100000-2"},
			mistyped:   []string{"0000000-1", "0000001-0", "0000010-9", "0100000-3", "0000006-0", "0000006-1"},
		},
		{
			name:       "ISO 7064 MOD 11,10",
			pattern:    `[0-9]{9}|[0-9]{11}`,
			checkDigit: domain.RegistrationNumberCheckDigitISO7064Mod1110,
			accepted:   []string{"000000003", "000000011", "00000000001"},
			mistyped:   []string{"000000000", "000000013", "00000000000", "00000000011"},
		},
		{
			// 序号「000006」余 1，校验位为 0；序号「000014」余 0，这样的序号不发，配哪个校验位都不合格。带后缀的写法照前 7 位判。
			name:       "斯洛文尼亚主体登记号",
			pattern:    `[0-9]{7}|[0-9]{7}[0-9A-Z][0-9]{2}`,
			checkDigit: domain.RegistrationNumberCheckDigitSIRegistrationNumber,
			accepted:   []string{"0000019", "0000027", "0000060", "0000019000", "0000019001"},
			mistyped:   []string{"0000010", "0000029", "0000140", "0000141", "0000010000"},
		},
	}
	for _, tc := range cases {
		catalogue := checkDigitCatalogue(t, tc.pattern, tc.checkDigit)
		for _, number := range tc.accepted {
			if got := checkedOutcome(t, catalogue, number); got != domain.RegistrationNumberAccepted {
				t.Errorf("%s %q = %s, want ACCEPTED", tc.name, number, got)
			}
		}
		for _, number := range tc.mistyped {
			if got := checkedOutcome(t, catalogue, number); got != domain.RegistrationNumberCheckDigitMismatch {
				t.Errorf("%s %q = %s, want CHECK_DIGIT_MISMATCH", tc.name, number, got)
			}
		}
	}
}

// Covers: 校验位拦的就是抄错一位——统一社会信用代码、卢恩算法与 ISO 7064 MOD 11,10 下，合格的号任改一位成别的合法字符都不再合格。
// （法人番号的算法对 0 与 9 互换不敏感，那是算法本身的性质，不在这里断言。）
func TestRegistrationNumberCheckDigitCatchesEverySingleCharacterSlip(t *testing.T) {
	cases := []struct {
		pattern    string
		checkDigit domain.RegistrationNumberCheckDigit
		number     string
		alphabet   string
	}{
		{`[0-9A-HJ-NPQRTUWXY]{18}`, domain.RegistrationNumberCheckDigitCNUnifiedSocialCredit, "9100000000000000AJ", "0123456789ABCDEFGHJKLMNPQRTUWXY"},
		{`[0-9]{11}`, domain.RegistrationNumberCheckDigitLuhn, "79927398713", "0123456789"},
		{`[0-9]{11}`, domain.RegistrationNumberCheckDigitISO7064Mod1110, "00000000001", "0123456789"},
	}
	for _, tc := range cases {
		catalogue := checkDigitCatalogue(t, tc.pattern, tc.checkDigit)
		for position := range tc.number {
			for _, replacement := range tc.alphabet {
				if byte(replacement) == tc.number[position] {
					continue
				}
				slipped := tc.number[:position] + string(replacement) + tc.number[position+1:]
				if got := checkedOutcome(t, catalogue, slipped); got != domain.RegistrationNumberCheckDigitMismatch {
					t.Fatalf("%s 第 %d 位改成 %c（%q）= %s, want CHECK_DIGIT_MISMATCH", tc.checkDigit, position+1, replacement, slipped, got)
				}
			}
		}
	}
}

// Covers: 判断次序——格式不合的号答格式不符，轮不到校验位；不点名算法的类型不核对校验位；算法点了名而格式
// 放进来的号不是它认得的形状时，答校验位不符而不是放行。
func TestRegistrationNumberCheckDigitComesAfterFormat(t *testing.T) {
	checked := checkDigitCatalogue(t, `[0-9]{13}`, domain.RegistrationNumberCheckDigitJPCorporateNumber)
	if got := checkedOutcome(t, checked, "900000000000"); got != domain.RegistrationNumberFormatMismatch {
		t.Errorf("少一位的号 = %s, want FORMAT_MISMATCH", got)
	}
	unchecked := checkDigitCatalogue(t, `[0-9]{13}`, domain.RegistrationNumberCheckDigitNone)
	if got := checkedOutcome(t, unchecked, "0000000000000"); got != domain.RegistrationNumberAccepted {
		t.Errorf("不核对校验位的类型 = %s, want ACCEPTED", got)
	}
	misfit := checkDigitCatalogue(t, `[0-9]{8}`, domain.RegistrationNumberCheckDigitCNUnifiedSocialCredit)
	if got := checkedOutcome(t, misfit, "00000000"); got != domain.RegistrationNumberCheckDigitMismatch {
		t.Errorf("算法认不得的形状 = %s, want CHECK_DIGIT_MISMATCH", got)
	}
}

// Covers: 校验位算法是封闭集——每一种的原词都反查得回自己，空串是「不核对」，集外的不认。
func TestRegistrationNumberCheckDigitIsAClosedSet(t *testing.T) {
	for _, checkDigit := range []domain.RegistrationNumberCheckDigit{
		domain.RegistrationNumberCheckDigitCNUnifiedSocialCredit,
		domain.RegistrationNumberCheckDigitJPCorporateNumber,
		domain.RegistrationNumberCheckDigitLuhn,
		domain.RegistrationNumberCheckDigitFIBusinessID,
		domain.RegistrationNumberCheckDigitISO7064Mod1110,
		domain.RegistrationNumberCheckDigitSIRegistrationNumber,
	} {
		named, known := domain.RegistrationNumberCheckDigitNamed(checkDigit.String())
		if !known || named != checkDigit || checkDigit.String() == "" {
			t.Errorf("%d 的原词 %q 反查 = (%d, %v)", checkDigit, checkDigit, named, known)
		}
	}
	if none, known := domain.RegistrationNumberCheckDigitNamed(""); !known || none != domain.RegistrationNumberCheckDigitNone {
		t.Errorf("空串 = (%d, %v), want 不核对", none, known)
	}
	for _, unknown := range []string{"MOD11", "luhn", " LUHN", "NONE"} {
		if _, known := domain.RegistrationNumberCheckDigitNamed(unknown); known {
			t.Errorf("集外的 %q 被认了", unknown)
		}
	}
	if got := domain.RegistrationNumberCheckDigitMismatch.String(); got != "CHECK_DIGIT_MISMATCH" {
		t.Errorf("结果原词 = %q", got)
	}
}
