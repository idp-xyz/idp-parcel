package registrationjson

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/referenceconfig"
)

// 产品模板是给某一类服务产品起草接单规则包用的起点：服务形态、引哪一版提交条件、哪些校验组适用、各类接受判断按哪种
// 时点语义取依据。这几格与租户无关，却要成对填对——只引提交条件不勾「必要资料」组，条件登进去也不判；新租户照着空表
// 填，没有地方告诉他这一对。模板只装这些；对象、合同、范围、时点政策版本这些租户取值一格不带。
//
// 模板不是「采用」：带出的内容进了租户自己起草的那一版，发布的是租户的规则包，登记依据里不留模板的引用串。规则行里引的
// 提交条件、时点行里引的语义照旧各带自己的引用串，执行器认的是它们。

const (
	// productTemplateDirectory 是产品模板的参考配置标识前缀；末段（键）是这一类产品的名字。
	productTemplateDirectory = "party-commercial/product-templates/"
	// 模板引得着的两个目录，消费方是小包托运：跨字段条件读提交条件，时点行读时点语义。
	submissionConditionsReferenceDirectory = "parcel-shipment/submission-conditions/"
	asOfSemanticsReferenceDirectory        = "parcel-shipment/as-of-semantics/"
)

// ProductTemplate 是一份已发布的产品模板。各码是发布表单载荷里原样用的词。
type ProductTemplate struct {
	Citation         string
	Identifier       string
	Version          int
	Title            string
	Note             string
	ServiceForm      string
	Rules            []ProductTemplateRule
	ApplicableGroups []string
	AsOfPolicies     []ProductTemplateAsOfPolicy
}

// ProductTemplateRule 是模板带出的一行规则引用。
type ProductTemplateRule struct {
	Category  string
	Reference string
}

// ProductTemplateAsOfPolicy 是模板带出的一行时点策略；时点政策版本是租户取值，不在其中。
type ProductTemplateAsOfPolicy struct {
	Judgment  string
	Semantics string
}

type productTemplateDocument struct {
	Identifier            string                     `json:"identifier"`
	Version               int                        `json:"version"`
	Title                 string                     `json:"title"`
	Source                string                     `json:"source"`
	Note                  string                     `json:"note"`
	ServiceForm           string                     `json:"service_form"`
	AcceptanceRulePackage productTemplateRulePackage `json:"acceptance_rule_package"`
}

type productTemplateRulePackage struct {
	Rules []struct {
		Category  string `json:"category"`
		Reference string `json:"reference"`
	} `json:"rules"`
	ApplicableGroups []string `json:"applicable_groups"`
	AsOfPolicies     []struct {
		Judgment  string `json:"judgment"`
		Semantics string `json:"semantics"`
	} `json:"as_of_policies"`
}

// ReleasedProductTemplates 列出全部已发布的产品模板，按标识、版本排。任一份读不动或过不了 productTemplateFrom 的门即交回
// 错误：进程启动时调它，一份坏掉的模板不该等到有人点「带出」才发现。
func ReleasedProductTemplates() ([]ProductTemplate, error) {
	var listed []ProductTemplate
	for _, reference := range referenceconfig.Released() {
		if !strings.HasPrefix(reference.Identifier(), productTemplateDirectory) {
			continue
		}
		raw, err := referenceconfig.Open(reference)
		if err != nil {
			return nil, err
		}
		template, err := productTemplateFrom(reference, raw)
		if err != nil {
			return nil, err
		}
		listed = append(listed, template)
	}
	return listed, nil
}

// productTemplateFrom 把一份模板原文读成列给页面的形状，同时是模板的发布门：
//   - 原文恰是一个 JSON 对象，自报的标识与版本就是打开它的那一个，标题、来源、说明都在；
//   - 每个码都在各自的封闭集里，服务端收得下；
//   - 规则行只能是引随产品发布的提交条件的跨字段条件——别的引用是租户自己的规则，模板带不了；
//   - 引了提交条件就必须勾「必要资料」组，勾了这一组就必须引提交条件：缺前一半条件不判，缺后一半这一组没有东西可判；
//   - 时点行每类判断至多一行，语义只能引随产品发布的时点语义；
//   - 引用串都要打得开。
func productTemplateFrom(reference referenceconfig.Reference, raw []byte) (ProductTemplate, error) {
	none := ProductTemplate{}
	refuse := func(format string, arguments ...any) (ProductTemplate, error) {
		return none, fmt.Errorf("产品模板 %s："+format, append([]any{reference}, arguments...)...)
	}
	var document productTemplateDocument
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&document); err != nil {
		return refuse("不是产品模板的形状：%w", err)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return refuse("不是产品模板的形状：对象之后还有内容")
	}
	if document.Identifier != reference.Identifier() || document.Version != reference.Version() {
		return refuse("自报的是 %s@%d，与打开它的引用对不上", document.Identifier, document.Version)
	}
	if strings.TrimSpace(document.Title) == "" || strings.TrimSpace(document.Note) == "" || strings.TrimSpace(document.Source) == "" {
		return refuse("缺标题、来源或说明：页面上人靠标题与说明认它是给哪类产品的、带出什么，来源说它凭什么这样带")
	}
	form, err := serviceProductFormFromName(document.ServiceForm)
	if err != nil {
		return refuse("%w", err)
	}
	template := ProductTemplate{
		Citation:    reference.Citation(),
		Identifier:  reference.Identifier(),
		Version:     reference.Version(),
		Title:       document.Title,
		Note:        document.Note,
		ServiceForm: form.String(),
	}
	pack := document.AcceptanceRulePackage

	citesConditions := false
	seenRules := map[ProductTemplateRule]bool{}
	for _, entry := range pack.Rules {
		category, err := ruleCategoryFrom(entry.Category)
		if err != nil {
			return refuse("%w", err)
		}
		if category != pcdomain.CrossFieldConditionRules {
			return refuse("规则分类 %s 没有随产品发布的参考配置可引，这一类的引用是租户取值", entry.Category)
		}
		if err := citesReleasedIn(entry.Reference, submissionConditionsReferenceDirectory); err != nil {
			return refuse("规则引用 %q：%w", entry.Reference, err)
		}
		rule := ProductTemplateRule{Category: category.String(), Reference: entry.Reference}
		if seenRules[rule] {
			return refuse("规则引用 %q 写了两行", entry.Reference)
		}
		seenRules[rule] = true
		citesConditions = true
		template.Rules = append(template.Rules, rule)
	}

	requiresDocuments := false
	seenGroups := map[pcdomain.AcceptanceCheckGroupType]bool{}
	for _, name := range pack.ApplicableGroups {
		group, known := pcdomain.AcceptanceCheckGroupTypeNamed(name)
		if !known {
			return refuse("集合外的校验组 %q", name)
		}
		if seenGroups[group] {
			return refuse("校验组 %s 写了两次", name)
		}
		seenGroups[group] = true
		requiresDocuments = requiresDocuments || group == pcdomain.RequiredDocumentCheckGroup
		template.ApplicableGroups = append(template.ApplicableGroups, group.String())
	}
	if citesConditions && !requiresDocuments {
		return refuse("引了提交条件却没勾 %s 组，条件登进去也不判", pcdomain.RequiredDocumentCheckGroup)
	}
	if requiresDocuments && !citesConditions {
		return refuse("勾了 %s 组却没引提交条件，这一组没有东西可判", pcdomain.RequiredDocumentCheckGroup)
	}

	seenJudgments := map[pcdomain.JudgmentType]bool{}
	for _, entry := range pack.AsOfPolicies {
		judgment, known := pcdomain.JudgmentTypeNamed(entry.Judgment)
		if !known {
			return refuse("集合外的判断类型 %q", entry.Judgment)
		}
		if seenJudgments[judgment] {
			return refuse("判断类型 %s 写了两行时点策略", entry.Judgment)
		}
		seenJudgments[judgment] = true
		if err := citesReleasedIn(entry.Semantics, asOfSemanticsReferenceDirectory); err != nil {
			return refuse("时点语义 %q：%w", entry.Semantics, err)
		}
		template.AsOfPolicies = append(template.AsOfPolicies, ProductTemplateAsOfPolicy{Judgment: judgment.String(), Semantics: entry.Semantics})
	}

	if len(template.Rules) == 0 && len(template.ApplicableGroups) == 0 && len(template.AsOfPolicies) == 0 {
		return refuse("什么都不带")
	}
	return template, nil
}

// citesReleasedIn 核一个串是打得开的参考配置引用串，且指向 directory 下的一份。
func citesReleasedIn(text, directory string) error {
	reference, claimed, err := referenceconfig.OpenCitation(text)
	if !claimed {
		return fmt.Errorf("不是参考配置的引用串")
	}
	if err != nil {
		return err
	}
	if !strings.HasPrefix(reference.Identifier(), directory) {
		return fmt.Errorf("不在 %s 下", directory)
	}
	return nil
}
