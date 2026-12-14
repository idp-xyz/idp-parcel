package main

import (
	"bytes"
	"fmt"
	"go/format"
	"os"
	"regexp"
	"sort"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// 币种这一半：生成 currency_gen.go，同时核 refdata 手写的币种表没有偏离 ISO 4217。
//
// 三份来源各管一件事：
//
//   - ISO 4217 现行表（-iso-current）：维护机构 SIX 发布的 list-one.xml，取数字码，并核手写表的码与小数位。
//   - ISO 4217 历史表（-iso-historic）：同一机构的 list-three.xml，取撤销月份。
//   - CLDR（-cldr）：supplementalData.xml 的 currencyData，取每个国家 / 地区现行的法定货币。ISO 的表按国名登记、
//     不带两位国家码，所以国家与币种的对应取 CLDR；要用不早于 ISO 现行表的发行标签，旧标签会把已经换币的国家答成旧币。
//
// 用法（在仓库根）：
//
//	go run ./internal/platform/refdata/refdatagen -iso-current <list-one.xml> -iso-historic <list-three.xml> \
//	  -cldr <supplementalData.xml> -cldr-version release-49 -out internal/platform/refdata/currency_gen.go
//
// 核不过就停下、不出文件，报的每一条都要人拿主意：ISO 新增了码（收进目录，或写进 notCirculating），ISO 撤销了码
// （把那一行从 currencyNames 挪到 withdrawnCurrencyNames，不删），小数位对不上，CLDR 说某国用一个目录没有的币种。

// notCirculating 是 ISO 4217 现行表里目录不收的码：它们不是哪一国流通的钱，登记收付款账户、价卡与结算币种都用不上。
var notCirculating = map[string]string{
	"BOV": "基金", "CHE": "基金", "CHW": "基金", "CLF": "基金", "COU": "基金", "MXV": "基金", "USN": "基金",
	"UYI": "基金", "UYW": "基金",
	"XAG": "贵金属", "XAU": "贵金属", "XPD": "贵金属", "XPT": "贵金属",
	"XAD": "记账单位", "XBA": "记账单位", "XBB": "记账单位", "XBC": "记账单位", "XBD": "记账单位", "XDR": "记账单位",
	"XSU": "记账单位", "XUA": "记账单位",
	"XTS": "测试用码", "XXX": "无币种",
	// 与 VES 并列登在委内瑞拉名下；CLDR 只把 VES 列为当地现行的法定货币，目录随它只收 VES。
	"VED": "与 VES 并列",
}

// tenderNowhere 是 ISO 现行表里有、CLDR 却不把它列为任何国家 / 地区现行法定货币的码：目录照 ISO 留着它，使用地区为空。
// 萨尔瓦多科朗（SVC）：当地 2001 年起通行美元，科朗不再流通，ISO 仍登着它。
var tenderNowhere = map[string]bool{"SVC": true}

// withdrawnSince 是目录留着的已撤销币种的起点（含）：这之后 ISO 撤销的码都要在 withdrawnCurrencyNames 里有一行。
const withdrawnSince = "2021-01"

var withdrawalMonth = regexp.MustCompile(`^\d{4}-\d{2}$`)

type isoCurrent struct {
	Published string `xml:"Pblshd,attr"`
	Entries   []struct {
		Code       string `xml:"Ccy"`
		Numeric    string `xml:"CcyNbr"`
		MinorUnits string `xml:"CcyMnrUnts"`
	} `xml:"CcyTbl>CcyNtry"`
}

type isoHistoric struct {
	Published string `xml:"Pblshd,attr"`
	Entries   []struct {
		Code      string `xml:"Ccy"`
		Numeric   string `xml:"CcyNbr"`
		Withdrawn string `xml:"WthdrwlDt"`
	} `xml:"HstrcCcyTbl>HstrcCcyNtry"`
}

type cldrCurrencyData struct {
	Regions []struct {
		Code       string `xml:"iso3166,attr"`
		Currencies []struct {
			Code   string `xml:"iso4217,attr"`
			To     string `xml:"to,attr"`
			Tender string `xml:"tender,attr"`
		} `xml:"currency"`
	} `xml:"currencyData>region"`
}

func runCurrencies(isoCurrentPath, isoHistoricPath, cldrPath, cldrVersion, outPath string) error {
	var current isoCurrent
	if err := readXML(isoCurrentPath, &current); err != nil {
		return err
	}
	var historic isoHistoric
	if err := readXML(isoHistoricPath, &historic); err != nil {
		return err
	}
	var cldr cldrCurrencyData
	if err := readXML(cldrPath, &cldr); err != nil {
		return err
	}
	if current.Published == "" || len(current.Entries) == 0 || historic.Published == "" || len(historic.Entries) == 0 {
		return fmt.Errorf("%s 或 %s 不是 ISO 4217 的表：要有发布日期与条目", isoCurrentPath, isoHistoricPath)
	}

	// ISO 现行表一个币种按使用它的国家各登一行，数字码与小数位逐行相同。
	type isoRow struct{ numeric, minorUnits string }
	inForce := map[string]isoRow{}
	for _, entry := range current.Entries {
		if entry.Code != "" {
			inForce[entry.Code] = isoRow{numeric: entry.Numeric, minorUnits: entry.MinorUnits}
		}
	}
	// 历史表里同一个码可以有好几行（改名、换国名也各登一行）；仍在现行表里的码不算撤销，撤销月份取最晚的那一行。
	withdrawn := map[string]isoRow{}
	withdrawnOn := map[string]string{}
	for _, entry := range historic.Entries {
		if _, live := inForce[entry.Code]; live || !withdrawalMonth.MatchString(entry.Withdrawn) {
			continue
		}
		if entry.Withdrawn > withdrawnOn[entry.Code] {
			withdrawnOn[entry.Code] = entry.Withdrawn
			withdrawn[entry.Code] = isoRow{numeric: entry.Numeric}
		}
	}

	var problems []string
	catalogue := map[string]bool{}
	attributes := map[string]string{}
	for _, row := range refdata.Currencies() {
		catalogue[row.Code] = true
		iso, found := inForce[row.Code]
		switch {
		case !found && withdrawnOn[row.Code] != "":
			problems = append(problems, fmt.Sprintf("%s 已于 %s 被 ISO 撤销：把它从 currencyNames 挪到 withdrawnCurrencyNames", row.Code, withdrawnOn[row.Code]))
		case !found:
			problems = append(problems, fmt.Sprintf("%s 不在 ISO 现行表里", row.Code))
		case iso.minorUnits != fmt.Sprint(row.MinorUnitScale):
			problems = append(problems, fmt.Sprintf("%s 的小数位手写的是 %d，ISO 是 %s", row.Code, row.MinorUnitScale, iso.minorUnits))
		default:
			attributes[row.Code] = fmt.Sprintf("{Numeric: %q}", fmt.Sprintf("%03s", iso.numeric))
		}
	}
	for code := range inForce {
		if !catalogue[code] && notCirculating[code] == "" {
			problems = append(problems, fmt.Sprintf("ISO 现行表里的 %s 不在目录里：收进 currencyNames，或写进 notCirculating", code))
		}
	}
	kept := map[string]bool{}
	for _, row := range refdata.WithdrawnCurrencies() {
		kept[row.Code] = true
		month := withdrawnOn[row.Code]
		switch {
		case month == "":
			problems = append(problems, fmt.Sprintf("withdrawnCurrencyNames 里的 %s 在 ISO 历史表里没有撤销记录，或它仍在现行表里", row.Code))
		case !catalogue[row.ReplacedBy]:
			problems = append(problems, fmt.Sprintf("%s 的接替码 %s 不是目录里的现行币种", row.Code, row.ReplacedBy))
		default:
			attributes[row.Code] = fmt.Sprintf("{Numeric: %q, WithdrawnOn: %q}", fmt.Sprintf("%03s", withdrawn[row.Code].numeric), month)
		}
	}
	for code, month := range withdrawnOn {
		if month >= withdrawnSince && !kept[code] && notCirculating[code] == "" {
			problems = append(problems, fmt.Sprintf("ISO 于 %s 撤销的 %s 不在 withdrawnCurrencyNames 里", month, code))
		}
	}

	// 一个国家 / 地区现行的法定货币：没有截止日、也没标 tender="false" 的那几行，照 CLDR 的次序（主要的在前）。
	tender := map[string][]string{}
	for _, region := range cldr.Regions {
		if _, known := refdata.Country(region.Code); !known {
			continue
		}
		for _, currency := range region.Currencies {
			if currency.To != "" || currency.Tender == "false" {
				continue
			}
			if !catalogue[currency.Code] {
				problems = append(problems, fmt.Sprintf("CLDR 说 %s 现行的法定货币是 %s，它不是目录里的现行币种", region.Code, currency.Code))
				continue
			}
			tender[region.Code] = append(tender[region.Code], currency.Code)
		}
	}
	used := map[string]bool{}
	for _, codes := range tender {
		for _, code := range codes {
			used[code] = true
		}
	}
	for code := range catalogue {
		if !used[code] && !tenderNowhere[code] {
			problems = append(problems, fmt.Sprintf("目录里的 %s 在 CLDR 里不是任何国家 / 地区现行的法定货币", code))
		}
	}
	if len(problems) > 0 {
		sort.Strings(problems)
		return fmt.Errorf("币种目录与来源对不上：\n  %s", strings.Join(problems, "\n  "))
	}

	var out bytes.Buffer
	fmt.Fprintf(&out, "// Code generated by refdatagen; DO NOT EDIT.\n//\n")
	fmt.Fprintf(&out, "// 来源：\n")
	fmt.Fprintf(&out, "//   - 数字码，并核过手写表的码与小数位：ISO 4217 现行表（list-one.xml），%s 发布。\n", current.Published)
	fmt.Fprintf(&out, "//   - 撤销月份：ISO 4217 历史表（list-three.xml），%s 发布。\n", historic.Published)
	fmt.Fprintf(&out, "//   - 各国家 / 地区现行的法定货币：Unicode CLDR %s 的 supplementalData.xml。\n", cldrVersion)
	fmt.Fprintf(&out, "//\n// 重新生成的做法见 refdatagen/currencies.go 的文件头。\n\npackage refdata\n\n")
	fmt.Fprintf(&out, "var currencyAttributes = map[string]currencyAttribute{\n")
	for _, code := range sortedKeys(attributes) {
		fmt.Fprintf(&out, "\t%q: %s,\n", code, attributes[code])
	}
	fmt.Fprintf(&out, "}\n\nvar countryCurrencies = map[string][]string{\n")
	for _, country := range sortedKeys(tender) {
		fmt.Fprintf(&out, "\t%q: %#v,\n", country, tender[country])
	}
	fmt.Fprintf(&out, "}\n")

	formatted, err := format.Source(out.Bytes())
	if err != nil {
		return fmt.Errorf("生成的代码不合 Go 语法：%w", err)
	}
	return os.WriteFile(outPath, formatted, 0o644)
}

func sortedKeys[Value any](rows map[string]Value) []string {
	keys := make([]string, 0, len(rows))
	for key := range rows {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
