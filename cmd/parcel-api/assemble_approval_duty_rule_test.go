package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// approvalDutyRuleRouter 经登记处的生产构造出审批职责规则那三行：铸造器、认证适配器、Intake、编排与规则册都是生产的，
// 只有令牌校验与操作者册是替身——带了令牌就是同一个合成操作者，持 specs 里那几格授予。
func approvalDutyRuleRouter(t *testing.T, db *bentopg.DB, specs ...grantSpec) http.Handler {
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
		if _, owns := feature.lines["/commercial-approval-duty-rule-registrations"]; !owns {
			continue
		}
		mounted, err := feature.production(endpointSources{db: db, operatorMinter: minter}, endpointChannels{operatorRegistries: registries})
		if err != nil {
			t.Fatalf("装配审批职责规则：%v", err)
		}
		return httpapi.NewWithEndpoints(buildinfo.Info{}, mounted)
	}
	t.Fatal("登记处里没有审批职责规则的登记行")
	return nil
}

type approvalDutyRuleAnswer struct {
	Outcome    string `json:"outcome"`
	Registered bool   `json:"registered"`
	Rule       *struct {
		RequiresDistinctSubjects bool   `json:"requiresDistinctSubjects"`
		RequiredApproverLevel    string `json:"requiredApproverLevel"`
		RegisteredAt             string `json:"registeredAt"`
		RegisteredBy             string `json:"registeredBy"`
	} `json:"rule"`
	ApproverLevels []string `json:"approverLevels"`
}

func approvalDutyRuleAnswerOf(t *testing.T, response *httptest.ResponseRecorder) approvalDutyRuleAnswer {
	t.Helper()
	var answer approvalDutyRuleAnswer
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatalf("解答复 %q：%v", response.Body.String(), err)
	}
	return answer
}

func getAsOperator(router http.Handler, target string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	request.Header.Set("Authorization", "Bearer "+presentedOperatorToken)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

// Covers: 审批职责规则的在线口接真库——登记只对持操作者接入管理的人开，持登记册配置写的人登不了（规则约束的就是他）；
// 管它的人与录入批准的人各在自己那一面读到同一条；缺「要不要不同的人」、带自报租户是请求畸形；没人持得到的等级不登；
// 登上记下登记人，同一条再登是重放，换一条是冲突且册上不动。
func TestTheWiredApprovalDutyRuleIsRegisteredByAccessAdministratorsOnly(t *testing.T) {
	const (
		readLine           = "/commercial-approval-duty-rule"
		administrationLine = "/commercial-approval-duty-rule-administration"
		registrationLine   = "/commercial-approval-duty-rule-registrations"
	)
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	administrator := approvalDutyRuleRouter(t, db, grantSpec{face: accessidentity.CapabilityOperatorAccessAdministration})
	configurator := approvalDutyRuleRouter(t, db,
		grantSpec{face: accessidentity.CapabilityMasterDataAndOperationsRead},
		grantSpec{face: accessidentity.CapabilityRegistryConfigurationWrite})
	rows := func() int {
		return countOf(t, pool, `SELECT count(*) FROM party_commercial.publication_approval_duty_rule`)
	}

	// 空册：两面都读作未登记，并带出可以要求的等级。
	empty := getAsOperator(administrator, administrationLine)
	if answer := approvalDutyRuleAnswerOf(t, empty); empty.Code != http.StatusOK || answer.Outcome != "APPROVAL_DUTY_RULE_READ" ||
		answer.Registered || answer.Rule != nil ||
		!slices.Equal(answer.ApproverLevels, []string{"REGISTRY_CONFIGURATION_WRITE", "MASTER_DATA_AND_OPERATIONS_READ"}) {
		t.Fatalf("管理面读空册：%d %s", empty.Code, empty.Body.String())
	}
	if response := getAsOperator(configurator, readLine); response.Code != http.StatusOK || approvalDutyRuleAnswerOf(t, response).Registered {
		t.Fatalf("查阅面读空册：%d %s", response.Code, response.Body.String())
	}

	// 各面只对自己那一格授予开。
	for name, response := range map[string]*httptest.ResponseRecorder{
		"配置员登记":   postAsOperator(configurator, registrationLine, presentedOperatorToken, `{"requiresDistinctSubjects":false}`),
		"配置员读管理面": getAsOperator(configurator, administrationLine),
		"管理员读查阅面": getAsOperator(administrator, readLine),
	} {
		if response.Code != http.StatusForbidden || problemCode(t, response) != "OPERATOR_NOT_GRANTED" {
			t.Fatalf("%s：%d %s，want 403 OPERATOR_NOT_GRANTED", name, response.Code, response.Body.String())
		}
	}
	if response := postAsOperator(administrator, registrationLine, "", `{"requiresDistinctSubjects":false}`); response.Code != http.StatusUnauthorized {
		t.Fatalf("不带令牌登记：%d %s", response.Code, response.Body.String())
	}

	// 请求畸形：没说要不要不同的人；自报租户。
	for name, body := range map[string]string{
		"缺要不要不同的人": `{}`,
		"自报租户":     `{"tenantId":"SYN-TENANT-02","requiresDistinctSubjects":true}`,
		"未知键":      `{"requiresDistinctSubjects":true,"registeredBy":"someone"}`,
	} {
		response := postAsOperator(administrator, registrationLine, presentedOperatorToken, body)
		if response.Code != http.StatusBadRequest || problemCode(t, response) != "MALFORMED_REQUEST" {
			t.Fatalf("%s：%d %s，want 400 MALFORMED_REQUEST", name, response.Code, response.Body.String())
		}
	}

	// 没人持得到的等级不登。
	unholdable := postAsOperator(administrator, registrationLine, presentedOperatorToken,
		`{"requiresDistinctSubjects":false,"requiredApproverLevel":"SYN-LEVEL-NOBODY-HOLDS"}`)
	if answer := approvalDutyRuleAnswerOf(t, unholdable); unholdable.Code != http.StatusOK ||
		answer.Outcome != "APPROVER_LEVEL_NOT_HOLDABLE" || answer.Rule != nil {
		t.Fatalf("持不到的等级：%d %s", unholdable.Code, unholdable.Body.String())
	}
	if rows() != 0 {
		t.Fatalf("到这里册上应仍是空的，实有 %d 行", rows())
	}

	// 登上，记下登记人。
	registered := postAsOperator(administrator, registrationLine, presentedOperatorToken, `{"requiresDistinctSubjects":true}`)
	answer := approvalDutyRuleAnswerOf(t, registered)
	if registered.Code != http.StatusCreated || answer.Outcome != "REGISTERED" || answer.Rule == nil ||
		!answer.Rule.RequiresDistinctSubjects || answer.Rule.RequiredApproverLevel != "" ||
		answer.Rule.RegisteredBy != "https://id.syn.example/dex#SYN-OPERATOR-01" || answer.Rule.RegisteredAt == "" {
		t.Fatalf("登记：%d %s", registered.Code, registered.Body.String())
	}
	var registeredBy string
	if err := pool.QueryRow(t.Context(),
		`SELECT registered_by FROM party_commercial.publication_approval_duty_rule WHERE tenant_id = 'SYN-TENANT-01'`,
	).Scan(&registeredBy); err != nil || registeredBy != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("库里的登记人 %q err=%v", registeredBy, err)
	}

	// 同一条再登是重放；换一条是冲突，答复带着册上原先那一条。
	replay := postAsOperator(administrator, registrationLine, presentedOperatorToken, `{"requiresDistinctSubjects":true}`)
	if replay.Code != http.StatusOK || approvalDutyRuleAnswerOf(t, replay).Outcome != "ALREADY_REGISTERED" {
		t.Fatalf("重放：%d %s", replay.Code, replay.Body.String())
	}
	conflict := postAsOperator(administrator, registrationLine, presentedOperatorToken,
		`{"requiresDistinctSubjects":false,"requiredApproverLevel":"REGISTRY_CONFIGURATION_WRITE"}`)
	if answer := approvalDutyRuleAnswerOf(t, conflict); conflict.Code != http.StatusOK || answer.Outcome != "CONTENT_CONFLICT" ||
		answer.Rule == nil || !answer.Rule.RequiresDistinctSubjects || answer.Rule.RequiredApproverLevel != "" {
		t.Fatalf("冲突：%d %s", conflict.Code, conflict.Body.String())
	}
	if rows() != 1 {
		t.Fatalf("册上应恰有一行，实有 %d 行", rows())
	}

	// 两面读到的是同一条。
	for name, response := range map[string]*httptest.ResponseRecorder{
		"管理面": getAsOperator(administrator, administrationLine),
		"查阅面": getAsOperator(configurator, readLine),
	} {
		answer := approvalDutyRuleAnswerOf(t, response)
		if response.Code != http.StatusOK || !answer.Registered || answer.Rule == nil || !answer.Rule.RequiresDistinctSubjects ||
			!strings.HasSuffix(answer.Rule.RegisteredBy, "#SYN-OPERATOR-01") {
			t.Fatalf("%s读回：%d %s", name, response.Code, response.Body.String())
		}
	}
}
