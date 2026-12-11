package commercialhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
)

// 本端点唯一的业务成格。
const outcomeProductTemplatesListed = "PRODUCT_TEMPLATES_LISTED"

// ProductTemplateReader 交回随产品发布的产品模板。读不出走 error，不折成空表：空表会被页面读成「产品没有随附模板」。
type ProductTemplateReader interface {
	ProductTemplates() ([]registrationjson.ProductTemplate, error)
}

// ReleasedProductTemplates 是生产用的读口：装配时读好放进来，之后每一问答同一份。装配时就读，一份过不了发布门的模板让
// 进程启动即退。
type ReleasedProductTemplates []registrationjson.ProductTemplate

func (released ReleasedProductTemplates) ProductTemplates() ([]registrationjson.ProductTemplate, error) {
	return released, nil
}

// NewQueryProductTemplatesEndpoint 交回产品模板查阅的 HTTP 入口（GET /commercial-product-templates）：管理台起草接单
// 规则包时拿它列模板，选中一份就把它带的规则行、校验组与时点行填进草稿。
//
// 答的是产品内容、不是租户数据，各租户看到的一样；仍挂操作者查阅读，渠道未配置时对一切请求同答 403。没有查询参数、
// 不分页——模板按产品类别计，是个位数到几十份。
func NewQueryProductTemplatesEndpoint(intake CommercialCatalogueIntake, reader ProductTemplateReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		if _, err := intake.IntakeCatalogueQuery(request.Context(), request); err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		templates, err := reader.ProductTemplates()
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]productTemplateBody, 0, len(templates))
		for _, template := range templates {
			body := productTemplateBody{
				Citation:    template.Citation,
				Identifier:  template.Identifier,
				Version:     template.Version,
				Title:       template.Title,
				Note:        template.Note,
				ServiceForm: template.ServiceForm,
				AcceptanceRulePackage: productTemplateRulePackageBody{
					Rules:            make([]productTemplateRuleBody, 0, len(template.Rules)),
					ApplicableGroups: append([]string{}, template.ApplicableGroups...),
					AsOfPolicies:     make([]productTemplateAsOfPolicyBody, 0, len(template.AsOfPolicies)),
				},
			}
			for _, rule := range template.Rules {
				body.AcceptanceRulePackage.Rules = append(body.AcceptanceRulePackage.Rules,
					productTemplateRuleBody{Category: rule.Category, Reference: rule.Reference})
			}
			for _, policy := range template.AsOfPolicies {
				body.AcceptanceRulePackage.AsOfPolicies = append(body.AcceptanceRulePackage.AsOfPolicies,
					productTemplateAsOfPolicyBody{Judgment: policy.Judgment, Semantics: policy.Semantics})
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, productTemplateListResponse{Outcome: outcomeProductTemplatesListed, Templates: bodies})
	})
}

type productTemplateListResponse struct {
	Outcome   string                `json:"outcome"`
	Templates []productTemplateBody `json:"templates"`
}

// productTemplateBody 里各码与引用串都是接单规则包发布载荷里原样用的词；三张表恒为数组，模板不带的那张是空数组。
type productTemplateBody struct {
	Citation              string                         `json:"citation"`
	Identifier            string                         `json:"identifier"`
	Version               int                            `json:"version"`
	Title                 string                         `json:"title"`
	Note                  string                         `json:"note"`
	ServiceForm           string                         `json:"serviceForm"`
	AcceptanceRulePackage productTemplateRulePackageBody `json:"acceptanceRulePackage"`
}

type productTemplateRulePackageBody struct {
	Rules            []productTemplateRuleBody       `json:"rules"`
	ApplicableGroups []string                        `json:"applicableGroups"`
	AsOfPolicies     []productTemplateAsOfPolicyBody `json:"asOfPolicies"`
}

type productTemplateRuleBody struct {
	Category  string `json:"category"`
	Reference string `json:"reference"`
}

type productTemplateAsOfPolicyBody struct {
	Judgment  string `json:"judgment"`
	Semantics string `json:"semantics"`
}
