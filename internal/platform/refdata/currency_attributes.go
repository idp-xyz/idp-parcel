package refdata

import "sort"

// 币种的数字码、使用地区与撤销：手写的类型与查询在这里，数据在 currency_gen.go（由 refdatagen 生成）。

// currencyName 是 currencies.go 手写的那五格；其余各格由 buildCurrencies 从生成的表并进来。
type currencyName struct {
	Code           string
	NameZh         string
	NameEn         string
	Symbol         string
	MinorUnitScale uint8
}

// withdrawnCurrencyName 是已撤销币种手写的那几格：名称之外只多一个接替它的现行码。
type withdrawnCurrencyName struct {
	currencyName
	ReplacedBy string
}

// currencyAttribute 是生成的属性表的一行。
type currencyAttribute struct {
	Numeric     string
	WithdrawnOn string
}

// buildCurrencies 把手写的名称与生成的属性并成目录的行：现行的在前一张表，已撤销的在后一张。
func buildCurrencies() (current, withdrawn []CurrencyInfo) {
	users := map[string][]string{}
	for country, codes := range countryCurrencies {
		for _, code := range codes {
			users[code] = append(users[code], country)
		}
	}
	for _, name := range currencyNames {
		countries := users[name.Code]
		sort.Strings(countries)
		current = append(current, CurrencyInfo{
			Code: name.Code, NameZh: name.NameZh, NameEn: name.NameEn, Symbol: name.Symbol, MinorUnitScale: name.MinorUnitScale,
			Numeric: currencyAttributes[name.Code].Numeric, Countries: countries,
		})
	}
	for _, name := range withdrawnCurrencyNames {
		attribute := currencyAttributes[name.Code]
		withdrawn = append(withdrawn, CurrencyInfo{
			Code: name.Code, NameZh: name.NameZh, NameEn: name.NameEn, Symbol: name.Symbol, MinorUnitScale: name.MinorUnitScale,
			Numeric: attribute.Numeric, WithdrawnOn: attribute.WithdrawnOn, ReplacedBy: name.ReplacedBy,
		})
	}
	return current, withdrawn
}

// WithdrawnCurrencies 按码升序交回目录留着的已撤销币种。交回的是副本。
func WithdrawnCurrencies() []CurrencyInfo {
	return sortedCopy(withdrawnCurrencies, func(row CurrencyInfo) string { return row.Code })
}

// CurrenciesOf 交回一个国家 / 地区现行的法定货币，主要的那一个在前（多数只有一个；巴拿马是巴波亚与美元）。
// 目录不知道的（南极洲等没有自己货币的地区）答空。交回的是副本。
func CurrenciesOf(country string) []string {
	return append([]string(nil), countryCurrencies[country]...)
}
