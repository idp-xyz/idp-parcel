package docnumber

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
)

// 起始流水的上下限。上限取十二位：与比形状时看的最长流水位数（overlapMaxDigits）同一个量级，再大的起始流水渲染出的
// 号已经没有哪类单据用得上，多半是多敲了几位。
const (
	MinStartSequence int64 = 1
	MaxStartSequence int64 = 999_999_999_999
)

// ErrStartSequenceOutOfRange 表示起始流水不在 MinStartSequence 到 MaxStartSequence 之间。
var ErrStartSequenceOutOfRange = errors.New("document numbering: start sequence is out of range")

// normalizedStart 把没给起始流水读成从 1 数起：载荷里这一格可以不写，库里旧行也没有它。
func normalizedStart(start int64) int64 {
	if start < MinStartSequence {
		return MinStartSequence
	}
	return start
}

// SeriesKey 指一条号段在一个周期里的那一行：租户、类型、号段与周期。号段是规则用到的部件取值拼成的（seriesOf），
// 规则不分号段时为空串；周期键出自平台模板的 PeriodKey，不分周期时为空串。
type SeriesKey struct {
	Tenant string
	Type   TypeCode
	Series string
	Period string
}

// SeriesUsage 是一条号段在一个周期里用到了哪儿。LastNumber 为空表示这一行是从升级前的序列表带过来的，
// 那时还没记下号码。
type SeriesUsage struct {
	Type         TypeCode
	Series       string
	Period       string
	LastSequence int64
	LastNumber   string
	LastIssuedAt time.Time
}

// SeriesLedger 是号段用量册的存储端口。它记两件事：每条号段每个周期的流水比平台序列多出的偏移（起始流水靠它），
// 与这条号段上一次出的流水和号码（页面上「用到哪儿了」靠它）。
//
// 起始流水不去改平台的序列表：平台序列只管从 1 起逐一递增，本册在它之上加一个只增不减的偏移。同一条号段的并发
// 取号由平台序列那一行的行锁串行化，本册的写排在它后面，所以流水随平台序列严格递增，不会出重号。
type SeriesLedger interface {
	// AdvanceSeries 把平台序列刚分出的值 allocated 换成这条号段的流水并记下：不到起始流水就跳到起始流水，
	// 已经超过就接着数。偏移只增不减——起始流水后来调低，已出的流水不回头。
	AdvanceSeries(ctx context.Context, key SeriesKey, allocated, startSequence int64, at time.Time) (sequence int64, err error)
	// RecordIssuedNumber 记下这条号段刚出的号。只在号确定随单落库时调，被跳过的流水不记号。
	RecordIssuedNumber(ctx context.Context, key SeriesKey, number string) error
	// RecentSeriesUsage 交回该租户每类单据最近用过的至多 perType 行，同一类里最近的在前。
	RecentSeriesUsage(ctx context.Context, tenant string, perType int) ([]SeriesUsage, error)
}

// seriesSeparator 隔开号段键里的各个部件，也隔开序列键里的租户与号段。取单元分隔符：它是控制字符，
// cleanContextValue 会把取值里的它去掉，所以不会与取值混在一起。
const seriesSeparator = "\x1f"

// cleanContextValue 去掉部件取值里的空白与控制字符。各上下文的代码逐字保存、不拒空格，而单据号里不能有空白
// （usableNumber）；去掉它们而不是拒开立——网点代码里多一个空格不该让这个网点开不出单。
func cleanContextValue(value string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return -1
		}
		return r
	}, value)
}

// contextValuesFor 取出模板用到的部件的取值并核对请求：声明之外的部件不许交；模板用到的部件交不出取值就失败，不出
// 一个少一段的号。只核用到的：规则没写进号里的部件，哪一次开立恰好没有它，不该拦住这一次开立。
func contextValuesFor(declaration TypeDeclaration, used []ContextToken, supplied map[ContextToken]string) (map[ContextToken]string, error) {
	for token := range supplied {
		if !declaration.Supplies(token) {
			return nil, fmt.Errorf("%w: %s does not declare context value %q", ErrInvalidIssueRequest, declaration.Code, token)
		}
	}
	values := map[ContextToken]string{}
	for _, token := range used {
		value := cleanContextValue(supplied[token])
		if value == "" {
			return nil, fmt.Errorf("%w: the rule of %s uses {%s} but the issuer supplied no value for it", ErrInvalidIssueRequest, declaration.Code, token)
		}
		values[token] = value
	}
	return values, nil
}

// seriesOf 把模板用到的部件取值拼成号段键：按 contextTokens 的顺序写成 `部件=取值`，以 seriesSeparator 相连。模板
// 没用到任何部件时是空串——全租户一条号段，序列键与升级前相同，流水接着数。
//
// 号段只看模板用到的部件，不看声明了哪些：规则只写了 `{site}` 就只按网点分，同一网点不同货主共用一条流水。号里
// 没有的东西不参与分号段，否则两条号段会渲染出同一个号。
func seriesOf(used []ContextToken, values map[ContextToken]string) string {
	parts := make([]string, 0, len(used))
	for _, token := range contextTokens {
		for _, candidate := range used {
			if candidate == token {
				parts = append(parts, string(token)+"="+values[token])
			}
		}
	}
	return strings.Join(parts, seriesSeparator)
}

// sequenceScope 是交给平台序列的作用域：不分号段时就是租户，分号段时在租户后接上号段键。
func sequenceScope(tenant, series string) string {
	if series == "" {
		return tenant
	}
	return tenant + seriesSeparator + series
}

// SeriesValue 是号段键里的一个部件与它的取值。
type SeriesValue struct {
	Token ContextToken
	Value string
}

// SeriesValues 把号段键拆回各部件的取值，页面据此写出「网点 SZX01」。空串交回空。
func SeriesValues(series string) []SeriesValue {
	if series == "" {
		return nil
	}
	var values []SeriesValue
	for _, part := range strings.Split(series, seriesSeparator) {
		token, value, _ := strings.Cut(part, "=")
		values = append(values, SeriesValue{Token: ContextToken(token), Value: value})
	}
	return values
}
