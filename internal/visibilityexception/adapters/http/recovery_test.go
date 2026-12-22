package visibilityhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// recoveryDeskStub 记下各口译出来的命令，按写好的答案回。
type recoveryDeskStub struct {
	commands []any
	result   application.RecoveryResult
	err      error
}

func (stub *recoveryDeskStub) take(command any) (application.RecoveryResult, error) {
	stub.commands = append(stub.commands, command)
	return stub.result, stub.err
}

func (stub *recoveryDeskStub) Open(_ context.Context, command application.OpenRecoveryCommand) (application.RecoveryResult, error) {
	return stub.take(command)
}

func (stub *recoveryDeskStub) SetDeadline(_ context.Context, command application.SetRecoveryDeadlineCommand) (application.RecoveryResult, error) {
	return stub.take(command)
}

func (stub *recoveryDeskStub) RecordAction(_ context.Context, command application.RecordRecoveryActionCommand) (application.RecoveryResult, error) {
	return stub.take(command)
}

func (stub *recoveryDeskStub) RecordResponse(_ context.Context, command application.RecordRecoveryResponseCommand) (application.RecoveryResult, error) {
	return stub.take(command)
}

func (stub *recoveryDeskStub) Close(_ context.Context, command application.CloseRecoveryCommand) (application.RecoveryResult, error) {
	return stub.take(command)
}

func httpMatter(t *testing.T) *domain.RecoveryMatter {
	t.Helper()
	matter, err := domain.OpenRecoveryMatter(domain.RecoveryMatterSpec{
		ID: value(t, domain.NewRecoveryMatterID, "recovery-1"), Parcel: value(t, domain.NewTrackedParcelReference, "parcel-1"),
		Kind: value(t, domain.NewClaimKindReference, "LOSS"), Counterparty: value(t, domain.NewCounterpartyReference, "SYN-HAIYU"),
		Agreement: value(t, domain.NewLiabilityBasisReference, "SYN-AGREEMENT-1/v2"), LegalEntity: value(t, domain.NewLegalEntityReference, "entity-1"),
		OpenedBy: "https://issuer#alice", OpenedAt: operationsBaseAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	return matter
}

func recoveryEndpoints(t *testing.T, desk visibilityhttp.RecoveryDesk, asked *[]visibilityhttp.OperatorDecision) map[string]http.Handler {
	t.Helper()
	intake, err := visibilityhttp.NewOperatorDecisionIntake(caseDecisionAuthenticator{asked: asked})
	if err != nil {
		t.Fatal(err)
	}
	return map[string]http.Handler{
		"立项": visibilityhttp.NewOpenRecoveryEndpoint(intake, desk),
		"期限": visibilityhttp.NewSetRecoveryDeadlineEndpoint(intake, desk),
		"提出": visibilityhttp.NewRecordRecoveryActionEndpoint(intake, desk),
		"答复": visibilityhttp.NewRecordRecoveryResponseEndpoint(intake, desk),
		"结束": visibilityhttp.NewCloseRecoveryEndpoint(intake, desk),
	}
}

// 每一口的一份合格载荷，与它该译成的命令。
func recoveryRequests(t *testing.T) map[string]struct {
	body string
	want any
} {
	t.Helper()
	tenant := value(t, domain.NewTenantID, "SYN-TENANT-01")
	step := application.RecoveryStep{
		TenantID: tenant, Matter: value(t, domain.NewRecoveryMatterID, "recovery-1"), Revision: 4, Operator: "https://issuer#alice",
	}
	at := time.Date(2026, 9, 1, 8, 0, 0, 0, time.UTC)
	return map[string]struct {
		body string
		want any
	}{
		"立项": {`{"parcel":"parcel-1","kind":"LOSS","counterparty":"SYN-INSURER","legalEntity":"entity-1","grounds":"货运险保单",
			"deadlines":[{"kind":"FORMAL_ASSERTION","at":"2026-09-01T16:00:00+08:00","metBy":"DELIVERED","basis":"保单第 7 条"}],
			"claimBatch":"batch-1","claimItem":"item-1","case":"case-1"}`,
			application.OpenRecoveryCommand{
				TenantID: tenant, Parcel: value(t, domain.NewTrackedParcelReference, "parcel-1"), Kind: value(t, domain.NewClaimKindReference, "LOSS"),
				Counterparty: value(t, domain.NewCounterpartyReference, "SYN-INSURER"), LegalEntity: value(t, domain.NewLegalEntityReference, "entity-1"),
				Grounds: "货运险保单",
				Deadlines: []application.EnteredDeadline{{
					Kind: domain.FormalAssertion, At: at, MetBy: domain.RecoveryCountsWhenDelivered, Basis: "保单第 7 条",
				}},
				Claim: domain.ClaimReference{Batch: value(t, domain.NewClaimBatchReference, "batch-1"), Item: value(t, domain.NewClaimItemID, "item-1")},
				Case:  value(t, domain.NewCaseID, "case-1"), Operator: "https://issuer#alice",
			}},
		"期限": {`{"matter":"recovery-1","revision":4,"kind":"FORMAL_ASSERTION","source":"EXTENDED","at":"2026-09-01T08:00:00Z","basis":"对方回函"}`,
			application.SetRecoveryDeadlineCommand{
				RecoveryStep: step, Kind: domain.FormalAssertion, Source: domain.RecoveryDeadlineExtended, At: at, Basis: "对方回函",
			}},
		"提出": {`{"matter":"recovery-1","revision":4,"kind":"FORMAL_ASSERTION","milestone":"DELIVERED","attempt":2,"channel":"快递","reference":"SYN-TRACK-1","content":"","occurredAt":"2026-09-01T08:00:00Z"}`,
			application.RecordRecoveryActionCommand{
				RecoveryStep: step, Kind: domain.FormalAssertion, Milestone: domain.RecoveryDelivered, Attempt: 2, Channel: "快递",
				Reference: "SYN-TRACK-1", OccurredAt: at,
			}},
		"答复": {`{"matter":"recovery-1","revision":4,"answer":"PARTIALLY_ACCEPTED","reference":"来函-1","note":"按重量赔","acceptedMinor":"3000","replyBy":"","respondedAt":"2026-09-01T08:00:00Z"}`,
			application.RecordRecoveryResponseCommand{
				RecoveryStep: step, Answer: domain.RecoveryPartiallyAccepted, Reference: "来函-1", Note: "按重量赔", AcceptedMinor: 3000, RespondedAt: at,
			}},
		"结束": {`{"matter":"recovery-1","revision":4,"reason":"协商了结"}`,
			application.CloseRecoveryCommand{RecoveryStep: step, Reason: "协商了结"}},
	}
}

// Covers: 追偿各口的传输——载荷逐格译成命令，租户与办的人只取认证结果；办成了 201 并交回办完的样子；前四步是一种决定，结束是另一种；
// 没令牌 401，自报办的人 400，编排出错 500。
func TestRecoveryFacesTranslateTheirPayloads(t *testing.T) {
	for name, request := range recoveryRequests(t) {
		t.Run(name, func(t *testing.T) {
			var asked []visibilityhttp.OperatorDecision
			desk := &recoveryDeskStub{result: application.RecoveryResult{Outcome: application.RecoveryRecorded, Matter: httpMatter(t)}}
			endpoint := recoveryEndpoints(t, desk, &asked)[name]

			if status, _ := serveRaw(t, endpoint, "", request.body); status != http.StatusUnauthorized {
				t.Errorf("没令牌 = %d", status)
			}
			if status, _ := serveRaw(t, endpoint, "token", strings.Replace(request.body, "{", `{"operator":"mallory",`, 1)); status != http.StatusBadRequest {
				t.Errorf("自报办的人 = %d", status)
			}
			if len(desk.commands) != 0 {
				t.Fatalf("没过认证与校验就到了编排：%v", desk.commands)
			}
			status, raw := serveRaw(t, endpoint, "token", request.body)
			var body struct {
				Outcome string         `json:"outcome"`
				Matter  map[string]any `json:"matter"`
			}
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatal(err)
			}
			if status != http.StatusCreated || body.Outcome != "RECOVERY_RECORDED" || body.Matter["matterId"] != "recovery-1" || body.Matter["revision"] != 1.0 {
				t.Fatalf("办成了 = %d %s", status, raw)
			}
			if len(desk.commands) != 1 || !reflect.DeepEqual(desk.commands[0], request.want) {
				t.Fatalf("译成 %+v\nwant %+v", desk.commands[0], request.want)
			}
			want := visibilityhttp.OperatorDecisionRecoveryHandling
			if name == "结束" {
				want = visibilityhttp.OperatorDecisionRecoveryClosure
			}
			for _, decision := range asked {
				if decision != want {
					t.Errorf("按 %s 认证", decision)
				}
			}
			desk.err = errors.New("库不通")
			if status, _ := serveRaw(t, endpoint, "token", request.body); status != http.StatusInternalServerError {
				t.Errorf("编排出错 = %d", status)
			}
		})
	}
}

// 已有、已变化、没受理与没有这一项都是 200 的业务答案，说得出因为哪一件。
func TestRecoveryBusinessAnswersAreNotErrors(t *testing.T) {
	request := recoveryRequests(t)["答复"].body
	for name, test := range map[string]struct {
		result           application.RecoveryResult
		outcome, refusal string
	}{
		"已有一项":  {application.RecoveryResult{Outcome: application.RecoveryExists, Matter: httpMatter(t)}, "RECOVERY_ALREADY_OPEN", ""},
		"有人先动过": {application.RecoveryResult{Outcome: application.RecoveryChanged, Matter: httpMatter(t)}, "RECOVERY_CHANGED", ""},
		"没有这一项": {application.RecoveryResult{Outcome: application.RecoveryUnknown}, "RECOVERY_NOT_FOUND", ""},
		"没受理": {application.RecoveryResult{Outcome: application.RecoveryNotAccepted, Refusal: application.RecoveryRefusedAmountMissing, Matter: httpMatter(t)},
			"NOT_ACCEPTED", "AMOUNT_NOT_DECIDED"},
	} {
		status, raw := serveRaw(t, recoveryEndpoints(t, &recoveryDeskStub{result: test.result}, nil)["答复"], "token", request)
		var body struct {
			Outcome string `json:"outcome"`
			Refusal string `json:"refusal"`
			Matter  any    `json:"matter"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		if status != http.StatusOK || body.Outcome != test.outcome || body.Refusal != test.refusal || (body.Matter != nil) != (test.result.Matter != nil) {
			t.Errorf("%s = %d %s", name, status, raw)
		}
	}
	if status, _ := serveRaw(t, recoveryEndpoints(t, &recoveryDeskStub{}, nil)["答复"], "token", request); status != http.StatusInternalServerError {
		t.Errorf("没有名字的答案 = %d", status)
	}
}

func TestRecoveryFacesRefuseWordsTheyDoNotKnow(t *testing.T) {
	for name, spoil := range map[string][3]string{
		"没有这一种损失格":   {"立项", `"kind":"LOSS"`, `"kind":""`},
		"期限的步骤不认识":   {"立项", `"kind":"FORMAL_ASSERTION"`, `"kind":"CLAIM"`},
		"做到哪一步不认识":   {"立项", `"metBy":"DELIVERED"`, `"metBy":"READ"`},
		"索赔只有一半":     {"立项", `"claimItem":"item-1"`, `"claimItem":""`},
		"期限从哪来不认识":   {"期限", `"source":"EXTENDED"`, `"source":"GUESSED"`},
		"人填的没说做到哪一步": {"期限", `"source":"EXTENDED"`, `"source":"ENTERED"`},
		"期限不是时刻":     {"期限", `"at":"2026-09-01T08:00:00Z"`, `"at":"2026-09-01"`},
		"没指哪一项":      {"期限", `"matter":"recovery-1"`, `"matter":" "`},
		"节点不认识":      {"提出", `"milestone":"DELIVERED"`, `"milestone":"PREPARED"`},
		"没说什么时候":     {"提出", `"occurredAt":"2026-09-01T08:00:00Z"`, `"occurredAt":""`},
		"答复不认识":      {"答复", `"answer":"PARTIALLY_ACCEPTED"`, `"answer":"NO_REPLY"`},
		"认可金额不是整数":   {"答复", `"acceptedMinor":"3000"`, `"acceptedMinor":"30.00"`},
	} {
		body := recoveryRequests(t)[spoil[0]].body
		if !strings.Contains(body, spoil[1]) {
			t.Fatalf("%s：载荷里没有 %s", name, spoil[1])
		}
		desk := &recoveryDeskStub{}
		if status, _ := serveRaw(t, recoveryEndpoints(t, desk, nil)[spoil[0]], "token", strings.Replace(body, spoil[1], spoil[2], 1)); status != http.StatusBadRequest || len(desk.commands) != 0 {
			t.Errorf("%s = %d", name, status)
		}
	}
}

type recoveryReaderStub struct {
	description application.RecoveryDescription
	options     application.RecoveryOptions
	known       bool
	err         error
	askedKind   string
}

func (stub *recoveryReaderStub) Describe(context.Context, domain.TenantID, customerscope.Visibility, domain.RecoveryMatterID) (application.RecoveryDescription, bool, error) {
	return stub.description, stub.known, stub.err
}

func (stub *recoveryReaderStub) Options(_ context.Context, _ domain.TenantID, _ customerscope.Visibility, _ domain.TrackedParcelReference, kind domain.ClaimKindReference) (application.RecoveryOptions, bool, error) {
	stub.askedKind = kind.String()
	return stub.options, stub.known, stub.err
}

func getJSON(t *testing.T, endpoint http.Handler, target string) (int, map[string]any) {
	t.Helper()
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
	body := map[string]any{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%v（%s）", err, recorder.Body.String())
	}
	return recorder.Code, body
}

// Covers: 一项追偿的全貌——每一步都在，金额是最小单位的整数串；照协议此刻算出来的期限另列一格，还没签收时说得出约定了几天。
func TestARecoveryIsDescribedWithEverythingThatHappened(t *testing.T) {
	matter := httpMatter(t)
	at := func(hours int) time.Time { return operationsBaseAt.Add(time.Duration(hours) * time.Hour) }
	done := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	done(matter.SetDeadline(domain.RecoveryDeadline{
		Kind: domain.FormalAssertion, At: at(72), MetBy: domain.RecoveryCountsWhenSent, Source: domain.RecoveryDeadlineEntered, Basis: "合同第 9 条",
		RecordedBy: "alice", RecordedAt: at(0),
	}))
	done(matter.RecordAction(domain.RecoveryAction{
		Kind: domain.FormalAssertion, Milestone: domain.RecoverySubmitted, Channel: "邮件", Content: "索赔函", OccurredAt: at(1), RecordedBy: "alice", RecordedAt: at(1),
	}))
	done(matter.LearnAmount(domain.RecoveryAmount{Sequence: 1, Currency: "USD", TotalMinor: 5000, DecidedAt: at(2)}))
	done(matter.RecordResponse(domain.RecoveryResponse{
		Answer: domain.RecoveryAccepted, Reference: "来函-1", RespondedAt: at(3), RecordedBy: "alice", RecordedAt: at(3),
	}))
	done(matter.LearnCollection(domain.RecoveryCollection{AmountMinor: 2000, AsOf: at(4)}))

	reader := &recoveryReaderStub{known: true, description: application.RecoveryDescription{Matter: matter, Agreed: application.AgreementDeadlines{
		State: application.AgreementLimitAwaitingDelivery,
		Limit: ports.SupplierClaimLimit{Start: domain.RecoveryStartsFromDelivery, ClaimDays: 30, CountsWhen: domain.RecoveryCountsWhenDelivered},
	}}}
	endpoint := visibilityhttp.NewQueryRecoveryMatterEndpoint(operationsIntakeDouble{query: operationsScope(t)}, reader)
	status, body := getJSON(t, endpoint, "/recovery-matter?matter=recovery-1")
	described, _ := body["matter"].(map[string]any)
	if status != http.StatusOK || body["outcome"] != "RECOVERY_DESCRIBED" || described["stage"] != "AWAITING_PAYMENT" ||
		described["acceptedMinor"] != "5000" || described["collectedMinor"] != "2000" || described["nextDeadline"] != nil {
		t.Fatalf("全貌 = %d %v", status, body)
	}
	deadline := described["deadlines"].([]any)[0].(map[string]any)
	if deadline["met"] != true || deadline["source"] != "ENTERED" || deadline["days"] != nil {
		t.Errorf("期限 = %v", deadline)
	}
	if action := described["actions"].([]any)[0].(map[string]any); action["attempt"] != 1.0 || action["milestone"] != "SUBMITTED" {
		t.Errorf("提出 = %v", action)
	}
	if want := map[string]any{"state": "AWAITING_DELIVERY", "startsFrom": "DELIVERY", "claimDays": 30.0, "metBy": "DELIVERED"}; !reflect.DeepEqual(body["agreed"], want) {
		t.Errorf("照协议 = %v", body["agreed"])
	}

	if status, body := getJSON(t, visibilityhttp.NewQueryRecoveryMatterEndpoint(operationsIntakeDouble{query: operationsScope(t)}, &recoveryReaderStub{}),
		"/recovery-matter?matter=recovery-9"); status != http.StatusOK || body["outcome"] != "RECOVERY_NOT_FOUND" || body["matter"] != nil {
		t.Errorf("没有这一项 = %d %v", status, body)
	}
	if status, _ := getJSON(t, endpoint, "/recovery-matter"); status != http.StatusBadRequest {
		t.Errorf("没指哪一项 = %d", status)
	}
	reader.err = errors.New("库不通")
	if status, _ := getJSON(t, endpoint, "/recovery-matter?matter=recovery-1"); status != http.StatusInternalServerError {
		t.Errorf("读不回 = %d", status)
	}
}

// Covers: 立项之前能追谁——各家做过什么、照协议的期限；损失可以还没选。
func TestRecoveryOptionsListTheSuppliersOfAParcel(t *testing.T) {
	reader := &recoveryReaderStub{known: true, options: application.RecoveryOptions{
		Candidates: []application.RecoveryCandidate{{
			RecoverySupplier: ports.RecoverySupplier{Supplier: "SYN-HAIYU", Agreement: "SYN-AGREEMENT-1/v2", LegalEntity: "entity-1",
				Services: []ports.RecoverySupplierService{{Scope: "segment-1", At: operationsBaseAt}}},
			Agreed: application.AgreementDeadlines{State: application.AgreementLimitNotStated},
		}},
		Matters: []*domain.RecoveryMatter{httpMatter(t)},
	}}
	endpoint := visibilityhttp.NewQueryRecoveryOptionsEndpoint(operationsIntakeDouble{query: operationsScope(t)}, reader)
	status, body := getJSON(t, endpoint, "/recovery-options?parcel=parcel-1&kind=LOSS")
	if status != http.StatusOK || body["outcome"] != "RECOVERY_OPTIONS_LISTED" || reader.askedKind != "LOSS" || len(body["matters"].([]any)) != 1 {
		t.Fatalf("能追谁 = %d %v", status, body)
	}
	want := map[string]any{
		"supplier": "SYN-HAIYU", "agreement": "SYN-AGREEMENT-1/v2", "legalEntity": "entity-1",
		"services": []any{map[string]any{"scope": "segment-1", "at": operationsBaseAt.Format(time.RFC3339Nano)}},
		"agreed":   map[string]any{"state": "NOT_STATED"},
	}
	if got := body["candidates"].([]any)[0]; !reflect.DeepEqual(got, want) {
		t.Errorf("一家 = %v\nwant %v", got, want)
	}
	if status, _ := getJSON(t, endpoint, "/recovery-options?parcel=parcel-1"); status != http.StatusOK || reader.askedKind != "" {
		t.Errorf("没选损失 = %d，问了 %q", status, reader.askedKind)
	}
	reader.known = false
	if status, body := getJSON(t, endpoint, "/recovery-options?parcel=parcel-9"); status != http.StatusOK || body["outcome"] != "PARCEL_NOT_FOUND" || body["candidates"] != nil {
		t.Errorf("没有这件包裹 = %d %v", status, body)
	}
}
