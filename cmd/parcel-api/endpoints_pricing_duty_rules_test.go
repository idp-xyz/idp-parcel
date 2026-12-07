package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	pricingdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

func init() {
	registerUnwired(pricingDutyRulesWiring{
		// 操作者接入管理面的三只 Intake 由特性自建；装配测试里它们是未配置那一只。
		administrationRead:     pricinghttp.UnconfiguredIntake{},
		administrationApproval: pricinghttp.UnconfiguredIntake{},
		administrationReview:   pricinghttp.UnconfiguredIntake{},
		approval:               unwiredPriceCardApprovalDutyRule{},
		review:                 unwiredReferenceReviewDutyRule{},
		rules:                  unwiredPricingDutyRules{},
	})
}

// 三只占位：装配测试用它们证每一行都接到了处理器、且未配置 Intake 拒在编排之前。
type (
	unwiredPriceCardApprovalDutyRule struct{}
	unwiredReferenceReviewDutyRule   struct{}
	unwiredPricingDutyRules          struct{}
)

func (unwiredPriceCardApprovalDutyRule) Handle(
	context.Context, pricingapp.RegisterPriceCardApprovalDutyRuleCommand,
) (pricingapp.RegisterPriceCardApprovalDutyRuleOutcome, error) {
	return pricingapp.RegisterPriceCardApprovalDutyRuleOutcomeInvalid, errOrchestrationNotWired
}

func (unwiredReferenceReviewDutyRule) Handle(
	context.Context, pricingapp.RegisterReferenceReviewDutyRuleCommand,
) (pricingapp.RegisterReferenceReviewDutyRuleOutcome, error) {
	return pricingapp.RegisterReferenceReviewDutyRuleOutcomeInvalid, errOrchestrationNotWired
}

func (unwiredPricingDutyRules) Handle(context.Context, pricingdomain.TenantID) (pricingapp.PricingDutyRulesReadback, error) {
	return pricingapp.PricingDutyRulesReadback{}, errOrchestrationNotWired
}

// pricingDutyRulesRouter 经登记处的生产构造出两条职责规则那三行：只有令牌校验与操作者册是替身。
func pricingDutyRulesRouter(t *testing.T, db *bentopg.DB, specs ...grantSpec) http.Handler {
	t.Helper()
	minter, err := buildOperatorMinter(acceptingVerifier{}, grantsRegister{specs: specs}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	registries, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	for _, feature := range endpointRegistry {
		if _, owns := feature.lines["/pricing-duty-rules-administration"]; !owns {
			continue
		}
		mounted, err := feature.production(endpointSources{db: db, operatorMinter: minter}, endpointChannels{operatorRegistries: registries})
		if err != nil {
			t.Fatalf("装配计价职责规则：%v", err)
		}
		return httpapi.NewWithEndpoints(buildinfo.Info{}, mounted)
	}
	t.Fatal("登记处里没有计价职责规则的登记行")
	return nil
}

type pricingDutyRuleAnswer struct {
	Registered               bool   `json:"registered"`
	RequiresDistinctSubjects *bool  `json:"requiresDistinctSubjects"`
	RequiredGrant            string `json:"requiredGrant"`
}

type pricingDutyRulesAnswer struct {
	Outcome           string                `json:"outcome"`
	PriceCardApproval pricingDutyRuleAnswer `json:"priceCardApproval"`
	ReferenceReview   pricingDutyRuleAnswer `json:"referenceReview"`
	Grants            []string              `json:"grants"`
}

// Covers: 计价两条职责规则的在线口接真库——登记与读回只对持操作者接入管理的人开，持登记册配置写的人登不了（规则约束的
// 就是他）；缺「要不要不同的人」、带自报租户是请求畸形；没人持得到的授予不登；两条各登各的，同一条再登是重放，换一条是
// 冲突且册上不动；读回一次带出两条与可以要求的授予。
func TestTheWiredPricingDutyRulesAreRegisteredByAccessAdministratorsOnly(t *testing.T) {
	const (
		readLine     = "/pricing-duty-rules-administration"
		approvalLine = "/pricing-price-card-approval-duty-rule-registrations"
		reviewLine   = "/pricing-reference-review-duty-rule-registrations"
	)
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	administrator := pricingDutyRulesRouter(t, db, grantSpec{face: accessidentity.CapabilityOperatorAccessAdministration})
	configurator := pricingDutyRulesRouter(t, db,
		grantSpec{face: accessidentity.CapabilityMasterDataAndOperationsRead},
		grantSpec{face: accessidentity.CapabilityRegistryConfigurationWrite})
	rows := func(table string) int {
		return countOf(t, pool, `SELECT count(*) FROM parcel_pricing.`+table)
	}
	read := func() pricingDutyRulesAnswer {
		t.Helper()
		response := getAsOperator(administrator, readLine)
		var answer pricingDutyRulesAnswer
		if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != http.StatusOK ||
			answer.Outcome != "PRICING_DUTY_RULES_READ" {
			t.Fatalf("读回：%d %s", response.Code, response.Body.String())
		}
		return answer
	}

	// 空册：两条都未登记，并带出可以要求的授予。
	empty := read()
	if empty.PriceCardApproval.Registered || empty.ReferenceReview.Registered || empty.PriceCardApproval.RequiresDistinctSubjects != nil ||
		!slices.Equal(empty.Grants, []string{"REGISTRY_CONFIGURATION_WRITE", "MASTER_DATA_AND_OPERATIONS_READ"}) {
		t.Fatalf("读空册：%+v", empty)
	}

	// 三口只对操作者接入管理开。
	for name, response := range map[string]*httptest.ResponseRecorder{
		"配置员读":     getAsOperator(configurator, readLine),
		"配置员登价卡规则": postAsOperator(configurator, approvalLine, presentedOperatorToken, `{"requiresDistinctSubjects":false}`),
		"配置员登复核规则": postAsOperator(configurator, reviewLine, presentedOperatorToken, `{"requiresDistinctSubjects":false}`),
	} {
		if response.Code != http.StatusForbidden || problemCode(t, response) != "OPERATOR_NOT_GRANTED" {
			t.Fatalf("%s：%d %s，want 403 OPERATOR_NOT_GRANTED", name, response.Code, response.Body.String())
		}
	}

	// 请求畸形：没说要不要不同的人；自报租户；未知键。
	for name, body := range map[string]string{
		"缺要不要不同的人": `{}`,
		"自报租户":     `{"tenantId":"SYN-TENANT-02","requiresDistinctSubjects":true}`,
		"未知键":      `{"requiresDistinctSubjects":true,"registeredBy":"someone"}`,
	} {
		for _, line := range []string{approvalLine, reviewLine} {
			response := postAsOperator(administrator, line, presentedOperatorToken, body)
			if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
				t.Fatalf("%s %s：%d %s，want 400 MALFORMED_REQUEST", line, name, response.Code, response.Body.String())
			}
		}
	}

	// 没人持得到的授予不登。
	for _, line := range []string{approvalLine, reviewLine} {
		response := postAsOperator(administrator, line, presentedOperatorToken,
			`{"requiresDistinctSubjects":false,"requiredGrant":"SYN-GRANT-NOBODY-HOLDS"}`)
		if response.Code != http.StatusOK || outcomeOf(t, response) != "GRANT_NOT_HOLDABLE" {
			t.Fatalf("%s 持不到的授予：%d %s", line, response.Code, response.Body.String())
		}
	}
	if rows("price_card_approval_duty_rule") != 0 || rows("reference_review_duty_rule") != 0 {
		t.Fatal("到这里两本册上应仍是空的")
	}

	// 两条各登各的：价卡要求不同的人，复核要求另持查阅读。
	if response := postAsOperator(administrator, approvalLine, presentedOperatorToken, `{"requiresDistinctSubjects":true}`); response.Code != http.StatusCreated ||
		outcomeOf(t, response) != "RECORDED" {
		t.Fatalf("登价卡规则：%d %s", response.Code, response.Body.String())
	}
	if response := postAsOperator(administrator, reviewLine, presentedOperatorToken,
		`{"requiresDistinctSubjects":true,"requiredGrant":"MASTER_DATA_AND_OPERATIONS_READ"}`); response.Code != http.StatusCreated ||
		outcomeOf(t, response) != "RECORDED" {
		t.Fatalf("登复核规则：%d %s", response.Code, response.Body.String())
	}

	// 同一条再登是重放；换一条是冲突，册上不动。
	if response := postAsOperator(administrator, approvalLine, presentedOperatorToken, `{"requiresDistinctSubjects":true}`); response.Code != http.StatusOK ||
		outcomeOf(t, response) != "ALREADY_REGISTERED" {
		t.Fatalf("重放：%d %s", response.Code, response.Body.String())
	}
	if response := postAsOperator(administrator, reviewLine, presentedOperatorToken, `{"requiresDistinctSubjects":false}`); response.Code != http.StatusOK ||
		outcomeOf(t, response) != "CONTENT_CONFLICT" {
		t.Fatalf("冲突：%d %s", response.Code, response.Body.String())
	}
	if rows("price_card_approval_duty_rule") != 1 || rows("reference_review_duty_rule") != 1 {
		t.Fatal("两本册上应各恰有一行")
	}

	got := read()
	if !got.PriceCardApproval.Registered || got.PriceCardApproval.RequiresDistinctSubjects == nil || !*got.PriceCardApproval.RequiresDistinctSubjects ||
		got.PriceCardApproval.RequiredGrant != "" {
		t.Fatalf("价卡规则读回：%+v", got.PriceCardApproval)
	}
	if !got.ReferenceReview.Registered || got.ReferenceReview.RequiresDistinctSubjects == nil || !*got.ReferenceReview.RequiresDistinctSubjects ||
		got.ReferenceReview.RequiredGrant != "MASTER_DATA_AND_OPERATIONS_READ" {
		t.Fatalf("复核规则读回：%+v", got.ReferenceReview)
	}
}
