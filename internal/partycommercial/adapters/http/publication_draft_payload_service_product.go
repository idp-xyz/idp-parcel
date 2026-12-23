package commercialhttp

import "go.idp.xyz/idp-parcel/internal/partycommercial/domain"

// ServiceProductBodyPayload 是服务产品册的正文格，三格各自可缺：这一版叫什么（name）、是哪种形态（form，码从词表读口来）、
// 产品层交付条件。整格缺席与格在而各键缺席都是「只发布版本壳」，折出的仍是两格文档；名称与形态没录的，发布以后各有补登的口。
type ServiceProductBodyPayload struct {
	Name               string                    `json:"name,omitempty"`
	Form               string                    `json:"form,omitempty"`
	DeliveryConditions *DeliveryConditionPayload `json:"deliveryConditions,omitempty"`
}

// body 把服务产品正文格逐格过领域构造门；各格缺席交回零值正文（领域对它折两格文档）。
func (payload ServiceProductBodyPayload) body(problems *PublicationPayloadProblems) domain.ServiceProductBody {
	var body domain.ServiceProductBody
	if payload.Name != "" {
		body.Name = requireField(problems, "serviceProduct.name", domain.NewServiceProductName, payload.Name)
	}
	if payload.Form != "" {
		form, known := domain.ServiceProductFormNamed(payload.Form)
		if !known {
			problems.add("serviceProduct.form", notInSet("服务产品形态", payload.Form, ""))
		}
		body.Form = form
	}
	if payload.DeliveryConditions != nil {
		conditions := payload.DeliveryConditions.body(problems, "serviceProduct.deliveryConditions")
		body.DeliveryConditions = &conditions
	}
	return body
}
