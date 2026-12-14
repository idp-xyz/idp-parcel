// Package refdata 是产品内置的基础数据目录：国家 / 地区（连同它的作业属性、省州目录与国家组）、币种、计量单位（ADR-0335）。
//
// 各份目录都是公开标准（ISO 3166-1、ISO 4217）、公开数据集（来源与版本写在 catalogue_gen.go 的文件头）与物理常数
// （单位换算系数），属 ADR-0146 所说的“产品内置数据”，
// 不是租户取值：只读、随代码发布、不入库，租户改不了它，也就不会因为某个租户改了一个小数位或一个换算系数，
// 让同一份计价在别处算出不同的钱。目录的版本就是代码的版本——ISO 修订靠发版跟进。
//
// 本包只放纯 Go 数据与查询，不依赖 HTTP、数据库或任何限界上下文，所以各上下文的领域包可以直接引用
// （Currency.MinorUnitScale 就查这里）。它不替任何上下文做判断：某个码在目录里，只说明它是标准里的一个码；
// 某租户启用哪些国家 / 币种、是否允许某个码出现在某份数据里，是后续轮次的租户取值，不在此处。
package refdata

import (
	"errors"
	"fmt"
	"sort"
	"strings"
)

// Region 是国家 / 地区的大洲分组，封闭七词。归属照联合国 M49 地理分区的大洲层（美洲在巴拿马与哥伦比亚之间分北南，
// 中美洲与加勒比归北美洲；塞浦路斯、土耳其、外高加索三国归亚洲，俄罗斯归欧洲）。它只供检索分组，
// 不是任何租户的区域维：服务区域、覆盖范围属 network-routing 的登记册。
type Region string

const (
	RegionAfrica       Region = "AFRICA"
	RegionAntarctica   Region = "ANTARCTICA"
	RegionAsia         Region = "ASIA"
	RegionEurope       Region = "EUROPE"
	RegionNorthAmerica Region = "NORTH_AMERICA"
	RegionOceania      Region = "OCEANIA"
	RegionSouthAmerica Region = "SOUTH_AMERICA"
)

// Regions 按固定顺序列出封闭七词。
func Regions() []Region {
	return []Region{
		RegionAsia, RegionEurope, RegionAfrica, RegionNorthAmerica, RegionSouthAmerica, RegionOceania, RegionAntarctica,
	}
}

// Valid 判断是不是封闭七词之一。
func (region Region) Valid() bool {
	for _, known := range Regions() {
		if region == known {
			return true
		}
	}
	return false
}

// CountryInfo 是国家 / 地区目录的一行。Code 是两位大写字母。
//
// 名称与大洲之外的各格是跟这个国家 / 地区做业务要用的：报关单与承运商接口上的另两种写法、联系电话的区号、
// 地址上邮编与省州怎么写。它们随产品发布、来自公开数据集（见 catalogue_gen.go 的文件头），数据集没说的留零值——
// 零值是“目录不知道”，不是“没有”。
type CountryInfo struct {
	Code   string
	NameZh string
	NameEn string
	Region Region
	// Alpha3 与 Numeric 是 ISO 3166-1 的三位字母码与三位数字码（带前导零）。用户指派码取通行的那一对。
	Alpha3  string
	Numeric string
	// CallingCode 是国际电话区号，不带“+”。几个国家 / 地区共用一个的（+1、+7、+44）各自都写它；没有独立电话编号的为空。
	CallingCode string
	// Postal 是地址上邮编怎么写。
	Postal PostalRule
	// Currencies 是当地现行的法定货币，主要的在前；目录不知道的为空。
	Currencies []string
	// SubdivisionKind 是省州这一级在当地叫什么；目录没有收这个国家 / 地区的省州时为空，Subdivisions 也答空。
	SubdivisionKind SubdivisionKind
	// UserAssigned 为真即这个码不是 ISO 3166-1 官方分配的，是承运商与邮政通行的用户指派码。
	UserAssigned bool
}

// CurrencyInfo 是币种目录的一行。Code 是三位大写字母。
// MinorUnitScale 是最小币单位的小数位，封闭在 0..3。Symbol 是常见的显示符号，没有通行符号的币种取通行缩写。
type CurrencyInfo struct {
	Code           string
	NameZh         string
	NameEn         string
	Symbol         string
	MinorUnitScale uint8
	// Numeric 是 ISO 4217 的三位数字码（带前导零）：银行报文与一部分报关、承运商接口用它不用字母码。
	Numeric string
	// Countries 是把它当现行法定货币的国家 / 地区（目录里的两位码，按码升序）。已撤销的币种为空。
	Countries []string
	// WithdrawnOn 非空即 ISO 4217 已撤销这个码，写到月（“2026-01”）；ReplacedBy 是接替它的现行码。
	WithdrawnOn string
	ReplacedBy  string
}

// Withdrawn 报这个码是不是已被 ISO 4217 撤销：撤销的码只用来读已有的金额，不进新登记。
func (info CurrencyInfo) Withdrawn() bool { return info.WithdrawnOn != "" }

var (
	countries                       = buildCountries()
	countryIndex                    = indexOf(countries, func(row CountryInfo) string { return row.Code })
	currencies, withdrawnCurrencies = buildCurrencies()
	// currencyIndex 连已撤销的码一起收：查名称与小数位不分现行与否。
	currencyIndex = indexOf(append(append([]CurrencyInfo(nil), currencies...), withdrawnCurrencies...),
		func(row CurrencyInfo) string { return row.Code })
)

func indexOf[Row any](rows []Row, code func(Row) string) map[string]Row {
	index := make(map[string]Row, len(rows))
	for _, row := range rows {
		index[code(row)] = row
	}
	return index
}

// Country 按码精确查一个国家 / 地区。码必须是目录里的写法（两位大写）；小写或带空白的不算命中，
// 规范化是调用方在边界上的事，目录不替它宽容。
func Country(code string) (CountryInfo, bool) {
	row, found := countryIndex[code]
	return row, found
}

// Currency 按码精确查一个币种，命中规则同 Country。已撤销的码也查得到（见 CurrencyInfo.Withdrawn）：
// 它答的是“这个码叫什么、几位小数”，不是“新登记能不能用它”——后者问 CheckCurrency。
func Currency(code string) (CurrencyInfo, bool) {
	row, found := currencyIndex[code]
	return row, found
}

// ErrNotInCatalogue 表示码不在产品内置的目录里。它只回答“是不是目录里的码”，不判断这个码该不该被某个租户或某份数据用——
// 后者是租户启用范围的事（ADR-0345）。各写入边界拿它拒掉目录外的码，答复由各边界按自己的业务格译。
var ErrNotInCatalogue = errors.New("refdata: code is not in the built-in catalogue")

// NotInCatalogueError 是 CheckCountry / CheckCurrency 交回的错误：Error() 只出给登记方看的中文，不带哨兵的英文原句——
// 各写入边界把它的文字原样拼进导入问题、译装拒绝与逐格问题，英文尾巴会直接出现在操作者面前。errors.Is 仍认
// ErrNotInCatalogue。
type NotInCatalogueError struct {
	// Kind 是目录的中文名（“国家 / 地区”“币种”），Code 是送来的码，Standard 是目录对应的标准。
	Kind     string
	Code     string
	Standard string
}

func (err *NotInCatalogueError) Error() string {
	return fmt.Sprintf("%s码 %q 不在产品内置的目录里（%s）", err.Kind, err.Code, err.Standard)
}

// Unwrap 让 errors.Is(err, ErrNotInCatalogue) 命中。
func (err *NotInCatalogueError) Unwrap() error { return ErrNotInCatalogue }

// CheckCountry 判一个国家 / 地区码是不是目录里的码；不是则交回 *NotInCatalogueError。
// 写法同 Country：精确匹配，不做大小写或空白的宽容。
func CheckCountry(code string) error {
	if _, found := Country(code); !found {
		return &NotInCatalogueError{Kind: "国家 / 地区", Code: code, Standard: "ISO 3166-1 alpha-2，另收承运商通行的 XK"}
	}
	return nil
}

// WithdrawnCurrencyError 是 CheckCurrency 对已撤销币种交回的错误。errors.Is 认 ErrNotInCatalogue：各写入边界把它与
// 目录外的码归进同一格拒掉，文字则说清它是撤销了、该换成哪一个。
type WithdrawnCurrencyError struct {
	Code        string
	WithdrawnOn string
	ReplacedBy  string
}

func (err *WithdrawnCurrencyError) Error() string {
	return fmt.Sprintf("币种码 %q 已于 %s 被 ISO 4217 撤销，接替它的是 %s；新登记不收已撤销的币种", err.Code, err.WithdrawnOn, err.ReplacedBy)
}

// Unwrap 让 errors.Is(err, ErrNotInCatalogue) 命中。
func (err *WithdrawnCurrencyError) Unwrap() error { return ErrNotInCatalogue }

// CheckCurrency 判一个币种码能不能进新登记：目录里没有的交回 *NotInCatalogueError，已撤销的交回 *WithdrawnCurrencyError。
// 写法同 Currency：精确匹配。
func CheckCurrency(code string) error {
	row, found := Currency(code)
	if !found {
		return &NotInCatalogueError{Kind: "币种", Code: code, Standard: "ISO 4217 现行流通的币种"}
	}
	if row.Withdrawn() {
		return &WithdrawnCurrencyError{Code: row.Code, WithdrawnOn: row.WithdrawnOn, ReplacedBy: row.ReplacedBy}
	}
	return nil
}

// Countries 按码升序交回全表的副本，调用方改它不影响目录。
func Countries() []CountryInfo {
	return sortedCopy(countries, func(row CountryInfo) string { return row.Code })
}

// Currencies 按码升序交回现行币种的副本。已撤销的不在其中（WithdrawnCurrencies）：拿这张表当候选的地方
// 不会把撤销的码摆出来给人选。
func Currencies() []CurrencyInfo {
	return sortedCopy(currencies, func(row CurrencyInfo) string { return row.Code })
}

func sortedCopy[Row any](rows []Row, code func(Row) string) []Row {
	copied := append([]Row(nil), rows...)
	sort.Slice(copied, func(left, right int) bool { return code(copied[left]) < code(copied[right]) })
	return copied
}

// SearchCountries 按码或中英文名称检索（不分大小写、子串匹配），region 非空时再按大洲过滤。
// 检索词与 region 都空即全表。region 写错不是“没有匹配”而是调用方的问题，由 Region.Valid 在入口先拦。
func SearchCountries(query string, region Region) []CountryInfo {
	needle := normalizedQuery(query)
	matched := make([]CountryInfo, 0, len(countries))
	for _, row := range Countries() {
		if region != "" && row.Region != region {
			continue
		}
		if matchesAny(needle, row.Code, row.NameZh, row.NameEn) {
			matched = append(matched, row)
		}
	}
	return matched
}

// SearchCurrencies 按码或中英文名称检索，规则同 SearchCountries。它是查阅用的，现行与已撤销的一起答、按码升序：
// 查一个撤销了的码，要答得出它撤销了、换成了哪一个。
func SearchCurrencies(query string) []CurrencyInfo {
	needle := normalizedQuery(query)
	all := sortedCopy(append(Currencies(), withdrawnCurrencies...), func(row CurrencyInfo) string { return row.Code })
	matched := make([]CurrencyInfo, 0, len(all))
	for _, row := range all {
		if matchesAny(needle, row.Code, row.NameZh, row.NameEn) {
			matched = append(matched, row)
		}
	}
	return matched
}

func normalizedQuery(query string) string {
	return strings.ToLower(strings.TrimSpace(query))
}

// matchesAny 在 needle 为空时恒真（空检索答全表），否则任一字段含它即真。
func matchesAny(needle string, fields ...string) bool {
	if needle == "" {
		return true
	}
	for _, field := range fields {
		if strings.Contains(strings.ToLower(field), needle) {
			return true
		}
	}
	return false
}
