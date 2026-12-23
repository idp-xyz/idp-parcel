package domain

// 本文件是服务产品册接进服务端规范化的那一格。
//
// 本册的正文**可缺**：发布的是商业版本壳——它给合同、接单规则包、价格政策一个可引用的版本身份。壳单独发布时
// ADR-0126 Decision 一「文档只盖正文不盖壳」读作「正文为空，文档只剩规范化版本与 kind 两格」；壳上的指名引用与
// 范围、区间一样是壳的一格，已由 sameReleasedContent / SameSubmissionAs 逐项比对，盖进摘要只会让「同引用换范围」
// 与「同范围换引用」两种修订长成两张不同的脸。于是不带正文的每一版摘要是同一个串：它带版本、可重算、可比，同键
// 重发靠壳分重放与修订。
//
// 正文有三格，各自可缺：名称、形态、产品层交付条件（ADR-0133 决定四）。名称与形态随发布稿一起批、一起登，批的人
// 看得到批的是什么产品；没录在稿里的，发布以后各有补登的口。

// serviceProductIdentityCanonicalizationVersion 是 PCC-1 加服务产品一节里的名称与形态。只有带这两格之一的文档写成
// 这一版；只带交付条件的、什么都不带的仍写 PCC-1，逐字节不变——已经发布的版本上存着的摘要因此都不动。
const serviceProductIdentityCanonicalizationVersion = "PCC-7"

// ServiceProductBody 是服务产品册的正文输入面。它以领域值对象给出、不带拥有它的（已生效）版本，理由同各册的 *Body
// （预览与录入发生在发布之前）。整个 Body 为零值与 nil 折出同一份两格文档。
type ServiceProductBody struct {
	// Name 与 Form 的零值就是没录。
	Name               ServiceProductName
	Form               ServiceProductForm
	DeliveryConditions *DeliveryConditionBody
}

func (body ServiceProductBody) empty() bool {
	return !body.identified() && body.DeliveryConditions == nil
}

// identified 答这份正文带没带名称或形态。
func (body ServiceProductBody) identified() bool {
	return body.Name.valid() || body.Form != ServiceProductFormInvalid
}

// validate 在折成文档前把在场的各格过与发布时相同的门；缺席无事可判。
func (body ServiceProductBody) validate() error {
	if body.Form != ServiceProductFormInvalid && !body.Form.valid() {
		return ErrInvalidServiceProduct
	}
	if body.DeliveryConditions == nil {
		return nil
	}
	return body.DeliveryConditions.validate(ServiceProductObject)
}

// canonicalServiceProductBody 是本册在文档里的一节，键名同运营操作者面的载荷。整节只在有内容时在场。
type canonicalServiceProductBody struct {
	Name               string                       `json:"name,omitempty"`
	Form               string                       `json:"form,omitempty"`
	DeliveryConditions *canonicalDeliveryConditions `json:"deliveryConditions,omitempty"`
}

// canonicalServiceProductBodyOf 在正文有内容时交回一节，否则 nil——让 omitempty 把整键省掉。
func canonicalServiceProductBodyOf(body ServiceProductBody) *canonicalServiceProductBody {
	if body.empty() {
		return nil
	}
	document := &canonicalServiceProductBody{Name: body.Name.String(), Form: body.Form.String()}
	if body.DeliveryConditions != nil {
		document.DeliveryConditions = canonicalDeliveryConditionsOf(*body.DeliveryConditions)
	}
	return document
}

// body 把文档里的一节折回领域正文；每一格过构造门后再过与发布时相同的门。
func (document canonicalServiceProductBody) body() (ServiceProductBody, error) {
	var body ServiceProductBody
	if document.Name != "" {
		name, err := NewServiceProductName(document.Name)
		if err != nil {
			return ServiceProductBody{}, err
		}
		body.Name = name
	}
	if document.Form != "" {
		form, known := ServiceProductFormNamed(document.Form)
		if !known {
			return ServiceProductBody{}, ErrInvalidServiceProduct
		}
		body.Form = form
	}
	if document.DeliveryConditions != nil {
		conditions, err := document.DeliveryConditions.body()
		if err != nil {
			return ServiceProductBody{}, err
		}
		body.DeliveryConditions = &conditions
	}
	if err := body.validate(); err != nil {
		return ServiceProductBody{}, err
	}
	return body, nil
}

// canonicalizationOfServiceProduct 答一份服务产品正文按哪一版形状写：带名称或形态的写 PCC-7，其余仍是 PCC-1。
func canonicalizationOfServiceProduct(body ServiceProductBody) string {
	if body.identified() {
		return serviceProductIdentityCanonicalizationVersion
	}
	return publicationCanonicalizationVersion
}

// canonicalizeServiceProduct 把服务产品册折成文档并算摘要：正文缺席或为零值时两格，在场时多一节。调用方已核过壳
// 声明的类别就是本册且没有别册的正文冒名（CanonicalizePublicationContent 的 kind 不符那一格），这里不再判。
func canonicalizeServiceProduct(content PublicationContent) (CanonicalPublicationContent, error) {
	document := canonicalPublicationDocument{
		Canonicalization: canonicalizationOfContent(content),
		Kind:             ServiceProductObject.String(),
	}
	if content.ServiceProduct != nil {
		if err := content.ServiceProduct.validate(); err != nil {
			return CanonicalPublicationContent{}, err
		}
		document.ServiceProduct = canonicalServiceProductBodyOf(*content.ServiceProduct)
	}
	return canonicalDigestOf(document)
}

// registerBodyOptional 答某一册的正文是不是可缺：这样的册折回快照时没有「正文缺席」可判，两格文档就是一份合法的
// 正文面。服务产品可以只发布版本壳；授权规则可以不带取消目录（方向由壳上指名的价格政策给出）。
func registerBodyOptional(kind CommercialObjectKind) bool {
	return kind == ServiceProductObject || kind == AuthorizationRuleObject
}
