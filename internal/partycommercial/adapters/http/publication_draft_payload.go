package commercialhttp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件是运营操作者面的商业发布载荷（ADR-0126 Decision 四；票 admin-write-faces/08）：管理台逐字段表单组出来
// 的那份 JSON，预览口与录入口收的是**同一份形状、走同一段解码**，解出同一组领域值对象，交给同一个
// domain.PreviewPublication / SubmitPublicationDraft——摘要只在领域一处算，两口自然逐字节同答。形状由产品定义、
// 属机制半边（ADR-0101 决定一）；它不是客户渠道载荷，那一半照旧等 `PAR-INT-01`。
//
// **载荷里只有内容，没有身份，也没有摘要。** 租户与录入者 / 批准者从 ADR-0100 的 `OperatorEnvelope` 来，由
// Intake 作为入参交进来；载荷里出现 tenant / submitter / contentDigest / approval 之类的键一律按未知键拒——
// 严格解码不是挑剔，是不让自报身份与自报摘要有地方落（伞票硬句：表单不算摘要、表单不收也不送批准人）。
//
// **逐格问题。** 解码把每一格的构造门结果都收齐再答，不撞第一格就停：表单要的是「哪几格不对」。收齐的
// 问题以 PublicationPayloadProblems 交回，它 Is ErrMalformedRequest——同一份内容重发不会变好。

// ErrOperatorIdentityMissing 表示调用方没交来租户或操作者主体——那不是载荷的错（载荷本来就不该带它们），是
// Intake 没拿到操作者信封就来翻译。与 ErrMalformedRequest 分开：前者改载荷没用。
var ErrOperatorIdentityMissing = errors.New("party commercial http: operator identity (tenant, subject) is required")

// PayloadProblem 是一格立不住的记录：哪一格（JSON 路径）、为什么（领域构造门的原话），加稳定的问题码与参数（ADR-0316）。
// 原话措辞会随实现改，客户端据码与参数查自己的话术；码认不出时是 INVALID，客户端退回原话。
type PayloadProblem struct {
	Field   string
	Problem string
	Code    string
	Params  map[string]string
}

// PublicationPayloadProblems 收齐一份载荷里全部立不住的格。它是 error，且 Is ErrMalformedRequest。
type PublicationPayloadProblems struct {
	Problems []PayloadProblem
}

func (problems *PublicationPayloadProblems) Error() string {
	parts := make([]string, 0, len(problems.Problems))
	for _, problem := range problems.Problems {
		parts = append(parts, problem.Field+": "+problem.Problem)
	}
	return "party commercial http: malformed publication payload: " + strings.Join(parts, "; ")
}

// Is 让 errors.Is(err, ErrMalformedRequest) 对本类型为真：传输层的分流只认那一个哨兵。
func (problems *PublicationPayloadProblems) Is(target error) bool {
	return target == ErrMalformedRequest
}

func (problems *PublicationPayloadProblems) add(field string, err error) {
	code, params := problemCodeOf(err)
	problems.Problems = append(problems.Problems, PayloadProblem{Field: field, Problem: err.Error(), Code: code, Params: params})
}

func (problems *PublicationPayloadProblems) any() bool {
	return len(problems.Problems) > 0
}

// CommercialPublicationPayload 是载荷的线格式：版本壳（少了身份里的租户与摘要）加各册正文一格。字段与
// domain.PublicationDraftShell / PublicationContent 一一对应，不引入领域里没有的概念。
type CommercialPublicationPayload struct {
	Kind              string `json:"kind"`
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	// References 是壳上的指名引用：被引对象类别（String() 原词）→ 对象标识。
	References map[string]string `json:"references,omitempty"`
	// CreditPolicy 是信用政策册的正文（首例）；其余各册由子票在此各加一格。
	CreditPolicy *CreditPolicyBodyPayload `json:"creditPolicy,omitempty"`
	// SupplierAgreement 是供应商协议册的正文（票 admin-write-faces/11；形状见 SupplierAgreementBodyPayload）。
	SupplierAgreement *SupplierAgreementBodyPayload `json:"supplierAgreement,omitempty"`
	// CustomerContract 是客户合同册的正文：一格里并列的各层声明见 publication_draft_payload_customer_contract.go。
	CustomerContract *CustomerContractBodyPayload `json:"customerContract,omitempty"`
	// AuthorizationRule 是授权规则册的正文：取消授权目录一节，见 publication_draft_payload_authorization_rule.go。
	AuthorizationRule *AuthorizationRuleBodyPayload `json:"authorizationRule,omitempty"`
	// SettlementPolicy 是结算政策册的正文（票 admin-write-faces/15；形状见 SettlementPolicyBodyPayload，合同维收对象 + 版本两格）。
	SettlementPolicy *SettlementPolicyBodyPayload `json:"settlementPolicy,omitempty"`
	// PricePolicy 是价格规则册的正文：0010 正文连同可缺的 0022 口径节嵌在同一格（票 admin-write-faces/14），见 publication_draft_payload_price_policy.go。
	PricePolicy *PricePolicyBodyPayload `json:"pricePolicy,omitempty"`
	// AcceptanceRulePackage 是接单规则包册的正文：一格分节（正文 + 各声明通道各一节），见 publication_draft_payload_acceptance_rule_package.go。
	AcceptanceRulePackage *AcceptanceRulePackageBodyPayload `json:"acceptanceRulePackage,omitempty"`
	// PreAcceptanceFinancialControlPolicy 是接受前财务控制策略册的正文：共同通过条件 + 控制项表，见 publication_draft_payload_pre_acceptance_financial_control_policy.go。
	PreAcceptanceFinancialControlPolicy *PreAcceptanceFinancialControlPolicyBodyPayload `json:"preAcceptanceFinancialControlPolicy,omitempty"`
	// CustomerServiceRule 是客户服务规则册的正文：适用对象恰一 + 责任方 + 范围 + 期限表 + 材料表，见 publication_draft_payload_customer_service_rule.go。
	CustomerServiceRule *CustomerServiceRuleBodyPayload `json:"customerServiceRule,omitempty"`
	// ServiceProduct 是服务产品册的正文格，可缺：壳单独发布仍合法（票 admin-write-faces/09「本册规范化判断」），今天格里只有
	// 产品层交付条件一节（票 admin-write-faces/25），见 publication_draft_payload_delivery_condition.go。
	ServiceProduct *ServiceProductBodyPayload `json:"serviceProduct,omitempty"`
}

// CreditPolicyBodyPayload 镜像受控批文 creditPolicyBodyDocument 与规范化文档的键名：额度两键恰一在场（由领域
// 构造门判），区间上界可缺。比例在场时 ratioBase 必在场（ADR-0129）：缺席由服务端点名 `creditPolicy.ratioBase`，
// 金额格带了同样点名那一格——表单不挑、不预选，码只从词表读口来。
type CreditPolicyBodyPayload struct {
	LegalEntity           string `json:"legalEntity"`
	AuthorityLevel        string `json:"authorityLevel"`
	ChargeType            string `json:"chargeType"`
	LimitMinor            *int64 `json:"limitMinor,omitempty"`
	LimitRatioBasisPoints *int64 `json:"limitRatioBasisPoints,omitempty"`
	RatioBase             string `json:"ratioBase,omitempty"`
	EffectiveStartsAt     string `json:"effectiveStartsAt"`
	EffectiveEndsAt       string `json:"effectiveEndsAt,omitempty"`
}

// PublicationDraftReferencePayload 是批准口与发布口的载荷：指名哪一版载体，加调用方看到的那份内容与版本壳的摘要。身份从信封来，载荷不带。
//
// ExpectedDigest 与 ExpectedShellDigest 是前置条件而不是自报摘要：摘要仍只由服务端在预览与录入时算、由服务端答回，调用方只把它看到的那一份原样交回，
// 服务端拿它对载体此刻的摘要——对不上就答`已变更`（ADR-0314 决定二）。预览与录入的载荷里出现 contentDigest 照旧按未知键拒，
// 两件事不冲突：那里是「谁来定摘要」，这里是「你批的是不是你看过的那份」。内容摘要只盖正文，适用范围、有效区间与指名引用另由
// 壳摘要盖住，两个都带才算绑住了调用方看到的东西。必填：批准与发布是不可逆的推进，不留不带前置条件的路。
type PublicationDraftReferencePayload struct {
	ReturnReason        *string `json:"returnReason,omitempty"`
	Kind                string  `json:"kind"`
	ObjectID            string  `json:"objectId"`
	Version             string  `json:"version"`
	ExpectedDigest      string  `json:"expectedDigest"`
	ExpectedShellDigest string  `json:"expectedShellDigest"`
}

// DecodeCommercialPublicationPayload 只做结构解码：JSON 合法、键都认识。字段值对不对留给 Publication 那一步的
// 领域构造门——这里不另造一套校验（ADR-0101 Context：导入器不需要、也不该另造校验规则）。
func DecodeCommercialPublicationPayload(body io.Reader) (CommercialPublicationPayload, error) {
	var payload CommercialPublicationPayload
	if err := decodeStrict(body, &payload); err != nil {
		return CommercialPublicationPayload{}, fmt.Errorf("%w: commercial publication payload: %v", ErrMalformedRequest, err)
	}
	return payload, nil
}

// DecodePublicationDraftReferencePayload 解码批准口与发布口的载荷，判据同上。
func DecodePublicationDraftReferencePayload(body io.Reader) (PublicationDraftReferencePayload, error) {
	var payload PublicationDraftReferencePayload
	if err := decodeStrict(body, &payload); err != nil {
		return PublicationDraftReferencePayload{}, fmt.Errorf("%w: publication draft reference payload: %v", ErrMalformedRequest, err)
	}
	return payload, nil
}

func decodeStrict(body io.Reader, target any) error {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	// 一份载荷只许一个文档：尾随的第二个 JSON 值不是本载荷的一部分，放过它就等于静默丢掉一段输入。
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf("trailing content after the payload")
	}
	return nil
}

// Publication 把载荷连同信封给的租户翻成领域的壳与正文。每一格都过领域构造器；立不住的格收齐后以
// PublicationPayloadProblems 一次交回。
func (payload CommercialPublicationPayload) Publication(tenant domain.TenantID) (domain.PublicationDraftShell, domain.PublicationContent, error) {
	if tenant.String() == "" {
		return domain.PublicationDraftShell{}, domain.PublicationContent{}, ErrOperatorIdentityMissing
	}
	problems := &PublicationPayloadProblems{}
	shell := domain.PublicationDraftShell{TenantID: tenant}

	kind, known := domain.CommercialObjectKindNamed(payload.Kind)
	if !known {
		problems.add("kind", notInSet("商业对象类别", payload.Kind, ""))
	}
	shell.Kind = kind
	shell.ObjectID = requireField(problems, "objectId", domain.NewCommercialObjectID, payload.ObjectID)
	shell.Version = requireField(problems, "version", domain.NewCommercialVersionLabel, payload.Version)
	shell.Scope = requireField(problems, "scope", domain.NewCommercialScopeReference, payload.Scope)
	shell.Effective = intervalField(problems, "effectiveStartsAt", "effectiveEndsAt", payload.EffectiveStartsAt, payload.EffectiveEndsAt)
	if len(payload.References) > 0 {
		shell.References = make(map[domain.CommercialObjectKind]domain.CommercialObjectID, len(payload.References))
		for name, objectID := range payload.References {
			referencedKind, known := domain.CommercialObjectKindNamed(name)
			if !known {
				problems.add("references."+name, notInSet("被引对象类别", name, ""))
				continue
			}
			shell.References[referencedKind] = requireField(problems, "references."+name, domain.NewCommercialObjectID, objectID)
		}
	}

	content := domain.PublicationContent{Kind: kind}
	if payload.CreditPolicy != nil {
		body := payload.CreditPolicy.body(problems)
		content.CreditPolicy = &body
	}
	if payload.SupplierAgreement != nil {
		body := payload.SupplierAgreement.body(problems)
		content.SupplierAgreement = &body
	}
	if payload.CustomerContract != nil {
		body := payload.CustomerContract.body(problems)
		content.CustomerContract = &body
	}
	if payload.AuthorizationRule != nil {
		body := payload.AuthorizationRule.body(problems)
		content.AuthorizationRule = &body
	}
	if payload.SettlementPolicy != nil {
		body := payload.SettlementPolicy.body(problems)
		content.SettlementPolicy = &body
		payload.SettlementPolicy.reconcileShellReference(problems, payload.References)
	}
	if payload.PricePolicy != nil {
		body := payload.PricePolicy.body(problems)
		content.PricePolicy = &body
	}
	if payload.AcceptanceRulePackage != nil {
		body := payload.AcceptanceRulePackage.body(problems)
		content.AcceptanceRulePackage = &body
	}
	if payload.PreAcceptanceFinancialControlPolicy != nil {
		body := payload.PreAcceptanceFinancialControlPolicy.body(problems)
		content.PreAcceptanceFinancialControlPolicy = &body
	}
	if payload.CustomerServiceRule != nil {
		body := payload.CustomerServiceRule.body(problems)
		content.CustomerServiceRule = &body
	}
	if payload.ServiceProduct != nil {
		body := payload.ServiceProduct.body(problems)
		content.ServiceProduct = &body
	}

	if problems.any() {
		return domain.PublicationDraftShell{}, domain.PublicationContent{}, problems
	}
	return shell, content, nil
}

// PreviewCommand 与 SubmitCommand 从同一个 Publication 出发——两口拿到的壳与正文是同一个方法的返回值，摘要在
// 领域同一处算，逐字节相同不靠约定靠结构。
func (payload CommercialPublicationPayload) PreviewCommand(tenant domain.TenantID) (application.PreviewCommercialPublicationCommand, error) {
	shell, content, err := payload.Publication(tenant)
	if err != nil {
		return application.PreviewCommercialPublicationCommand{}, err
	}
	return application.PreviewCommercialPublicationCommand{Shell: shell, Content: content}, nil
}

func (payload CommercialPublicationPayload) SubmitCommand(
	tenant domain.TenantID,
	submitter domain.OperatorSubjectReference,
) (application.SubmitPublicationDraftCommand, error) {
	if submitter.String() == "" {
		return application.SubmitPublicationDraftCommand{}, ErrOperatorIdentityMissing
	}
	shell, content, err := payload.Publication(tenant)
	if err != nil {
		return application.SubmitPublicationDraftCommand{}, err
	}
	return application.SubmitPublicationDraftCommand{Shell: shell, Content: content, Submitter: submitter}, nil
}

// ApproveCommand 把载体引用连同信封给的批准者主体翻成批准命令。
func (payload PublicationDraftReferencePayload) ApproveCommand(
	tenant domain.TenantID,
	approver domain.OperatorSubject,
) (application.ApprovePublicationDraftCommand, error) {
	if tenant.String() == "" || approver.Reference().String() == "" {
		return application.ApprovePublicationDraftCommand{}, ErrOperatorIdentityMissing
	}
	kind, objectID, version, err := payload.identity()
	if err != nil {
		return application.ApprovePublicationDraftCommand{}, err
	}
	if payload.ReturnReason != nil && (kind != domain.SupplierAgreementObject || strings.TrimSpace(*payload.ReturnReason) == "" || len(*payload.ReturnReason) > 1200) {
		return application.ApprovePublicationDraftCommand{}, fmt.Errorf("%w: 退回供应商协议必须填写原因", ErrMalformedRequest)
	}
	return application.ApprovePublicationDraftCommand{
		ReturnReason: payload.ReturnReason,
		Tenant:       tenant, Kind: kind, ObjectID: objectID, Version: version, Approver: approver,
		ExpectedDigest: payload.ExpectedDigest, ExpectedShellDigest: payload.ExpectedShellDigest,
	}, nil
}

// PublishCommand 把载体引用连同信封给的租户翻成发布命令。发布不记谁按的键（批准者已在载体上），所以只要租户。
func (payload PublicationDraftReferencePayload) PublishCommand(tenant domain.TenantID) (application.PublishPublicationDraftCommand, error) {
	if payload.ReturnReason != nil {
		return application.PublishPublicationDraftCommand{}, fmt.Errorf("%w: 发布不能带退回原因", ErrMalformedRequest)
	}
	if tenant.String() == "" {
		return application.PublishPublicationDraftCommand{}, ErrOperatorIdentityMissing
	}
	kind, objectID, version, err := payload.identity()
	if err != nil {
		return application.PublishPublicationDraftCommand{}, err
	}
	return application.PublishPublicationDraftCommand{
		Tenant: tenant, Kind: kind, ObjectID: objectID, Version: version,
		ExpectedDigest: payload.ExpectedDigest, ExpectedShellDigest: payload.ExpectedShellDigest,
	}, nil
}

func (payload PublicationDraftReferencePayload) identity() (domain.CommercialObjectKind, domain.CommercialObjectID, domain.CommercialVersionLabel, error) {
	problems := &PublicationPayloadProblems{}
	kind, known := domain.CommercialObjectKindNamed(payload.Kind)
	if !known {
		problems.add("kind", notInSet("商业对象类别", payload.Kind, ""))
	}
	objectID := requireField(problems, "objectId", domain.NewCommercialObjectID, payload.ObjectID)
	version := requireField(problems, "version", domain.NewCommercialVersionLabel, payload.Version)
	if strings.TrimSpace(payload.ExpectedDigest) == "" {
		problems.add("expectedDigest", requiredCell("内容摘要", "须在场：批准与发布要带上调用方看到的那份内容的摘要"))
	}
	if strings.TrimSpace(payload.ExpectedShellDigest) == "" {
		problems.add("expectedShellDigest", requiredCell("壳摘要", "须在场：批准与发布要带上调用方看到的那版壳（适用范围、有效区间、指名引用）的摘要"))
	}
	if problems.any() {
		return domain.CommercialObjectKindInvalid, domain.CommercialObjectID{}, domain.CommercialVersionLabel{}, problems
	}
	return kind, objectID, version, nil
}

// body 把信用政策正文逐格过领域构造门。额度两键恰一在场：两空与两满都是一格问题（落在 limit 上），不由这里挑一个。
// 基数只跟比例走（ADR-0129）：比例在场而 ratioBase 缺席或集外、金额在场而 ratioBase 在场，都点名 `creditPolicy.ratioBase`
// 那一格——它们是基数那一格的问题，不是额度选形的问题；缺席与集外分两句，要人做的事不同（填 / 改）。
func (payload CreditPolicyBodyPayload) body(problems *PublicationPayloadProblems) domain.CreditPolicyBody {
	body := domain.CreditPolicyBody{
		LegalEntity: requireField(problems, "creditPolicy.legalEntity", domain.NewLegalEntityReference, payload.LegalEntity),
		Level:       requireField(problems, "creditPolicy.authorityLevel", domain.NewAuthorityLevel, payload.AuthorityLevel),
		ChargeType:  requireField(problems, "creditPolicy.chargeType", domain.NewChargeTypeReference, payload.ChargeType),
		Effective: intervalField(problems, "creditPolicy.effectiveStartsAt", "creditPolicy.effectiveEndsAt",
			payload.EffectiveStartsAt, payload.EffectiveEndsAt),
	}
	switch {
	case payload.LimitMinor != nil && payload.LimitRatioBasisPoints == nil:
		limit, err := domain.NewCreditAmountLimit(*payload.LimitMinor)
		if err != nil {
			problems.add("creditPolicy.limitMinor", err)
		}
		if payload.RatioBase != "" {
			problems.add("creditPolicy.ratioBase", coded(ProblemCodeRatioBaseNotAllowed, nil, fmt.Errorf("金额额度不带基数；ratioBase 只随 limitRatioBasisPoints 在场")))
		}
		body.Limit = limit
	case payload.LimitMinor == nil && payload.LimitRatioBasisPoints != nil:
		base, known := domain.CreditRatioBaseNamed(payload.RatioBase)
		switch {
		case payload.RatioBase == "":
			problems.add("creditPolicy.ratioBase", coded(ProblemCodeRatioBaseRequired, nil, fmt.Errorf("比例额度须声明其基数 ratioBase：一个比例没有分母不是业务判断依据")))
		case !known:
			problems.add("creditPolicy.ratioBase", notInSet("比例基数", payload.RatioBase, ""))
		}
		limit, err := domain.NewCreditRatioLimit(*payload.LimitRatioBasisPoints, base)
		if err != nil && *payload.LimitRatioBasisPoints < 0 {
			// 构造门对负比例与缺基数同答一个哨兵；基数那一格已在上面点过名，这里只补比例自己那一格。
			problems.add("creditPolicy.limitRatioBasisPoints", err)
		}
		body.Limit = limit
	default:
		problems.add("creditPolicy.limit", exactlyOne("额度", "额度须恰一格在场：limitMinor 或 limitRatioBasisPoints"))
	}
	return body
}

// requireField 过一格领域构造器，立不住就记进 problems 并交回零值——零值让后面的格照样能判，问题才收得齐。
func requireField[T any](problems *PublicationPayloadProblems, field string, construct func(string) (T, error), raw string) T {
	value, err := construct(raw)
	if err != nil {
		problems.add(field, err)
	}
	return value
}

// intervalField 把两格时刻折成领域区间：时刻按 RFC 3339，上界可缺。格式错与区间立不住各记在自己那一格。
func intervalField(problems *PublicationPayloadProblems, startsField, endsField, startsRaw, endsRaw string) domain.EffectiveInterval {
	startsAt, err := time.Parse(time.RFC3339Nano, startsRaw)
	if err != nil {
		problems.add(startsField, timeFormat(startsRaw, err))
		return domain.EffectiveInterval{}
	}
	var endsAt time.Time
	if endsRaw != "" {
		if endsAt, err = time.Parse(time.RFC3339Nano, endsRaw); err != nil {
			problems.add(endsField, timeFormat(endsRaw, err))
			return domain.EffectiveInterval{}
		}
	}
	interval, err := domain.NewEffectiveInterval(startsAt, endsAt)
	if err != nil {
		problems.add(endsField, err)
	}
	return interval
}
