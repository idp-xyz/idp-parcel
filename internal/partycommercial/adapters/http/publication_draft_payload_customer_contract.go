package commercialhttp

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件是客户合同册在运营操作者面载荷里的那一格（票 admin-write-faces/10）。一格几层：0012 的正文
// （contractContent）、0007 的合同级接受前控制声明（preAcceptanceControl）、0030 的合同层交付条件（deliveryConditions，
// 票 admin-write-faces/25）与 0049 的销售价格约定（sellPriceArrangement，ADR-0380 决定一），键名镜像受控批文
// declarations 下的同名各键与规范化文档——同一册在三处（批文、载荷、文档）说
// 同一套词。

// CustomerContractBodyPayload 是客户合同册的正文载荷。contractContent 是指针，是为了让「整节没给」与「给了但规则包
// 留白」在逐格问题里落在不同的格：前者点名整节，后者点名 rulePackage。preAcceptanceControl 可缺——本版不声明「要不要」
// 是合法输入，表单不代填一格；deliveryConditions 同理可缺——这一版没有合同层交付条件就是没有，不默认沿用产品层。
type CustomerContractBodyPayload struct {
	ContractContent      *ContractContentPayload      `json:"contractContent"`
	PreAcceptanceControl *PreAcceptanceControlPayload `json:"preAcceptanceControl,omitempty"`
	DeliveryConditions   *DeliveryConditionPayload    `json:"deliveryConditions,omitempty"`
	// SellPriceArrangement 是销售价格约定一层（ADR-0380 决定一），可缺：这一版合同没有销售价格约定就是没有，表单
	// 不代填一份列表。
	SellPriceArrangement *SellPriceArrangementPayload `json:"sellPriceArrangement,omitempty"`
}

// SellPriceArrangementPayload 镜像批文 sellPriceArrangementDocument：sources 按录入的顺序（顺序就是取价的先后），或
// noSellPriceBasis。恰一由解码判并点名这一节；同一计价范围两次是跨项的问题，留给领域规范化。
type SellPriceArrangementPayload struct {
	Sources          []SellPriceSourcePayload `json:"sources,omitempty"`
	NoSellPriceBasis string                   `json:"noSellPriceBasis,omitempty"`
}

// SellPriceSourcePayload 是一项销售价格来源：今天只指名计价范围一格（开放引用，只查非空）。
type SellPriceSourcePayload struct {
	PricingScope string `json:"pricingScope"`
}

// body 把销售价格约定逐格过领域构造门。两格恰一：两空与两满都是这一节的问题，不由这里挑一格读——都没给时不折成
// 「不计销售价」。
func (payload SellPriceArrangementPayload) body(problems *PublicationPayloadProblems) domain.SellPriceArrangementBody {
	var body domain.SellPriceArrangementBody
	if (len(payload.Sources) > 0) == (payload.NoSellPriceBasis != "") {
		problems.add("customerContract.sellPriceArrangement",
			exactlyOne("销售价格约定", "销售价格约定须恰一格在场：sources 或 noSellPriceBasis"))
		return body
	}
	for index, source := range payload.Sources {
		body.Sources = append(body.Sources, requireField(problems,
			fmt.Sprintf("customerContract.sellPriceArrangement.sources[%d].pricingScope", index),
			domain.NewPricingScopeReference, source.PricingScope))
	}
	if payload.NoSellPriceBasis != "" {
		body.NoSellPriceBasis = requireField(problems, "customerContract.sellPriceArrangement.noSellPriceBasis",
			domain.NewNoSellPriceBasis, payload.NoSellPriceBasis)
	}
	return body
}

// ContractContentPayload 镜像批文 contractContentDocument：合同属于哪个货主客户账户（必填，ADR-0177 决定一）、接单规则包
// 引用（可缺，ADR-0376 决定三：多产品合同不指名）与按费用范围的约定表（可为空——「已登记，未对任何费用范围作约定」是
// 读面认得的一格）。
type ContractContentPayload struct {
	CustomerAccount string                  `json:"customerAccount"`
	RulePackage     string                  `json:"rulePackage"`
	Bindings        []ControlBindingPayload `json:"bindings,omitempty"`
	// ServiceProducts 是合同写明的可用产品：缺键即不限产品；写了键就至少列一个。
	ServiceProducts []string `json:"serviceProducts,omitempty"`
}

// ControlBindingPayload 是一行约定：费用范围 × 「指名策略 / 显式不适用依据」二选一。恰一由解码判并点名这一行；
// 策略侧没有「无控制」取值——「明确无控制」只能经 inapplicabilityBasis 或合同级声明表达（ADR-0115 Decision 一）。
type ControlBindingPayload struct {
	ChargeScope          string `json:"chargeScope"`
	Policy               string `json:"policy,omitempty"`
	InapplicabilityBasis string `json:"inapplicabilityBasis,omitempty"`
}

// PreAcceptanceControlPayload 镜像批文 preAcceptanceControlDocument：要求二值原词 + 只在`不适用`时在场的依据。
// 配对成立不成立（`不适用`必带依据、`要求控制`不得带）不在这里判：那是领域 DeclarePreAcceptanceControl 一族的门，
// 预览与录入都会把它答成`未受理`带成因。
type PreAcceptanceControlPayload struct {
	Requirement        string `json:"requirement"`
	NotApplicableBasis string `json:"notApplicableBasis,omitempty"`
}

// body 把客户合同载荷逐格过领域构造门。约定行逐行点名（bindings[i]），同一范围两行这类跨行的问题留给领域规范化。
func (payload CustomerContractBodyPayload) body(problems *PublicationPayloadProblems) domain.CustomerContractBody {
	var body domain.CustomerContractBody
	if payload.ContractContent == nil {
		problems.add("customerContract.contractContent", requiredCell("合同正文", "合同正文（客户账户与按费用范围的约定）须在场"))
	} else {
		body.CustomerAccount = requireField(problems, "customerContract.contractContent.customerAccount",
			domain.NewCustomerAccountID, payload.ContractContent.CustomerAccount)
		// 规则包可缺（ADR-0376 决定三）：多产品合同不指名，规则包随服务产品选；填了照旧过构造门。
		if payload.ContractContent.RulePackage != "" {
			body.RulePackage = requireField(problems, "customerContract.contractContent.rulePackage",
				domain.NewCommercialObjectID, payload.ContractContent.RulePackage)
		}
		body.Bindings = make([]domain.FinancialControlBinding, 0, len(payload.ContractContent.Bindings))
		for index, row := range payload.ContractContent.Bindings {
			body.Bindings = append(body.Bindings, row.binding(problems, fmt.Sprintf("customerContract.contractContent.bindings[%d]", index)))
		}
	}
	if payload.ContractContent != nil {
		body.ServiceProducts = payload.ContractContent.serviceProducts(problems)
	}
	if payload.PreAcceptanceControl != nil {
		control := payload.PreAcceptanceControl.body(problems)
		body.Control = &control
	}
	if payload.DeliveryConditions != nil {
		conditions := payload.DeliveryConditions.body(problems, "customerContract.deliveryConditions")
		body.DeliveryConditions = &conditions
	}
	if payload.SellPriceArrangement != nil {
		arrangement := payload.SellPriceArrangement.body(problems)
		body.SellPriceArrangement = &arrangement
	}
	return body
}

// serviceProducts 逐个过构造门。写了键却一个都没列、同一个写两遍，各点名那一格：前者不读成不限产品。
func (payload ContractContentPayload) serviceProducts(problems *PublicationPayloadProblems) []domain.CommercialObjectID {
	const field = "customerContract.contractContent.serviceProducts"
	if payload.ServiceProducts == nil {
		return nil
	}
	if len(payload.ServiceProducts) == 0 {
		problems.add(field, requiredCell("可用产品", "可用产品至少列一个；不限产品就不要写这一项"))
	}
	products := make([]domain.CommercialObjectID, 0, len(payload.ServiceProducts))
	seen := make(map[string]struct{}, len(payload.ServiceProducts))
	for index, name := range payload.ServiceProducts {
		at := fmt.Sprintf("%s[%d]", field, index)
		if _, repeated := seen[name]; repeated && name != "" {
			problems.add(at, coded(ProblemCodeListEmptyOrDuplicate, nil, domain.ErrInvalidContractServiceProducts))
		}
		seen[name] = struct{}{}
		products = append(products, requireField(problems, at, domain.NewCommercialObjectID, name))
	}
	return products
}

// binding 把一行约定折成领域值对象。两格恰一：两空与两满都是这一行的问题，不由这里挑一个；范围与被选的那一格各自
// 过构造门后再拼——上面某格已记过问题时不再拼，免得把同一格的零值再记一遍。
func (payload ControlBindingPayload) binding(problems *PublicationPayloadProblems, field string) domain.FinancialControlBinding {
	before := len(problems.Problems)
	scope := requireField(problems, field+".chargeScope", domain.NewChargeScopeReference, payload.ChargeScope)
	switch {
	case payload.Policy != "" && payload.InapplicabilityBasis == "":
		policy := requireField(problems, field+".policy", domain.NewCommercialObjectID, payload.Policy)
		if len(problems.Problems) != before {
			return domain.FinancialControlBinding{}
		}
		binding, err := domain.NewAppliedFinancialControl(scope, policy)
		if err != nil {
			problems.add(field, err)
		}
		return binding
	case payload.Policy == "" && payload.InapplicabilityBasis != "":
		basis := requireField(problems, field+".inapplicabilityBasis", domain.NewInapplicabilityBasis, payload.InapplicabilityBasis)
		if len(problems.Problems) != before {
			return domain.FinancialControlBinding{}
		}
		binding, err := domain.NewInapplicableFinancialControl(scope, basis)
		if err != nil {
			problems.add(field, err)
		}
		return binding
	default:
		problems.add(field, exactlyOne("约定", "约定须恰一格在场：policy 或 inapplicabilityBasis"))
		return domain.FinancialControlBinding{}
	}
}

// body 把合同级声明逐格过门：要求按 String() 原词反查（集合外含空串都是这一格的问题），依据在场时过构造门。
func (payload PreAcceptanceControlPayload) body(problems *PublicationPayloadProblems) domain.PreAcceptanceControlBody {
	requirement, known := domain.PreAcceptanceControlRequirementNamed(payload.Requirement)
	if !known {
		problems.add("customerContract.preAcceptanceControl.requirement", notInSet("控制要求", payload.Requirement, ""))
	}
	body := domain.PreAcceptanceControlBody{Requirement: requirement}
	if payload.NotApplicableBasis != "" {
		body.Basis = requireField(problems, "customerContract.preAcceptanceControl.notApplicableBasis",
			domain.NewControlNotApplicableBasis, payload.NotApplicableBasis)
	}
	return body
}
