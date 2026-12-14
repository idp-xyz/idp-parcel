package docnumber

import (
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"go.idp.xyz/idp-platform-go/numbering"
)

// 模板检查的拒因。登记口按它们给出各自的答复码，页面据此说人话；默认模板撞上它们是装配期的编程错误。
var (
	// ErrTemplateUnparseable：平台 Parse 不收（未知令牌等），或模板为空。
	ErrTemplateUnparseable = errors.New("document numbering: template cannot be parsed")
	// ErrTemplateWithoutSequence：模板没有流水令牌（ADR-0355 决定五：只有随机数或没有流水的模板拒登）。
	ErrTemplateWithoutSequence = errors.New("document numbering: template has no sequence token")
	// ErrTemplateNeedsUnsuppliedValue：模板用了这类单据的开立方交不出取值的部件（见 checkTemplate）。
	ErrTemplateNeedsUnsuppliedValue = errors.New("document numbering: template uses a value the assignment cannot supply")
	// ErrCheckDigitIncomplete：校验位只给了一半——模板有 `{check}` 而这一版没选算法，或选了算法而模板里没有 `{check}`。
	ErrCheckDigitIncomplete = errors.New("document numbering: the check digit token and the check algorithm must come together")
	// ErrCheckAlgorithmNotRecognized：给的不是本包认的校验位算法。
	ErrCheckAlgorithmNotRecognized = errors.New("document numbering: check algorithm is not recognized")
	// ErrTemplateUnrenderable：模板渲染不出一个可用的号——渲染出错、过长，或含空白与控制字符。
	ErrTemplateUnrenderable = errors.New("document numbering: template does not render a usable number")
	// ErrTemplateRepeatsAcrossPeriods：模板在两个不同的重置周期能渲染出同一个号。流水每个周期从 1 重数，缺了比重置
	// 周期更粗的日期部件（按月重置却不带年、按日重置却不带月或年），下一周期就会撞上一周期已出的号，而 ADR-0355
	// 决定八的跳号只为吸收换格式之前的旧号，不为一份模板自己跟自己撞。
	ErrTemplateRepeatsAcrossPeriods = errors.New("document numbering: template renders the same number in different reset periods")
)

// maxTemplateLength 与 maxNumberLength 是产品策略的上限：单据号要进条码、表格主列与客户系统的录入框，默认
// 模板最长的一份渲染出十几个字符；四十个字符已是它的两倍多，再长多半是模板写错了（例如 `{seq:100}`）。上限挡的
// 是错写，不是租户的格式偏好。
const (
	maxTemplateLength = 64
	maxNumberLength   = 40
)

// probeInstant 是检查模板时的渲染时刻。取哪一刻都行，只要固定：检查判的是模板用了哪些令牌，不是某天的号。
var probeInstant = time.Date(2026, time.November, 2, 10, 30, 45, 0, time.UTC)

// CheckAlgorithm 是一版规则带的校验位算法。算法不在模板里：平台文法的 `{check}` 只占位，用哪种算法由渲染时交进去，
// 所以它与模板、起始流水一起记在规则版本上。
type CheckAlgorithm string

const (
	// CheckNone：不带校验位。
	CheckNone CheckAlgorithm = "NONE"
	// CheckMod10：GS1 的模 10（自右向左 3、1 交替加权），箱唛与条码常用。
	CheckMod10 CheckAlgorithm = "MOD10"
	// CheckLuhn：Luhn 模 10，银行卡号那一种。
	CheckLuhn CheckAlgorithm = "LUHN"
	// CheckMod11：模 11（权重 2 到 7 循环），余 10 时校验位写 X。
	CheckMod11 CheckAlgorithm = "MOD11"
)

// normalizedCheck 把没给算法读成不带校验位：载荷里这一格可以不写，库里旧行也没有它。
func normalizedCheck(algorithm CheckAlgorithm) CheckAlgorithm {
	if algorithm == "" {
		return CheckNone
	}
	return algorithm
}

func (algorithm CheckAlgorithm) platform() (numbering.CheckAlgo, bool) {
	switch normalizedCheck(algorithm) {
	case CheckNone:
		return numbering.CheckNone, true
	case CheckMod10:
		return numbering.CheckMod10, true
	case CheckLuhn:
		return numbering.CheckLuhn, true
	case CheckMod11:
		return numbering.CheckMod11, true
	}
	return "", false
}

// sampleContextValues 是检查、样例与预览里各部件的占位取值。检查与预览不读任何业务数据，拿不到真的网点或客户代码；
// 占位写成一眼看得出是占位的代码，长度取常见代码的长度，过长检查因此按一个现实的号长来判。
var sampleContextValues = map[ContextToken]string{
	ContextLegalEntity: "LE01",
	ContextSite:        "SITE01",
	ContextOwner:       "CUST01",
}

// SampleContextValue 交回样例号里某个部件的占位取值，页面据此说明样例里哪一段开立时会换掉。
func SampleContextValue(token ContextToken) string {
	return sampleContextValues[token]
}

type checkedTemplate struct {
	template *numbering.Template
	code     TypeCode
	// scrambled 为真表示模板用了加扰流水（`{seqx}` 一族），渲染要租户的加扰密钥。
	scrambled bool
	// check 是这一版的校验位算法；模板没有 `{check}` 时是 CheckNone。
	check CheckAlgorithm
	// context 是模板用到的随开立方取值的部件，按 contextTokens 的顺序。
	context []ContextToken
}

// render 渲染一个号。加扰键照平台入口 `Assigner.Assign` 的拼法——密钥、租户、类型代码以竖线相连（ADR-0355 越权
// 风险点 1）：拼法不同，同一模板在本仓与平台入口会出不同的加扰号，日后改用平台入口时号就对不上了。平台在渲染时
// 再把周期键接上，本仓不另接。values 只取模板用到的部件，别的不交给平台。
func (checked checkedTemplate) render(tenant, secret string, values map[ContextToken]string, seq int64, at time.Time, randDigits func(int) (string, error)) (string, error) {
	context := map[string]string{"type": string(checked.code)}
	for _, token := range checked.context {
		context[string(token)] = values[token]
	}
	algorithm, _ := checked.check.platform()
	return checked.template.Render(numbering.RenderInput{
		Seq:         seq,
		At:          at,
		Context:     context,
		CheckAlgo:   algorithm,
		ScrambleKey: secret + "|" + tenant + "|" + string(checked.code),
		RandDigits:  randDigits,
	})
}

// sample 按占位取值渲染：检查、样例与预览都用它。
func (checked checkedTemplate) sample(tenant, secret string, seq int64, at time.Time, randDigits func(int) (string, error)) (string, error) {
	return checked.render(tenant, secret, sampleContextValues, seq, at, randDigits)
}

// checkTemplate 判一份模板连同它的校验位算法能不能交给取号编排：平台 Parse 收它、含流水令牌、只用这类单据的开立方
// 交得出取值的部件、校验位的占位与算法成对、渲染出的号可用。
//
// 用了哪些令牌只经平台公开的 Render 观察，不在本仓另写一份令牌文法——文法只在平台库一处（ADR-0355 决定四），
// 本仓再写一份就会在平台加令牌那天悄悄分叉。观察法：同一份输入只改一项再渲染一次，输出变了就是用到了那一项。
//
// 随开立方取值的部件（`{le}` `{site}` `{owner}` `{region}`）只收类型声明里有的：声明之外的开立时没有取值，渲染出来
// 是空串，号就少了一段而没人察觉。`{type}` 不在此列，编排照平台入口把类型代码交进去。
func checkTemplate(declaration TypeDeclaration, raw string, check CheckAlgorithm) (checkedTemplate, error) {
	code := declaration.Code
	if strings.TrimSpace(raw) == "" {
		return checkedTemplate{}, fmt.Errorf("%w: template is blank", ErrTemplateUnparseable)
	}
	if utf8.RuneCountInString(raw) > maxTemplateLength {
		return checkedTemplate{}, fmt.Errorf("%w: template is longer than %d characters", ErrTemplateUnrenderable, maxTemplateLength)
	}
	check = normalizedCheck(check)
	if _, known := check.platform(); !known {
		return checkedTemplate{}, fmt.Errorf("%w: %q", ErrCheckAlgorithmNotRecognized, check)
	}
	template, err := numbering.Parse(raw)
	if err != nil {
		return checkedTemplate{}, fmt.Errorf("%w: %v", ErrTemplateUnparseable, err)
	}
	if !template.HasSequence() {
		return checkedTemplate{}, ErrTemplateWithoutSequence
	}

	base := probeInput(code)
	plain, err := template.Render(base)
	if err != nil {
		return checkedTemplate{}, fmt.Errorf("%w: %v", ErrTemplateUnrenderable, err)
	}

	// 哨兵不用 NUL：平台渲染 `{check}` 时拿 NUL 作占位、渲染完把 NUL 全换掉，NUL 哨兵会被一并抹掉。
	checked := checkedTemplate{template: template, code: code, check: check}
	for _, token := range []string{string(ContextLegalEntity), string(ContextSite), string(ContextOwner), "region"} {
		withValue := base
		withValue.Context = map[string]string{"type": string(code), token: "\x01"}
		rendered, err := template.Render(withValue)
		if err == nil && rendered == plain {
			continue
		}
		if !declaration.Supplies(ContextToken(token)) {
			return checkedTemplate{}, fmt.Errorf("%w: {%s} is not supplied when a %s is issued", ErrTemplateNeedsUnsuppliedValue, token, code)
		}
		checked.context = append(checked.context, ContextToken(token))
	}
	withCheck := base
	withCheck.CheckAlgo = numbering.CheckMod10
	rendered, err := template.Render(withCheck)
	usesCheck := err != nil || rendered != plain
	if usesCheck != (check != CheckNone) {
		return checkedTemplate{}, ErrCheckDigitIncomplete
	}

	sample, err := checked.sample("probe", "probe-0", base.Seq, base.At, zeroDigits)
	if err != nil {
		return checkedTemplate{}, fmt.Errorf("%w: %v", ErrTemplateUnrenderable, err)
	}
	if err := usableNumber(sample); err != nil {
		return checkedTemplate{}, err
	}

	// 加扰：换几把键各渲染一次，任一次与原输出不同就是用了加扰。只换一把会在窄域上碰巧相同（`{seqx:1}` 的域只有
	// 十个值），所以多换几把；不用加扰的模板对键完全不敏感，换多少把都不变。
	for _, key := range []string{"probe-1", "probe-2", "probe-3", "probe-4", "probe-5", "probe-6", "probe-7", "probe-8"} {
		withKey := base
		withKey.ScrambleKey = key
		rendered, err := template.Render(withKey)
		if err != nil {
			return checkedTemplate{}, fmt.Errorf("%w: %v", ErrTemplateUnrenderable, err)
		}
		if rendered != plain {
			checked.scrambled = true
			break
		}
	}
	if err := refuseRepeatsAcrossPeriods(checked); err != nil {
		return checkedTemplate{}, err
	}
	return checked, nil
}

// periodProbeInstants 是查跨周期自撞时比的几个时刻：检查时刻本身，与它隔一天、一个月、一个季度、一年的同一时刻。
// 同日不同月、同月不同年，正是缺月、缺年的模板渲染得一样的那几对。
var periodProbeInstants = []time.Time{
	probeInstant,
	probeInstant.AddDate(0, 0, 1),
	probeInstant.AddDate(0, 1, 0),
	probeInstant.AddDate(0, 3, 0),
	probeInstant.AddDate(1, 0, 0),
}

// refuseRepeatsAcrossPeriods 拒在两个不同重置周期能出同一个号的模板。
//
// 用观察式而不是数令牌：在上面几个时刻各按位比形状的方法（shapesOf）渲染，凡两个时刻落在不同周期、而两边的号
// 形状逐位相交，即流水重数之后可能撞上一周期的号。理由同 checkTemplate——令牌文法只在平台库一处；而且它判的正是
// 要防的那件事本身：数令牌说得出「缺年」，说不出「加扰流水按周期换了键，十一月的号仍可能撞上去年十一月」，按形状
// 比两样都看得见。不分周期的模板（只有流水）周期键恒为空串，序列从不重数，不在此列。
func refuseRepeatsAcrossPeriods(checked checkedTemplate) error {
	template := checked.template
	shapes := make([][]segmentShape, len(periodProbeInstants))
	for index, at := range periodProbeInstants {
		probed, err := shapesOf(checked, "probe", at)
		if err != nil {
			return fmt.Errorf("%w: %v", ErrTemplateUnrenderable, err)
		}
		shapes[index] = probed
	}
	for left := range periodProbeInstants {
		for right := left + 1; right < len(periodProbeInstants); right++ {
			leftPeriod, rightPeriod := template.PeriodKey(periodProbeInstants[left]), template.PeriodKey(periodProbeInstants[right])
			if leftPeriod == rightPeriod {
				continue
			}
			if shapesMeet(shapes[left], shapes[right], false) {
				return fmt.Errorf("%w：流水每个周期从 1 重数，而这份模板在 %s 与 %s 两个周期能渲染出同一个号——它缺了比重置周期更粗的日期部件（例如按月重置却不带年，按日重置却不带月）",
					ErrTemplateRepeatsAcrossPeriods, leftPeriod, rightPeriod)
			}
		}
	}
	return nil
}

func probeInput(code TypeCode) numbering.RenderInput {
	return numbering.RenderInput{
		Seq:         1,
		At:          probeInstant,
		Context:     map[string]string{"type": string(code)},
		ScrambleKey: "probe-0",
		RandDigits:  zeroDigits,
	}
}

// zeroDigits 让 `{rand}` 在检查与预览里确定：随机段只示位数，不该让两次渲染因它而不同。
func zeroDigits(width int) (string, error) {
	return strings.Repeat("0", width), nil
}

func usableNumber(number string) error {
	if number == "" {
		return fmt.Errorf("%w: renders an empty number", ErrTemplateUnrenderable)
	}
	if utf8.RuneCountInString(number) > maxNumberLength {
		return fmt.Errorf("%w: renders longer than %d characters", ErrTemplateUnrenderable, maxNumberLength)
	}
	for _, r := range number {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == utf8.RuneError {
			return fmt.Errorf("%w: renders whitespace or control characters", ErrTemplateUnrenderable)
		}
	}
	return nil
}

// ResetPeriod 是模板推出的流水重置周期。
type ResetPeriod string

const (
	ResetDaily      ResetPeriod = "DAILY"
	ResetMonthly    ResetPeriod = "MONTHLY"
	ResetQuarterly  ResetPeriod = "QUARTERLY"
	ResetYearly     ResetPeriod = "YEARLY"
	ResetContinuous ResetPeriod = "CONTINUOUS"
)

func resetPeriodOf(template *numbering.Template) ResetPeriod {
	switch template.Granularity() {
	case numbering.Daily:
		return ResetDaily
	case numbering.Monthly:
		return ResetMonthly
	case numbering.Quarterly:
		return ResetQuarterly
	case numbering.Yearly:
		return ResetYearly
	default:
		return ResetContinuous
	}
}
