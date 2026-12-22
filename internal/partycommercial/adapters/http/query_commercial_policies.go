package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// CommercialPolicyCatalogueReader 是商业策略目录端点消费的读口。
type CommercialPolicyCatalogueReader interface {
	ListAcceptanceRulePackages(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.AcceptanceRulePackageRow], error)
	ListPreAcceptanceControls(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.PreAcceptanceControlRow], error)
	ListPricePolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.PricePolicyRow], error)
	ListSettlementPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SettlementPolicyRow], error)
	ListAsOfPolicyDeclarations(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.AsOfPolicyRow], error)
	ListAuthorizationRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.AuthorizationRuleRow], error)
	ListCreditPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CreditPolicyRow], error)
	ListCustomerServiceRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CustomerServiceRuleRow], error)
	ListPreAcceptanceFinancialControlPolicies(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.PreAcceptanceFinancialControlPolicyRow], error)
	FindAcceptanceRulePackage(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.AcceptanceRulePackageRow, bool, error)
	FindPricePolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.PricePolicyRow, bool, error)
	FindSettlementPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.SettlementPolicyRow, bool, error)
	FindAuthorizationRule(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.AuthorizationRuleRow, bool, error)
	FindCreditPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.CreditPolicyRow, bool, error)
	FindCustomerServiceRule(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.CustomerServiceRuleRow, bool, error)
	FindPreAcceptanceFinancialControlPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (ports.PreAcceptanceFinancialControlPolicyRow, bool, error)
}

// 编译期锁缝:读口形状与端口保持一致。
var _ CommercialPolicyCatalogueReader = ports.CommercialPolicyCatalogueRead(nil)

// outcomeCommercialPoliciesListed 是本端点唯一的业务成格,kind 随响应回显;空册也是
// 这一格(ADR-0077 Decision 四)。
const outcomeCommercialPoliciesListed = "COMMERCIAL_POLICIES_LISTED"

// 策略种类的封闭集(票 master-data-wiring/05:?kind= 分派)。种类命名**册子**而不是
// 商业对象类别:接受前财务控制声明挂在客户合同版本下、时点锚声明挂在接单规则包版本
// 下,拿对象类别当种类名会指错拥有者。没有正文册的对象类别不在集合里——预留一格就是替
// 租户拟一种它还没有的册子;正文册落库那天再扩(客户服务规则版本随 0023 进的正是这条路)。
//
// kindAuthorizationRule、kindCreditPolicy、kindCustomerServiceRule 与 kindPreAcceptanceFinancialControlPolicy
// 的名字**恰好**是商业对象类别,不是上面那条的例外:它拦的是拥有者指错,而这几格上列的对象就是那类
// 版本自己(取消授权目录挂在授权规则下、信用正文挂在信用政策下、期限与材料挂在客户服务规则版本下、
// 控制项挂在策略版本下)——拥有者与被列者同一,与 kindAcceptanceRulePackage 同形。
//
// kindPreAcceptanceControl 与 kindPreAcceptanceFinancialControlPolicy 是两本册不是一本的两个名字:
// 前者列挂在客户合同版本下的声明(0007,答「这份合同要不要」),后者列策略版本自己的正文(0024,答
// 「控制怎么做」,ADR-0115)。票 admin-write-faces/06 立票时后者「发布得出来、管理台看不见」,补的
// 就是这一格。
const (
	kindAcceptanceRulePackage               = "ACCEPTANCE_RULE_PACKAGE"
	kindPreAcceptanceControl                = "PRE_ACCEPTANCE_CONTROL"
	kindPricePolicy                         = "PRICE_POLICY"
	kindSettlementPolicy                    = "SETTLEMENT_POLICY"
	kindAsOfPolicy                          = "AS_OF_POLICY"
	kindAuthorizationRule                   = "AUTHORIZATION_RULE"
	kindCreditPolicy                        = "CREDIT_POLICY"
	kindCustomerServiceRule                 = "CUSTOMER_SERVICE_RULE"
	kindPreAcceptanceFinancialControlPolicy = "PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY"
)

// commercialPolicyPages 把每种 kind 对到它那一册的查询声明；不在表里的 kind 即集外。
var commercialPolicyPages = map[string]*cataloguepage.Catalogue{
	kindAcceptanceRulePackage:               ports.AcceptanceRulePackagePages,
	kindPreAcceptanceControl:                ports.PreAcceptanceControlPages,
	kindPricePolicy:                         ports.PricePolicyPages,
	kindSettlementPolicy:                    ports.SettlementPolicyPages,
	kindAsOfPolicy:                          ports.AsOfPolicyPages,
	kindAuthorizationRule:                   ports.AuthorizationRulePages,
	kindCreditPolicy:                        ports.CreditPolicyPages,
	kindCustomerServiceRule:                 ports.CustomerServiceRulePages,
	kindPreAcceptanceFinancialControlPolicy: ports.PreAcceptanceFinancialControlPolicyPages,
}

// NewQueryCommercialPoliciesEndpoint 交回商业策略目录查阅的 HTTP 入口
// (GET /commercial-policies?kind=,ADR-0077、票 master-data-wiring/05)。
//
// kind 缺席、为空或集外按坏请求拒:各册子的行形状互不相同,替调用方选一种就是猜。这道校验与其余查询参数一样排在
// Intake 之后:渠道未配置时对一切请求同答 403(ADR-0055 决定三),坏 kind 也不例外,没有凭据的调用方探不出有哪几种册子。
//
// 其余查询参数按 kind 选定的那一册声明解码(commercialPolicyPages;ADR-0144 决定六)。kind 在各册声明里是选择器,
// 取值进游标摘要:拿一种的游标去翻另一种答游标不符。
func NewQueryCommercialPoliciesEndpoint(
	intake CommercialCatalogueIntake,
	reader CommercialPolicyCatalogueReader,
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

		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		kind := values.Get("kind")
		pages, known := commercialPolicyPages[kind]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := pages.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		tenant := query.Scope.Tenant()

		switch kind {
		case kindAcceptanceRulePackage:
			serveRulePackages(response, request, reader, tenant, query.Limit, pageQuery)
		case kindPreAcceptanceControl:
			servePreAcceptanceControls(response, request, reader, tenant, query.Limit, pageQuery)
		case kindPricePolicy:
			servePricePolicies(response, request, reader, tenant, query.Limit, pageQuery)
		case kindSettlementPolicy:
			serveSettlementPolicies(response, request, reader, tenant, query.Limit, pageQuery)
		case kindAsOfPolicy:
			serveAsOfPolicies(response, request, reader, tenant, query.Limit, pageQuery)
		case kindAuthorizationRule:
			serveAuthorizationRules(response, request, reader, tenant, query.Limit, pageQuery)
		case kindCreditPolicy:
			serveCreditPolicies(response, request, reader, tenant, query.Limit, pageQuery)
		case kindCustomerServiceRule:
			serveCustomerServiceRules(response, request, reader, tenant, query.Limit, pageQuery)
		case kindPreAcceptanceFinancialControlPolicy:
			servePreAcceptanceFinancialControlPolicies(response, request, reader, tenant, query.Limit, pageQuery)
		}
	})
}

func serveRulePackages(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListAcceptanceRulePackages(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]rulePackageBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, rulePackageBodyOf(row))
	}
	writeJSON(response, http.StatusOK, rulePackageListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindAcceptanceRulePackage,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func servePreAcceptanceControls(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListPreAcceptanceControls(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]preAcceptanceControlBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := preAcceptanceControlBody{
			ContractObjectID: row.ContractObjectID,
			ContractVersion:  row.ContractVersion,
			Requirement:      row.Requirement,
			DeclaredAt:       rfc3339(row.DeclaredAt),
		}
		// 依据只在`不适用`时在场,库上 CHECK 与 requirement 绑定,这里如实转写不补。
		body.NotApplicableBasis = row.NotApplicableBasis
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, preAcceptanceControlListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindPreAcceptanceControl,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func servePricePolicies(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListPricePolicies(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]pricePolicyBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, pricePolicyBodyOf(row))
	}
	writeJSON(response, http.StatusOK, pricePolicyListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindPricePolicy,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func serveSettlementPolicies(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListSettlementPolicies(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]settlementPolicyBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, settlementPolicyBodyOf(row))
	}
	writeJSON(response, http.StatusOK, settlementPolicyListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindSettlementPolicy,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func serveAsOfPolicies(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListAsOfPolicyDeclarations(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]asOfPolicyBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, asOfPolicyBody{
			RulePackageObjectID: row.RulePackageObjectID,
			RulePackageVersion:  row.RulePackageVersion,
			JudgmentType:        row.JudgmentType,
			SemanticsRef:        row.SemanticsRef,
			PolicyVersion:       row.PolicyVersion,
			DeclaredAt:          rfc3339(row.DeclaredAt),
		})
	}
	writeJSON(response, http.StatusOK, asOfPolicyListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindAsOfPolicy,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func serveAuthorizationRules(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListAuthorizationRules(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]authorizationRuleBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, authorizationRuleBodyOf(row))
	}
	writeJSON(response, http.StatusOK, authorizationRuleListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindAuthorizationRule,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func serveCreditPolicies(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListCreditPolicies(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]creditPolicyBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, creditPolicyBodyOf(row))
	}
	writeJSON(response, http.StatusOK, creditPolicyListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindCreditPolicy,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func serveCustomerServiceRules(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListCustomerServiceRules(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]customerServiceRuleBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, customerServiceRuleBodyOf(row))
	}
	writeJSON(response, http.StatusOK, customerServiceRuleListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindCustomerServiceRule,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

func servePreAcceptanceFinancialControlPolicies(
	response http.ResponseWriter,
	request *http.Request,
	reader CommercialPolicyCatalogueReader,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListPreAcceptanceFinancialControlPolicies(request.Context(), tenant, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]preAcceptanceFinancialControlPolicyBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, preAcceptanceFinancialControlPolicyBodyOf(row))
	}
	writeJSON(response, http.StatusOK, preAcceptanceFinancialControlPolicyListResponse{
		Outcome:  outcomeCommercialPoliciesListed,
		Kind:     kindPreAcceptanceFinancialControlPolicy,
		Policies: bodies,
		Page:     page.Page(limit),
	})
}

// 各册子各自的响应与行体。字段名不共享一套泛化壳:各册行形状互不相同,共享壳要么
// 空出大半字段,要么把强类型折成 any——kind 回显加各自成形的 policies 数组,调用方
// 按 kind 择形状。page 是各册同形的翻页块(ADR-0144)。

type rulePackageListResponse struct {
	Outcome  string             `json:"outcome"`
	Kind     string             `json:"kind"`
	Policies []rulePackageBody  `json:"policies"`
	Page     cataloguepage.Page `json:"page"`
}

type assembledRuleBody struct {
	Category  string `json:"category"`
	Reference string `json:"reference"`
}

type finalRuleBody struct {
	Outcome   string `json:"outcome"`
	FinalKind string `json:"finalKind"`
}

// rulePackageBody 除规则集外还带两族阶段内容声明(0013:收寄资格、终局规则)。
//
// 两个 *Declared 布尔与票 01 的 contentRegistered 同款:未声明与「声明了但为空」都
// 表现为空数组,恢复动作却相反,少了布尔调用方分不开。allowedIntakeSources 与
// intakeQualificationRefs 分两个字段而不是并成一栏——前者不允许空、后者允许显式空,
// 两者的「空」不是同一件事。
type rulePackageBody struct {
	ObjectID          string              `json:"objectId"`
	Version           string              `json:"version"`
	ServiceProduct    string              `json:"serviceProduct"`
	Contract          string              `json:"contract"`
	LegalEntity       string              `json:"legalEntity"`
	Scope             string              `json:"scope"`
	EffectiveStartsAt string              `json:"effectiveStartsAt"`
	EffectiveEndsAt   string              `json:"effectiveEndsAt,omitempty"`
	DeclaredAt        string              `json:"declaredAt"`
	Rules             []assembledRuleBody `json:"rules"`

	IntakeQualificationDeclared bool     `json:"intakeQualificationDeclared"`
	AllowedIntakeSources        []string `json:"allowedIntakeSources"`
	IntakeQualificationRefs     []string `json:"intakeQualificationRefs"`

	FinalRulesDeclared bool            `json:"finalRulesDeclared"`
	FinalRules         []finalRuleBody `json:"finalRules"`

	// versionScope 是所属版本的适用范围，收尾按它点名；scope 是正文自己声明的那一个，两者可以不同。
	VersionScope string `json:"versionScope"`
	Status       string `json:"status"`
	versionClosureBody
}

func rulePackageBodyOf(row ports.AcceptanceRulePackageRow) rulePackageBody {
	body := rulePackageBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		ServiceProduct:    row.ServiceProduct,
		Contract:          row.Contract,
		LegalEntity:       row.LegalEntity,
		Scope:             row.Scope,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		DeclaredAt:        rfc3339(row.DeclaredAt),
		Rules:             make([]assembledRuleBody, 0, len(row.Rules)),

		IntakeQualificationDeclared: row.HasIntakeQualification,
		AllowedIntakeSources:        append([]string{}, row.AllowedIntakeSources...),
		IntakeQualificationRefs:     append([]string{}, row.IntakeQualificationRefs...),

		FinalRulesDeclared: row.HasFinalRules,
		FinalRules:         make([]finalRuleBody, 0, len(row.FinalRules)),

		VersionScope:       row.VersionScope,
		Status:             row.Status,
		versionClosureBody: closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt),
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	for _, rule := range row.Rules {
		body.Rules = append(body.Rules, assembledRuleBody{
			Category:  rule.Category,
			Reference: rule.Reference,
		})
	}
	for _, final := range row.FinalRules {
		body.FinalRules = append(body.FinalRules, finalRuleBody{
			Outcome:   final.Outcome,
			FinalKind: final.FinalKind,
		})
	}
	return body
}

type preAcceptanceControlListResponse struct {
	Outcome  string                     `json:"outcome"`
	Kind     string                     `json:"kind"`
	Policies []preAcceptanceControlBody `json:"policies"`
	Page     cataloguepage.Page         `json:"page"`
}

type preAcceptanceControlBody struct {
	ContractObjectID   string `json:"contractObjectId"`
	ContractVersion    string `json:"contractVersion"`
	Requirement        string `json:"requirement"`
	NotApplicableBasis string `json:"notApplicableBasis,omitempty"`
	DeclaredAt         string `json:"declaredAt"`
}

type pricePolicyListResponse struct {
	Outcome  string             `json:"outcome"`
	Kind     string             `json:"kind"`
	Policies []pricePolicyBody  `json:"policies"`
	Page     cataloguepage.Page `json:"page"`
}

// pricePolicyBody 是价格政策正文加它声明的计价口径（0022,票 party-commercial-context-gaps/06）。
//
// caliberDeclared 与 caliber 节成对:0010 早于 0022,只有正文没有口径的行是合法状态,布尔让调用方
// 分得开「没登记口径」与「口径节缺了」。口径节里两处可缺的键(分类、fx)都是口径说出的真话——
// 不适用因而没有分类、不涉外币因而没有汇率——所以用 omitempty 让键不在场,而不是补空串让人去猜
// 空串是「没有」还是「没填」。
//
// historicalVolumetricFactor 只在 0041 迁移之前登下的销售行上在场:那一格原样留册、不参与计价
// (ports.PricePolicyRow.HistoricalVolumetricFactor 的注释)。键名不沿用 volumetricFactor,是不让
// 照旧读法的调用方把它当成现行口径的一格,页面据以标「不参与计价」。
type pricePolicyBody struct {
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Direction         string `json:"direction"`
	PlanRef           string `json:"planRef"`
	PlanDirection     string `json:"planDirection"`
	BindingConversion string `json:"bindingConversion"`
	PolicyScope       string `json:"policyScope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	RegisteredAt      string `json:"registeredAt"`

	CaliberDeclared bool                    `json:"caliberDeclared"`
	Caliber         *pricePolicyCaliberBody `json:"caliber,omitempty"`

	Scope  string `json:"scope"`
	Status string `json:"status"`
	versionClosureBody
}

type pricePolicyCaliberBody struct {
	TaxDisposition             string         `json:"taxDisposition"`
	TaxClassification          string         `json:"taxClassification,omitempty"`
	HistoricalVolumetricFactor string         `json:"historicalVolumetricFactor,omitempty"`
	Fx                         *fxCaliberBody `json:"fx,omitempty"`
	RegisteredAt               string         `json:"registeredAt"`
}

type fxCaliberBody struct {
	QuoteType         string `json:"quoteType"`
	AsOfSemantics     string `json:"asOfSemantics"`
	AsOfPolicyVersion string `json:"asOfPolicyVersion"`
}

func pricePolicyBodyOf(row ports.PricePolicyRow) pricePolicyBody {
	body := pricePolicyBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		Direction:         row.Direction,
		PlanRef:           row.PlanRef,
		PlanDirection:     row.PlanDirection,
		BindingConversion: row.BindingConversion,
		PolicyScope:       row.PolicyScope,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		RegisteredAt:      rfc3339(row.RegisteredAt),
		CaliberDeclared:   row.HasCaliber,

		Scope:              row.VersionScope,
		Status:             row.Status,
		versionClosureBody: closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt),
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if row.HasCaliber {
		caliber := &pricePolicyCaliberBody{
			TaxDisposition:             row.TaxDisposition,
			TaxClassification:          row.TaxClassification,
			HistoricalVolumetricFactor: row.HistoricalVolumetricFactor,
			RegisteredAt:               rfc3339(row.CaliberRegisteredAt),
		}
		if row.HasFx {
			caliber.Fx = &fxCaliberBody{
				QuoteType:         row.FxQuoteType,
				AsOfSemantics:     row.FxAsOfSemantics,
				AsOfPolicyVersion: row.FxAsOfPolicyVersion,
			}
		}
		body.Caliber = caliber
	}
	return body
}

type settlementPolicyListResponse struct {
	Outcome  string                 `json:"outcome"`
	Kind     string                 `json:"kind"`
	Policies []settlementPolicyBody `json:"policies"`
	Page     cataloguepage.Page     `json:"page"`
}

// settlementPolicyBody 的 scope、status 与收尾回显取自所属版本：同一格上定过两版时，靠它们看得出还有没有两版一起参选。
type settlementPolicyBody struct {
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	Status            string `json:"status"`
	Method            string `json:"method"`
	LegalEntity       string `json:"legalEntity"`
	Counterparty      string `json:"counterparty"`
	ContractLabel     string `json:"contractLabel"`
	ChargeScope       string `json:"chargeScope"`
	Currency          string `json:"currency"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	RegisteredAt      string `json:"registeredAt"`
	versionClosureBody
}

func settlementPolicyBodyOf(row ports.SettlementPolicyRow) settlementPolicyBody {
	body := settlementPolicyBody{
		versionClosureBody: closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt),

		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		Scope:             row.VersionScope,
		Status:            row.Status,
		Method:            row.Method,
		LegalEntity:       row.LegalEntity,
		Counterparty:      row.Counterparty,
		ContractLabel:     row.ContractLabel,
		ChargeScope:       row.ChargeScope,
		Currency:          row.Currency,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		RegisteredAt:      rfc3339(row.RegisteredAt),
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	return body
}

type asOfPolicyListResponse struct {
	Outcome  string             `json:"outcome"`
	Kind     string             `json:"kind"`
	Policies []asOfPolicyBody   `json:"policies"`
	Page     cataloguepage.Page `json:"page"`
}

type asOfPolicyBody struct {
	RulePackageObjectID string `json:"rulePackageObjectId"`
	RulePackageVersion  string `json:"rulePackageVersion"`
	JudgmentType        string `json:"judgmentType"`
	SemanticsRef        string `json:"semanticsRef"`
	PolicyVersion       string `json:"policyVersion"`
	DeclaredAt          string `json:"declaredAt"`
}

type creditPolicyListResponse struct {
	Outcome  string             `json:"outcome"`
	Kind     string             `json:"kind"`
	Policies []creditPolicyBody `json:"policies"`
	Page     cataloguepage.Page `json:"page"`
}

// creditPolicyBody 的额度是两个指针键恰一在场:金额行只长 limitMinor、比例行只长
// limitRatioBasisPoints。用指针而不是 omitempty 的整数——零额度是合法的商业声明
// （「授予零信用」），omitempty 会把它抹成「没声明」，而那两件事要人做的事相反。
// 比例行带 ratioBase（ADR-0129）；0029 之前登进去的未声明存量比例行没有这一键，读面照实缺席不补。
type creditPolicyBody struct {
	ObjectID              string `json:"objectId"`
	Version               string `json:"version"`
	LegalEntity           string `json:"legalEntity"`
	AuthorityLevel        string `json:"authorityLevel"`
	ChargeType            string `json:"chargeType"`
	LimitMinor            *int64 `json:"limitMinor,omitempty"`
	LimitRatioBasisPoints *int64 `json:"limitRatioBasisPoints,omitempty"`
	RatioBase             string `json:"ratioBase,omitempty"`
	EffectiveStartsAt     string `json:"effectiveStartsAt"`
	EffectiveEndsAt       string `json:"effectiveEndsAt,omitempty"`
	RegisteredAt          string `json:"registeredAt"`

	Scope  string `json:"scope"`
	Status string `json:"status"`
	versionClosureBody
}

func creditPolicyBodyOf(row ports.CreditPolicyRow) creditPolicyBody {
	body := creditPolicyBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		LegalEntity:       row.LegalEntity,
		AuthorityLevel:    row.AuthorityLevel,
		ChargeType:        row.ChargeType,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		RegisteredAt:      rfc3339(row.RegisteredAt),

		Scope:              row.VersionScope,
		Status:             row.Status,
		versionClosureBody: closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt),
	}
	if row.HasAmount {
		minor := row.LimitMinor
		body.LimitMinor = &minor
	} else {
		bps := row.LimitRatioBasisPoints
		body.LimitRatioBasisPoints = &bps
		body.RatioBase = row.RatioBase
	}
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	return body
}

type authorizationRuleListResponse struct {
	Outcome  string                  `json:"outcome"`
	Kind     string                  `json:"kind"`
	Policies []authorizationRuleBody `json:"policies"`
	Page     cataloguepage.Page      `json:"page"`
}

type cancellationAuthorityBody struct {
	Party         string `json:"party"`
	RuleReference string `json:"ruleReference"`
}

// authorizationRuleBody 是授权规则版本壳加它的取消授权目录。
//
// cancellationAuthorityDeclared 这个布尔在本族比别处更要紧:数组里少一个请求方**不是**
// 少一份声明,而是这份目录说出的真话(该请求方不许取消)。调用方只有先看布尔才知道
// 手上这份空缺属于哪一种,判据见 ports.AuthorizationRuleRow。
type authorizationRuleBody struct {
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	Status            string `json:"status"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	PublishedAt       string `json:"publishedAt"`

	CancellationAuthorityDeclared bool                        `json:"cancellationAuthorityDeclared"`
	DeclaredAt                    string                      `json:"declaredAt,omitempty"`
	CancellationAuthorities       []cancellationAuthorityBody `json:"cancellationAuthorities"`

	// PricePolicy 是这一版指名的商业价格政策，给价卡做方向授权用；缺席即这一版不给价卡授权。键名与同册的筛选维相同。
	PricePolicy string `json:"pricePolicy,omitempty"`

	// AuthorityGrant 是这一版带的授予；缺席即这一版没有授予。
	AuthorityGrant *authorityGrantBody `json:"authorityGrant,omitempty"`

	versionClosureBody
}

// authorityGrantBody 是授予的上列形状，键名与发布载荷的同名一节相同。
type authorityGrantBody struct {
	Action            string `json:"action"`
	LegalEntity       string `json:"legalEntity"`
	Level             string `json:"level"`
	Scope             string `json:"scope"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
}

func authorizationRuleBodyOf(row ports.AuthorizationRuleRow) authorizationRuleBody {
	body := authorizationRuleBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		Scope:             row.Scope,
		Status:            row.Status,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		PublishedAt:       rfc3339(row.PublishedAt),
		PricePolicy:       row.PricePolicyID,

		CancellationAuthorityDeclared: row.HasCancellationAuthority,
		CancellationAuthorities:       make([]cancellationAuthorityBody, 0, len(row.CancellationAuthorities)),
	}
	body.versionClosureBody = closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt)
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if row.HasCancellationAuthority {
		body.DeclaredAt = rfc3339(row.DeclaredAt)
	}
	if row.HasGrant {
		body.AuthorityGrant = &authorityGrantBody{
			Action:            row.Grant.Action,
			LegalEntity:       row.Grant.LegalEntity,
			Level:             row.Grant.Level,
			Scope:             row.Grant.Scope,
			EffectiveStartsAt: rfc3339(row.Grant.EffectiveStartsAt),
		}
		if row.Grant.HasEffectiveEnd {
			body.AuthorityGrant.EffectiveEndsAt = rfc3339(row.Grant.EffectiveEndsAt)
		}
	}
	for _, authority := range row.CancellationAuthorities {
		body.CancellationAuthorities = append(body.CancellationAuthorities, cancellationAuthorityBody{
			Party:         authority.Party,
			RuleReference: authority.RuleReference,
		})
	}
	return body
}

type customerServiceRuleListResponse struct {
	Outcome  string                    `json:"outcome"`
	Kind     string                    `json:"kind"`
	Policies []customerServiceRuleBody `json:"policies"`
	Page     cataloguepage.Page        `json:"page"`
}

// customerServiceRuleBody 是客户服务规则版本壳加它登记过的正文（0023，ADR-0104）。
//
// contentRegistered 与 content 节成对，判据同 pricePolicyBody 的 caliberDeclared：壳可先入册、正文随
// 发布登记，「壳在、正文不在」是合法状态——而且正是 visibility-exception 点读答未登记、两维停在未决的
// 那个状态，布尔让调用方一眼分得开「这一版还没登正文」与「正文节缺了」。正文节里产品 / 合同恰一键在场
// （omitempty 让另一键不长出来），期限与材料两数组一律在场——无客户差异的那一项是空数组，那是正文说出
// 的真话；两项合起来至少一项由写入把守，这里如实转写。
type customerServiceRuleBody struct {
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	Status            string `json:"status"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	PublishedAt       string `json:"publishedAt"`

	ContentRegistered bool                            `json:"contentRegistered"`
	Content           *customerServiceRuleContentBody `json:"content,omitempty"`

	versionClosureBody
}

type customerServiceRuleContentBody struct {
	ServiceProduct   string                 `json:"serviceProduct,omitempty"`
	CustomerContract string                 `json:"customerContract,omitempty"`
	ResponsibleParty string                 `json:"responsibleParty"`
	Scope            string                 `json:"scope"`
	RegisteredAt     string                 `json:"registeredAt"`
	ClaimDeadlines   []claimDeadlineBody    `json:"claimDeadlines"`
	MinimumMaterials []minimumMaterialsBody `json:"minimumMaterials"`
	// 键名与发布载荷、规范化文档同一套；空清单即这一版没写赔付。
	ClaimCompensations []claimCompensationBody `json:"claimCompensations"`
}

// claimCompensationBody 的 claimKind 缺席即管全部索赔类型；金额缺席即没有那一项。
type claimCompensationBody struct {
	ClaimKind                string `json:"claimKind,omitempty"`
	Basis                    string `json:"basis"`
	RatioBasisPoints         int64  `json:"ratioBasisPoints,omitempty"`
	Currency                 string `json:"currency,omitempty"`
	DeductibleMinor          int64  `json:"deductibleMinor,omitempty"`
	ParcelCapMinor           int64  `json:"parcelCapMinor,omitempty"`
	KilogramCapMinor         int64  `json:"kilogramCapMinor,omitempty"`
	FreightRefundBasisPoints int64  `json:"freightRefundBasisPoints"`
}

// claimDeadlineBody 的 claimKind 缺席即管全部索赔类型。
type claimDeadlineBody struct {
	Kind         string `json:"kind"`
	ClaimKind    string `json:"claimKind,omitempty"`
	StartEvent   string `json:"startEvent"`
	DurationDays int    `json:"durationDays"`
	Calendar     string `json:"calendar"`
}

type minimumMaterialsBody struct {
	ClaimKind string   `json:"claimKind"`
	Materials []string `json:"materials"`
}

func customerServiceRuleBodyOf(row ports.CustomerServiceRuleRow) customerServiceRuleBody {
	body := customerServiceRuleBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		Scope:             row.Scope,
		Status:            row.Status,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		PublishedAt:       rfc3339(row.PublishedAt),
		ContentRegistered: row.HasContent,
	}
	body.versionClosureBody = closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt)
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if !row.HasContent {
		return body
	}
	content := &customerServiceRuleContentBody{
		ServiceProduct:     row.ServiceProduct,
		CustomerContract:   row.CustomerContract,
		ResponsibleParty:   row.ResponsibleParty,
		Scope:              row.RuleScope,
		RegisteredAt:       rfc3339(row.RegisteredAt),
		ClaimDeadlines:     make([]claimDeadlineBody, 0, len(row.ClaimDeadlines)),
		MinimumMaterials:   make([]minimumMaterialsBody, 0, len(row.MinimumMaterials)),
		ClaimCompensations: make([]claimCompensationBody, 0, len(row.Compensations)),
	}
	for _, compensation := range row.Compensations {
		content.ClaimCompensations = append(content.ClaimCompensations, claimCompensationBody(compensation))
	}
	for _, deadline := range row.ClaimDeadlines {
		content.ClaimDeadlines = append(content.ClaimDeadlines, claimDeadlineBody{
			Kind:         deadline.Kind,
			ClaimKind:    deadline.ClaimKind,
			StartEvent:   deadline.StartEvent,
			DurationDays: deadline.DurationDays,
			Calendar:     deadline.Calendar,
		})
	}
	for _, materials := range row.MinimumMaterials {
		content.MinimumMaterials = append(content.MinimumMaterials, minimumMaterialsBody{
			ClaimKind: materials.ClaimKind,
			Materials: append([]string{}, materials.Materials...),
		})
	}
	body.Content = content
	return body
}

type preAcceptanceFinancialControlPolicyListResponse struct {
	Outcome  string                                    `json:"outcome"`
	Kind     string                                    `json:"kind"`
	Policies []preAcceptanceFinancialControlPolicyBody `json:"policies"`
	Page     cataloguepage.Page                        `json:"page"`
}

// preAcceptanceFinancialControlPolicyBody 是策略版本壳加它登记过的正文（0024，ADR-0115）。
//
// contentRegistered 与 content 节成对，判据同 customerServiceRuleBody：壳可先入册、正文随发布登记，
// 「壳在、正文不在」是合法状态——正是票 admin-write-faces/06 立票时「发布成功后管理台找不到它」的
// 那个状态，也是 settlement-accounting 点读答`未配置`的状态，布尔让调用方一眼分得开「这一版还没登
// 正文」与「正文节缺了」。正文节里 controls 一律在场且按判断顺序排列；至少一项由写入把守，这里如实
// 转写。控制项的键名与受控 CLI 批文里的同名（control / chargeScope / order / onFailure / responsibility），
// 操作者对照批文与读面时不必换词。
type preAcceptanceFinancialControlPolicyBody struct {
	ObjectID          string `json:"objectId"`
	Version           string `json:"version"`
	Scope             string `json:"scope"`
	Status            string `json:"status"`
	EffectiveStartsAt string `json:"effectiveStartsAt"`
	EffectiveEndsAt   string `json:"effectiveEndsAt,omitempty"`
	PublishedAt       string `json:"publishedAt"`

	ContentRegistered bool                                            `json:"contentRegistered"`
	Content           *preAcceptanceFinancialControlPolicyContentBody `json:"content,omitempty"`

	versionClosureBody
}

type preAcceptanceFinancialControlPolicyContentBody struct {
	JointPassCondition string                         `json:"jointPassCondition"`
	RegisteredAt       string                         `json:"registeredAt"`
	Controls           []preAcceptanceControlItemBody `json:"controls"`
}

type preAcceptanceControlItemBody struct {
	Control        string `json:"control"`
	ChargeScope    string `json:"chargeScope"`
	Order          int    `json:"order"`
	OnFailure      string `json:"onFailure"`
	Responsibility string `json:"responsibility"`
}

func preAcceptanceFinancialControlPolicyBodyOf(row ports.PreAcceptanceFinancialControlPolicyRow) preAcceptanceFinancialControlPolicyBody {
	body := preAcceptanceFinancialControlPolicyBody{
		ObjectID:          row.ObjectID,
		Version:           row.VersionLabel,
		Scope:             row.Scope,
		Status:            row.Status,
		EffectiveStartsAt: rfc3339(row.EffectiveStartsAt),
		PublishedAt:       rfc3339(row.PublishedAt),
		ContentRegistered: row.HasContent,
	}
	body.versionClosureBody = closureBodyOf(row.HasSelectionCut, row.SelectionEndsAt, row.Successor, row.RetiredAt)
	if row.HasEffectiveEnd {
		body.EffectiveEndsAt = rfc3339(row.EffectiveEndsAt)
	}
	if !row.HasContent {
		return body
	}
	content := &preAcceptanceFinancialControlPolicyContentBody{
		JointPassCondition: row.JointPassCondition,
		RegisteredAt:       rfc3339(row.RegisteredAt),
		Controls:           make([]preAcceptanceControlItemBody, 0, len(row.Controls)),
	}
	for _, item := range row.Controls {
		content.Controls = append(content.Controls, preAcceptanceControlItemBody{
			Control:        item.Kind,
			ChargeScope:    item.ChargeScope,
			Order:          item.EvaluationOrder,
			OnFailure:      item.FailureDisposition,
			Responsibility: item.Responsibility,
		})
	}
	body.Content = content
	return body
}
