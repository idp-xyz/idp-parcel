package registrationjson

import (
	"strings"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

// 注册号类型的参考配置列给页面当「采用」的候选（用户 2026-12-03 定上线全流程里缺页面的都补）。产品不带任何国家 / 地区的目录
// 条目，租户要先采用参考配置或自己登记，才登得了公司主体；原先只有受控批量口认得 `adopt`，页面上连有哪几份可采用都看不到。
//
// 列的是已发布的每一版、不只最新一版：旧版照旧可引（ADR-0147），页面挑哪一版给人选是页面的事。每个类型都过与采用路径
// 同一套领域构造门——列得出来的就是采用得了的。

// RegistrationNumberTypeReference 是一份已发布的注册号类型参考配置。Reference 是登记口 `adopt` 一格要的那个串。
type RegistrationNumberTypeReference struct {
	Reference   string
	CountryCode string
	Version     int
	Title       string
	Source      string
	Types       []RegistrationNumberTypeReferenceItem
}

// RegistrationNumberTypeReferenceItem 是参考配置里的一个类型。Samples 是随附的合成样例，给人看这一类号长什么样。
type RegistrationNumberTypeReferenceItem struct {
	TypeCode string
	Name     string
	Layer    string
	Format   string
	// CheckDigit 是这一类核对校验位用的算法原词，空串即不核对。
	CheckDigit string
	Samples    []string
}

// ReleasedRegistrationNumberTypeReferences 列出全部已发布的注册号类型参考配置，按国家 / 地区、版本排。任一份读不动或过不了
// 领域构造门即交回错误：进程启动时调它，一份坏掉的参考配置不该等到有人点「采用」才发现。
func ReleasedRegistrationNumberTypeReferences() ([]RegistrationNumberTypeReference, error) {
	var listed []RegistrationNumberTypeReference
	for _, reference := range referenceconfig.Released() {
		country, isRegistrationNumberTypes := strings.CutPrefix(reference.Identifier(), registrationNumberTypeReferenceDirectory)
		if !isRegistrationNumberTypes {
			continue
		}
		document, types, err := openRegistrationNumberTypeReference(reference)
		if err != nil {
			return nil, err
		}
		entry := RegistrationNumberTypeReference{
			Reference:   reference.String(),
			CountryCode: country,
			Version:     reference.Version(),
			Title:       document.Title,
			Source:      document.Source,
			Types:       make([]RegistrationNumberTypeReferenceItem, 0, len(types)),
		}
		for _, numberType := range types {
			samples := make([]string, 0, len(numberType.samples))
			for _, sample := range numberType.samples {
				samples = append(samples, sample.String())
			}
			entry.Types = append(entry.Types, RegistrationNumberTypeReferenceItem{
				TypeCode:   numberType.code.String(),
				Name:       numberType.spec.Name.String(),
				Layer:      numberType.spec.Layer.String(),
				Format:     numberType.spec.Format.Pattern(),
				CheckDigit: numberType.spec.CheckDigit.String(),
				Samples:    samples,
			})
		}
		listed = append(listed, entry)
	}
	return listed, nil
}
