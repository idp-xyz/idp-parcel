package refdata

import (
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"
)

// UnitCategory 是计量单位的类别，封闭四词。同一类别的单位可以互相换算，跨类别没有换算。
type UnitCategory string

const (
	UnitCategoryWeight UnitCategory = "WEIGHT"
	UnitCategoryLength UnitCategory = "LENGTH"
	UnitCategoryVolume UnitCategory = "VOLUME"
	UnitCategoryCount  UnitCategory = "COUNT"
)

// UnitCategories 按固定顺序列出封闭四词。
func UnitCategories() []UnitCategory {
	return []UnitCategory{UnitCategoryWeight, UnitCategoryLength, UnitCategoryVolume, UnitCategoryCount}
}

// Valid 判断是不是封闭四词之一。
func (category UnitCategory) Valid() bool {
	for _, known := range UnitCategories() {
		if category == known {
			return true
		}
	}
	return false
}

// UnitInfo 是计量单位目录的一行。FactorToBase 是“1 个本单位等于多少个基准单位”的精确十进制文本
// （非指数写法、无尾零，基准单位自己是 "1"），文本而非浮点：0.45359237 这类定义值不能经二进制浮点走一圈。
type UnitInfo struct {
	Code         string
	NameZh       string
	Category     UnitCategory
	BaseUnit     string
	FactorToBase string
	// NameEn 与 Symbol 是英文名与通行的符号（kg、lb、m³）：承运商的限重、面单与英文单据上写的是它们。
	NameEn string
	Symbol string
	// CommonCode 是联合国 UN/ECE 第 20 号建议书的单位代码（KGM、LBR、MTQ）：报关报文与电子发票用它不用本目录的码。
	// 同一个量的两种写法（M3 与 CBM、PCS 与 PIECE）共用一个。
	CommonCode string
}

// Factor 把 FactorToBase 解成精确有理数；每次交回新值，调用方可以随便改。
func (unit UnitInfo) Factor() *big.Rat {
	factor, ok := new(big.Rat).SetString(unit.FactorToBase)
	if !ok {
		// 目录是随码发布的常量，坏文本是编程错误，由目录完整性用例在构建期拦下，不留到运行时当业务错误答。
		panic(fmt.Sprintf("refdata: unit %s has a malformed factor %q", unit.Code, unit.FactorToBase))
	}
	return factor
}

// 各类别的基准单位：重量 KG、长度 CM、体积 M3、件数 PCS。基准是目录内部的换算枢纽，
// 不是哪个租户的计价口径——各类别里换算系数都是对它的定义值。
//
// 体积里的 CM3、IN3、FT3 是按长度单位立方得来的精确值（2.54³ cm³ = 16.387064 cm³，0.3048³ m³ = 0.028316846592 m³），
// 体积重换算里最常遇到。CBM 是 M3 的另一种写法，系数同为 1；PIECE 之于 PCS 同理。两对别名都留着，
// 因为 parcelpricing 里两种写法都在用，目录不替数据挑一个。
var unitFactors = []unitFactor{
	{"KG", "千克", UnitCategoryWeight, "KG", "1"},
	{"G", "克", UnitCategoryWeight, "KG", "0.001"},
	{"MG", "毫克", UnitCategoryWeight, "KG", "0.000001"},
	{"T", "吨", UnitCategoryWeight, "KG", "1000"},
	{"LB", "磅", UnitCategoryWeight, "KG", "0.45359237"},
	{"OZ", "盎司", UnitCategoryWeight, "KG", "0.028349523125"},

	{"CM", "厘米", UnitCategoryLength, "CM", "1"},
	{"MM", "毫米", UnitCategoryLength, "CM", "0.1"},
	{"M", "米", UnitCategoryLength, "CM", "100"},
	{"IN", "英寸", UnitCategoryLength, "CM", "2.54"},
	{"FT", "英尺", UnitCategoryLength, "CM", "30.48"},
	{"YD", "码", UnitCategoryLength, "CM", "91.44"},

	{"M3", "立方米", UnitCategoryVolume, "M3", "1"},
	{"CBM", "立方米（CBM 写法）", UnitCategoryVolume, "M3", "1"},
	{"L", "升", UnitCategoryVolume, "M3", "0.001"},
	{"ML", "毫升", UnitCategoryVolume, "M3", "0.000001"},
	{"CM3", "立方厘米", UnitCategoryVolume, "M3", "0.000001"},
	{"IN3", "立方英寸", UnitCategoryVolume, "M3", "0.000016387064"},
	{"FT3", "立方英尺", UnitCategoryVolume, "M3", "0.028316846592"},

	{"PCS", "件", UnitCategoryCount, "PCS", "1"},
	{"PIECE", "件（PIECE 写法）", UnitCategoryCount, "PCS", "1"},
	{"PR", "双（对）", UnitCategoryCount, "PCS", "2"},
	{"DZ", "打", UnitCategoryCount, "PCS", "12"},
}

// unitFactor 是换算那五格；英文名、符号与国际代码在 unitLabels。
type unitFactor struct {
	Code         string
	NameZh       string
	Category     UnitCategory
	BaseUnit     string
	FactorToBase string
}

type unitLabel struct {
	NameEn     string
	Symbol     string
	CommonCode string
}

// unitLabels 的英文名与国际代码照 UN/ECE 第 20 号建议书的代码表（2026-12 对着公开数据集核过）；符号取通行写法，
// 升与毫升用大写 L，免得与数字 1 混。件没有通行符号，取承运商单据上的缩写。
var unitLabels = map[string]unitLabel{
	"KG": {"Kilogram", "kg", "KGM"},
	"G":  {"Gram", "g", "GRM"},
	"MG": {"Milligram", "mg", "MGM"},
	"T":  {"Tonne (metric ton)", "t", "TNE"},
	"LB": {"Pound", "lb", "LBR"},
	"OZ": {"Ounce (avoirdupois)", "oz", "ONZ"},

	"CM": {"Centimetre", "cm", "CMT"},
	"MM": {"Millimetre", "mm", "MMT"},
	"M":  {"Metre", "m", "MTR"},
	"IN": {"Inch", "in", "INH"},
	"FT": {"Foot", "ft", "FOT"},
	"YD": {"Yard", "yd", "YRD"},

	"M3":  {"Cubic metre", "m³", "MTQ"},
	"CBM": {"Cubic metre", "m³", "MTQ"},
	"L":   {"Litre", "L", "LTR"},
	"ML":  {"Millilitre", "mL", "MLT"},
	"CM3": {"Cubic centimetre", "cm³", "CMQ"},
	"IN3": {"Cubic inch", "in³", "INQ"},
	"FT3": {"Cubic foot", "ft³", "FTQ"},

	"PCS":   {"Piece", "pcs", "H87"},
	"PIECE": {"Piece", "pcs", "H87"},
	"PR":    {"Pair", "pr", "PR"},
	"DZ":    {"Dozen", "doz", "DZN"},
}

func buildUnits() []UnitInfo {
	built := make([]UnitInfo, 0, len(unitFactors))
	for _, row := range unitFactors {
		label := unitLabels[row.Code]
		built = append(built, UnitInfo{
			Code: row.Code, NameZh: row.NameZh, Category: row.Category, BaseUnit: row.BaseUnit, FactorToBase: row.FactorToBase,
			NameEn: label.NameEn, Symbol: label.Symbol, CommonCode: label.CommonCode,
		})
	}
	return built
}

var (
	units     = buildUnits()
	unitIndex = indexOf(units, func(row UnitInfo) string { return row.Code })
)

// Unit 按码精确查一个计量单位，命中规则同 Country。
func Unit(code string) (UnitInfo, bool) {
	row, found := unitIndex[code]
	return row, found
}

// Units 按“类别在 UnitCategories 里的次序，类别内按基准单位在先、其余按码升序”交回全表的副本。
func Units() []UnitInfo {
	rank := make(map[UnitCategory]int, len(UnitCategories()))
	for position, category := range UnitCategories() {
		rank[category] = position
	}
	copied := append([]UnitInfo(nil), units...)
	sort.SliceStable(copied, func(left, right int) bool {
		a, b := copied[left], copied[right]
		if rank[a.Category] != rank[b.Category] {
			return rank[a.Category] < rank[b.Category]
		}
		aBase, bBase := a.Code == a.BaseUnit, b.Code == b.BaseUnit
		if aBase != bBase {
			return aBase
		}
		return a.Code < b.Code
	})
	return copied
}

// SearchUnits 按码、中英文名称、符号或国际代码检索（不分大小写、子串匹配），category 非空时再按类别过滤。规则同 SearchCountries。
func SearchUnits(query string, category UnitCategory) []UnitInfo {
	needle := normalizedQuery(query)
	matched := make([]UnitInfo, 0, len(units))
	for _, row := range Units() {
		if category != "" && row.Category != category {
			continue
		}
		if matchesAny(needle, row.Code, row.NameZh, row.NameEn, row.Symbol, row.CommonCode) {
			matched = append(matched, row)
		}
	}
	return matched
}

var (
	// ErrUnknownUnit：单位码不在目录里。
	ErrUnknownUnit = errors.New("refdata: unknown unit")
	// ErrUnitCategoryMismatch：两个单位不同类别，没有换算（千克换不成厘米）。
	ErrUnitCategoryMismatch = errors.New("refdata: units belong to different categories")
	// ErrNilValue：Convert 收到空的量。调用方传 nil 是编程错误，但目录挡在计价评价的路上，
	// 评价是纯函数、不该因一个空指针 panic——报错让调用方按它的业务格去答。
	ErrNilValue = errors.New("refdata: value to convert is nil")
)

// Convert 把 value 个 from 换成以 to 计的量，结果是精确有理数：不取整、不截断、不经浮点。
// 商可能是无限小数（1 千克折多少磅），所以交回的是有理数而不是定标十进制——要落成某个小数位的十进制文本，
// 由调用方在它自己的业务位置上取整一次（那是它的业务决定，目录不替它做）。输入的 value 不被修改。
//
// 计价评价的重量与长度换算、清关毛重差异门禁的重量换算是它的调用方；体积、件数单位尚无调用方。
func Convert(value *big.Rat, from, to string) (*big.Rat, error) {
	if value == nil {
		return nil, ErrNilValue
	}
	source, found := Unit(from)
	if !found {
		return nil, fmt.Errorf("%w: %q", ErrUnknownUnit, from)
	}
	target, found := Unit(to)
	if !found {
		return nil, fmt.Errorf("%w: %q", ErrUnknownUnit, to)
	}
	if source.Category != target.Category {
		return nil, fmt.Errorf("%w: %s is %s, %s is %s", ErrUnitCategoryMismatch,
			source.Code, strings.ToLower(string(source.Category)), target.Code, strings.ToLower(string(target.Category)))
	}
	inBase := new(big.Rat).Mul(value, source.Factor())
	return inBase.Quo(inBase, target.Factor()), nil
}
