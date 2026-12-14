package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pshandoff "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/productionhandoff"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// Covers: ADR-0022 「2xx 内部只区分有没有新建对象」 — 建单成立用 201，这样离线客户端不必
// 解析响应体就能确认那一条可以出队。
func TestSubmitReportsCreatedWhenAShipmentRequestWasBuilt(t *testing.T) {
	fixture := newFixture(t)

	response := fixture.post(t)

	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusCreated)
	}
	body := decodeBody(t, response)
	if body.Outcome != "SUBMITTED" {
		t.Fatalf("outcome = %q, want SUBMITTED", body.Outcome)
	}
	if body.ShipmentRequestID == "" {
		t.Fatal("a built request was reported without naming the shipment request")
	}
}

// Covers: AT-PS-122（票 first-party-api/06 取舍 E）——建单答复带当前提交版本标识（补充基准由回执带回）；同一请求重放读回的
// 是同一个；没建单的答案不带这一格。
func TestSubmitReceiptNamesTheCurrentSubmissionVersion(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.commands = append(fixture.intake.commands, fixture.intake.commands[0])

	first := decodeBody(t, fixture.post(t))
	replay := decodeBody(t, fixture.post(t))

	if first.SubmissionVersionID == "" {
		t.Fatal("建单答复没有带提交版本标识，客户补充无基准可引")
	}
	if replay.SubmissionVersionID != first.SubmissionVersionID {
		t.Fatalf("重放带 %q, want 原版本 %q", replay.SubmissionVersionID, first.SubmissionVersionID)
	}
}

// Covers: ADR-0355 决定十一、ADR-0140——提交答复新增 `documentNumber`：建成答刚开立的号，重放读回同一个号；既有各格不动。
//
// Covers: `AT-PS-177`。
func TestSubmitAnswerCarriesTheDocumentNumberAndTheReplayReadsItBack(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.commands = append(fixture.intake.commands, fixture.intake.commands[0])

	first := decodeBody(t, fixture.post(t))
	replay := decodeBody(t, fixture.post(t))

	if first.Outcome != "SUBMITTED" || first.DocumentNumber != "P20260807000001" || first.DocumentNumberAbsence != "" {
		t.Fatalf("first = %+v", first)
	}
	if replay.Outcome != "EXISTING_RESULT" || replay.DocumentNumber != first.DocumentNumber || replay.ShipmentRequestID != first.ShipmentRequestID {
		t.Fatalf("replay = %+v", replay)
	}
}

// Covers: ADR-0355 决定七、十一——没有单据号时 `documentNumber` 整键不出现（不答空串、不拿委托标识顶），`documentNumberAbsence`
// 如实说是单据编号时区未配置。
//
// Covers: `AT-PS-178`。
func TestSubmitAnswerWithoutANumberOmitsTheKeyAndSaysWhy(t *testing.T) {
	fixture := newFixture(t)
	fixture.numbers.outcome = ports.ShipmentDocumentNumberingTimeZoneNotConfigured

	response := fixture.post(t)
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatal(err)
	}
	if _, present := fields["documentNumber"]; present {
		t.Fatalf("an unnumbered request carried a documentNumber key: %s", response.Body.Bytes())
	}
	if body := decodeBody(t, response); body.Outcome != "SUBMITTED" || body.DocumentNumberAbsence != "NUMBERING_TIME_ZONE_NOT_CONFIGURED" {
		t.Fatalf("body = %+v", body)
	}
}

// Covers: ADR-0355 决定八、ADR-0022——编号规则撞号是一个业务答案：200、`outcome` 是 NUMBERING_RULE_COLLISION，不指名委托、不带号。
//
// Covers: `AT-PS-179`。
func TestSubmitAnswersANumberingRuleCollisionAsAnOutcome(t *testing.T) {
	fixture := newFixture(t)
	fixture.numbers.outcome = ports.ShipmentDocumentNumberRuleCollision

	response := fixture.post(t)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	body := decodeBody(t, response)
	if body.Outcome != "NUMBERING_RULE_COLLISION" || body.ShipmentRequestID != "" || body.DocumentNumber != "" {
		t.Fatalf("body = %+v", body)
	}
}

// Covers: 单据号太长与撞号同样是业务答案：200、`outcome` 是 DOCUMENT_NUMBER_TOO_LONG，不指名委托、不带号。
func TestSubmitAnswersADocumentNumberLongerThanTheLimitAsAnOutcome(t *testing.T) {
	fixture := newFixture(t)
	fixture.numbers.outcome = ports.ShipmentDocumentNumberTooLong

	response := fixture.post(t)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	body := decodeBody(t, response)
	if body.Outcome != "DOCUMENT_NUMBER_TOO_LONG" || body.ShipmentRequestID != "" || body.DocumentNumber != "" {
		t.Fatalf("body = %+v", body)
	}
}

// Covers: ADR-0022 「业务判别一律进响应体」 — 六种没有建单的答案都是答案，因此都是 200；
// 状态码不区分它们，`outcome` 区分。
func TestSubmitReportsOKForEveryAnswerThatBuiltNoRequest(t *testing.T) {
	cases := map[string]struct {
		arrange func(*fixture)
		want    string
	}{
		"replay": {
			arrange: func(value *fixture) { value.intake.commands = append(value.intake.commands, value.intake.commands[0]) },
			want:    "EXISTING_RESULT",
		},
		"ingress conflict": {
			arrange: func(value *fixture) { value.intake.commands = append(value.intake.commands, value.changedPayload(t)) },
			want:    "INGRESS_CONFLICT",
		},
		"input not accepted": {
			arrange: func(value *fixture) { value.intake.commands[0].DeclaredParcelIDs = nil },
			want:    "INPUT_NOT_ACCEPTED",
		},
		"other production authority": {
			arrange: func(value *fixture) { value.ownership.authority = domain.ProductionAuthorityOther },
			want:    "OTHER_PRODUCTION_AUTHORITY",
		},
		"ownership unresolved": {
			arrange: func(value *fixture) { value.ownership.authority = domain.ProductionAuthorityUnresolved },
			want:    "OWNERSHIP_UNRESOLVED",
		},
		"admission paused": {
			arrange: func(value *fixture) { value.ownership.control = domain.AdmissionControlPaused },
			want:    "ADMISSION_PAUSED",
		},
	}

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			testCase.arrange(fixture)

			// 重放与冲突要先有一次原始提交才谈得上，因此这两格发两次；其余一次即可。
			response := fixture.post(t)
			if len(fixture.intake.commands) > 1 {
				response = fixture.post(t)
			}

			if response.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", response.Code, http.StatusOK)
			}
			if got := decodeBody(t, response).Outcome; got != testCase.want {
				t.Fatalf("outcome = %q, want %q", got, testCase.want)
			}
		})
	}
}

// Covers: UC-PS-001 一致性幂等与并发「接受结果响应丢失时，调用方必须能够通过稳定请求关联
// 查询原结果，不能通过再次建单恢复」 — 离线队列重发同一条时的核心路径。
func TestSubmitReplayReportsTheOriginalShipmentRequestWithoutBuildingASecond(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.commands = append(fixture.intake.commands, fixture.intake.commands[0])

	first := decodeBody(t, fixture.post(t))
	replay := decodeBody(t, fixture.post(t))

	if replay.ShipmentRequestID != first.ShipmentRequestID {
		t.Fatalf("replay named %q, want the original %q", replay.ShipmentRequestID, first.ShipmentRequestID)
	}
	if fixture.requests.insertCount != 1 {
		t.Fatalf("insert count = %d, want 1", fixture.requests.insertCount)
	}
	if replay.Outcome != "EXISTING_RESULT" || replay.PriorOutcome != "SUBMITTED" {
		t.Fatalf("replay outcome = %q / priorOutcome = %q, want EXISTING_RESULT / SUBMITTED", replay.Outcome, replay.PriorOutcome)
	}
	if first.PriorOutcome != "" {
		t.Fatalf("首答带了 priorOutcome %q——它只随已有结果在场", first.PriorOutcome)
	}
}

// Covers: `AT-PS-113`（ADR-0266 决定一）——首次答`输入未受理`，重发答`已有结果`，`priorOutcome` 带回原来那一格：没有归属决定
// 可带的拒绝，客户只能凭它知道上一次答的是什么。
func TestSubmitReplayOfARefusalCarriesThePriorOutcome(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.commands[0].DeclaredParcelIDs = nil
	fixture.intake.commands = append(fixture.intake.commands, fixture.intake.commands[0])

	if got := decodeBody(t, fixture.post(t)).Outcome; got != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("first outcome = %q, want INPUT_NOT_ACCEPTED", got)
	}
	replay := decodeBody(t, fixture.post(t))
	if replay.Outcome != "EXISTING_RESULT" || replay.PriorOutcome != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("replay outcome = %q / priorOutcome = %q, want EXISTING_RESULT / INPUT_NOT_ACCEPTED", replay.Outcome, replay.PriorOutcome)
	}
}

// Covers: UC-PS-001 步骤 3A 与 `AT-PS-012` — 立不起最小委托身份是应用层形成的业务答案，
// 不是传输层的 400。适配器抢着报 400 会让这个结果在 HTTP 面上永远不可达。
func TestSubmitLetsTheApplicationFormInputNotAcceptedRatherThanRejectingItAtTheEdge(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.commands[0].DeclaredParcelIDs = nil

	response := fixture.post(t)

	if response.Code == http.StatusBadRequest {
		t.Fatal("the edge rejected input whose usability only the application can judge")
	}
	if got := decodeBody(t, response).Outcome; got != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("outcome = %q, want INPUT_NOT_ACCEPTED", got)
	}
	if _, found := fixture.sources.stored(t, fixture.identity(t)); !found {
		t.Fatal("unusable input discarded the preserved source")
	}
}

// Covers: 未受理带原因与那一格——委托里一件包裹也没有、同一件包裹出现两次各是一句，都点名 parcels；光秃秃的
// INPUT_NOT_ACCEPTED 让录入的人猜该改哪一格。
func TestSubmitNamesWhatIsNotAccepted(t *testing.T) {
	for name, testCase := range map[string]struct {
		arrange func(*fixture)
		cause   string
	}{
		"no parcels": {
			arrange: func(value *fixture) { value.intake.commands[0].DeclaredParcelIDs = nil },
			cause:   "委托里一件包裹也没有",
		},
		"duplicate parcel": {
			arrange: func(value *fixture) {
				declared := value.intake.commands[0].DeclaredParcelIDs
				value.intake.commands[0].DeclaredParcelIDs = append(declared, declared[0])
			},
			cause: "同一件包裹在委托里出现了两次",
		},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			testCase.arrange(fixture)
			body := decodeBody(t, fixture.post(t))
			if body.Outcome != "INPUT_NOT_ACCEPTED" || body.Cause != testCase.cause || body.Field != "parcels" {
				t.Fatalf("答 %q，原因与那一格 = %q / %q, want INPUT_NOT_ACCEPTED %q / parcels", body.Outcome, body.Cause, body.Field, testCase.cause)
			}
		})
	}
}

// Covers: ADR-0022 结果语义 — 拒绝要带上它背后的门禁理由，否则操作员只知道被挡了，不知道
// 该找治理还是找客户。
func TestSubmitCarriesTheGateBlockReasonsBehindARefusal(t *testing.T) {
	fixture := newFixture(t)
	fixture.ownership.control = domain.AdmissionControlPaused

	body := decodeBody(t, fixture.post(t))

	if len(body.GateBlockReasons) == 0 {
		t.Fatal("a refusal reported no gate block reason")
	}
	if body.GateBlockReasons[0] != "ADMISSION_PAUSED" {
		t.Fatalf("block reason = %q, want ADMISSION_PAUSED", body.GateBlockReasons[0])
	}
	if body.ShipmentRequestID != "" {
		t.Fatal("a refusal named a shipment request")
	}
}

// Covers: UC-PS-001 结果行「生产归属未决」要带「安全续办引用」；ADR-0128 决定三——归属凭接管记录
// 判为`其他权威`、交接却未决时，结果落归属未决，原因与续办引用取决定上交接评估那一格。通道放的是
// 生产装配同款的未配置适配器：今天生产上每一个 Other 决定都走这条路，它是 HTTP 面上唯一走得到的
// Other 形，此前没有任何一层测试钉过它的响应体。
func TestSubmitCarriesTheHandoffContinuationWhenTheChannelToTheOtherAuthorityIsUnconfigured(t *testing.T) {
	fixture := newFixtureHandingOffThrough(t, pshandoff.UnconfiguredOtherProductionAuthorityChannel{})
	fixture.ownership.authority = domain.ProductionAuthorityOther

	body := decodeBody(t, fixture.post(t))

	if body.Outcome != "OWNERSHIP_UNRESOLVED" {
		t.Fatalf("outcome = %q, want OWNERSHIP_UNRESOLVED", body.Outcome)
	}
	ownership := body.ProductionOwnership
	if ownership == nil {
		t.Fatal("an unresolved handoff reported no ownership decision")
	}
	if ownership.Authority != "OTHER" || ownership.OtherAuthority != "other-authority-1" {
		t.Fatalf("authority = %q / %q, want OTHER / other-authority-1——归属决定仍是其他权威", ownership.Authority, ownership.OtherAuthority)
	}
	if ownership.HandoffReference != "handoff-1" {
		t.Fatalf("handoffReference = %q, want the stop evidence handoff-1", ownership.HandoffReference)
	}
	if ownership.UnresolvedReason != "CHANNEL_NOT_CONFIGURED" {
		t.Fatalf("unresolvedReason = %q, want CHANNEL_NOT_CONFIGURED", ownership.UnresolvedReason)
	}
	if ownership.ContinuationReference != "CONT-PS-HANDOFF/PS-HANDOFF/decision-1" {
		t.Fatalf("continuationReference = %q, want the one derived from the decision", ownership.ContinuationReference)
	}
	if ownership.HandoffConfirmationReference != "" {
		t.Fatalf("an unconfirmed handoff carried a confirmation reference %q", ownership.HandoffConfirmationReference)
	}
}

// Covers: UC-PS-001 步 3B「其他权威时安全交接并返回渠道中立关联」与结果行「非本产品生产归属」要带
// 「安全交接结果」；ADR-0128 决定四——确认引用与停写证据两格并列、各答各的问题，未决那两格此时为空。
func TestSubmitCarriesTheHandoffConfirmationBesideTheStopEvidenceForAnotherAuthority(t *testing.T) {
	fixture := newFixture(t)
	fixture.ownership.authority = domain.ProductionAuthorityOther

	body := decodeBody(t, fixture.post(t))

	if body.Outcome != "OTHER_PRODUCTION_AUTHORITY" {
		t.Fatalf("outcome = %q, want OTHER_PRODUCTION_AUTHORITY", body.Outcome)
	}
	ownership := body.ProductionOwnership
	if ownership == nil {
		t.Fatal("a confirmed handoff reported no ownership decision")
	}
	if ownership.HandoffConfirmationReference != "confirmation-1" {
		t.Fatalf("handoffConfirmationReference = %q, want confirmation-1——渠道中立关联", ownership.HandoffConfirmationReference)
	}
	if ownership.HandoffReference != "handoff-1" {
		t.Fatalf("handoffReference = %q, want the stop evidence handoff-1 untouched", ownership.HandoffReference)
	}
	if ownership.UnresolvedReason != "" || ownership.ContinuationReference != "" {
		t.Fatalf("a confirmed handoff carried unresolved cells %q / %q", ownership.UnresolvedReason, ownership.ContinuationReference)
	}
}

// Covers: ADR-0022 「4xx 与 5xx 响应不得携带 outcome 字段」 — 该字段的存在本身表示应用层
// 答过了，让它出现在没有答案的响应里，客户端就会把一次失败记成一个业务结果。
func TestSubmitReportsBadRequestWithoutAnOutcome(t *testing.T) {
	fixture := newFixture(t)
	fixture.intake.err = fmt.Errorf("no request key: %w", shipmenthttp.ErrMalformedRequest)

	response := fixture.post(t)

	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
	assertNoOutcomeField(t, response)
	if fixture.sources.preserveCount != 0 {
		t.Fatal("a request that formed no command still preserved a source")
	}
}

// Covers: ADR-0139 决定四——首方族在提交口的各格按恢复动作分开答，各个 `403` 只靠稳定错误码分开；哪一格都没有 `outcome`、
// 都不保全来源（Intake 没交出命令，编排一步都没走）。
func TestSubmitAnswersTheCustomerChannelGradesApart(t *testing.T) {
	for name, testCase := range map[string]struct {
		err    error
		status int
		code   string
	}{
		"issuer unset":        {shipmenthttp.ErrAccessChannelNotConfigured, http.StatusForbidden, "ACCESS_CHANNEL_NOT_CONFIGURED"},
		"token rejected":      {shipmenthttp.ErrCustomerClientCredentialRejected, http.StatusUnauthorized, "CUSTOMER_CLIENT_CREDENTIAL_REJECTED"},
		"not granted":         {shipmenthttp.ErrCustomerClientNotGranted, http.StatusForbidden, "CUSTOMER_CLIENT_NOT_GRANTED"},
		"outside admission":   {shipmenthttp.ErrOutsideAdmissionScope, http.StatusForbidden, "OUTSIDE_ADMISSION_SCOPE"},
		"dependency unusable": {shipmenthttp.ErrIdentityDependencyUnavailable, http.StatusServiceUnavailable, "IDENTITY_DEPENDENCY_UNAVAILABLE"},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			fixture.intake.err = fmt.Errorf("customer channel: %w", testCase.err)

			response := fixture.post(t)

			if response.Code != testCase.status || !strings.Contains(response.Body.String(), `"code":"`+testCase.code+`"`) {
				t.Fatalf("answer = %d %s, want %d %s", response.Code, response.Body.String(), testCase.status, testCase.code)
			}
			assertNoOutcomeField(t, response)
			if fixture.sources.preserveCount != 0 {
				t.Fatal("a refused presentation still preserved a source")
			}
		})
	}
}

// Covers: ADR-0022 三类分法 — 依赖答不出是「没形成答案」，必须落在 5xx，离线客户端据此把
// 那一条留在队里。判成 4xx 会让它把一条本该重试的请求丢掉。
func TestSubmitReportsServerErrorWhenNoAnswerWasFormed(t *testing.T) {
	fixture := newFixture(t)
	fixture.sources.preserveErr = errors.New("preservation unavailable")

	response := fixture.post(t)

	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusInternalServerError)
	}
	assertNoOutcomeField(t, response)
}

// Covers: ADR-0022 — 依赖失败的细节不出上下文边界。它可能带着租户或客户账户的存在性。
func TestSubmitDoesNotLeakTheUnderlyingFailure(t *testing.T) {
	fixture := newFixture(t)
	fixture.sources.preserveErr = errors.New("tenant-1 shard unreachable at 10.0.0.7")

	response := fixture.post(t)

	if strings.Contains(response.Body.String(), "tenant-1") || strings.Contains(response.Body.String(), "10.0.0.7") {
		t.Fatalf("response leaked the underlying failure: %s", response.Body.String())
	}
}

func TestSubmitRejectsOtherMethods(t *testing.T) {
	fixture := newFixture(t)
	request := httptest.NewRequest(http.MethodGet, "/shipment-requests", nil)
	response := httptest.NewRecorder()

	fixture.handler.ServeHTTP(response, request)

	if response.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusMethodNotAllowed)
	}
}

type responseBody struct {
	Outcome               string         `json:"outcome"`
	PriorOutcome          string         `json:"priorOutcome"`
	ShipmentRequestID     string         `json:"shipmentRequestId"`
	DocumentNumber        string         `json:"documentNumber"`
	DocumentNumberAbsence string         `json:"documentNumberAbsence"`
	SubmissionVersionID   string         `json:"submissionVersionId"`
	GateBlockReasons      []string       `json:"gateBlockReasons"`
	ProductionOwnership   *ownershipBody `json:"productionOwnership"`
	Cause                 string         `json:"cause"`
	Field                 string         `json:"field"`
}

// ownershipBody 逐字钉响应体里归属决定那一节的字段名：它是 JSON 契约，管理台按名读。
type ownershipBody struct {
	Authority                    string `json:"authority"`
	OtherAuthority               string `json:"otherAuthority"`
	HandoffReference             string `json:"handoffReference"`
	UnresolvedReason             string `json:"unresolvedReason"`
	ContinuationReference        string `json:"continuationReference"`
	HandoffConfirmationReference string `json:"handoffConfirmationReference"`
}

func decodeBody(t *testing.T, response *httptest.ResponseRecorder) responseBody {
	t.Helper()
	if got := response.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	var body responseBody
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response %s: %v", response.Body.Bytes(), err)
	}
	return body
}

func assertNoOutcomeField(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatalf("decode response %s: %v", response.Body.Bytes(), err)
	}
	if _, present := fields["outcome"]; present {
		t.Fatalf("a response that formed no answer carried an outcome: %s", response.Body.Bytes())
	}
}

type fixture struct {
	handler   http.Handler
	intake    *intakeDouble
	sources   *sourceRepositoryDouble
	requests  *shipmentRequestRepositoryDouble
	ownership *ownershipAuthorityDouble
	numbers   *documentNumberIssuerDouble
}

// newFixture 的出向通道给完整确认（handoffChannelDouble）：表驱动那格 OTHER_PRODUCTION_AUTHORITY
// 只有确认才走得到。要看别的交接答复怎么落到响应体，用 newFixtureHandingOffThrough 换通道。
func newFixture(t *testing.T) *fixture {
	t.Helper()
	return newFixtureHandingOffThrough(t, &handoffChannelDouble{t: t})
}

func newFixtureHandingOffThrough(t *testing.T, handoff ports.OtherProductionAuthorityChannel) *fixture {
	t.Helper()
	value := &fixture{
		sources:   &sourceRepositoryDouble{records: map[domain.SourceIdentity]domain.SourceSubmissionFingerprint{}},
		requests:  &shipmentRequestRepositoryDouble{records: map[domain.SourceIdentity]domain.ShipmentRequest{}},
		ownership: &ownershipAuthorityDouble{t: t, authority: domain.ProductionAuthorityIDPParcel, control: domain.AdmissionControlOpen},
		numbers:   &documentNumberIssuerDouble{},
	}
	value.intake = &intakeDouble{commands: []application.SubmitShipmentRequestCommand{value.command(t)}}
	value.handler = shipmenthttp.NewSubmitShipmentRequestEndpoint(
		value.intake,
		application.NewSubmitShipmentRequestHandler(
			value.sources,
			value.requests,
			value.ownership,
			&submissionAnswersDouble{},
			sequentialGuard{},
			handoff,
			&identityFactoryDouble{},
			fixedClock{at: time.Date(2026, 8, 7, 12, 0, 0, 0, time.UTC)},
			value.numbers,
			value.requests,
		),
	)
	return value
}

func (value *fixture) post(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/shipment-requests", strings.NewReader("{}"))
	response := httptest.NewRecorder()
	value.handler.ServeHTTP(response, request)
	return response
}

func (value *fixture) identity(t *testing.T) domain.SourceIdentity {
	t.Helper()
	identity, err := domain.NewSourceIdentity(
		mustValue(t, domain.NewTenantID, "tenant-1"),
		mustValue(t, domain.NewCustomerAccountID, "customer-1"),
		mustValue(t, domain.NewSource, "source-a"),
		mustValue(t, domain.NewSourceRequestKey, "key-1"),
	)
	if err != nil {
		t.Fatalf("new source identity: %v", err)
	}
	return identity
}

func (value *fixture) command(t *testing.T) application.SubmitShipmentRequestCommand {
	t.Helper()
	scope, err := domain.NewAdmissionScope(
		mustValue(t, domain.NewAdmissionScopeReference, "scope-ref-1"),
		mustValue(t, domain.NewAdmissionScopeDigest, "scope-1"),
	)
	if err != nil {
		t.Fatalf("new admission scope: %v", err)
	}
	return application.SubmitShipmentRequestCommand{
		Identity:          value.identity(t),
		PayloadDigest:     mustValue(t, domain.NewPayloadDigest, "digest-1"),
		OccurredAt:        time.Date(2026, 8, 7, 10, 0, 0, 0, time.UTC),
		ReceivedAt:        time.Date(2026, 8, 7, 10, 0, 1, 0, time.UTC),
		BatchID:           mustValue(t, domain.NewSubmissionBatchID, "batch-1"),
		ShipmentRequestID: mustValue(t, domain.NewShipmentRequestID, "request-1"),
		DeclaredParcelIDs: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, "parcel-1")},
		AdmissionScope:    scope,
		ExpectedRevision:  mustValue(t, domain.NewProductionOwnershipRevision, "rev-1"),
	}
}

func (value *fixture) changedPayload(t *testing.T) application.SubmitShipmentRequestCommand {
	t.Helper()
	changed := value.command(t)
	changed.PayloadDigest = mustValue(t, domain.NewPayloadDigest, "digest-2")
	return changed
}

type intakeDouble struct {
	commands []application.SubmitShipmentRequestCommand
	calls    int
	err      error
}

func (double *intakeDouble) IntakeSubmission(
	_ context.Context,
	_ *http.Request,
) (application.SubmitShipmentRequestCommand, error) {
	if double.err != nil {
		return application.SubmitShipmentRequestCommand{}, double.err
	}
	command := double.commands[min(double.calls, len(double.commands)-1)]
	double.calls++
	return command, nil
}

type sourceRepositoryDouble struct {
	records       map[domain.SourceIdentity]domain.SourceSubmissionFingerprint
	preserveErr   error
	preserveCount int
}

func (double *sourceRepositoryDouble) FindPreserved(
	_ context.Context,
	identity domain.SourceIdentity,
) (domain.SourceSubmissionFingerprint, bool, error) {
	existing, found := double.records[identity]
	return existing, found, nil
}

func (double *sourceRepositoryDouble) Preserve(
	_ context.Context,
	submission domain.SourceSubmissionFingerprint,
) error {
	if double.preserveErr != nil {
		return double.preserveErr
	}
	double.preserveCount++
	double.records[submission.Identity()] = submission
	return nil
}

func (double *sourceRepositoryDouble) AppendObservation(
	_ context.Context,
	_ domain.SourceSubmissionFingerprint,
) error {
	return nil
}

func (double *sourceRepositoryDouble) stored(
	t *testing.T,
	identity domain.SourceIdentity,
) (domain.SourceSubmissionFingerprint, bool) {
	t.Helper()
	existing, found := double.records[identity]
	return existing, found
}

type shipmentRequestRepositoryDouble struct {
	records     map[domain.SourceIdentity]domain.ShipmentRequest
	insertCount int
}

func (double *shipmentRequestRepositoryDouble) FindBySourceIdentity(
	_ context.Context,
	identity domain.SourceIdentity,
) (domain.ShipmentRequest, bool, error) {
	existing, found := double.records[identity]
	return existing, found, nil
}

func (double *shipmentRequestRepositoryDouble) Insert(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestInsertOutcome, error) {
	double.insertCount++
	if _, found := double.records[identity]; found {
		return ports.ShipmentRequestAlreadyExists, nil
	}
	double.records[identity] = request
	return ports.ShipmentRequestInserted, nil
}

func (double *shipmentRequestRepositoryDouble) Save(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestSaveOutcome, error) {
	double.records[identity] = request
	return ports.ShipmentRequestSaved, nil
}

func (double *shipmentRequestRepositoryDouble) RecordShipmentDocumentNumbering(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) error {
	double.records[identity] = request
	return nil
}

// documentNumberIssuerDouble 扮演平台编号组件：默认出一个固定的号，outcome 设成时区未配置或撞号时答那一种。
type documentNumberIssuerDouble struct {
	outcome ports.ShipmentDocumentNumberIssueOutcome
}

func (double *documentNumberIssuerDouble) IssueShipmentDocumentNumber(
	context.Context,
	domain.TenantID,
	domain.CustomerAccountID,
) (ports.ShipmentDocumentNumberIssue, error) {
	if double.outcome != ports.ShipmentDocumentNumberIssueOutcomeInvalid && double.outcome != ports.ShipmentDocumentNumberAssigned {
		return ports.ShipmentDocumentNumberIssue{Outcome: double.outcome}, nil
	}
	number, err := domain.NewShipmentDocumentNumber("P20260807000001")
	return ports.ShipmentDocumentNumberIssue{Outcome: ports.ShipmentDocumentNumberAssigned, Number: number}, err
}

type ownershipAuthorityDouble struct {
	t         *testing.T
	authority domain.ProductionAuthorityKind
	control   domain.AdmissionControl
}

func (double *ownershipAuthorityDouble) DecideProductionOwnership(
	_ context.Context,
	scope domain.AdmissionScope,
) (domain.ProductionOwnershipDecision, error) {
	double.t.Helper()

	spec := domain.ProductionOwnershipDecisionSpec{
		DecisionID:       mustValue(double.t, domain.NewProductionOwnershipDecisionID, "decision-1"),
		Scope:            scope,
		Authority:        double.authority,
		AdmissionControl: double.control,
		RuleVersion:      mustValue(double.t, domain.NewProductionOwnershipRuleVersion, "rule-1"),
		AsOf:             time.Date(2026, 8, 7, 11, 0, 0, 0, time.UTC),
		Validity:         validity(double.t),
		Revision:         mustValue(double.t, domain.NewProductionOwnershipRevision, "rev-1"),
		DecisionAt:       time.Date(2026, 8, 7, 11, 0, 0, 0, time.UTC),
	}
	switch double.authority {
	case domain.ProductionAuthorityOther:
		spec.OtherAuthorityRef = mustValue(double.t, domain.NewProductionAuthorityReference, "other-authority-1")
		spec.HandoffRef = mustValue(double.t, domain.NewHandoffConfirmationReference, "handoff-1")
	case domain.ProductionAuthorityUnresolved:
		spec.UnresolvedReason = domain.OwnershipUnresolvedAuthorityNotUnique
		spec.ContinuationRef = mustValue(double.t, domain.NewOwnershipContinuationReference, "continue-1")
	}
	if double.control == domain.AdmissionControlPaused {
		spec.SuspensionRef = mustValue(double.t, domain.NewOwnershipSuspensionReference, "suspend-1")
	}

	decision, err := domain.NewProductionOwnershipDecision(spec)
	if err != nil {
		double.t.Fatalf("new ownership decision: %v", err)
	}
	return decision, nil
}

// handoffChannelDouble 替面向他方权威的出向通道：对投递的范围一律给完整且范围相符的确认。
// 归属判为`其他权威`后编排必先交接（ADR-0128 决定二），只有确认才答 OTHER_PRODUCTION_AUTHORITY；
// 交接各种未决怎么落是应用层测试钉的事，本文件只钉答案怎么落到响应体，所以这里只给能走到
// 那一格的答复。
type handoffChannelDouble struct{ t *testing.T }

func (double *handoffChannelDouble) DeliverAdmissionScope(
	_ context.Context,
	delivery ports.ProductionHandoffDelivery,
) (ports.ProductionHandoffObservation, error) {
	double.t.Helper()
	return ports.ProductionHandoffObservation{
		Observation:          domain.HandoffObservationCompleteConfirmation,
		ConfirmedScopeDigest: delivery.Scope.Digest(),
		ConfirmationRef:      mustValue(double.t, domain.NewHandoffConfirmationReference, "confirmation-1"),
		QueryRef:             mustValue(double.t, domain.NewHandoffQueryReference, "query-1"),
		EffectiveAt:          time.Date(2026, 8, 7, 11, 30, 0, 0, time.UTC),
	}, nil
}

// submissionAnswersDouble 按记下的先后保存归属答案，只追加；端点这一层只看答复怎么落到响应体，不在这里重证重发怎么判。
type submissionAnswersDouble struct {
	entries []recordedSubmissionAnswer
}

type recordedSubmissionAnswer struct {
	identity domain.SourceIdentity
	answer   ports.SubmissionAnswer
}

func (double *submissionAnswersDouble) RecordSubmissionAnswer(
	_ context.Context,
	identity domain.SourceIdentity,
	answer ports.SubmissionAnswer,
) error {
	double.entries = append(double.entries, recordedSubmissionAnswer{identity: identity, answer: answer})
	return nil
}

func (double *submissionAnswersDouble) FindLatestSubmissionAnswer(
	_ context.Context,
	identity domain.SourceIdentity,
) (ports.SubmissionAnswer, bool, error) {
	for index := len(double.entries) - 1; index >= 0; index-- {
		if double.entries[index].identity == identity {
			return double.entries[index].answer, true, nil
		}
	}
	return ports.SubmissionAnswer{}, false, nil
}

func (double *submissionAnswersDouble) FindSubmissionAnswerForRequest(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequestID,
) (ports.SubmissionAnswer, bool, error) {
	for _, entry := range double.entries {
		if entry.identity == identity && entry.answer.Allowed() && entry.answer.ShipmentRequestID == request {
			return entry.answer, true, nil
		}
	}
	return ports.SubmissionAnswer{}, false, nil
}

// sequentialGuard 直接调 fn：端点用例一次只发一路，没有要排队的另一路。
type sequentialGuard struct{}

func (sequentialGuard) Exclusively(ctx context.Context, _ domain.SourceIdentity, fn func(context.Context) error) error {
	return fn(ctx)
}

type identityFactoryDouble struct {
	versions int
	tasks    int
}

func (double *identityFactoryDouble) NextSubmissionVersionID(_ context.Context) (domain.SubmissionVersionID, error) {
	double.versions++
	return domain.NewSubmissionVersionID("version-" + strconv.Itoa(double.versions))
}

func (double *identityFactoryDouble) NextAcceptanceDecisionTaskID(_ context.Context) (domain.AcceptanceDecisionTaskID, error) {
	double.tasks++
	return domain.NewAcceptanceDecisionTaskID("task-" + strconv.Itoa(double.tasks))
}

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

type stringValue interface {
	String() string
}

func mustValue[T stringValue](t *testing.T, constructor func(string) (T, error), value string) T {
	t.Helper()
	got, err := constructor(value)
	if err != nil {
		t.Fatalf("construct %q: %v", value, err)
	}
	return got
}

func validity(t *testing.T) domain.OwnershipValidityInterval {
	t.Helper()
	interval, err := domain.NewOwnershipValidityInterval(
		time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC),
		time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC),
	)
	if err != nil {
		t.Fatalf("new validity interval: %v", err)
	}
	return interval
}

var (
	_ shipmenthttp.SubmissionIntake         = (*intakeDouble)(nil)
	_ ports.SourceSubmissionRepository      = (*sourceRepositoryDouble)(nil)
	_ ports.ShipmentRequestRepository       = (*shipmentRequestRepositoryDouble)(nil)
	_ ports.ProductionOwnershipAuthority    = (*ownershipAuthorityDouble)(nil)
	_ ports.OtherProductionAuthorityChannel = (*handoffChannelDouble)(nil)
	_ ports.SubmissionIdentityFactory       = (*identityFactoryDouble)(nil)
	_ ports.Clock                           = fixedClock{}
)
