package registrationjson

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

// Covers: 已发布的每一份产品模板都过发布门、列得出来；专线型 FBA 头程与直发小包各带自己那一版提交条件，且都勾了「必要
// 资料」组——少了这一对，带出的规则包引着条件却不判。
func TestEveryReleasedProductTemplatePassesItsGate(t *testing.T) {
	listed, err := ReleasedProductTemplates()
	if err != nil {
		t.Fatalf("列产品模板：%v", err)
	}
	released := 0
	for _, reference := range referenceconfig.Released() {
		if strings.HasPrefix(reference.Identifier(), productTemplateDirectory) {
			released++
		}
	}
	if released == 0 || len(listed) != released {
		t.Fatalf("列出 %d 份，已发布 %d 份", len(listed), released)
	}
	byIdentifier := map[string]ProductTemplate{}
	for _, template := range listed {
		if _, claimed, err := referenceconfig.OpenCitation(template.Citation); !claimed || err != nil {
			t.Fatalf("%q 自己的引用串打不开：%v", template.Citation, err)
		}
		byIdentifier[template.Identifier] = template
	}
	for identifier, conditions := range map[string]string{
		"party-commercial/product-templates/FBA-HEADHAUL":  "REFCFG-1:parcel-shipment/submission-conditions/FBA-HEADHAUL@1",
		"party-commercial/product-templates/DIRECT-PARCEL": "REFCFG-1:parcel-shipment/submission-conditions/DIRECT-PARCEL@1",
	} {
		template := byIdentifier[identifier]
		if len(template.Rules) != 1 || template.Rules[0].Reference != conditions {
			t.Errorf("%s 带出的规则行是 %+v，应是一行 %q", identifier, template.Rules, conditions)
		}
		requiresDocuments := false
		for _, group := range template.ApplicableGroups {
			requiresDocuments = requiresDocuments || group == "REQUIRED_DOCUMENT"
		}
		if !requiresDocuments {
			t.Errorf("%s 没勾 REQUIRED_DOCUMENT 组：%v", identifier, template.ApplicableGroups)
		}
		// 每票委托两类接受判断都走，模板少带一类的时点策略，照它起草的规则包就让那一类停在未声明。
		if len(template.AsOfPolicies) != 2 {
			t.Errorf("%s 带出的时点策略是 %+v，应是两类判断各一行", identifier, template.AsOfPolicies)
		}
	}
}

// Covers: 产品模板的发布门。模板只带与租户无关、服务端收得下、执行器读得懂的内容：码在封闭集里，规则行只引随产品发布的
// 提交条件，提交条件与「必要资料」组成对出现，时点语义只引随产品发布的那一目录，每类判断至多一行。
func TestProductTemplateGate(t *testing.T) {
	reference, err := referenceconfig.NewReference("party-commercial/product-templates/SYN-PRODUCT", 1)
	if err != nil {
		t.Fatal(err)
	}
	const (
		conditions = `{"category":"CROSS_FIELD_CONDITION","reference":"REFCFG-1:parcel-shipment/submission-conditions/FBA-HEADHAUL@1"}`
		receipt    = `"REFCFG-1:parcel-shipment/as-of-semantics/submission-receipt@1"`
	)
	document := func(form, rules, groups, asOf string) string {
		return `{"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":1,"title":"合成产品","source":"合成","note":"合成说明",
			"service_form":"` + form + `","acceptance_rule_package":{"rules":[` + rules + `],"applicable_groups":[` + groups + `],"as_of_policies":[` + asOf + `]}}`
	}
	for name, tc := range map[string]struct {
		raw  string
		want string
	}{
		"成对、码都在集合里": {raw: document("NETWORK_SERVICE", conditions, `"PRODUCT_AND_SERVICE","REQUIRED_DOCUMENT"`,
			`{"judgment":"NETWORK_REACHABILITY","semantics":`+receipt+`}`)},
		"只带校验组与时点、不涉必要资料": {raw: document("LABEL_CHANNEL_SERVICE", ``, `"PRODUCT_AND_SERVICE"`, ``)},
		"引了提交条件没勾必要资料":    {raw: document("NETWORK_SERVICE", conditions, `"PRODUCT_AND_SERVICE"`, ``), want: "条件登进去也不判"},
		"勾了必要资料没引提交条件":    {raw: document("NETWORK_SERVICE", ``, `"REQUIRED_DOCUMENT"`, ``), want: "没有东西可判"},
		"规则引用是租户自己的规则": {raw: document("NETWORK_SERVICE", `{"category":"CROSS_FIELD_CONDITION","reference":"SYN-RULE-CROSS-FIELD-01"}`,
			`"REQUIRED_DOCUMENT"`, ``), want: "不是参考配置的引用串"},
		"规则引用引到了别的目录": {raw: document("NETWORK_SERVICE", `{"category":"CROSS_FIELD_CONDITION","reference":`+receipt+`}`,
			`"REQUIRED_DOCUMENT"`, ``), want: "不在 parcel-shipment/submission-conditions/ 下"},
		"规则引用指的那一版没发布": {raw: document("NETWORK_SERVICE",
			`{"category":"CROSS_FIELD_CONDITION","reference":"REFCFG-1:parcel-shipment/submission-conditions/FBA-HEADHAUL@99"}`, `"REQUIRED_DOCUMENT"`, ``), want: "not released"},
		"别的规则分类带不了": {raw: document("NETWORK_SERVICE", `{"category":"SHIPMENT_INVARIANT","reference":"SYN-RULE-01"}`, ``, ``), want: "是租户取值"},
		"集合外的规则分类":  {raw: document("NETWORK_SERVICE", `{"category":"SYN_CATEGORY","reference":"x"}`, ``, ``), want: "集合外的规则分类"},
		"同一行规则写了两次": {raw: document("NETWORK_SERVICE", conditions+","+conditions, `"REQUIRED_DOCUMENT"`, ``), want: "写了两行"},
		"集合外的校验组":   {raw: document("NETWORK_SERVICE", ``, `"SYN_GROUP"`, ``), want: "集合外的校验组"},
		"校验组写了两次":   {raw: document("NETWORK_SERVICE", ``, `"PRODUCT_AND_SERVICE","PRODUCT_AND_SERVICE"`, ``), want: "写了两次"},
		"集合外的判断类型":  {raw: document("NETWORK_SERVICE", ``, ``, `{"judgment":"SYN_JUDGMENT","semantics":`+receipt+`}`), want: "集合外的判断类型"},
		"同一类判断两行时点": {raw: document("NETWORK_SERVICE", ``, ``, `{"judgment":"NETWORK_REACHABILITY","semantics":`+receipt+`},{"judgment":"NETWORK_REACHABILITY","semantics":`+receipt+`}`),
			want: "写了两行时点策略"},
		"时点语义引到了提交条件": {raw: document("NETWORK_SERVICE", ``, ``,
			`{"judgment":"NETWORK_REACHABILITY","semantics":"REFCFG-1:parcel-shipment/submission-conditions/FBA-HEADHAUL@1"}`), want: "不在 parcel-shipment/as-of-semantics/ 下"},
		"未知服务形态": {raw: document("SYN_FORM", ``, `"PRODUCT_AND_SERVICE"`, ``), want: "未知服务形态"},
		"什么都不带":  {raw: document("NETWORK_SERVICE", ``, ``, ``), want: "什么都不带"},
		"多出不认识的键": {raw: `{"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":1,"title":"t","source":"s","note":"n",
			"service_form":"NETWORK_SERVICE","acceptance_rule_package":{"applicable_groups":["PRODUCT_AND_SERVICE"],"manual_review":"NOT_REQUIRED"}}`, want: "不是产品模板的形状"},
		"没有说明": {raw: `{"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":1,"title":"t","source":"s","note":" ",
			"service_form":"NETWORK_SERVICE","acceptance_rule_package":{"applicable_groups":["PRODUCT_AND_SERVICE"]}}`, want: "缺标题、来源或说明"},
		"没有来源": {raw: `{"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":1,"title":"t","note":"n",
			"service_form":"NETWORK_SERVICE","acceptance_rule_package":{"applicable_groups":["PRODUCT_AND_SERVICE"]}}`, want: "缺标题、来源或说明"},
		"自报的是另一份": {raw: `{"identifier":"party-commercial/product-templates/SYN-OTHER","version":1,"title":"t","source":"s","note":"n",
			"service_form":"NETWORK_SERVICE","acceptance_rule_package":{"applicable_groups":["PRODUCT_AND_SERVICE"]}}`, want: "与打开它的引用对不上"},
		"自报的是另一版": {raw: `{"identifier":"party-commercial/product-templates/SYN-PRODUCT","version":2,"title":"t","source":"s","note":"n",
			"service_form":"NETWORK_SERVICE","acceptance_rule_package":{"applicable_groups":["PRODUCT_AND_SERVICE"]}}`, want: "与打开它的引用对不上"},
		"对象之后还有内容": {raw: document("NETWORK_SERVICE", ``, `"PRODUCT_AND_SERVICE"`, ``) + `{}`, want: "对象之后还有内容"},
	} {
		template, err := productTemplateFrom(reference, []byte(tc.raw))
		switch {
		case tc.want == "" && err != nil:
			t.Errorf("%s：该过却被拒：%v", name, err)
		case tc.want == "" && (template.Citation != "REFCFG-1:party-commercial/product-templates/SYN-PRODUCT@1" || template.Title != "合成产品"):
			t.Errorf("%s：读成了 %+v", name, template)
		case tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)):
			t.Errorf("%s：要拒且说 %q，得到 %v", name, tc.want, err)
		}
	}
}
