package domain

import "strings"

// RegistrationNumberCheckDigit 点名一个注册号类型用哪种校验位算法，零值即不核对校验位。
//
// 算法是产品内置的封闭集：每一种都对着公开的编码规则实现并带已知答案的测试，租户登记类型时只点名、不能自带
// 算法——格式正文可以是租户登进来的内容（一条 RE2 正则，线性时间），算法不行。格式只管「长得像不像」，抄错一位
// 的号照样合格式；校验位拦的正是这一类错。目录在格式合格之后才算校验位，所以各算法遇到自己认不得的形状只答
// 不合格，不必自己再判一遍格式。
type RegistrationNumberCheckDigit uint8

const (
	// RegistrationNumberCheckDigitNone 是不核对校验位。
	RegistrationNumberCheckDigitNone RegistrationNumberCheckDigit = iota
	// RegistrationNumberCheckDigitCNUnifiedSocialCredit 是统一社会信用代码的校验码（GB 32100-2015）：
	// 前 17 位按各自的加权因子求和，对 31 取模，第 18 位是 31 减余数在代码字符集里对应的那个字符。
	RegistrationNumberCheckDigitCNUnifiedSocialCredit
	// RegistrationNumberCheckDigitJPCorporateNumber 是日本法人番号的检查数字（国税厅「法人番号の指定等に関する省令」）：
	// 13 位里最左一位是检查数字，其余 12 位从右往左数，奇数位乘 1、偶数位乘 2 求和，9 减去和对 9 的余数。
	RegistrationNumberCheckDigitJPCorporateNumber
	// RegistrationNumberCheckDigitLuhn 是卢恩算法（ISO/IEC 7812-1 附录 B）：整个号都是数字，最右一位是校验位。
	// 法国 SIREN / SIRET、瑞典组织号等一批登记号用它。
	RegistrationNumberCheckDigitLuhn
)

func (checkDigit RegistrationNumberCheckDigit) String() string {
	switch checkDigit {
	case RegistrationNumberCheckDigitCNUnifiedSocialCredit:
		return "CN_UNIFIED_SOCIAL_CREDIT"
	case RegistrationNumberCheckDigitJPCorporateNumber:
		return "JP_CORPORATE_NUMBER"
	case RegistrationNumberCheckDigitLuhn:
		return "LUHN"
	default:
		return ""
	}
}

func (checkDigit RegistrationNumberCheckDigit) valid() bool {
	return checkDigit == RegistrationNumberCheckDigitNone || checkDigit.String() != ""
}

// RegistrationNumberCheckDigitNamed 把原词反查回封闭集。空串是「不核对」，认；集外的不认。
func RegistrationNumberCheckDigitNamed(name string) (RegistrationNumberCheckDigit, bool) {
	if name == "" {
		return RegistrationNumberCheckDigitNone, true
	}
	return closedCodeNamed(RegistrationNumberCheckDigit.valid, RegistrationNumberCheckDigit.String, name)
}

func (checkDigit RegistrationNumberCheckDigit) passes(number RegistrationNumber) bool {
	text := number.String()
	switch checkDigit {
	case RegistrationNumberCheckDigitNone:
		return true
	case RegistrationNumberCheckDigitCNUnifiedSocialCredit:
		return unifiedSocialCreditCheckPasses(text)
	case RegistrationNumberCheckDigitJPCorporateNumber:
		return japanCorporateNumberCheckPasses(text)
	case RegistrationNumberCheckDigitLuhn:
		return luhnCheckPasses(text)
	default:
		return false
	}
}

// unifiedSocialCreditCharset 是统一社会信用代码的代码字符集：数字加不含 I、O、Z、S、V 的大写字母，字符的序号即它的值。
const unifiedSocialCreditCharset = "0123456789ABCDEFGHJKLMNPQRTUWXY"

// unifiedSocialCreditWeights 是前 17 位各自的加权因子，即 3 的 (位序 − 1) 次方对 31 取模。
var unifiedSocialCreditWeights = [17]int{1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28}

func unifiedSocialCreditCheckPasses(text string) bool {
	if len(text) != len(unifiedSocialCreditWeights)+1 {
		return false
	}
	sum := 0
	for position, weight := range unifiedSocialCreditWeights {
		value := strings.IndexByte(unifiedSocialCreditCharset, text[position])
		if value < 0 {
			return false
		}
		sum += value * weight
	}
	// 余数为 0 时 31 − 0 = 31 不在字符集里，规则取 0。
	want := (31 - sum%31) % 31
	return text[len(text)-1] == unifiedSocialCreditCharset[want]
}

func japanCorporateNumberCheckPasses(text string) bool {
	if len(text) != 13 {
		return false
	}
	sum := 0
	for fromRight := 1; fromRight <= 12; fromRight++ {
		digit := text[13-fromRight]
		if digit < '0' || digit > '9' {
			return false
		}
		weight := 1
		if fromRight%2 == 0 {
			weight = 2
		}
		sum += int(digit-'0') * weight
	}
	return text[0] >= '0' && text[0] <= '9' && int(text[0]-'0') == 9-sum%9
}

func luhnCheckPasses(text string) bool {
	if len(text) < 2 {
		return false
	}
	sum := 0
	for fromRight := 0; fromRight < len(text); fromRight++ {
		digit := text[len(text)-1-fromRight]
		if digit < '0' || digit > '9' {
			return false
		}
		value := int(digit - '0')
		if fromRight%2 == 1 {
			value *= 2
			if value > 9 {
				value -= 9
			}
		}
		sum += value
	}
	return sum%10 == 0
}
