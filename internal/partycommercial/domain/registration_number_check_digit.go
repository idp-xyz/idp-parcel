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
	// RegistrationNumberCheckDigitFIBusinessID 是芬兰企业识别号（Y-tunnus，写作 NNNNNNN-T）的校验位（芬兰税务局
	// 《企业识别号与个人识别号校验位的核算》）：7 位序号从左到右乘 7、9、10、5、8、4、2 求和，对 11 取余——余 0
	// 校验位为 0，余 1 的号不使用，其余为 11 减余数。
	RegistrationNumberCheckDigitFIBusinessID
	// RegistrationNumberCheckDigitISO7064Mod1110 是 ISO 7064 的「MOD 11,10」混合校验：整个号都是数字，最右一位是
	// 校验位。克罗地亚的主体登记号 MBS 与个人识别号 OIB 用它（《法院登记册登记办法细则》与《OIB 细则》点名这一标准）。
	RegistrationNumberCheckDigitISO7064Mod1110
	// RegistrationNumberCheckDigitSIRegistrationNumber 是斯洛文尼亚主体登记号（matična številka）的校验位（《斯洛文尼亚
	// 商业登记册的管理与维护条例》第 11 条）：6 位序号从左到右乘 7、6、5、4、3、2 求和，对 11 取余，第 7 位是 11 减余数
	// ——余 1 时为 0，余 0 的序号不发。号写 7 位，或 7 位之后再带 3 位标主体各部分的后缀。
	RegistrationNumberCheckDigitSIRegistrationNumber
)

func (checkDigit RegistrationNumberCheckDigit) String() string {
	switch checkDigit {
	case RegistrationNumberCheckDigitCNUnifiedSocialCredit:
		return "CN_UNIFIED_SOCIAL_CREDIT"
	case RegistrationNumberCheckDigitJPCorporateNumber:
		return "JP_CORPORATE_NUMBER"
	case RegistrationNumberCheckDigitLuhn:
		return "LUHN"
	case RegistrationNumberCheckDigitFIBusinessID:
		return "FI_BUSINESS_ID"
	case RegistrationNumberCheckDigitISO7064Mod1110:
		return "ISO_7064_MOD_11_10"
	case RegistrationNumberCheckDigitSIRegistrationNumber:
		return "SI_REGISTRATION_NUMBER"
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
	case RegistrationNumberCheckDigitFIBusinessID:
		return finlandBusinessIDCheckPasses(text)
	case RegistrationNumberCheckDigitISO7064Mod1110:
		return iso7064Mod1110CheckPasses(text)
	case RegistrationNumberCheckDigitSIRegistrationNumber:
		return sloveniaRegistrationNumberCheckPasses(text)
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

var finlandBusinessIDWeights = [7]int{7, 9, 10, 5, 8, 4, 2}

func finlandBusinessIDCheckPasses(text string) bool {
	if len(text) != len(finlandBusinessIDWeights)+2 || text[len(finlandBusinessIDWeights)] != '-' {
		return false
	}
	sum := 0
	for position, weight := range finlandBusinessIDWeights {
		digit := text[position]
		if digit < '0' || digit > '9' {
			return false
		}
		sum += int(digit-'0') * weight
	}
	check := text[len(text)-1]
	if check < '0' || check > '9' {
		return false
	}
	remainder := sum % 11
	if remainder == 1 {
		// 余 1 时 11 − 1 = 10 不是一位数字，这样的序号不发。
		return false
	}
	want := 0
	if remainder > 1 {
		want = 11 - remainder
	}
	return int(check-'0') == want
}

func iso7064Mod1110CheckPasses(text string) bool {
	if len(text) < 2 {
		return false
	}
	product := 10
	for position := 0; position < len(text); position++ {
		digit := text[position]
		if digit < '0' || digit > '9' {
			return false
		}
		if position == len(text)-1 {
			return int(digit-'0') == (11-product)%10
		}
		sum := (int(digit-'0') + product) % 10
		if sum == 0 {
			sum = 10
		}
		product = sum * 2 % 11
	}
	return false
}

var sloveniaRegistrationNumberWeights = [6]int{7, 6, 5, 4, 3, 2}

func sloveniaRegistrationNumberCheckPasses(text string) bool {
	if len(text) != 7 && len(text) != 10 {
		return false
	}
	sum := 0
	for position, weight := range sloveniaRegistrationNumberWeights {
		digit := text[position]
		if digit < '0' || digit > '9' {
			return false
		}
		sum += int(digit-'0') * weight
	}
	check := text[len(sloveniaRegistrationNumberWeights)]
	if check < '0' || check > '9' {
		return false
	}
	remainder := sum % 11
	if remainder == 0 {
		return false
	}
	return int(check-'0') == (11-remainder)%10
}
