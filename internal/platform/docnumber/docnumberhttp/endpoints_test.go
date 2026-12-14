package docnumberhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
)

type authenticator struct {
	err error
}

func (fake authenticator) AuthenticateOperationsRead(context.Context, string) (string, error) {
	return "SYN-TENANT-01", fake.err
}

func (fake authenticator) AuthenticateRegistryWrite(context.Context, string) (Registrant, error) {
	return Registrant{Tenant: "SYN-TENANT-01", Operator: "OPERATOR/syn#01"}, fake.err
}

// services 是编排的替身：记下交进来的命令，按 err 与 outcome 答。
type services struct {
	ruleCommand    docnumber.RegisterRuleCommand
	zoneCommand    docnumber.RegisterTimeZoneCommand
	previewRequest docnumber.PreviewRequest
	readTenant     string
	outcome        docnumber.RegistrationOutcome
	err            error
	preview        docnumber.Preview
	view           docnumber.RegisterView
	registeredAt   time.Time
	secretCommand  docnumber.GenerateScrambleSecretCommand
	secretOutcome  docnumber.SecretGenerationOutcome
}

func (fake *services) Read(_ context.Context, tenant string) (docnumber.RegisterView, error) {
	fake.readTenant = tenant
	return fake.view, fake.err
}

func (fake *services) Preview(_ context.Context, request docnumber.PreviewRequest) (docnumber.Preview, error) {
	fake.previewRequest = request
	return fake.preview, fake.err
}

func (fake *services) RegisterRule(_ context.Context, command docnumber.RegisterRuleCommand) (docnumber.RuleRegistration, error) {
	fake.ruleCommand = command
	return docnumber.RuleRegistration{Outcome: fake.outcome, Version: docnumber.RuleVersion{
		Tenant: command.Tenant, Type: command.Type, Template: command.Template, EffectiveFrom: command.EffectiveFrom,
		StartSequence: command.StartSequence, CheckAlgorithm: command.CheckAlgorithm,
		RegisteredBy: command.RegisteredBy, RegisteredAt: fake.registeredAt,
	}}, fake.err
}

func (fake *services) RegisterTimeZone(_ context.Context, command docnumber.RegisterTimeZoneCommand) (docnumber.TimeZoneRegistration, error) {
	fake.zoneCommand = command
	return docnumber.TimeZoneRegistration{Outcome: fake.outcome, Version: docnumber.TimeZoneVersion{
		Tenant: command.Tenant, TimeZone: command.TimeZone, EffectiveFrom: command.EffectiveFrom,
		RegisteredBy: command.RegisteredBy, RegisteredAt: fake.registeredAt,
	}}, fake.err
}

func (fake *services) GenerateScrambleSecret(_ context.Context, command docnumber.GenerateScrambleSecretCommand) (docnumber.SecretGeneration, error) {
	fake.secretCommand = command
	return docnumber.SecretGeneration{Outcome: fake.secretOutcome, Standing: docnumber.ScrambleSecretStanding{
		Established: true, RegisteredBy: command.RegisteredBy, RegisteredAt: fake.registeredAt,
	}}, fake.err
}

func serve(t *testing.T, handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer presented")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func decode(t *testing.T, response *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("not JSON: %v %s", err, response.Body.String())
	}
	return body
}

func errorCode(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	problem, _ := decode(t, response)["error"].(map[string]any)
	code, _ := problem["code"].(string)
	return code
}

type endpointCase struct {
	name    string
	handler func(authenticator, *services) (http.Handler, error)
	method  string
	path    string
	body    string
}

var endpointCases = []endpointCase{
	{"read", func(a authenticator, s *services) (http.Handler, error) { return NewReadEndpoint(a, s) }, http.MethodGet, RulesPath, ""},
	{"preview", func(a authenticator, s *services) (http.Handler, error) { return NewPreviewEndpoint(a, s) }, http.MethodPost, PreviewsPath,
		`{"documentType":"SHIPMENT","template":"P{yyyy}{seq:6}"}`},
	{"rule", func(a authenticator, s *services) (http.Handler, error) { return NewRuleRegistrationEndpoint(a, s) }, http.MethodPost, RuleRegistrationsPath,
		`{"documentType":"SHIPMENT","template":"P{yyyy}{seq:6}","effectiveFrom":"2026-12-01T00:00:00+08:00"}`},
	{"time zone", func(a authenticator, s *services) (http.Handler, error) { return NewTimeZoneRegistrationEndpoint(a, s) }, http.MethodPost, TimeZoneRegistrationsPath,
		`{"timeZone":"Asia/Shanghai","effectiveFrom":"2026-01-01T00:00:00+08:00"}`},
	{"scramble secret", func(a authenticator, s *services) (http.Handler, error) {
		return NewScrambleSecretGenerationEndpoint(a, s)
	}, http.MethodPost,
		ScrambleSecretGenerationsPath, `{}`},
}

// Covers: ADR-0100、ADR-0029——各口先认方法、再认证、后解载荷：认证件交回的四格各有其码，令牌不过的调用方看不到载荷
// 校验的结果；方法不对答 405 并带 Allow。
func TestEndpointsAuthenticateBeforeReadingThePayload(t *testing.T) {
	answers := []struct {
		err    error
		status int
		code   string
	}{
		{ErrAccessChannelNotConfigured, http.StatusForbidden, "ACCESS_CHANNEL_NOT_CONFIGURED"},
		{ErrOperatorCredentialRejected, http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
		{ErrOperatorNotGranted, http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{ErrIdentityDependencyUnavailable, http.StatusServiceUnavailable, "IDENTITY_DEPENDENCY_UNAVAILABLE"},
		{errors.New("unnamed"), http.StatusInternalServerError, "INTAKE_FAILED"},
	}
	for _, endpoint := range endpointCases {
		for _, answer := range answers {
			t.Run(endpoint.name+" "+answer.code, func(t *testing.T) {
				fake := &services{}
				handler, err := endpoint.handler(authenticator{err: answer.err}, fake)
				if err != nil {
					t.Fatal(err)
				}
				response := serve(t, handler, endpoint.method, endpoint.path, "{not json")
				if response.Code != answer.status || errorCode(t, response) != answer.code {
					t.Fatalf("got %d %s", response.Code, response.Body.String())
				}
				if fake.readTenant != "" || fake.ruleCommand.Tenant != "" || fake.zoneCommand.Tenant != "" || fake.previewRequest.Tenant != "" || fake.secretCommand.Tenant != "" {
					t.Fatal("the orchestration ran without authentication")
				}
			})
		}
		t.Run(endpoint.name+" method", func(t *testing.T) {
			handler, err := endpoint.handler(authenticator{}, &services{})
			if err != nil {
				t.Fatal(err)
			}
			response := serve(t, handler, http.MethodDelete, endpoint.path, "")
			if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != endpoint.method {
				t.Fatalf("got %d allow %q", response.Code, response.Header().Get("Allow"))
			}
		})
		t.Run(endpoint.name+" unconfigured", func(t *testing.T) {
			response := serve(t, HandlerOrUnconfigured(nil, endpoint.method), endpoint.method, endpoint.path, endpoint.body)
			if response.Code != http.StatusForbidden || errorCode(t, response) != "ACCESS_CHANNEL_NOT_CONFIGURED" {
				t.Fatalf("got %d %s", response.Code, response.Body.String())
			}
		})
	}
}

// Covers: ADR-0355 决定五、六与 ADR-0022 的答复映射——登记口租户与登记人只取自信封；首登 201、重放与生效时刻被占 200 带
// outcome 与册上那一版；拒因 400 各有其码；载荷缺生效时刻、带未知字段或尾随内容是坏报文；册写不动答没形成答案。
func TestRegistrationEndpointsMapOutcomesAndRejections(t *testing.T) {
	fake := &services{outcome: docnumber.VersionRegistered, registeredAt: time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)}
	rule, err := NewRuleRegistrationEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}
	zone, err := NewTimeZoneRegistrationEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}

	response := serve(t, rule, http.MethodPost, RuleRegistrationsPath, endpointCases[2].body)
	if response.Code != http.StatusCreated {
		t.Fatalf("first registration: %d %s", response.Code, response.Body.String())
	}
	body := decode(t, response)
	version, _ := body["version"].(map[string]any)
	if body["outcome"] != "VERSION_REGISTERED" || version["documentType"] != "SHIPMENT" || version["registeredBy"] != "OPERATOR/syn#01" {
		t.Fatalf("body: %v", body)
	}
	if fake.ruleCommand.Tenant != "SYN-TENANT-01" || fake.ruleCommand.RegisteredBy != "OPERATOR/syn#01" || fake.ruleCommand.Type != "SHIPMENT" {
		t.Fatalf("command: %+v", fake.ruleCommand)
	}

	for _, outcome := range []docnumber.RegistrationOutcome{docnumber.VersionExisting, docnumber.EffectiveFromTaken} {
		fake.outcome = outcome
		for _, endpoint := range []struct {
			handler http.Handler
			path    string
			body    string
		}{{rule, RuleRegistrationsPath, endpointCases[2].body}, {zone, TimeZoneRegistrationsPath, endpointCases[3].body}} {
			response := serve(t, endpoint.handler, http.MethodPost, endpoint.path, endpoint.body)
			if response.Code != http.StatusOK || decode(t, response)["outcome"] != string(outcome) {
				t.Fatalf("%s %s: %d %s", endpoint.path, outcome, response.Code, response.Body.String())
			}
		}
	}
	if fake.zoneCommand.TimeZone != "Asia/Shanghai" || fake.zoneCommand.RegisteredBy != "OPERATOR/syn#01" {
		t.Fatalf("time zone command: %+v", fake.zoneCommand)
	}

	fake.outcome = docnumber.VersionRegistered
	for reason, code := range map[error]string{
		docnumber.ErrTypeNotDeclared:              "DOCUMENT_TYPE_NOT_DECLARED",
		docnumber.ErrTemplateUnparseable:          "TEMPLATE_UNPARSEABLE",
		docnumber.ErrTemplateWithoutSequence:      "TEMPLATE_WITHOUT_SEQUENCE",
		docnumber.ErrTemplateNeedsUnsuppliedValue: "TEMPLATE_NEEDS_UNSUPPLIED_VALUE",
		docnumber.ErrTemplateUnrenderable:         "TEMPLATE_UNRENDERABLE",
		docnumber.ErrTemplateRepeatsAcrossPeriods: "TEMPLATE_REPEATS_ACROSS_PERIODS",
		docnumber.ErrScrambleSecretNotConfigured:  "SCRAMBLE_SECRET_NOT_CONFIGURED",
		docnumber.ErrTimeZoneNotRecognized:        "TIME_ZONE_NOT_RECOGNIZED",
		docnumber.ErrRegistrationIncomplete:       "MALFORMED_REQUEST",
	} {
		fake.err = fmt.Errorf("%w: %w", docnumber.ErrRegistrationRejected, reason)
		response := serve(t, rule, http.MethodPost, RuleRegistrationsPath, endpointCases[2].body)
		if response.Code != http.StatusBadRequest || errorCode(t, response) != code {
			t.Errorf("%v: %d %s", reason, response.Code, response.Body.String())
		}
	}
	fake.err = errors.New("register unavailable")
	if response := serve(t, zone, http.MethodPost, TimeZoneRegistrationsPath, endpointCases[3].body); response.Code != http.StatusInternalServerError || errorCode(t, response) != "NO_ANSWER_FORMED" {
		t.Fatalf("dependency failure: %d %s", response.Code, response.Body.String())
	}

	fake.err = nil
	for _, malformed := range []string{
		`{"documentType":"SHIPMENT","template":"P{seq}"}`,
		`{"documentType":"SHIPMENT","template":"P{seq}","effectiveFrom":"2026-12-01T00:00:00Z","tenantId":"SYN-TENANT-02"}`,
		endpointCases[2].body + ` {}`,
		``,
	} {
		if response := serve(t, rule, http.MethodPost, RuleRegistrationsPath, malformed); response.Code != http.StatusBadRequest || errorCode(t, response) != "MALFORMED_REQUEST" {
			t.Errorf("%q: %d %s", malformed, response.Code, response.Body.String())
		}
	}
	if response := serve(t, zone, http.MethodPost, TimeZoneRegistrationsPath, `{"timeZone":"Asia/Shanghai"}`); response.Code != http.StatusBadRequest {
		t.Fatalf("time zone without an effective moment: %d", response.Code)
	}
}

// Covers: ADR-0355 决定六——读口答每类单据此刻的规则、所用时区或「单据编号时区未配置」与历次版本；租户只取自信封。
func TestReadEndpointShape(t *testing.T) {
	registeredAt := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	version := docnumber.RuleVersion{Tenant: "SYN-TENANT-01", Type: "SHIPMENT", Template: "SYN{seq:6}", EffectiveFrom: registeredAt, RegisteredBy: "OPERATOR/syn#01", RegisteredAt: registeredAt}
	fake := &services{view: docnumber.RegisterView{
		Tenant: "SYN-TENANT-01", At: registeredAt,
		Types: []docnumber.TypeView{
			{Declaration: docnumber.TypeDeclaration{Code: "SHIPMENT", DefaultTemplate: "P{yyyy}{mm}{dd}{seq:6}", DateTimeZone: docnumber.DateTimeZoneFromTenant},
				Source: docnumber.SourceTenantRule, Template: "SYN{seq:6}", EffectiveVersion: &version, ResetPeriod: docnumber.ResetContinuous, Versions: []docnumber.RuleVersion{version}},
			{Declaration: docnumber.TypeDeclaration{Code: "DELIVERY_PRE_ADVICE", DefaultTemplate: "PA-{yyyy}{mm}{dd}-{seq:5}", DateTimeZone: docnumber.DateTimeZoneFromIssuer},
				Source: docnumber.SourceProductDefault, Template: "PA-{yyyy}{mm}{dd}-{seq:5}", ResetPeriod: docnumber.ResetDaily},
		},
	}}
	handler, err := NewReadEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}
	response := serve(t, handler, http.MethodGet, RulesPath+"?tenant=SYN-TENANT-02", "")
	if response.Code != http.StatusOK || fake.readTenant != "SYN-TENANT-01" {
		t.Fatalf("%d tenant %q", response.Code, fake.readTenant)
	}
	body := decode(t, response)
	zone, _ := body["numberingTimeZone"].(map[string]any)
	types, _ := body["documentTypes"].([]any)
	if body["outcome"] != "DOCUMENT_NUMBERING_READ" || zone["status"] != "NOT_CONFIGURED" || len(types) != 2 {
		t.Fatalf("body: %v", body)
	}
	// 加扰密钥没生成时只有状态一格。
	if secret, _ := body["scrambleSecret"].(map[string]any); secret["status"] != "NOT_CONFIGURED" || len(secret) != 1 {
		t.Fatalf("scramble secret: %v", body["scrambleSecret"])
	}
	shipment, _ := types[0].(map[string]any)
	dateZone, _ := shipment["dateTimeZone"].(map[string]any)
	if shipment["source"] != "TENANT_RULE" || shipment["effectiveFrom"] == nil || shipment["resetPeriod"] != "CONTINUOUS" ||
		dateZone["source"] != "TENANT_NUMBERING_TIME_ZONE" || dateZone["numberingTimeZoneStatus"] != "NOT_CONFIGURED" || shipment["sample"] != nil {
		t.Fatalf("shipment: %v", shipment)
	}
	if preAdvice, _ := types[1].(map[string]any); preAdvice["source"] != "PRODUCT_DEFAULT" || preAdvice["effectiveFrom"] != nil {
		t.Fatalf("pre-advice: %v", preAdvice)
	}

	fake.view.NumberingTimeZone = &docnumber.TimeZoneVersion{Tenant: "SYN-TENANT-01", TimeZone: "Asia/Shanghai", EffectiveFrom: registeredAt, RegisteredBy: "SYN", RegisteredAt: registeredAt}
	fake.view.Types[0].Sample = "SYN000001"
	fake.view.ScrambleSecret = docnumber.ScrambleSecretStanding{Established: true, RegisteredBy: "OPERATOR/syn#01", RegisteredAt: registeredAt}
	body = decode(t, serve(t, handler, http.MethodGet, RulesPath, ""))
	// 生成之后答状态、登记人与登记时刻三格，没有第四格放密钥。
	if secret, _ := body["scrambleSecret"].(map[string]any); secret["status"] != "CONFIGURED" || secret["registeredBy"] != "OPERATOR/syn#01" ||
		secret["registeredAt"] != "2026-11-02T00:00:00Z" || len(secret) != 3 {
		t.Fatalf("scramble secret: %v", body["scrambleSecret"])
	}
	zone, _ = body["numberingTimeZone"].(map[string]any)
	types, _ = body["documentTypes"].([]any)
	shipment, _ = types[0].(map[string]any)
	dateZone, _ = shipment["dateTimeZone"].(map[string]any)
	if zone["status"] != "CONFIGURED" || zone["timeZone"] != "Asia/Shanghai" || shipment["sample"] != "SYN000001" || dateZone["numberingTimeZone"] != "Asia/Shanghai" {
		t.Fatalf("configured: %v", body)
	}

	fake.err = errors.New("register unavailable")
	if response := serve(t, handler, http.MethodGet, RulesPath, ""); response.Code != http.StatusInternalServerError {
		t.Fatalf("dependency failure: %d", response.Code)
	}
}

// Covers: ADR-0355 决定六、八——预览口把拒因放进 200 的 reason；没有时区答未配置；渲染出样例时带时区、时刻与可能重叠的
// 早先模板；时区与时刻原样交给编排。
func TestPreviewEndpointShape(t *testing.T) {
	fake := &services{}
	handler, err := NewPreviewEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}

	fake.preview = docnumber.Preview{Outcome: docnumber.PreviewRejected, Rejection: docnumber.ErrTemplateWithoutSequence}
	body := decode(t, serve(t, handler, http.MethodPost, PreviewsPath, endpointCases[1].body))
	if body["outcome"] != "PREVIEW_REJECTED" || body["reason"] != "TEMPLATE_WITHOUT_SEQUENCE" {
		t.Fatalf("rejected: %v", body)
	}

	fake.preview = docnumber.Preview{Outcome: docnumber.PreviewTimeZoneNotConfigured, ResetPeriod: docnumber.ResetYearly}
	body = decode(t, serve(t, handler, http.MethodPost, PreviewsPath, endpointCases[1].body))
	if body["outcome"] != "NUMBERING_TIME_ZONE_NOT_CONFIGURED" || body["resetPeriod"] != "YEARLY" || body["sample"] != nil {
		t.Fatalf("not configured: %v", body)
	}

	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	fake.preview = docnumber.Preview{
		Outcome: docnumber.PreviewRendered, Sample: "P2026000001", TimeZone: "Asia/Shanghai", At: at, ResetPeriod: docnumber.ResetYearly,
		Overlaps: []docnumber.Overlap{{Source: docnumber.SourceProductDefault, Template: "P{yyyy}{mm}{dd}{seq:6}"}},
	}
	response := serve(t, handler, http.MethodPost, PreviewsPath,
		`{"documentType":"SHIPMENT","template":"P{yyyy}{seq:6}","timeZone":"Asia/Shanghai","at":"2026-12-01T00:00:00Z"}`)
	body = decode(t, response)
	overlaps, _ := body["overlaps"].([]any)
	if response.Code != http.StatusOK || body["outcome"] != "PREVIEW_RENDERED" || body["sample"] != "P2026000001" || len(overlaps) != 1 {
		t.Fatalf("rendered: %d %v", response.Code, body)
	}
	if fake.previewRequest.TimeZone != "Asia/Shanghai" || !fake.previewRequest.At.Equal(at) || fake.previewRequest.Tenant != "SYN-TENANT-01" {
		t.Fatalf("request: %+v", fake.previewRequest)
	}

	if response := serve(t, handler, http.MethodPost, PreviewsPath, `{"documentType":"SHIPMENT","bogus":1}`); response.Code != http.StatusBadRequest {
		t.Fatalf("unknown field: %d", response.Code)
	}
}

// Covers: 起始流水、校验位、分号段与用量在线上的样子——登记口与预览口把起始流水和校验位算法交给编排，不给时线上
// 答 1 与 NONE；读口带出这类单据可用的部件与占位、本期的周期键与各号段用到的流水；新拒因各有其码。
func TestStartSequenceCheckDigitSeriesAndUsageOnTheWire(t *testing.T) {
	registeredAt := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	fake := &services{outcome: docnumber.VersionRegistered, registeredAt: registeredAt}
	register, err := NewRuleRegistrationEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}
	response := serve(t, register, http.MethodPost, RuleRegistrationsPath,
		`{"documentType":"SHIPMENT","template":"P{yyyy}{seq:6}{check}","startSequence":5000,"checkAlgorithm":"MOD10","effectiveFrom":"2026-12-01T00:00:00+08:00"}`)
	version, _ := decode(t, response)["version"].(map[string]any)
	if response.Code != http.StatusCreated || fake.ruleCommand.StartSequence != 5000 || fake.ruleCommand.CheckAlgorithm != docnumber.CheckMod10 ||
		version["startSequence"] != float64(5000) || version["checkAlgorithm"] != "MOD10" {
		t.Fatalf("register: %d %+v %v", response.Code, fake.ruleCommand, version)
	}
	version, _ = decode(t, serve(t, register, http.MethodPost, RuleRegistrationsPath, endpointCases[2].body))["version"].(map[string]any)
	if version["startSequence"] != float64(1) || version["checkAlgorithm"] != "NONE" {
		t.Fatalf("omitted start and check: %v", version)
	}
	for reason, code := range map[error]string{
		docnumber.ErrCheckDigitIncomplete:        "CHECK_DIGIT_INCOMPLETE",
		docnumber.ErrCheckAlgorithmNotRecognized: "CHECK_ALGORITHM_NOT_RECOGNIZED",
		docnumber.ErrStartSequenceOutOfRange:     "START_SEQUENCE_OUT_OF_RANGE",
	} {
		fake.err = fmt.Errorf("%w: %w", docnumber.ErrRegistrationRejected, reason)
		if rejected := serve(t, register, http.MethodPost, RuleRegistrationsPath, endpointCases[2].body); rejected.Code != http.StatusBadRequest || errorCode(t, rejected) != code {
			t.Fatalf("%v: %d %s", reason, rejected.Code, rejected.Body.String())
		}
	}
	fake.err = nil

	preview, err := NewPreviewEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}
	fake.preview = docnumber.Preview{Outcome: docnumber.PreviewRejected, Rejection: docnumber.ErrCheckDigitIncomplete}
	body := decode(t, serve(t, preview, http.MethodPost, PreviewsPath,
		`{"documentType":"SHIPMENT","template":"P{yyyy}{seq:6}{check}","startSequence":300,"checkAlgorithm":"LUHN"}`))
	if body["reason"] != "CHECK_DIGIT_INCOMPLETE" || fake.previewRequest.StartSequence != 300 || fake.previewRequest.CheckAlgorithm != docnumber.CheckLuhn {
		t.Fatalf("preview: %v %+v", body, fake.previewRequest)
	}
	// 模板用了开立方的代码才交回余量；没用时这一格缺席，不拿零去冒充「一个字符也放不下」。
	fake.preview = docnumber.Preview{Outcome: docnumber.PreviewRendered, Sample: "PA-SITE01-001", TimeZone: "Asia/Shanghai", Context: []docnumber.ContextToken{docnumber.ContextSite}, ContextRoom: 33}
	body = decode(t, serve(t, preview, http.MethodPost, PreviewsPath, `{"documentType":"DELIVERY_PRE_ADVICE","template":"PA-{site}-{seq:3}"}`))
	if body["contextRoom"] != float64(33) {
		t.Fatalf("preview should carry the room for issuer codes: %v", body)
	}
	fake.preview = docnumber.Preview{Outcome: docnumber.PreviewRendered, Sample: "PA-001", TimeZone: "Asia/Shanghai"}
	body = decode(t, serve(t, preview, http.MethodPost, PreviewsPath, `{"documentType":"DELIVERY_PRE_ADVICE","template":"PA-{seq:3}"}`))
	if _, present := body["contextRoom"]; present {
		t.Fatalf("no issuer codes, no room to report: %v", body)
	}

	fake.view = docnumber.RegisterView{Tenant: "SYN-TENANT-01", At: registeredAt, Types: []docnumber.TypeView{{
		Declaration: docnumber.TypeDeclaration{
			Code: "DELIVERY_PRE_ADVICE", DefaultTemplate: "PA-{yyyy}{mm}{dd}-{seq:5}", DateTimeZone: docnumber.DateTimeZoneFromIssuer,
			Context: []docnumber.ContextToken{docnumber.ContextSite},
		},
		Source: docnumber.SourceTenantRule, Template: "PA-{site}-{yyyy}{mm}{dd}-{seq:3}{check}", ResetPeriod: docnumber.ResetDaily,
		StartSequence: 100, CheckAlgorithm: docnumber.CheckMod11, CurrentPeriod: "20261102", PeriodKnown: true,
		Usage: []docnumber.SeriesUsage{
			{Type: "DELIVERY_PRE_ADVICE", Series: "site=SYN-NODE-A", Period: "20261102", LastSequence: 104, LastNumber: "PA-SYN-NODE-A-20261102-1047", LastIssuedAt: registeredAt},
			{Type: "DELIVERY_PRE_ADVICE", Series: "", Period: "20261101", LastSequence: 9, LastIssuedAt: registeredAt},
		},
	}, {
		Declaration: docnumber.TypeDeclaration{Code: "SHIPMENT", DefaultTemplate: "P{seq:6}", DateTimeZone: docnumber.DateTimeZoneFromTenant},
		Source:      docnumber.SourceProductDefault, Template: "P{seq:6}", ResetPeriod: docnumber.ResetContinuous,
	}}}
	read, err := NewReadEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}
	types, _ := decode(t, serve(t, read, http.MethodGet, RulesPath, ""))["documentTypes"].([]any)
	advice, _ := types[0].(map[string]any)
	tokens, _ := advice["context"].([]any)
	usage, _ := advice["usage"].([]any)
	if advice["startSequence"] != float64(100) || advice["checkAlgorithm"] != "MOD11" || advice["currentPeriod"] != "20261102" || len(tokens) != 1 || len(usage) != 2 {
		t.Fatalf("pre-advice: %v", advice)
	}
	if token, _ := tokens[0].(map[string]any); token["token"] != "site" || token["sample"] != "SITE01" {
		t.Fatalf("context: %v", tokens)
	}
	split, _ := usage[0].(map[string]any)
	series, _ := split["series"].([]any)
	if split["lastSequence"] != float64(104) || split["lastNumber"] != "PA-SYN-NODE-A-20261102-1047" || len(series) != 1 {
		t.Fatalf("split usage: %v", split)
	}
	if value, _ := series[0].(map[string]any); value["token"] != "site" || value["value"] != "SYN-NODE-A" {
		t.Fatalf("series: %v", series)
	}
	if carried, _ := usage[1].(map[string]any); carried["lastNumber"] != nil || len(carried["series"].([]any)) != 0 {
		t.Fatalf("a row carried over from before the upgrade: %v", carried)
	}
	// 用产品默认、单据编号时区未配置的类型：起始流水 1、不带校验位、没有本期键，部件与用量是空数组而不是缺席。
	shipment, _ := types[1].(map[string]any)
	if _, present := shipment["currentPeriod"]; present || shipment["startSequence"] != float64(1) || shipment["checkAlgorithm"] != "NONE" ||
		len(shipment["context"].([]any)) != 0 || len(shipment["usage"].([]any)) != 0 {
		t.Fatalf("shipment: %v", shipment)
	}
}

// Covers: 加扰密钥生成口（用户 2026-12-03 定）——租户与登记人只取自信封；首次生成 201、已有一把 200，都带状态、登记人与登记
// 时刻，答复里没有密钥；载荷只收空对象，带了键、没有体或有尾随内容都是坏报文且不进编排；编排失败或交回不认识的结果答没形成答案。
func TestScrambleSecretGenerationEndpointMapsOutcomes(t *testing.T) {
	fake := &services{secretOutcome: docnumber.ScrambleSecretGenerated, registeredAt: time.Date(2026, 12, 3, 1, 0, 0, 0, time.UTC)}
	handler, err := NewScrambleSecretGenerationEndpoint(authenticator{}, fake)
	if err != nil {
		t.Fatal(err)
	}

	response := serve(t, handler, http.MethodPost, ScrambleSecretGenerationsPath+"?tenant=SYN-TENANT-02", `{}`)
	body := decode(t, response)
	secret, _ := body["scrambleSecret"].(map[string]any)
	if response.Code != http.StatusCreated || body["outcome"] != "SCRAMBLE_SECRET_GENERATED" || len(body) != 2 {
		t.Fatalf("first generation: %d %v", response.Code, body)
	}
	if secret["status"] != "CONFIGURED" || secret["registeredBy"] != "OPERATOR/syn#01" || secret["registeredAt"] != "2026-12-03T01:00:00Z" || len(secret) != 3 {
		t.Fatalf("facts: %v", secret)
	}
	if fake.secretCommand.Tenant != "SYN-TENANT-01" || fake.secretCommand.RegisteredBy != "OPERATOR/syn#01" {
		t.Fatalf("command: %+v", fake.secretCommand)
	}

	fake.secretOutcome = docnumber.ScrambleSecretExisting
	if response := serve(t, handler, http.MethodPost, ScrambleSecretGenerationsPath, `{}`); response.Code != http.StatusOK || decode(t, response)["outcome"] != "SCRAMBLE_SECRET_EXISTING" {
		t.Fatalf("existing: %d %s", response.Code, response.Body.String())
	}

	fake.secretCommand = docnumber.GenerateScrambleSecretCommand{}
	for _, malformed := range []string{`{"secret":"syn-scramble-secret-0123456789abcdef"}`, `{"tenantId":"SYN-TENANT-02"}`, ``, `{} {}`, `[]`} {
		if response := serve(t, handler, http.MethodPost, ScrambleSecretGenerationsPath, malformed); response.Code != http.StatusBadRequest || errorCode(t, response) != "MALFORMED_REQUEST" {
			t.Errorf("%q: %d %s", malformed, response.Code, response.Body.String())
		}
	}
	if fake.secretCommand.Tenant != "" {
		t.Fatal("a malformed payload reached the orchestration")
	}

	fake.secretOutcome = "SOMETHING_ELSE"
	if response := serve(t, handler, http.MethodPost, ScrambleSecretGenerationsPath, `{}`); response.Code != http.StatusInternalServerError || errorCode(t, response) != "NO_ANSWER_FORMED" {
		t.Fatalf("unnamed outcome: %d %s", response.Code, response.Body.String())
	}
	fake.secretOutcome, fake.err = docnumber.ScrambleSecretGenerated, errors.New("register unavailable")
	if response := serve(t, handler, http.MethodPost, ScrambleSecretGenerationsPath, `{}`); response.Code != http.StatusInternalServerError || errorCode(t, response) != "NO_ANSWER_FORMED" {
		t.Fatalf("dependency failure: %d %s", response.Code, response.Body.String())
	}
	if _, err := NewScrambleSecretGenerationEndpoint(nil, fake); err == nil {
		t.Fatal("an endpoint without an authenticator was built")
	}
}
