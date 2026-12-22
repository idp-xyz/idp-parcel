package commercialhttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// CommercialRelationCatalogueReader 是商业关系载体目录两个端点消费的读口。
type CommercialRelationCatalogueReader interface {
	ListCustomerContracts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CustomerContractCatalogueRow], error)
	ListSupplierAgreements(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SupplierAgreementCatalogueRow], error)
	FindCustomerContract(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.CustomerContractCatalogueRow, bool, error)
	FindSupplierAgreement(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.SupplierAgreementCatalogueRow, bool, error)
}

// 编译期锁缝:读口形状与端口保持一致。
var _ CommercialRelationCatalogueReader = ports.CommercialRelationCatalogueRead(nil)

// 两个端点各自唯一的业务成格;空册也是这一格(ADR-0077 Decision 四)。
const (
	outcomeCustomerContractsListed  = "CUSTOMER_CONTRACTS_LISTED"
	outcomeSupplierAgreementsListed = "SUPPLIER_AGREEMENTS_LISTED"
)

// 客户合同与供应商协议**各立入口**,不并进 /commercial-policies 的 kind 分派,也不
// 合成第三个带 kind 的入口。两层理由:
//
// 其一,合同与协议不是策略。并进去之后那个参数名就开始说谎,而路径是对外契约的一
// 部分,日后改的代价比现在分开大。
//
// 其二——这条更要紧——**那个 kind 分的是页签,不是种类**。/commercial-policies 服务
// 的是「商业规则与策略」一页里的五个页签,一页一入口;而合同与协议是管理台上两张
// 独立的页,照 /commercial-service-products 的先例各配一个入口。把两张页折进一个带
// kind 的入口,会让「页面加一个页签」和「产品多一类目录」在契约上长成同一个动作。

// 合同与协议列表端点的查询参数各按本册声明解码(ports.CustomerContractPages、SupplierAgreementPages;ADR-0144 决定六),
// 在 Intake 之后:渠道未配置时对一切请求同答 403(ADR-0055 决定三)。

// NewQueryCustomerContractsEndpoint 交回客户与合同目录查阅的 HTTP 入口
// (GET /commercial-customer-contracts,ADR-0077)。
func NewQueryCustomerContractsEndpoint(
	intake CommercialCatalogueIntake,
	reader CommercialRelationCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}

		pageQuery, err := ports.CustomerContractPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListCustomerContracts(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			// 读不回是答案未形成,不是「空目录」——伪装成后者会让一次该重试的故障变成
			// 一份看起来如实的空册。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		bodies := make([]customerContractBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, customerContractBodyOf(row))
		}
		writeJSON(response, http.StatusOK, customerContractListResponse{
			Outcome:   outcomeCustomerContractsListed,
			Contracts: bodies,
			Page:      page.Page(query.Limit),
		})
	})
}

// NewQuerySupplierAgreementsEndpoint 交回供应商协议目录查阅的 HTTP 入口
// (GET /commercial-supplier-agreements,ADR-0077)。
func NewQuerySupplierAgreementsEndpoint(
	intake CommercialCatalogueIntake,
	reader CommercialRelationCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}

		pageQuery, err := ports.SupplierAgreementPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListSupplierAgreements(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		bodies := make([]supplierAgreementBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, supplierAgreementBodyOf(row))
		}
		writeJSON(response, http.StatusOK, supplierAgreementListResponse{
			Outcome:    outcomeSupplierAgreementsListed,
			Agreements: bodies,
			Page:       page.Page(query.Limit),
		})
	})
}

type customerContractListResponse struct {
	Outcome   string                 `json:"outcome"`
	Contracts []customerContractBody `json:"contracts"`
	Page      cataloguepage.Page     `json:"page"`
}

// customerContractBody 逐字段透出版本壳与正文。
//
// contentRegistered 是一个显式布尔而不是靠 bindings 数组的长度去推:**无正文行**与
// **有正文行零绑定**在「零绑定」上撞成同一个可观察签名,而两者的恢复动作相反(前者
// 去登记正文,后者无事可做——那份合同就是没对任何费用范围作约定)。把这个区别做进
// 结构,读的人不必去分辨;0012 迁移专门用父子两表表达的就是它。
//
// deliveryConditions 是合同层交付条件那一节(0030;票 admin-write-faces/25),与正文是两层各自可缺:
// 缺席即这一版没有合同层声明,不由 contentRegistered 推,也不反过来推它。
type customerContractBody struct {
	ObjectID           string                 `json:"objectId"`
	Version            string                 `json:"version"`
	Scope              string                 `json:"scope"`
	Status             string                 `json:"status"`
	EffectiveStartsAt  string                 `json:"effectiveStartsAt"`
	EffectiveEndsAt    string                 `json:"effectiveEndsAt,omitempty"`
	PublishedAt        string                 `json:"publishedAt"`
	ContentRegistered  bool                   `json:"contentRegistered"`
	RulePackageID      string                 `json:"rulePackageId,omitempty"`
	CustomerAccountID  string                 `json:"customerAccountId,omitempty"`
	DeclaredAt         string                 `json:"declaredAt,omitempty"`
	Bindings           []controlBindingBody   `json:"bindings"`
	DeliveryConditions *deliveryConditionBody `json:"deliveryConditions,omitempty"`
	// SellPriceArrangement 是销售价格约定那一节（0049；ADR-0380 决定一）：缺键即这一版合同没有销售价格约定，不由
	// contentRegistered 推，也不拿空列表顶。键名镜像受控批文与录入载荷。
	SellPriceArrangement *sellPriceArrangementBody `json:"sellPriceArrangement,omitempty"`
	// SigningEvidenceRegistered 是这一版旁边有没有至少一条签署证据。布尔总在场：缺键会被读成「没问过」。
	SigningEvidenceRegistered bool `json:"signingEvidenceRegistered"`

	versionClosureBody
}

// sellPriceArrangementBody 里 sources 恒为数组、按合同声明的顺序；noSellPriceBasis 只在合同显式不计销售价时在场，
// 此时 sources 为空数组。
type sellPriceArrangementBody struct {
	Sources          []sellPriceSourceBody `json:"sources"`
	NoSellPriceBasis string                `json:"noSellPriceBasis,omitempty"`
	DeclaredAt       string                `json:"declaredAt"`
}

type sellPriceSourceBody struct {
	PricingScope string `json:"pricingScope"`
}

func sellPriceArrangementBodyOf(row *ports.SellPriceArrangementCatalogueRow) *sellPriceArrangementBody {
	if row == nil {
		return nil
	}
	body := &sellPriceArrangementBody{
		Sources:          make([]sellPriceSourceBody, 0, len(row.Sources)),
		NoSellPriceBasis: row.NoSellPriceBasis,
		DeclaredAt:       rfc3339(row.DeclaredAt),
	}
	for _, source := range row.Sources {
		body.Sources = append(body.Sources, sellPriceSourceBody{PricingScope: source})
	}
	return body
}

// controlBindingBody 里 policyId 与 basis 恰有一个在场,与库上 CHECK 同形;装载口
// 已经拦下两空的坏行,这里照实转写。
type controlBindingBody struct {
	ChargeScope string `json:"chargeScope"`
	PolicyID    string `json:"policyId,omitempty"`
	Basis       string `json:"inapplicabilityBasis,omitempty"`
}

func customerContractBodyOf(row ports.CustomerContractCatalogueRow) customerContractBody {
	body := customerContractBody{
		ObjectID:                  row.ObjectID,
		Version:                   row.VersionLabel,
		Scope:                     row.Scope,
		Status:                    row.Status,
		EffectiveStartsAt:         rfc3339(row.EffectiveStartsAt),
		PublishedAt:               rfc3339(row.PublishedAt),
		ContentRegistered:         row.HasContent,
		Bindings:                  make([]controlBindingBody, 0, len(row.Bindings)),
		DeliveryConditions:        deliveryConditionBodyOf(row.DeliveryConditions),
		SigningEvidenceRegistered: row.SigningEvidenceRegistered,
	}
	body.SellPriceArrangement = sellPriceArrangementBodyOf(row.SellPriceArrangement)
	body.versionClosureBody = closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt)
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if row.HasContent {
		body.RulePackageID = row.RulePackageID
		body.CustomerAccountID = row.CustomerAccountID
		body.DeclaredAt = rfc3339(row.DeclaredAt)
	}
	for _, binding := range row.Bindings {
		body.Bindings = append(body.Bindings, controlBindingBody{
			ChargeScope: binding.ChargeScope,
			PolicyID:    binding.PolicyID,
			Basis:       binding.InapplicabilityBasis,
		})
	}
	return body
}

type supplierAgreementListResponse struct {
	Outcome    string                  `json:"outcome"`
	Agreements []supplierAgreementBody `json:"agreements"`
	Page       cataloguepage.Page      `json:"page"`
}

// supplierAgreementBody 逐字段透出版本壳与正文(0021)。
//
// contentRegistered 与 customerContractBody 同款:壳在正文缺是合法状态,正文各键只在它为真
// 时在场——拿空串兼作「没登记」会让一份供应商标识为空的坏行与一份未登记的正文长得一样。
// 方向不透出:领域恒为 BUY,库上不成列,转写一个常量等于为同一件事立第二个口径。
type supplierAgreementBody struct {
	Events      []ports.SupplierDecision `json:"events,omitempty"`
	Profile     *domain.AgreementProfile `json:"profile,omitempty"`
	Submitter   string                   `json:"submitter,omitempty"`
	SubmittedAt *time.Time               `json:"submittedAt,omitempty"`
	Approver    string                   `json:"approver,omitempty"`
	ApprovedAt  *time.Time               `json:"approvedAt,omitempty"`
	Publisher   string                   `json:"publisher,omitempty"`

	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	Status            string `json:"status"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	PublishedAt       string `json:"publishedAt"`

	ContentRegistered         bool   `json:"contentRegistered"`
	SigningEvidenceRegistered bool   `json:"signingEvidenceRegistered"`
	Supplier                  string `json:"supplier,omitempty"`
	LegalEntity               string `json:"legalEntity,omitempty"`
	PurchasePlan              string `json:"purchasePlan,omitempty"`
	// AdditionalPurchasePlans 是另约定的采购价卡，没约定时缺席。
	AdditionalPurchasePlans []string `json:"additionalPurchasePlans,omitempty"`
	// ChargeConditions 是收费发生条件，一个原因都没声明时缺席。
	ChargeConditions []chargeConditionBody `json:"chargeConditions,omitempty"`
	// Liability 是责任条款，整节没约定时缺席。
	Liability                  *supplierLiabilityBody `json:"liability,omitempty"`
	AgreementScope             string                 `json:"agreementScope,omitempty"`
	AgreementEffectiveStartsAt string                 `json:"agreementEffectiveStartsAt,omitempty"`
	AgreementEffectiveEndsAt   string                 `json:"agreementEffectiveEndsAt,omitempty"`
	RegisteredAt               string                 `json:"registeredAt,omitempty"`

	// 收尾（ADR-0233）：截止回显最新一条更正的终点，退役回显后继与时刻；没收尾时三格缺席。
	SelectionEndsAt  string `json:"selectionEndsAt,omitempty"`
	SuccessorVersion string `json:"successorVersion,omitempty"`
	RetiredAt        string `json:"retiredAt,omitempty"`
}

// chargeConditionBody 与发布载荷 ChargeConditionPayload 同键：读回来的能原样抄进下一版的草稿。
type chargeConditionBody struct {
	Reason       string `json:"reason"`
	Charged      bool   `json:"charged"`
	QuantityForm string `json:"quantityForm,omitempty"`
}

// supplierLiabilityBody 与发布载荷 SupplierLiabilityPayload 同键，理由同 chargeConditionBody。
type supplierLiabilityBody struct {
	ClaimLimits   []supplierClaimLimitBody `json:"claimLimits,omitempty"`
	Compensations []claimCompensationBody  `json:"compensations,omitempty"`
}

type supplierClaimLimitBody struct {
	ClaimKind  string `json:"claimKind,omitempty"`
	StartsFrom string `json:"startsFrom"`
	NoticeDays int    `json:"noticeDays,omitempty"`
	ClaimDays  int    `json:"claimDays"`
	Calendar   string `json:"calendar"`
	CountsWhen string `json:"countsWhen"`
}

func supplierLiabilityBodyOf(row ports.SupplierAgreementCatalogueRow) *supplierLiabilityBody {
	if len(row.ClaimLimits) == 0 && len(row.Compensations) == 0 {
		return nil
	}
	body := &supplierLiabilityBody{}
	for _, limit := range row.ClaimLimits {
		body.ClaimLimits = append(body.ClaimLimits, supplierClaimLimitBody(limit))
	}
	for _, compensation := range row.Compensations {
		body.Compensations = append(body.Compensations, claimCompensationBody(compensation))
	}
	return body
}

// versionClosureBody 是五本目录（服务产品、客户合同、授权规则、接受前财务控制策略、客户服务规则）答复体共用的收尾三键，
// 内嵌后与供应商协议的三键同名同形；没收尾时三键缺席。
type versionClosureBody struct {
	SelectionEndsAt  string `json:"selectionEndsAt,omitempty"`
	SuccessorVersion string `json:"successorVersion,omitempty"`
	RetiredAt        string `json:"retiredAt,omitempty"`
}

func closureBodyOf(hasCut bool, cutAt time.Time, successor string, retiredAt time.Time) versionClosureBody {
	var body versionClosureBody
	if hasCut {
		body.SelectionEndsAt = rfc3339(cutAt)
	}
	if successor != "" {
		body.SuccessorVersion = successor
		body.RetiredAt = rfc3339(retiredAt)
	}
	return body
}

func supplierAgreementBodyOf(row ports.SupplierAgreementCatalogueRow) supplierAgreementBody {
	body := supplierAgreementBody{
		Events: row.Events, Profile: row.Profile, Submitter: row.Submitter, SubmittedAt: row.SubmittedAt, Approver: row.Approver, ApprovedAt: row.ApprovedAt, Publisher: row.Publisher,
		ObjectID:                  row.ObjectID,
		Version:                   row.VersionLabel,
		Scope:                     row.Scope,
		Status:                    row.Status,
		EffectiveStartsAt:         rfc3339(row.EffectiveStartsAt),
		PublishedAt:               rfc3339(row.PublishedAt),
		ContentRegistered:         row.HasContent,
		SigningEvidenceRegistered: row.SigningEvidenceRegistered,
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if row.HasContent {
		body.Supplier = row.Supplier
		body.LegalEntity = row.LegalEntity
		body.PurchasePlan = row.PurchasePlan
		if len(row.AdditionalPurchasePlans) > 0 {
			body.AdditionalPurchasePlans = row.AdditionalPurchasePlans
		}
		for _, condition := range row.ChargeConditions {
			body.ChargeConditions = append(body.ChargeConditions, chargeConditionBody{
				Reason: condition.Reason, Charged: condition.Charged, QuantityForm: condition.QuantityForm,
			})
		}
		body.Liability = supplierLiabilityBodyOf(row)
		body.AgreementScope = row.AgreementScope
		body.AgreementEffectiveStartsAt = rfc3339(row.AgreementEffectiveStartsAt)
		body.RegisteredAt = rfc3339(row.RegisteredAt)
		if row.HasAgreementEffectiveEnd {
			body.AgreementEffectiveEndsAt = rfc3339(row.AgreementEffectiveEndsAt)
		}
	}
	if row.HasSelectionCut {
		body.SelectionEndsAt = rfc3339(row.SelectionEndsAt)
	}
	if row.Successor != "" {
		body.SuccessorVersion = row.Successor
		body.RetiredAt = rfc3339(row.RetiredAt)
	}
	return body
}
