package docnumber

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// previewScrambleSecret 是样例号与预览里加扰流水用的键。样例只示号的形状，不用租户的真密钥：用真密钥渲染出的
// 样例就是某个周期第一个真号的加扰值，读口与预览口没理由把它交给每个有查阅读授予的人。
const previewScrambleSecret = "document-numbering-preview"

// usageRowsPerType 是读口每类单据交回的号段用量行数。按日重置的类型一天一行、分号段的一个网点一行，二十行够看
// 最近在用的那几条；更早的在单据列表里按号查。
const usageRowsPerType = 20

// ReaderDeps 是读口与预览口的依赖。
type ReaderDeps struct {
	Catalogue *Catalogue
	Book      RuleBook
	Series    SeriesLedger
	Secrets   ScrambleSecrets
	Clock     Clock
}

// Reader 答规则册的读与预览（ADR-0355 决定六）。两口都只读规则册与号段用量册，不占序列。
type Reader struct {
	catalogue *Catalogue
	book      RuleBook
	series    SeriesLedger
	secrets   ScrambleSecrets
	clock     Clock
}

func NewReader(deps ReaderDeps) (*Reader, error) {
	if deps.Catalogue == nil || deps.Book == nil || deps.Series == nil || deps.Secrets == nil || deps.Clock == nil {
		return nil, errors.New("document numbering: reader needs a catalogue, a rule book, a series ledger, scramble secrets and a clock")
	}
	return &Reader{catalogue: deps.Catalogue, book: deps.Book, series: deps.Series, secrets: deps.Secrets, clock: deps.Clock}, nil
}

// RegisterView 是一个租户此刻的规则册。
type RegisterView struct {
	Revision string
	Tenant   string
	At       time.Time
	// NumberingTimeZone 是此刻生效的单据编号时区；没有任何一版生效时为 nil，即「单据编号时区未配置」。
	NumberingTimeZone         *TimeZoneVersion
	NumberingTimeZoneVersions []TimeZoneVersion
	// ScrambleSecret 是加扰密钥此刻的状态：有没有、谁在什么时刻生成的。密钥本身不在视图里。
	ScrambleSecret ScrambleSecretStanding
	Types          []TypeView
}

// TypeView 是一类单据此刻的规则。
type TypeView struct {
	Declaration TypeDeclaration
	Source      RuleSource
	// Template 是此刻生效的模板原文。
	Template string
	// StartSequence 与 CheckAlgorithm 是此刻生效的规则的另外两格；用产品默认时是 1 与 CheckNone。
	StartSequence  int64
	CheckAlgorithm CheckAlgorithm
	// EffectiveVersion 是此刻生效的租户版本；用产品默认时为 nil。
	EffectiveVersion *RuleVersion
	ResetPeriod      ResetPeriod
	// Sample 是按生效规则与单据编号时区渲染的样例号，流水取起始流水——一个周期的第一个号，随开立方取值的部件用
	// 占位（SampleContextValue）；单据编号时区未配置时为空——没有时区就没有日期，拿 UTC 渲染一个样例等于在页面上
	// 替租户选了时区。开立方有业务时区的类型，样例按单据编号时区渲染，只示形状。
	Sample string
	// CurrentPeriod 是此刻按单据编号时区算的周期键，页面据此在 Usage 里认出「本期」那几行；单据编号时区未配置时
	// PeriodKnown 为假。开立方有业务时区的类型在周期交界的几个小时里，开立方的本期可能与它差一期。
	CurrentPeriod string
	PeriodKnown   bool
	// Usage 是这类单据最近用过的号段行，最近的在前。
	Usage []SeriesUsage
	// Versions 是该租户这一类的历次规则版本，按生效时刻排序。
	Versions []RuleVersion
}

// Read 答一个租户此刻的规则册：每类单据此刻生效的规则（租户版或产品默认）、日期所用时区与历次版本。
func (reader *Reader) Read(ctx context.Context, tenant string) (RegisterView, error) {
	if strings.TrimSpace(tenant) == "" {
		return RegisterView{}, errors.New("document numbering: read needs a tenant")
	}
	now := reader.clock.Now()
	view := RegisterView{Tenant: tenant, At: now}

	zones, err := reader.book.TimeZoneVersions(ctx, tenant)
	if err != nil {
		return RegisterView{}, fmt.Errorf("document numbering: read numbering time zones: %w", err)
	}
	view.NumberingTimeZoneVersions = zones
	zone, found, err := reader.book.EffectiveTimeZoneVersion(ctx, tenant, now)
	if err != nil {
		return RegisterView{}, fmt.Errorf("document numbering: read numbering time zone: %w", err)
	}
	var location *time.Location
	if found {
		view.NumberingTimeZone = &zone
		if location, err = loadTimeZone(zone.TimeZone); err != nil {
			return RegisterView{}, fmt.Errorf("document numbering: registered numbering time zone no longer loads: %w", err)
		}
	}

	if view.ScrambleSecret, err = reader.secrets.ScrambleSecretStanding(ctx, tenant); err != nil {
		return RegisterView{}, fmt.Errorf("document numbering: read scramble secret standing: %w", err)
	}

	versions, err := reader.book.RuleVersions(ctx, tenant)
	if err != nil {
		return RegisterView{}, fmt.Errorf("document numbering: read rule versions: %w", err)
	}
	view.Revision = revisionOf(versions, zones, now)
	byType := map[TypeCode][]RuleVersion{}
	for _, version := range versions {
		version.StartSequence, version.CheckAlgorithm = normalizedStart(version.StartSequence), normalizedCheck(version.CheckAlgorithm)
		byType[version.Type] = append(byType[version.Type], version)
	}
	usage, err := reader.series.RecentSeriesUsage(ctx, tenant, usageRowsPerType)
	if err != nil {
		return RegisterView{}, fmt.Errorf("document numbering: read series usage: %w", err)
	}
	usageByType := map[TypeCode][]SeriesUsage{}
	for _, row := range usage {
		usageByType[row.Type] = append(usageByType[row.Type], row)
	}

	for _, declaration := range reader.catalogue.Declarations() {
		rule, err := effectiveRuleOf(ctx, reader.catalogue, reader.book, tenant, declaration.Code, now)
		if err != nil {
			return RegisterView{}, err
		}
		typeView := TypeView{
			Declaration: declaration, Source: rule.Source, Template: rule.Template,
			StartSequence: rule.StartSequence, CheckAlgorithm: rule.Check,
			Versions: byType[declaration.Code], Usage: usageByType[declaration.Code],
		}
		if rule.Source == SourceTenantRule {
			effective, _ := latestEffective(typeView.Versions, now)
			typeView.EffectiveVersion = effective
		}
		checked, err := checkTemplate(declaration, rule.Template, rule.Check)
		if err != nil {
			return RegisterView{}, fmt.Errorf("document numbering: effective template of %s no longer passes the template check: %w", declaration.Code, err)
		}
		typeView.ResetPeriod = resetPeriodOf(checked.template)
		if location != nil {
			at := now.In(location)
			sample, err := checked.sample(tenant, previewScrambleSecret, rule.StartSequence, at, zeroDigits)
			if err != nil {
				return RegisterView{}, fmt.Errorf("document numbering: render sample of %s: %w", declaration.Code, err)
			}
			typeView.Sample = sample
			typeView.CurrentPeriod, typeView.PeriodKnown = checked.template.PeriodKey(at), true
		}
		view.Types = append(view.Types, typeView)
	}
	return view, nil
}

// latestEffective 在已排序的版本里找 at 时刻生效的那一版，与 RuleBook.EffectiveRuleVersion 同一判法。
func latestEffective(versions []RuleVersion, at time.Time) (*RuleVersion, bool) {
	var found *RuleVersion
	for index := range versions {
		if versions[index].Withdrawal == nil && !versions[index].EffectiveFrom.After(at) {
			found = &versions[index]
		}
	}
	return found, found != nil
}

// PreviewRequest 是一次预览：给定类型、模板、起始流水与校验位算法，渲染一个周期的第一个号。
type PreviewRequest struct {
	Tenant   string
	Type     TypeCode
	Template string
	// StartSequence 为零读成从 1 数起，CheckAlgorithm 为空读成不带校验位，同登记。
	StartSequence  int64
	CheckAlgorithm CheckAlgorithm
	// TimeZone 是预览用的 IANA 时区；空则取样例时刻有效的单据编号时区。
	TimeZone string
	// At 是样例时刻；零值取此刻。登记新规则带生效时刻时传它，样例就是生效那一刻的号。
	At time.Time
}

// PreviewOutcome 是预览的答案。
type PreviewOutcome string

const (
	// PreviewRendered：渲染出了样例。
	PreviewRendered PreviewOutcome = "PREVIEW_RENDERED"
	// PreviewRejected：这份模板（或给的时区）登记会被拒，拒因在 Preview.Rejection。
	PreviewRejected PreviewOutcome = "PREVIEW_REJECTED"
	// PreviewTimeZoneNotConfigured：模板可登，但没给时区、租户也没有单据编号时区，渲染不出带日期的样例。
	PreviewTimeZoneNotConfigured PreviewOutcome = "NUMBERING_TIME_ZONE_NOT_CONFIGURED"
)

// Preview 是预览的结果。
type Preview struct {
	Review  string
	Outcome PreviewOutcome
	// Rejection 是拒因哨兵（模板检查各格、ErrTypeNotDeclared、ErrStartSequenceOutOfRange、ErrScrambleSecretNotConfigured、
	// ErrTimeZoneNotRecognized）。
	Rejection   error
	Sample      string
	TimeZone    string
	At          time.Time
	ResetPeriod ResetPeriod
	// Overlaps 是这一类单据此前用过的模板里，与新模板可能渲染出同一个号的那几份（ADR-0355 决定八：登记新版时
	// 预览提示可能与已用号段重叠）。
	Overlaps []Overlap
	// Context 是模板用到的随开立方取值的部件；ContextRoom 是这些部件的取值合计最多能有几个字符，号才不超出长度
	// 上限。样例里顶着的是占位，真代码长短不一，超出的那一次开立取不到号（Assign），所以预览把余量说在前头。
	// 模板没用这类部件时两格都是零值。
	Context     []ContextToken
	ContextRoom int
}

// Overlap 指一份可能重叠的早先模板。EffectiveFrom 在产品默认上为零值。
type Overlap struct {
	Example       string
	Source        RuleSource
	Template      string
	EffectiveFrom time.Time
	// check 是那一版的校验位算法，比形状时照它渲染。
	check CheckAlgorithm
}

// Preview 按起始流水渲染一份模板，不读也不占序列，并提示与此前用过的模板可能重叠。
//
// 重叠是提示，不是判决：它报的是「在样例时刻，这两份模板按形状能出同一个号」（见 overlaps），不知道那个号是不是
// 真被用过（预览不读单据）。真撞上时由取号编排跳过（决定八），这里只让登记的人在换格式之前看见。
func (reader *Reader) Preview(ctx context.Context, request PreviewRequest) (Preview, error) {
	if strings.TrimSpace(request.Tenant) == "" {
		return Preview{}, errors.New("document numbering: preview needs a tenant")
	}
	declaration, declared := reader.catalogue.Declaration(request.Type)
	if !declared {
		return Preview{Outcome: PreviewRejected, Rejection: ErrTypeNotDeclared}, nil
	}
	if request.StartSequence < 0 || request.StartSequence > MaxStartSequence {
		return Preview{Outcome: PreviewRejected, Rejection: ErrStartSequenceOutOfRange}, nil
	}
	checked, err := checkTemplate(declaration, request.Template, request.CheckAlgorithm)
	if err != nil {
		return Preview{Outcome: PreviewRejected, Rejection: RejectionReason(err)}, nil
	}
	if checked.scrambled {
		standing, err := reader.secrets.ScrambleSecretStanding(ctx, request.Tenant)
		if err != nil {
			return Preview{}, fmt.Errorf("document numbering: read scramble secret standing: %w", err)
		}
		if !standing.Established {
			return Preview{Outcome: PreviewRejected, Rejection: ErrScrambleSecretNotConfigured}, nil
		}
	}
	preview := Preview{ResetPeriod: resetPeriodOf(checked.template)}

	at := request.At
	if at.IsZero() {
		at = reader.clock.Now()
	}
	location, zone, err := reader.previewTimeZone(ctx, request, at)
	switch {
	case errors.Is(err, ErrTimeZoneNotRecognized):
		return Preview{Outcome: PreviewRejected, Rejection: ErrTimeZoneNotRecognized}, nil
	case err != nil:
		return Preview{}, err
	case location == nil:
		preview.Outcome = PreviewTimeZoneNotConfigured
		return preview, nil
	}
	at = at.In(location)
	preview.TimeZone, preview.At = zone, at

	sample, err := checked.sample(request.Tenant, previewScrambleSecret, normalizedStart(request.StartSequence), at, zeroDigits)
	if err != nil {
		return Preview{}, fmt.Errorf("document numbering: render preview: %w", err)
	}
	preview.Outcome, preview.Sample = PreviewRendered, sample
	if len(checked.context) > 0 {
		placeholders := 0
		for _, token := range checked.context {
			placeholders += utf8.RuneCountInString(SampleContextValue(token))
		}
		preview.Context = append([]ContextToken(nil), checked.context...)
		preview.ContextRoom = maxNumberLength - (utf8.RuneCountInString(sample) - placeholders)
	}

	overlaps, err := reader.overlaps(ctx, request, declaration, checked, at)
	if err != nil {
		return Preview{}, err
	}
	preview.Overlaps = overlaps
	// 只对配置实际采用的时区签发核对值。模拟换算不构成登记依据。
	if request.TimeZone == "" {
		preview.Review = previewReview(request, preview)
	}
	return preview, nil
}

func (reader *Reader) previewTimeZone(ctx context.Context, request PreviewRequest, now time.Time) (*time.Location, string, error) {
	if request.TimeZone != "" {
		location, err := loadTimeZone(request.TimeZone)
		if err != nil {
			return nil, "", err
		}
		return location, request.TimeZone, nil
	}
	version, found, err := reader.book.EffectiveTimeZoneVersion(ctx, request.Tenant, now)
	if err != nil {
		return nil, "", fmt.Errorf("document numbering: read numbering time zone: %w", err)
	}
	if !found {
		return nil, "", nil
	}
	location, err := loadTimeZone(version.TimeZone)
	if err != nil {
		return nil, "", fmt.Errorf("document numbering: registered numbering time zone no longer loads: %w", err)
	}
	return location, version.TimeZone, nil
}

// overlaps 拿新模板与这一类此前用过的每一份模板（产品默认与该租户的历次版本）比。与新模板逐字相同的那份不报：
// 同一份模板共用同一条序列（序列键不含模板），流水只往前走，出不了重号。
//
// 不逐个流水渲染去碰：撞号常在十万量级的流水上才出现（按日改按月、日期段与流水段错位），逐个渲染到那里一次预览要
// 几十兆内存。改为按位比形状：每份模板按流水位数分段，每段渲染几个探针号，逐位取字符的上下界；两份模板有某两段
// 等长且每一位的区间都有交集，就可能出同一个号。按日与按月这种不同重置周期的模板，各自的流水从 1 数起，任意两段
// 都要比；重置周期相同的两份模板共用一条序列，同一位数段若逐个探针都渲染得一样，那一段两边是同一个函数，同号必
// 同流水，不会撞，跳过。加扰流水与随机段只有探针那几个取值，区间可能偏窄，宁可少报——撞上了取号编排照样跳过。
func (reader *Reader) overlaps(ctx context.Context, request PreviewRequest, declaration TypeDeclaration, candidate checkedTemplate, at time.Time) ([]Overlap, error) {
	earlier := []Overlap{{Source: SourceProductDefault, Template: declaration.DefaultTemplate, check: CheckNone}}
	versions, err := reader.book.RuleVersions(ctx, request.Tenant)
	if err != nil {
		return nil, fmt.Errorf("document numbering: read rule versions: %w", err)
	}
	for _, version := range versions {
		if version.Type == request.Type && version.Withdrawal == nil {
			earlier = append(earlier, Overlap{Source: SourceTenantRule, Template: version.Template, EffectiveFrom: version.EffectiveFrom, check: version.CheckAlgorithm})
		}
	}

	candidateShapes, err := shapesOf(candidate, request.Tenant, at)
	if err != nil {
		return nil, fmt.Errorf("document numbering: render preview: %w", err)
	}
	var found []Overlap
	seen := map[string]bool{request.Template: true}
	for _, previous := range earlier {
		if seen[previous.Template] {
			continue
		}
		seen[previous.Template] = true
		checked, err := checkTemplate(declaration, previous.Template, previous.check)
		if err != nil {
			// 早先的一版今天过不了模板检查（平台库升级收紧了文法）：它也就不会再出号，谈不上与新号重叠。
			continue
		}
		previousShapes, err := shapesOf(checked, request.Tenant, at)
		if err != nil {
			continue
		}
		// 重置周期与分号段的部件都相同，两份模板才共用同一条序列。
		sharedSequence := checked.template.Granularity() == candidate.template.Granularity() && slices.Equal(checked.context, candidate.context)
		if shapesMeet(candidateShapes, previousShapes, sharedSequence) {
			previous.Example, err = checked.sample(request.Tenant, previewScrambleSecret, 1, at, zeroDigits)
			if err != nil {
				return nil, err
			}
			found = append(found, previous)
		}
	}
	return found, nil
}

// overlapMaxDigits 是比形状时看到的最长流水位数：十二位已远超任何一类单据一个周期的量。
const overlapMaxDigits = 12

// overlapProbes 是每个位数段的探针个数：段首、段尾与中间三处。
const overlapProbes = 5

// segmentShape 是一份模板在一个流水位数段里渲染出的号：探针原样与逐位的字符上下界。探针渲染得不等长（加扰或三十六
// 进制流水在段内变宽）时，各探针各成一个只含自己的形状。
type segmentShape struct {
	digits int
	probes []string
	low    []rune
	high   []rune
}

func shapesOf(checked checkedTemplate, tenant string, at time.Time) ([]segmentShape, error) {
	var shapes []segmentShape
	for digits := 1; digits <= overlapMaxDigits; digits++ {
		low := int64(1)
		for range digits - 1 {
			low *= 10
		}
		high := low*10 - 1
		probes := make([]string, 0, overlapProbes)
		for index := range overlapProbes {
			seq := low + (high-low)*int64(index)/(overlapProbes-1)
			// 随机段在各探针上取不同的全同数字（0、2、4、6、9），逐位的上下界才张得开。
			digit := strconv.Itoa(index * 9 / (overlapProbes - 1))
			number, err := checked.sample(tenant, previewScrambleSecret, seq, at, func(width int) (string, error) {
				return strings.Repeat(digit, width), nil
			})
			if err != nil {
				return nil, err
			}
			probes = append(probes, number)
		}
		shapes = append(shapes, shapeOf(digits, probes)...)
	}
	return shapes, nil
}

func shapeOf(digits int, probes []string) []segmentShape {
	first := []rune(probes[0])
	low, high := append([]rune(nil), first...), append([]rune(nil), first...)
	for _, probe := range probes[1:] {
		runes := []rune(probe)
		if len(runes) != len(first) {
			shapes := make([]segmentShape, 0, len(probes))
			for _, single := range probes {
				fixed := []rune(single)
				shapes = append(shapes, segmentShape{digits: digits, probes: []string{single}, low: fixed, high: fixed})
			}
			return shapes
		}
		for index, r := range runes {
			low[index], high[index] = min(low[index], r), max(high[index], r)
		}
	}
	return []segmentShape{{digits: digits, probes: probes, low: low, high: high}}
}

func shapesMeet(candidate, previous []segmentShape, sharedSequence bool) bool {
	for _, left := range candidate {
		for _, right := range previous {
			if len(left.low) != len(right.low) {
				continue
			}
			if sharedSequence && left.digits == right.digits && slices.Equal(left.probes, right.probes) {
				continue
			}
			meet := true
			for index := range left.low {
				if max(left.low[index], right.low[index]) > min(left.high[index], right.high[index]) {
					meet = false
					break
				}
			}
			if meet {
				return true
			}
		}
	}
	return false
}

// RejectionReason 从登记或模板检查的错误里取出拒因哨兵，预览答复与登记答复用同一组码；认不出时原样交回。
func RejectionReason(err error) error {
	for _, reason := range []error{
		ErrTemplateUnparseable, ErrTemplateWithoutSequence, ErrTemplateNeedsUnsuppliedValue, ErrCheckDigitIncomplete,
		ErrCheckAlgorithmNotRecognized, ErrTemplateUnrenderable, ErrTemplateRepeatsAcrossPeriods, ErrStartSequenceOutOfRange,
		ErrTypeNotDeclared, ErrScrambleSecretNotConfigured, ErrTimeZoneNotRecognized, ErrRegistrationIncomplete,
	} {
		if errors.Is(err, reason) {
			return reason
		}
	}
	return err
}
