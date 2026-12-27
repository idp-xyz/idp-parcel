package nodeopshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
)

// 本文件证手工登记集包口的译装：认证的是「手工登记集包」这一种决定，录入人取认证出的操作者，每一步只收自己用得上的格。编排是替身，
// 只记下译出的命令。夹具全为合成（S 级）。

type consolidationDecisionAuthenticator struct{ err error }

func (authenticator consolidationDecisionAuthenticator) AuthenticateOperatorDecision(
	_ context.Context, _ string, decision nodeopshttp.OperatorDecision,
) (nodeopshttp.OperatorIdentity, error) {
	if authenticator.err != nil {
		return nodeopshttp.OperatorIdentity{}, authenticator.err
	}
	if decision != nodeopshttp.OperatorDecisionManualConsolidationEntry {
		return nodeopshttp.OperatorIdentity{}, errors.New("wrong decision kind")
	}
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	return nodeopshttp.OperatorIdentity{Tenant: tenant, Operator: "https://id.syn.example#SYN-CLERK"}, err
}

// recordingConsolidation 记下交到哪一口、带着什么命令。
type recordingConsolidation struct{ commands []any }

func (handler *recordingConsolidation) took(command any) (application.ConsolidationResult, error) {
	handler.commands = append(handler.commands, command)
	return application.ConsolidationResult{}, nil
}

func (handler *recordingConsolidation) Open(_ context.Context, command application.OpenUnitCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func (handler *recordingConsolidation) AddMember(_ context.Context, command application.AddMemberCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func (handler *recordingConsolidation) RemoveMember(_ context.Context, command application.RemoveMemberCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func (handler *recordingConsolidation) Seal(_ context.Context, command application.SealUnitCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func (handler *recordingConsolidation) Unseal(_ context.Context, command application.UnsealUnitCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func (handler *recordingConsolidation) Close(_ context.Context, command application.CloseUnitCommand) (application.ConsolidationResult, error) {
	return handler.took(command)
}

func consolidationStep(action, cells string) string {
	return `{"sourceId":"SYN-W-1","action":"` + action + `","unit":"SYN-BAG-01",` + cells +
		`"performedBy":"SYN-PACKER-01","originalDocument":"SYN-PACKING-SLIP-1","occurredAt":"2026-12-20T10:00:00+08:00"}`
}

// Covers: 六步各交到自己那一口，租户与录入人取自认证，执行方与原件取自载荷，关掉时处置依据可以不写。
func TestManualConsolidationHandsEachStepToItsOwnCommand(t *testing.T) {
	intake, err := nodeopshttp.NewOperatorDecisionIntake(consolidationDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	type head struct {
		tenant domain.TenantID
		unit   domain.ConsolidationUnitID
		source domain.WorkFactSource
		entry  domain.ManualWorkEntry
	}
	for name, testCase := range map[string]struct {
		body string
		read func(any) (head, string, bool)
	}{
		"开袋": {consolidationStep("OPEN_UNIT", `"asset":"SYN-SACK-7",`), func(taken any) (head, string, bool) {
			command, ok := taken.(application.OpenUnitCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Asset.String(), ok && command.Asset.String() == "SYN-SACK-7"
		}},
		"装进": {consolidationStep("ADD_MEMBER", `"member":"SYN-HU-1",`), func(taken any) (head, string, bool) {
			command, ok := taken.(application.AddMemberCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Member.String(), ok && command.Member.String() == "SYN-HU-1"
		}},
		"取出": {consolidationStep("REMOVE_MEMBER", `"member":"SYN-HU-1",`), func(taken any) (head, string, bool) {
			command, ok := taken.(application.RemoveMemberCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Member.String(), ok && command.Member.String() == "SYN-HU-1"
		}},
		"封袋": {consolidationStep("SEAL_UNIT", `"seal":"SYN-SEAL-1","basis":"SYN-SLIP-2",`), func(taken any) (head, string, bool) {
			command, ok := taken.(application.SealUnitCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Seal.String(), ok && command.Seal.String() == "SYN-SEAL-1" && command.Basis.String() == "SYN-SLIP-2"
		}},
		"开封": {consolidationStep("UNSEAL_UNIT", `"basis":"SYN-SLIP-3",`), func(taken any) (head, string, bool) {
			command, ok := taken.(application.UnsealUnitCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Basis.String(), ok && command.Basis.String() == "SYN-SLIP-3"
		}},
		"关掉": {consolidationStep("CLOSE_UNIT", ``), func(taken any) (head, string, bool) {
			command, ok := taken.(application.CloseUnitCommand)
			return head{command.TenantID, command.Unit, command.Source, command.Entry}, command.Disposition.String(), ok && command.Disposition.String() == ""
		}},
	} {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(testCase.body))
		work, err := intake.IntakeManualConsolidation(request.Context(), request)
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		handler := &recordingConsolidation{}
		if _, err := work(t.Context(), handler); err != nil || len(handler.commands) != 1 {
			t.Fatalf("%s：交到 %d 口，err = %v", name, len(handler.commands), err)
		}
		got, cell, ok := testCase.read(handler.commands[0])
		if !ok || got.tenant.String() != "SYN-TENANT-01" || got.unit.String() != "SYN-BAG-01" ||
			got.source.SourceID() != "SYN-W-1" || got.source.PerformedBy().String() != "SYN-PACKER-01" ||
			got.source.Evidence().String() != "SYN-PACKING-SLIP-1" || !got.source.OccurredAt().Equal(time.Date(2026, 12, 20, 2, 0, 0, 0, time.UTC)) ||
			got.entry.EnteredBy() != "https://id.syn.example#SYN-CLERK" || got.entry.OriginalDocument() != "SYN-PACKING-SLIP-1" {
			t.Fatalf("%s：命令 = %+v（专属格 %q）", name, handler.commands[0], cell)
		}
	}
}

// Covers: 载荷不成形的各样都答坏请求，填了这一步用不上的格也是；袋子号连同租户号越过信封分区键上限的，开袋时就挡。
func TestManualConsolidationRefusesAMalformedStep(t *testing.T) {
	intake, err := nodeopshttp.NewOperatorDecisionIntake(consolidationDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	open := consolidationStep("OPEN_UNIT", `"asset":"SYN-SACK-7",`)
	for name, body := range map[string]string{
		"不认得的动作":   consolidationStep("REWEIGH", ``),
		"缺动作":      consolidationStep("", ``),
		"缺来源身份":    strings.Replace(open, `"sourceId":"SYN-W-1",`, ``, 1),
		"缺袋子号":     strings.Replace(open, `"unit":"SYN-BAG-01",`, ``, 1),
		"袋子号太长":    strings.Replace(open, `SYN-BAG-01`, strings.Repeat("B", 500), 1),
		"袋子号里有换行":  strings.Replace(open, `SYN-BAG-01`, `SYN-BAG\n01`, 1),
		"缺操作人":     strings.Replace(open, `"performedBy":"SYN-PACKER-01",`, ``, 1),
		"缺原件":      strings.Replace(open, `"originalDocument":"SYN-PACKING-SLIP-1",`, ``, 1),
		"原件只有空白":   strings.Replace(open, `"SYN-PACKING-SLIP-1"`, `"  "`, 1),
		"缺发生时间":    strings.Replace(open, `,"occurredAt":"2026-12-20T10:00:00+08:00"`, ``, 1),
		"发生时间不带时区": strings.Replace(open, `2026-12-20T10:00:00+08:00`, `2026-12-20 10:00`, 1),
		"自报录入人":    strings.Replace(open, `"sourceId"`, `"enteredBy":"someone","sourceId"`, 1),
		"自报租户":     strings.Replace(open, `"sourceId"`, `"tenantId":"SYN-TENANT-02","sourceId"`, 1),
		"开袋缺载具":    consolidationStep("OPEN_UNIT", ``),
		"开袋带着货":    consolidationStep("OPEN_UNIT", `"asset":"SYN-SACK-7","member":"SYN-HU-1",`),
		"装进缺货":     consolidationStep("ADD_MEMBER", ``),
		"封袋缺封签":    consolidationStep("SEAL_UNIT", `"basis":"SYN-SLIP-2",`),
		"封袋缺依据":    consolidationStep("SEAL_UNIT", `"seal":"SYN-SEAL-1",`),
		"开封缺依据":    consolidationStep("UNSEAL_UNIT", ``),
		"关掉带着封签":   consolidationStep("CLOSE_UNIT", `"seal":"SYN-SEAL-1",`),
	} {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		if _, err := intake.IntakeManualConsolidation(request.Context(), request); !errors.Is(err, nodeopshttp.ErrMalformedRequest) {
			t.Errorf("%s：err = %v，要坏请求", name, err)
		}
	}
}

// Covers: 没有这一种决定、或这一种写入不在本租户的准入范围里，口上分别答 403 的两个码，到不了编排；编排没形成答案答 500，不答成一格。
func TestManualConsolidationWithoutTheDecisionNeverReachesTheOrchestration(t *testing.T) {
	step := consolidationStep("OPEN_UNIT", `"asset":"SYN-SACK-7",`)
	for name, testCase := range map[string]struct {
		err     error
		status  int
		code    string
		reached int
	}{
		"没有授予":     {nodeopshttp.ErrOperatorNotGranted, http.StatusForbidden, "OPERATOR_NOT_GRANTED", 0},
		"准入范围之外":   {nodeopshttp.ErrOutsideAdmissionScope, http.StatusForbidden, "OUTSIDE_ADMISSION_SCOPE", 0},
		"编排交回零值结果": {nil, http.StatusInternalServerError, "UNNAMED_OUTCOME", 1},
	} {
		intake, err := nodeopshttp.NewOperatorDecisionIntake(consolidationDecisionAuthenticator{err: testCase.err})
		if err != nil {
			t.Fatal(err)
		}
		handler := &recordingConsolidation{}
		response := httptest.NewRecorder()
		nodeopshttp.NewManualConsolidationEndpoint(intake, handler).ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(step)))
		if response.Code != testCase.status || !strings.Contains(response.Body.String(), testCase.code) || len(handler.commands) != testCase.reached {
			t.Fatalf("%s：status = %d body = %s，到编排 %d 次", name, response.Code, response.Body.String(), len(handler.commands))
		}
	}
}
