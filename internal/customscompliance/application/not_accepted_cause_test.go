package application_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
)

// 本文件钉三个关务口的`未受理`都说得出哪一格、为什么：cause 是一句中文，field 是线格式上的字段名，指不到哪一格时
// 留空。只增不改——答案格本身照旧。

type refusal interface {
	Cause() string
	Field() string
}

func requireRefusal(t *testing.T, name string, got refusal, wantField, wantIn string) {
	t.Helper()
	if got.Field() != wantField {
		t.Errorf("%s：field = %q，要 %q", name, got.Field(), wantField)
	}
	if got.Cause() == "" || !strings.Contains(got.Cause(), wantIn) {
		t.Errorf("%s：cause = %q，要含「%s」", name, got.Cause(), wantIn)
	}
}

// Covers: 提交执行口的`未受理`逐格点名；受理了的答案不带缘由。
func TestSubmitDeclarationNotAcceptedNamesTheField(t *testing.T) {
	cases := map[string]struct {
		mutate        func(*application.SubmitDeclarationCommand)
		field, wantIn string
	}{
		"单元标识空白":   {func(c *application.SubmitDeclarationCommand) { c.UnitID = " " }, "unitId", "申报单元标识"},
		"案件空白":     {func(c *application.SubmitDeclarationCommand) { c.CaseID = " " }, "caseId", "案件"},
		"监管程序空白":   {func(c *application.SubmitDeclarationCommand) { c.Procedure = " " }, "procedure", "监管程序"},
		"没有组成":     {func(c *application.SubmitDeclarationCommand) { c.Members = nil }, "members", "至少要有一件"},
		"组成有空引用":   {func(c *application.SubmitDeclarationCommand) { c.Members = []string{"SYN-PARCEL-01", " "} }, "members", "空的"},
		"同一件列两次":   {func(c *application.SubmitDeclarationCommand) { c.Members = []string{"SYN-PARCEL-01", "SYN-PARCEL-01"} }, "members", "两次"},
		"资料快照空白":   {func(c *application.SubmitDeclarationCommand) { c.Dossier = " " }, "dossier", "资料快照"},
		"角色快照空白":   {func(c *application.SubmitDeclarationCommand) { c.Roles = " " }, "roles", "角色快照"},
		"目标空白":     {func(c *application.SubmitDeclarationCommand) { c.Target = " " }, "target", "发送目标"},
		"结果与时间对不上": {func(c *application.SubmitDeclarationCommand) { c.SentAt = time.Time{} }, "", "发送时间"},
	}
	for name, tc := range cases {
		fixture := newDeclarationFixture(t)
		command := declarationCommand(t)
		tc.mutate(&command)
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil || result.Outcome() != application.DeclarationNotAccepted {
			t.Fatalf("%s：err=%v outcome=%q", name, err, result.Outcome())
		}
		requireRefusal(t, name, result, tc.field, tc.wantIn)
	}

	fixture := newDeclarationFixture(t)
	accepted, err := fixture.handler.Handle(context.Background(), declarationCommand(t))
	if err != nil || accepted.Outcome() != application.DeclarationSubmitted || accepted.Cause() != "" || accepted.Field() != "" {
		t.Fatalf("受理了的答案：err=%v outcome=%q cause=%q field=%q", err, accepted.Outcome(), accepted.Cause(), accepted.Field())
	}
}

// Covers: 线下递交标记口的`未受理`逐格点名；递交人取自认证，没有线格式的格可指。
func TestManualLodgementNotAcceptedNamesTheField(t *testing.T) {
	cases := map[string]struct {
		mutate        func(*application.RecordManualLodgementCommand)
		field, wantIn string
	}{
		"版本空白":    {func(c *application.RecordManualLodgementCommand) { c.Version = " " }, "version", "提交版本"},
		"没有递交人":   {func(c *application.RecordManualLodgementCommand) { c.LodgedBy = "" }, "", "递交人"},
		"没有递交凭据":  {func(c *application.RecordManualLodgementCommand) { c.Original = " " }, "original", "递交凭据"},
		"递交时刻在未来": {func(c *application.RecordManualLodgementCommand) { c.LodgedAt = sendAt.Add(time.Minute) }, "lodgedAt", "晚于现在"},
		"版本不在册":   {func(c *application.RecordManualLodgementCommand) { c.Version = "SYN-VERSION-NOWHERE" }, "version", "没有这一版"},
		"递交早于成版": {func(c *application.RecordManualLodgementCommand) {
			c.LodgedAt = time.Date(1999, 1, 1, 0, 0, 0, 0, time.UTC)
		}, "lodgedAt", "早于这一版"},
	}
	for name, tc := range cases {
		fixture := newSendFixture(t)
		command := lodgementCommand(fixture)
		tc.mutate(&command)
		result, err := manualLodgementHandler(t, fixture, &lodgementLedgerDouble{}).Record(context.Background(), command)
		if err != nil || result.Outcome() != application.ManualLodgementNotAccepted {
			t.Fatalf("%s：err=%v outcome=%q", name, err, result.Outcome())
		}
		requireRefusal(t, name, result, tc.field, tc.wantIn)
	}
}

// Covers: 外部结果接收口（接口与人工录入两路同一编排）的`未受理`逐格点名。
func TestExternalResultNotAcceptedNamesTheField(t *testing.T) {
	cases := map[string]struct {
		mutate        func(*application.ReceiveExternalResultCommand)
		field, wantIn string
	}{
		"人工录入没带原件": {func(c *application.ReceiveExternalResultCommand) {
			c.EnteredBy = "OPERATOR/https://issuer#SYN-OPERATOR-01"
		}, "original", "所凭原件"},
		"接口带了原件":  {func(c *application.ReceiveExternalResultCommand) { c.Original = "SYN-RECEIPT-01" }, "original", "不带原件"},
		"语义空白":    {func(c *application.ReceiveExternalResultCommand) { c.RawSemantics = " " }, "rawSemantics", "监管语义"},
		"版本空白":    {func(c *application.ReceiveExternalResultCommand) { c.ClaimedVersion = " " }, "claimedVersion", "提交版本"},
		"更正指向空白":  {func(c *application.ReceiveExternalResultCommand) { c.Corrects = " " }, "correctsSourceId", "空白"},
		"非放行层带放行": {func(c *application.ReceiveExternalResultCommand) { c.Release = &application.ReleaseContent{} }, "release", "放行层"},
		"范围空白":    {func(c *application.ReceiveExternalResultCommand) { c.Scope = " " }, "scope", "结果范围"},
		"角色空白":    {func(c *application.ReceiveExternalResultCommand) { c.Role = " " }, "role", "来源角色"},
		"尝试序号为零":  {func(c *application.ReceiveExternalResultCommand) { c.Attempt = 0 }, "attempt", "从 1 起"},
		"更正它自己":   {func(c *application.ReceiveExternalResultCommand) { c.Corrects = c.SourceID }, "correctsSourceId", "它自己"},
	}
	for name, tc := range cases {
		fixture := newResultFixture(t)
		command := resultCommand(t, "SYN-RESULT-SOURCE-01")
		tc.mutate(&command)
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil || result.Outcome() != application.ResultNotAccepted {
			t.Fatalf("%s：err=%v outcome=%q", name, err, result.Outcome())
		}
		requireRefusal(t, name, result, tc.field, tc.wantIn)
	}

	fixture := newResultFixture(t)
	recorded, err := fixture.handler.Handle(context.Background(), resultCommand(t, "SYN-RESULT-SOURCE-02"))
	if err != nil || recorded.Outcome() != application.ResultRecorded || recorded.Cause() != "" || recorded.Field() != "" {
		t.Fatalf("记下了的答案：err=%v outcome=%q cause=%q", err, recorded.Outcome(), recorded.Cause())
	}
}
