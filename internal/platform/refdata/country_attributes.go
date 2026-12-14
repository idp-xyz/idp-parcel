package refdata

import "sort"

// 国家 / 地区的作业属性、省州目录与国家组：手写的类型与查询在这里，数据在 catalogue_gen.go（由 refdatagen 生成）。
//
// 这几份数据只回答“当地通行的写法是什么”，不替任何上下文做判断：邮编不合格式、省州不在目录里，是不是拒收、
// 要不要提醒，由用它的那一处定。数据集会滞后于各国邮政的改制，所以各处拿它做提醒，不拿它当拦截的依据。

// countryName 是 countries.go 手写的那四格；其余各格由 buildCountries 从生成的属性表并进来。
type countryName struct {
	Code   string
	NameZh string
	NameEn string
	Region Region
}

// userAssignedCountries 是目录收下的用户指派码。XK：万国邮联与主流承运商都拿它收寄科索沃的件，CLDR 给它配了
// 三位码与数字码；不收它，租户发往当地的服务区域、价卡与运单地址都登不上。
var userAssignedCountries = map[string]bool{"XK": true}

// PostalRule 是一个国家 / 地区的地址上邮编怎么写。
type PostalRule struct {
	// Used 为假即当地的地址不写邮编（如中国香港、阿联酋）：这一格空着是对的，填了反而要看一眼。
	Used bool
	// Required 为真即当地的地址必须带邮编。Used 而不 Required 的是“有邮编制度，但通行的地址里常不写”。
	Required bool
	// Pattern 是整段匹配的正则（RE2 与 JavaScript 都认的写法），对去掉首尾空白、转成大写的邮编用。
	// 空即数据集没给格式，无从核对。
	Pattern string
	// Examples 是合乎格式的示例，给人照着填。
	Examples []string
}

// SubdivisionKind 是省州这一级在当地的叫法，封闭词：页面按它给“省州”这一格换个更准的标签。
type SubdivisionKind string

const (
	SubdivisionArea       SubdivisionKind = "AREA"
	SubdivisionCounty     SubdivisionKind = "COUNTY"
	SubdivisionDepartment SubdivisionKind = "DEPARTMENT"
	SubdivisionDistrict   SubdivisionKind = "DISTRICT"
	SubdivisionDoSi       SubdivisionKind = "DO_SI"
	SubdivisionEmirate    SubdivisionKind = "EMIRATE"
	SubdivisionIsland     SubdivisionKind = "ISLAND"
	SubdivisionOblast     SubdivisionKind = "OBLAST"
	SubdivisionParish     SubdivisionKind = "PARISH"
	SubdivisionPrefecture SubdivisionKind = "PREFECTURE"
	SubdivisionProvince   SubdivisionKind = "PROVINCE"
	SubdivisionState      SubdivisionKind = "STATE"
)

// SubdivisionKinds 按码序列出封闭词。
func SubdivisionKinds() []SubdivisionKind {
	return []SubdivisionKind{
		SubdivisionArea, SubdivisionCounty, SubdivisionDepartment, SubdivisionDistrict, SubdivisionDoSi, SubdivisionEmirate,
		SubdivisionIsland, SubdivisionOblast, SubdivisionParish, SubdivisionPrefecture, SubdivisionProvince, SubdivisionState,
	}
}

// Valid 判断是不是封闭词之一。
func (kind SubdivisionKind) Valid() bool {
	for _, known := range SubdivisionKinds() {
		if kind == known {
			return true
		}
	}
	return false
}

// SubdivisionInfo 是一个国家 / 地区的一个省州。
type SubdivisionInfo struct {
	// Key 是地址上的写法：承运商面单与当地邮政认的那一个（美国是两位州码，中国是“广东省”）。一国之内唯一。
	Key string
	// Name 是当地文字的名称；Key 本身就是名称时与 Key 相同。
	Name string
	// LatinName 是拉丁字母的写法，当地文字不是拉丁字母时才有。
	LatinName string
	// ISOCode 是 ISO 3166-2 的码（“US-CA”）；数据集没给的为空（美国的军邮区等不在 ISO 3166-2 里）。
	ISOCode string
}

// CountryGroupInfo 是随产品发布的一个国家组：一组国家 / 地区的现成名单，给成批挑选用。
// 成员随产品版本走——成员变了（有国家加入或退出）靠发版跟进；已经登记下去的数据不因它变而变。
type CountryGroupInfo struct {
	Code    string
	NameZh  string
	NameEn  string
	Members []string
}

// countryGroupNames 是目录收下的国家组与它们的名称；成员在生成的 countryGroupMembers 里。
// 只收数据集里有、且核过是现行名单的：欧元区在同一份数据集里漏了近年加入的成员，所以不收。
var countryGroupNames = []CountryGroupInfo{
	{Code: "EU", NameZh: "欧盟成员国", NameEn: "European Union member states"},
}

// countryAttribute 是生成的属性表的一行。
type countryAttribute struct {
	Alpha3          string
	Numeric         string
	CallingCode     string
	Postal          PostalRule
	SubdivisionKind SubdivisionKind
}

func buildCountries() []CountryInfo {
	built := make([]CountryInfo, 0, len(countryNames))
	for _, name := range countryNames {
		attribute := countryAttributes[name.Code]
		built = append(built, CountryInfo{
			Code: name.Code, NameZh: name.NameZh, NameEn: name.NameEn, Region: name.Region,
			Alpha3: attribute.Alpha3, Numeric: attribute.Numeric, CallingCode: attribute.CallingCode,
			Postal: attribute.Postal, SubdivisionKind: attribute.SubdivisionKind,
			Currencies:   CurrenciesOf(name.Code),
			UserAssigned: userAssignedCountries[name.Code],
		})
	}
	return built
}

// Subdivisions 交回一个国家 / 地区的省州，按数据集的次序（当地通行的排法）；目录没收的答空。交回的是副本。
func Subdivisions(country string) []SubdivisionInfo {
	return append([]SubdivisionInfo(nil), subdivisions[country]...)
}

// CountryGroups 按码升序交回全部国家组，成员按码升序。交回的是副本。
func CountryGroups() []CountryGroupInfo {
	groups := make([]CountryGroupInfo, 0, len(countryGroupNames))
	for _, group := range countryGroupNames {
		group.Members = append([]string(nil), countryGroupMembers[group.Code]...)
		sort.Strings(group.Members)
		groups = append(groups, group)
	}
	sort.Slice(groups, func(left, right int) bool { return groups[left].Code < groups[right].Code })
	return groups
}

// CountryGroupsOf 交回一个国家 / 地区所在的国家组的码，按码升序；不在任何组里的答空。
func CountryGroupsOf(country string) []string {
	var codes []string
	for _, group := range CountryGroups() {
		for _, member := range group.Members {
			if member == country {
				codes = append(codes, group.Code)
				break
			}
		}
	}
	return codes
}
