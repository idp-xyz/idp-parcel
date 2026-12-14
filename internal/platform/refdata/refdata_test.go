package refdata

import (
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var (
	countryCodeShape  = regexp.MustCompile(`^[A-Z]{2}$`)
	currencyCodeShape = regexp.MustCompile(`^[A-Z]{3}$`)
	unitCodeShape     = regexp.MustCompile(`^[A-Z][A-Z0-9]*$`)
)

// Covers: ADR-0335 决定三——国家 / 地区目录是 ISO 3166-1 alpha-2 的全量外加点名的用户指派码，码唯一、两位大写、名称与大洲俱全。
func TestCountryCatalogueIsCompleteAndWellFormed(t *testing.T) {
	t.Parallel()

	seen := map[string]bool{}
	for _, row := range countries {
		if !countryCodeShape.MatchString(row.Code) {
			t.Errorf("国家码 %q 不是两位大写字母", row.Code)
		}
		if seen[row.Code] {
			t.Errorf("国家码 %s 重复", row.Code)
		}
		seen[row.Code] = true
		if strings.TrimSpace(row.NameZh) == "" || strings.TrimSpace(row.NameEn) == "" {
			t.Errorf("国家 %s 缺中文名或英文名", row.Code)
		}
		if !row.Region.Valid() {
			t.Errorf("国家 %s 的大洲 %q 不在封闭七词里", row.Code, row.Region)
		}
	}
	// ISO 3166-1 官方已分配 249 个 alpha-2 码；少了就是漏登，多了就是混进了没点名的用户指派码。
	official := 0
	for _, row := range countries {
		if !row.UserAssigned {
			official++
		}
	}
	if official != 249 {
		t.Errorf("国家目录里官方码 %d 项，ISO 3166-1 alpha-2 官方已分配 249 个", official)
	}
	if len(countries)-official != len(userAssignedCountries) {
		t.Errorf("用户指派码 %d 项，点名的是 %d 项", len(countries)-official, len(userAssignedCountries))
	}
	for _, code := range []string{"CN", "US", "GB", "JP", "SG", "HK", "MO", "TW", "DE", "FR", "AU", "BR", "AE", "ZA"} {
		if _, found := Country(code); !found {
			t.Errorf("跨境小包的常见国家 / 地区 %s 不在目录里", code)
		}
	}
	// 科索沃没有 ISO 官方码，承运商与邮政通行 XK：目录收它并标明是用户指派码，别的用户指派码不跟着进来。
	if kosovo, found := Country("XK"); !found || !kosovo.UserAssigned || kosovo.Alpha3 != "XKK" {
		t.Errorf("XK 应在目录里、标为用户指派码：%+v %v", kosovo, found)
	}
	if china, _ := Country("CN"); china.UserAssigned {
		t.Error("官方码不该标成用户指派码")
	}
	if _, found := Country("XI"); found {
		t.Error("没点名的用户指派码不该在目录里")
	}
	if _, found := Country("cn"); found {
		t.Error("目录只认大写写法，小写不算命中")
	}
}

var (
	alpha3Shape  = regexp.MustCompile(`^[A-Z]{3}$`)
	numericShape = regexp.MustCompile(`^[0-9]{3}$`)
	callingShape = regexp.MustCompile(`^[1-9][0-9]{0,2}$`)
)

// Covers: 国家 / 地区的作业属性——每一行都有三位码与数字码且各自唯一；电话区号是一到三位数字；邮编格式整段可编译、
// 示例合乎自己的格式、不写邮编的地方不带格式；属性表里没有目录之外的行。
func TestCountryAttributesAreWellFormed(t *testing.T) {
	t.Parallel()

	alpha3, numeric := map[string]string{}, map[string]string{}
	for _, row := range Countries() {
		if !alpha3Shape.MatchString(row.Alpha3) || !numericShape.MatchString(row.Numeric) {
			t.Errorf("%s 的三位码 %q 或数字码 %q 不成形", row.Code, row.Alpha3, row.Numeric)
		}
		if other, taken := alpha3[row.Alpha3]; taken {
			t.Errorf("三位码 %s 被 %s 与 %s 同用", row.Alpha3, other, row.Code)
		}
		if other, taken := numeric[row.Numeric]; taken {
			t.Errorf("数字码 %s 被 %s 与 %s 同用", row.Numeric, other, row.Code)
		}
		alpha3[row.Alpha3], numeric[row.Numeric] = row.Code, row.Code
		if row.CallingCode != "" && !callingShape.MatchString(row.CallingCode) {
			t.Errorf("%s 的电话区号 %q 不成形", row.Code, row.CallingCode)
		}
		postal := row.Postal
		if !postal.Used {
			if postal.Required || postal.Pattern != "" || len(postal.Examples) != 0 {
				t.Errorf("%s 的地址不写邮编，却带着必填、格式或示例：%+v", row.Code, postal)
			}
			continue
		}
		if postal.Pattern == "" {
			if len(postal.Examples) != 0 {
				t.Errorf("%s 没有邮编格式，示例无从核对：%v", row.Code, postal.Examples)
			}
			continue
		}
		if strings.Contains(postal.Pattern, "(?") && regexp.MustCompile(`\(\?[^:]`).MatchString(postal.Pattern) {
			t.Errorf("%s 的邮编格式用了内联标志或环视，浏览器与服务端读法不一：%s", row.Code, postal.Pattern)
		}
		whole, err := regexp.Compile("^(?:" + postal.Pattern + ")$")
		if err != nil {
			t.Errorf("%s 的邮编格式不可编译：%v", row.Code, err)
			continue
		}
		for _, example := range postal.Examples {
			if !whole.MatchString(strings.ToUpper(example)) {
				t.Errorf("%s 的邮编示例 %q 不合格式 %s", row.Code, example, postal.Pattern)
			}
		}
	}
	for code := range countryAttributes {
		if _, found := Country(code); !found {
			t.Errorf("属性表里的 %s 不在国家目录里", code)
		}
	}

	// 几处定点，值照数据集：中国六位邮编且必填，韩国是 2015 年改制后的五位，中国香港的地址不写邮编，美加共用区号 1。
	china, _ := Country("CN")
	if china.Alpha3 != "CHN" || china.Numeric != "156" || china.CallingCode != "86" || !china.Postal.Required || china.Postal.Pattern != `\d{6}` {
		t.Errorf("中国的属性不对：%+v", china)
	}
	if korea, _ := Country("KR"); korea.Postal.Pattern != `\d{5}` {
		t.Errorf("韩国邮编应是五位：%+v", korea.Postal)
	}
	if hongKong, _ := Country("HK"); hongKong.Postal.Used || hongKong.SubdivisionKind != SubdivisionArea {
		t.Errorf("中国香港的地址不写邮编、分区叫地区：%+v", hongKong)
	}
	unitedStates, _ := Country("US")
	canada, _ := Country("CA")
	if unitedStates.CallingCode != "1" || canada.CallingCode != "1" {
		t.Errorf("美国与加拿大共用区号 1：%q %q", unitedStates.CallingCode, canada.CallingCode)
	}
	if antarctica, _ := Country("AQ"); antarctica.CallingCode != "" || antarctica.Postal.Used {
		t.Errorf("数据集没说的格留零值：%+v", antarctica)
	}
}

// Covers: 省州目录——只挂在目录里的国家 / 地区上；一国之内写法唯一、名称不空；有省州的国家必有叫法，没有的没有；
// ISO 码带着本国前缀；交回的是副本。
func TestSubdivisionCatalogueIsWellFormed(t *testing.T) {
	t.Parallel()

	for code, rows := range subdivisions {
		country, found := Country(code)
		if !found {
			t.Errorf("省州目录里的 %s 不在国家目录里", code)
			continue
		}
		if len(rows) == 0 || !country.SubdivisionKind.Valid() {
			t.Errorf("%s 有省州目录就该有省州与叫法：%d 个，%q", code, len(rows), country.SubdivisionKind)
		}
		seen := map[string]bool{}
		for _, row := range rows {
			if strings.TrimSpace(row.Key) == "" || strings.TrimSpace(row.Name) == "" || seen[row.Key] {
				t.Errorf("%s 的省州 %+v 写法为空、重复或缺名称", code, row)
			}
			seen[row.Key] = true
			if row.ISOCode != "" && !strings.HasPrefix(row.ISOCode, code+"-") {
				t.Errorf("%s 的省州 %s 的 ISO 码 %q 不带本国前缀", code, row.Key, row.ISOCode)
			}
		}
	}
	for _, country := range Countries() {
		if _, listed := subdivisions[country.Code]; !listed && country.SubdivisionKind != "" {
			t.Errorf("%s 没有省州目录，却带着叫法 %q", country.Code, country.SubdivisionKind)
		}
	}

	states := Subdivisions("US")
	california := SubdivisionInfo{}
	for _, state := range states {
		if state.Key == "CA" {
			california = state
		}
	}
	if california.Name != "California" || california.ISOCode != "US-CA" {
		t.Errorf("美国加州应写作 CA、ISO 码 US-CA：%+v", california)
	}
	guangdong := SubdivisionInfo{}
	for _, province := range Subdivisions("CN") {
		if province.Key == "广东省" {
			guangdong = province
		}
	}
	if guangdong.LatinName != "Guangdong Sheng" || guangdong.ISOCode != "CN-GD" {
		t.Errorf("广东省应带拉丁写法与 ISO 码 CN-GD：%+v", guangdong)
	}
	if len(Subdivisions("DE")) != 0 || len(Subdivisions("ZZ")) != 0 {
		t.Error("目录没收省州的国家与目录外的码都答空")
	}
	states[0].Key = "篡改"
	if Subdivisions("US")[0].Key == "篡改" {
		t.Error("Subdivisions 交回的应是副本")
	}
}

// Covers: 国家组——成员都在国家目录里、不重复；欧盟是现行的二十七国，英国不在；按国家反查得到它所在的组；交回的是副本。
func TestCountryGroupsAreWellFormed(t *testing.T) {
	t.Parallel()

	groups := CountryGroups()
	if len(groups) != len(countryGroupNames) || len(groups) != len(countryGroupMembers) {
		t.Fatalf("国家组的名称 %d 项、成员 %d 项、交回 %d 项，应一一对上", len(countryGroupNames), len(countryGroupMembers), len(groups))
	}
	for _, group := range groups {
		if strings.TrimSpace(group.NameZh) == "" || strings.TrimSpace(group.NameEn) == "" || len(group.Members) == 0 {
			t.Errorf("国家组 %s 缺名称或成员", group.Code)
		}
		seen := map[string]bool{}
		for _, member := range group.Members {
			if _, found := Country(member); !found || seen[member] {
				t.Errorf("国家组 %s 的成员 %s 不在目录里或重复", group.Code, member)
			}
			seen[member] = true
		}
	}
	union := groups[0]
	if union.Code != "EU" || len(union.Members) != 27 {
		t.Fatalf("欧盟应是二十七国：%s %d", union.Code, len(union.Members))
	}
	joined := strings.Join(union.Members, " ")
	if !strings.Contains(joined, "HR") || strings.Contains(joined, "GB") {
		t.Errorf("欧盟成员应含克罗地亚、不含英国：%s", joined)
	}
	if got := CountryGroupsOf("DE"); len(got) != 1 || got[0] != "EU" {
		t.Errorf("德国在欧盟：%v", got)
	}
	if got := CountryGroupsOf("CN"); len(got) != 0 {
		t.Errorf("中国不在任何国家组：%v", got)
	}
	union.Members[0] = "篡改"
	if CountryGroups()[0].Members[0] == "篡改" {
		t.Error("CountryGroups 交回的应是副本")
	}
}

// Covers: ADR-0335 决定三——币种目录覆盖跨境小包会遇到的常用集；码唯一、三位大写、小数位封闭在 0..3。
func TestCurrencyCatalogueCoversTheCommonSetAndIsWellFormed(t *testing.T) {
	t.Parallel()

	seen := map[string]bool{}
	for _, row := range currencies {
		if !currencyCodeShape.MatchString(row.Code) {
			t.Errorf("币种码 %q 不是三位大写字母", row.Code)
		}
		if seen[row.Code] {
			t.Errorf("币种码 %s 重复", row.Code)
		}
		seen[row.Code] = true
		if strings.TrimSpace(row.NameZh) == "" || strings.TrimSpace(row.NameEn) == "" || strings.TrimSpace(row.Symbol) == "" {
			t.Errorf("币种 %s 缺中文名、英文名或符号", row.Code)
		}
		if row.MinorUnitScale > 3 {
			t.Errorf("币种 %s 的小数位 %d 超出 0..3", row.Code, row.MinorUnitScale)
		}
	}
	if len(currencies) < 120 {
		t.Errorf("币种目录只有 %d 项，常用集至少 120 项", len(currencies))
	}
	for _, code := range []string{
		"CNY", "USD", "EUR", "GBP", "JPY", "KRW", "SGD", "HKD", "AUD", "CAD", "THB", "MYR", "VND", "IDR", "PHP", "INR",
		"AED", "SAR", "BRL", "MXN", "TWD", "CHF", "RUB", "TRY", "ZAR", "NZD", "SEK", "NOK", "DKK", "PLN", "MOP",
	} {
		if _, found := Currency(code); !found {
			t.Errorf("跨境小包的常见币种 %s 不在目录里", code)
		}
	}
}

// Covers: 币种的数字码与使用地区——现行币种各有唯一的三位数字码（接替的码可以沿用被撤销那个的数字码，加勒比盾就沿用了
// 荷属安的列斯盾的 532，所以唯一只在现行币种之间成立）；国家 / 地区与币种两面对得上，主要的货币在前。
func TestCurrencyCarriesNumericCodeAndTheCountriesUsingIt(t *testing.T) {
	t.Parallel()

	numerics := map[string]string{}
	for _, row := range append(Currencies(), WithdrawnCurrencies()...) {
		if !regexp.MustCompile(`^\d{3}$`).MatchString(row.Numeric) {
			t.Errorf("币种 %s 的数字码 %q 不是三位数字", row.Code, row.Numeric)
		}
		if row.Withdrawn() {
			continue
		}
		if other, taken := numerics[row.Numeric]; taken {
			t.Errorf("现行币种 %s 与 %s 的数字码都是 %s", row.Code, other, row.Numeric)
		}
		numerics[row.Numeric] = row.Code
	}
	for code, want := range map[string]string{"CNY": "156", "USD": "840", "EUR": "978", "ALL": "008", "BGN": "975"} {
		if row, _ := Currency(code); row.Numeric != want {
			t.Errorf("%s 的数字码 = %q，应为 %s", code, row.Numeric, want)
		}
	}

	for country, want := range map[string][]string{"CN": {"CNY"}, "BG": {"EUR"}, "HR": {"EUR"}, "PA": {"PAB", "USD"}, "AQ": nil} {
		row, _ := Country(country)
		if !slices.Equal(row.Currencies, want) || !slices.Equal(CurrenciesOf(country), want) {
			t.Errorf("%s 的法定货币 = %v，应为 %v", country, row.Currencies, want)
		}
	}
	for _, country := range Countries() {
		for _, code := range country.Currencies {
			row, found := Currency(code)
			if !found || row.Withdrawn() || !slices.Contains(row.Countries, country.Code) {
				t.Errorf("%s 的法定货币 %s 要是现行币种，且它的使用地区里有 %s", country.Code, code, country.Code)
			}
		}
	}
	euro, _ := Currency("EUR")
	if !slices.IsSorted(euro.Countries) || !slices.Contains(euro.Countries, "DE") || !slices.Contains(euro.Countries, "BG") ||
		slices.Contains(euro.Countries, "GB") {
		t.Errorf("欧元的使用地区：%v", euro.Countries)
	}
	CurrenciesOf("PA")[0] = "篡改"
	if CurrenciesOf("PA")[0] != "PAB" {
		t.Error("CurrenciesOf 交回的应是副本")
	}
}

// Covers: 已撤销的币种——目录留着它，查得到名称、小数位、撤销月份与接替码；新登记不收，候选表不列。
func TestWithdrawnCurrenciesStayReadableAndAreRefusedForNewRegistrations(t *testing.T) {
	t.Parallel()

	lev, found := Currency("BGN")
	if !found || !lev.Withdrawn() || lev.WithdrawnOn != "2026-01" || lev.ReplacedBy != "EUR" || lev.MinorUnitScale != 2 ||
		lev.NameZh != "保加利亚列弗" || len(lev.Countries) != 0 {
		t.Fatalf("BGN = %+v %v", lev, found)
	}
	err := CheckCurrency("BGN")
	var withdrawn *WithdrawnCurrencyError
	if !errors.Is(err, ErrNotInCatalogue) || !errors.As(err, &withdrawn) || withdrawn.ReplacedBy != "EUR" {
		t.Fatalf("CheckCurrency(BGN) = %v", err)
	}
	if text := err.Error(); !strings.Contains(text, "2026-01") || !strings.Contains(text, "EUR") || strings.Contains(text, "refdata") {
		t.Errorf("撤销的拒绝要说清何时撤销、换成哪个，且只出中文：%s", text)
	}
	if hasCurrency(Currencies(), "BGN") || !hasCurrency(WithdrawnCurrencies(), "BGN") {
		t.Error("已撤销的码只在 WithdrawnCurrencies 里，Currencies 不列")
	}
	for _, row := range WithdrawnCurrencies() {
		successor, known := Currency(row.ReplacedBy)
		if !regexp.MustCompile(`^\d{4}-\d{2}$`).MatchString(row.WithdrawnOn) || !known || successor.Withdrawn() {
			t.Errorf("已撤销的 %s 要有撤销月份与一个现行的接替码：%+v", row.Code, row)
		}
	}
	if euro, _ := Currency("EUR"); euro.Withdrawn() || CheckCurrency("EUR") != nil {
		t.Error("现行币种不带撤销")
	}
}

// Covers: 计量单位的英文名、符号与国际代码——每个单位都有；同一个量的两种写法共用一个国际代码，此外不重复；按它们检索得到。
func TestUnitCarriesEnglishNameSymbolAndCommonCode(t *testing.T) {
	t.Parallel()

	owners := map[string]string{}
	for _, row := range Units() {
		if row.NameEn == "" || row.Symbol == "" || !regexp.MustCompile(`^[A-Z0-9]{2,3}$`).MatchString(row.CommonCode) {
			t.Errorf("单位 %s 缺英文名、符号或国际代码：%+v", row.Code, row)
		}
		if other, taken := owners[row.CommonCode]; taken {
			a, _ := Unit(other)
			if a.BaseUnit != row.BaseUnit || a.FactorToBase != row.FactorToBase {
				t.Errorf("单位 %s 与 %s 不是同一个量，却共用国际代码 %s", row.Code, other, row.CommonCode)
			}
		}
		owners[row.CommonCode] = row.Code
	}
	if len(unitLabels) != len(unitFactors) {
		t.Errorf("unitLabels 有 %d 行，单位有 %d 个", len(unitLabels), len(unitFactors))
	}
	for query, want := range map[string]string{"pound": "LB", "m³": "M3", "KGM": "KG", "inch": "IN"} {
		if got := SearchUnits(query, ""); len(got) == 0 || got[0].Code != want {
			t.Errorf("检索 %q 应先命中 %s：%v", query, want, got)
		}
	}
}

// Covers: ADR-0335 决定五——Currency.MinorUnitScale 改查目录而行为不变。parcelpricing 改查之前内置的是两张封闭小表
// （0 位十六个、3 位七个，其余按 2 位答），目录里每个币种的小数位必须与之一致；这里钉死那两张表，
// 改目录时若想动其中任何一个码，先来这里改并说明。
func TestCurrencyMinorUnitScaleMatchesTheTableItReplaced(t *testing.T) {
	t.Parallel()

	zeroDigit := []string{"JPY", "KRW", "VND", "CLP", "ISK", "XOF", "XAF", "XPF", "KMF", "BIF", "DJF", "GNF", "RWF", "UGX", "PYG", "VUV"}
	threeDigit := []string{"KWD", "BHD", "OMR", "JOD", "TND", "IQD", "LYD"}
	expected := map[string]uint8{}
	for _, code := range zeroDigit {
		expected[code] = 0
	}
	for _, code := range threeDigit {
		expected[code] = 3
	}

	for _, row := range currencies {
		want, special := expected[row.Code]
		if !special {
			want = 2
		}
		if row.MinorUnitScale != want {
			t.Errorf("币种 %s 的小数位 = %d，改查目录之前的表给 %d", row.Code, row.MinorUnitScale, want)
		}
	}
	for code := range expected {
		if _, found := Currency(code); !found {
			t.Errorf("旧表里的异常小数位币种 %s 不在目录里，查目录会把它退回 2 位", code)
		}
	}
}

// Covers: ADR-0335 决定三——计量单位目录：码唯一，基准单位存在、同类别且自己是自己的基准（系数 1），系数是可解析的正数。
func TestUnitCatalogueIsConsistent(t *testing.T) {
	t.Parallel()

	seen := map[string]bool{}
	baseOfCategory := map[UnitCategory]string{}
	for _, row := range units {
		if !unitCodeShape.MatchString(row.Code) {
			t.Errorf("单位码 %q 不是大写字母数字", row.Code)
		}
		if seen[row.Code] {
			t.Errorf("单位码 %s 重复", row.Code)
		}
		seen[row.Code] = true
		if strings.TrimSpace(row.NameZh) == "" {
			t.Errorf("单位 %s 缺中文名", row.Code)
		}
		if !row.Category.Valid() {
			t.Errorf("单位 %s 的类别 %q 不在封闭四词里", row.Code, row.Category)
		}
		base, found := Unit(row.BaseUnit)
		if !found {
			t.Errorf("单位 %s 的基准单位 %s 不在目录里", row.Code, row.BaseUnit)
			continue
		}
		if base.Category != row.Category {
			t.Errorf("单位 %s 的基准单位 %s 属 %s，与自己的 %s 不同类", row.Code, base.Code, base.Category, row.Category)
		}
		if base.BaseUnit != base.Code || base.FactorToBase != "1" {
			t.Errorf("基准单位 %s 必须以自己为基准、系数为 1", base.Code)
		}
		if previous, again := baseOfCategory[row.Category]; again && previous != row.BaseUnit {
			t.Errorf("类别 %s 有两个基准单位 %s 与 %s", row.Category, previous, row.BaseUnit)
		}
		baseOfCategory[row.Category] = row.BaseUnit

		factor, ok := new(big.Rat).SetString(row.FactorToBase)
		if !ok || factor.Sign() <= 0 {
			t.Errorf("单位 %s 的系数 %q 不是正的十进制数", row.Code, row.FactorToBase)
		}
		if strings.ContainsAny(row.FactorToBase, "eE") || (strings.Contains(row.FactorToBase, ".") && strings.HasSuffix(row.FactorToBase, "0")) {
			t.Errorf("单位 %s 的系数 %q 不是非指数、无尾零的规范写法", row.Code, row.FactorToBase)
		}
	}
	for _, category := range UnitCategories() {
		if baseOfCategory[category] == "" {
			t.Errorf("类别 %s 下没有任何单位", category)
		}
	}
	// 现有计价代码里出现过的单位写法，目录都得认。
	for _, code := range []string{"KG", "G", "LB", "OZ", "CM", "IN", "M3", "CBM", "PCS", "PIECE"} {
		if _, found := Unit(code); !found {
			t.Errorf("计价里在用的单位 %s 不在目录里", code)
		}
	}
}

func rat(t *testing.T, text string) *big.Rat {
	t.Helper()
	value, ok := new(big.Rat).SetString(text)
	if !ok {
		t.Fatalf("不是数：%q", text)
	}
	return value
}

// Covers: ADR-0335 决定四——Convert 精确：1 磅 = 0.45359237 千克，1 千克 = 1000 克，1 磅 = 16 盎司，都不经取整。
func TestConvertIsExact(t *testing.T) {
	t.Parallel()

	cases := []struct {
		value, from, to, want string
	}{
		{"1", "LB", "KG", "0.45359237"},
		{"2", "LB", "KG", "0.90718474"},
		{"1", "KG", "G", "1000"},
		{"2.5", "KG", "G", "2500"},
		{"1", "LB", "OZ", "16"},
		{"1", "OZ", "G", "28.349523125"},
		{"1", "T", "KG", "1000"},
		{"1", "IN", "CM", "2.54"},
		{"1", "M", "MM", "1000"},
		{"1", "FT", "IN", "12"},
		{"1", "CBM", "M3", "1"},
		{"1", "M3", "L", "1000"},
		{"1", "IN3", "CM3", "16.387064"},
		{"2", "DZ", "PCS", "24"},
		{"3", "PIECE", "PCS", "3"},
		{"7", "KG", "KG", "7"},
		{"0", "LB", "KG", "0"},
	}
	for _, c := range cases {
		got, err := Convert(rat(t, c.value), c.from, c.to)
		if err != nil {
			t.Errorf("Convert(%s %s→%s) 报错：%v", c.value, c.from, c.to, err)
			continue
		}
		if got.Cmp(rat(t, c.want)) != 0 {
			t.Errorf("Convert(%s %s→%s) = %s，应为 %s", c.value, c.from, c.to, got.RatString(), c.want)
		}
	}
}

// Covers: ADR-0335 决定四——保留精度、不取整：往返换算回到原值，且输入不被修改；1 千克折多少磅是无限小数，照样精确。
func TestConvertKeepsPrecisionOnTheRoundTrip(t *testing.T) {
	t.Parallel()

	for _, pair := range [][2]string{{"LB", "KG"}, {"OZ", "G"}, {"IN", "CM"}, {"FT3", "L"}, {"DZ", "PCS"}, {"KG", "LB"}} {
		original := rat(t, "3.7")
		snapshot := new(big.Rat).Set(original)
		there, err := Convert(original, pair[0], pair[1])
		if err != nil {
			t.Fatal(err)
		}
		back, err := Convert(there, pair[1], pair[0])
		if err != nil {
			t.Fatal(err)
		}
		if back.Cmp(snapshot) != 0 {
			t.Errorf("%s→%s→%s 往返 = %s，应回到 3.7", pair[0], pair[1], pair[0], back.RatString())
		}
		if original.Cmp(snapshot) != 0 {
			t.Errorf("Convert 改了输入：%s", original.RatString())
		}
	}

	pounds, err := Convert(rat(t, "1"), "KG", "LB")
	if err != nil {
		t.Fatal(err)
	}
	if pounds.IsInt() {
		t.Error("1 千克折磅不是整数；有理数结果被取整了")
	}
	// 1 ÷ 0.45359237 = 100000000/45359237，分母不整除 10 的任何幂，所以不是有限小数；它在有理数里仍是精确值，说明没有任何一步取整。
	if pounds.Cmp(rat(t, "100000000/45359237")) != 0 {
		t.Errorf("1 千克 = %s 磅，应为 100000000/45359237", pounds.RatString())
	}
}

// Covers: ADR-0335 决定四——跨类别没有换算；单位码不在目录里是另一种错。
func TestConvertRefusesCrossCategoryAndUnknownUnits(t *testing.T) {
	t.Parallel()

	if _, err := Convert(rat(t, "1"), "KG", "CM"); !errors.Is(err, ErrUnitCategoryMismatch) {
		t.Errorf("千克换厘米应报 ErrUnitCategoryMismatch，得到 %v", err)
	}
	if _, err := Convert(rat(t, "1"), "PCS", "KG"); !errors.Is(err, ErrUnitCategoryMismatch) {
		t.Errorf("件换千克应报 ErrUnitCategoryMismatch，得到 %v", err)
	}
	if _, err := Convert(rat(t, "1"), "M3", "M"); !errors.Is(err, ErrUnitCategoryMismatch) {
		t.Errorf("体积换长度应报 ErrUnitCategoryMismatch，得到 %v", err)
	}
	if _, err := Convert(rat(t, "1"), "STONE", "KG"); !errors.Is(err, ErrUnknownUnit) {
		t.Errorf("未知源单位应报 ErrUnknownUnit，得到 %v", err)
	}
	if _, err := Convert(rat(t, "1"), "KG", "kg"); !errors.Is(err, ErrUnknownUnit) {
		t.Errorf("小写单位码不算命中，应报 ErrUnknownUnit，得到 %v", err)
	}
}

// Covers: ADR-0335 决定四——Convert 收到 nil 报 ErrNilValue 而不是 panic；先于单位码检查，未知单位也不改变这一点。
func TestConvertRefusesANilValueInsteadOfPanicking(t *testing.T) {
	t.Parallel()

	if _, err := Convert(nil, "KG", "LB"); !errors.Is(err, ErrNilValue) {
		t.Errorf("nil 量应报 ErrNilValue，得到 %v", err)
	}
	if _, err := Convert(nil, "STONE", "KG"); !errors.Is(err, ErrNilValue) {
		t.Errorf("nil 量与未知单位并存时仍先报 ErrNilValue，得到 %v", err)
	}
}

// Covers: ADR-0335 决定六——检索按码或名称（不分大小写、子串），空检索答全表，大洲 / 类别过滤；列表交回副本，改它不影响目录。
func TestSearchAndListing(t *testing.T) {
	t.Parallel()

	if got := SearchCountries("", ""); len(got) != len(countries) {
		t.Errorf("空检索答 %d 项，应为全表 %d 项", len(got), len(countries))
	}
	if got := SearchCountries("  ", ""); len(got) != len(countries) {
		t.Errorf("纯空白检索应同空检索，得到 %d 项", len(got))
	}
	if got := SearchCountries("cn", ""); !hasCountry(got, "CN") {
		t.Errorf("按码小写检索 cn 应命中 CN：%v", got)
	}
	if got := SearchCountries("中国", ""); !hasCountry(got, "CN") || !hasCountry(got, "HK") || !hasCountry(got, "TW") {
		t.Errorf("按中文名检索“中国”应命中 CN、HK、TW：%v", got)
	}
	if got := SearchCountries("united", ""); !hasCountry(got, "US") || !hasCountry(got, "GB") || !hasCountry(got, "AE") {
		t.Errorf("按英文名检索 united 应命中 US、GB、AE：%v", got)
	}
	europe := SearchCountries("", RegionEurope)
	if len(europe) == 0 || !hasCountry(europe, "DE") || hasCountry(europe, "CN") {
		t.Errorf("按大洲 EUROPE 过滤应含 DE、不含 CN：%d 项", len(europe))
	}
	if got := SearchCountries("zzzz", ""); len(got) != 0 {
		t.Errorf("无匹配应答空，得到 %v", got)
	}

	if got := SearchCurrencies("人民币"); len(got) != 1 || got[0].Code != "CNY" {
		t.Errorf("按中文名检索人民币应只命中 CNY：%v", got)
	}
	if got := SearchCurrencies("dollar"); !hasCurrency(got, "USD") || !hasCurrency(got, "HKD") {
		t.Errorf("按英文名检索 dollar 应命中 USD、HKD：%v", got)
	}
	if got := SearchCurrencies(""); len(got) != len(currencies)+len(withdrawnCurrencies) {
		t.Errorf("币种空检索应答全表（现行与已撤销），得到 %d 项", len(got))
	}
	if got := SearchCurrencies("BGN"); len(got) != 1 || !got[0].Withdrawn() {
		t.Errorf("查阅要答得出已撤销的码：%v", got)
	}

	weights := SearchUnits("", UnitCategoryWeight)
	if len(weights) == 0 || weights[0].Code != "KG" {
		t.Errorf("重量类应以基准单位 KG 打头：%v", weights)
	}
	for _, row := range weights {
		if row.Category != UnitCategoryWeight {
			t.Errorf("类别过滤混进了 %s", row.Code)
		}
	}
	if got := SearchUnits("磅", ""); len(got) != 1 || got[0].Code != "LB" {
		t.Errorf("按中文名检索磅应只命中 LB：%v", got)
	}
	if got := SearchUnits("", ""); len(got) != len(units) {
		t.Errorf("单位空检索应答全表，得到 %d 项", len(got))
	}

	listed := Countries()
	listed[0].NameZh = "被改了"
	if first, _ := Country(listed[0].Code); first.NameZh == "被改了" {
		t.Error("Countries 交回的不是副本，改它改到了目录")
	}
	for index := 1; index < len(listed); index++ {
		if listed[index-1].Code >= listed[index].Code {
			t.Errorf("国家列表没有按码升序：%s 在 %s 前", listed[index-1].Code, listed[index].Code)
		}
	}
}

func hasCountry(rows []CountryInfo, code string) bool {
	for _, row := range rows {
		if row.Code == code {
			return true
		}
	}
	return false
}

func hasCurrency(rows []CurrencyInfo, code string) bool {
	for _, row := range rows {
		if row.Code == code {
			return true
		}
	}
	return false
}

// Covers: `AT-PC-077`，ADR-0345 决定五——写入边界用的两个判目录成员的函数：目录里的码通过，目录外、小写、带空白、串种类都答
// ErrNotInCatalogue；不做任何宽容，规范化是边界的事。
func TestCheckAnswersCatalogueMembershipWithoutLeniency(t *testing.T) {
	for _, code := range []string{"CN", "SG", "US"} {
		if err := CheckCountry(code); err != nil {
			t.Errorf("CheckCountry(%q) = %v", code, err)
		}
	}
	for _, code := range []string{"CNY", "USD", "SGD"} {
		if err := CheckCurrency(code); err != nil {
			t.Errorf("CheckCurrency(%q) = %v", code, err)
		}
	}
	for _, code := range []string{"ZZ", "XA", "cn", " CN", "CN ", "CNY", ""} {
		if err := CheckCountry(code); !errors.Is(err, ErrNotInCatalogue) {
			t.Errorf("CheckCountry(%q) = %v, 应答目录外", code, err)
		}
	}
	for _, code := range []string{"XXX", "SYN", "cny", "CNY ", "CN", ""} {
		if err := CheckCurrency(code); !errors.Is(err, ErrNotInCatalogue) {
			t.Errorf("CheckCurrency(%q) = %v, 应答目录外", code, err)
		}
	}
}

// Covers: `AT-PC-077`，ADR-0345 决定五——目录外码的错误文字只出中文（各写入边界把它原样拼进导入问题与译装拒绝，操作者直接看到），
// 不带哨兵的英文原句；errors.Is 仍命中 ErrNotInCatalogue，调用方照旧按哨兵分流。
func TestNotInCatalogueErrorReadsInChineseOnlyAndStillMatchesTheSentinel(t *testing.T) {
	for _, err := range []error{CheckCountry("ZZ"), CheckCurrency("XXX")} {
		if !errors.Is(err, ErrNotInCatalogue) {
			t.Fatalf("%v 应命中 ErrNotInCatalogue", err)
		}
		// 外面再包一层（各边界都这么写）也不该冒出英文。
		wrapped := fmt.Errorf("币种「X」立不住：%w", err)
		for _, english := range []string{"refdata", "catalogue", "built-in", "code is not"} {
			if strings.Contains(wrapped.Error(), english) {
				t.Errorf("错误文字带出英文 %q：%s", english, wrapped)
			}
		}
		if !strings.Contains(err.Error(), "不在产品内置的目录里") {
			t.Errorf("要说清是目录不认：%s", err)
		}
	}
	if got := CheckCountry("ZZ").Error(); !strings.Contains(got, "国家 / 地区码") || !strings.Contains(got, "ZZ") {
		t.Errorf("国家 / 地区的话要点出种类与送来的码：%s", got)
	}
}
