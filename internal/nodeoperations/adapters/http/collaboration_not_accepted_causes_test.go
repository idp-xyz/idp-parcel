package nodeopshttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// 本文件钉协作两口`未受理`时随答案带回的原因与那一格：光秃秃的 SOURCE_NOT_ACCEPTED 让录入的人猜该改哪一格。
// 编排用真的，依赖只给到那条路走得到的为止；没给的依赖一旦被碰就是空接口调用，用例会当场炸，说明那条路不再早停。

// acceptancesHolding 是承接决定册的替身：只有 held 里那几个事项有承接决定。
type acceptancesHolding struct {
	ports.CollaborationAcceptanceStore
	held map[string]ports.CollaborationAcceptanceRecord
}

func (acceptances acceptancesHolding) FindByKey(_ context.Context, key ports.CollaborationAcceptanceKey) (ports.CollaborationAcceptanceRecord, bool, error) {
	record, found := acceptances.held[key.Item.String()]
	return record, found, nil
}

// acceptedAtOtherNode 是承接在 N-OTHER 的那一份接受：在 N1 的设备来登记执行，节点对不上。
func acceptedAtOtherNode(t *testing.T, item string) ports.CollaborationAcceptanceRecord {
	t.Helper()
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	node, _ := domain.NewNodeReference("N-OTHER")
	ref, _ := domain.NewCollaborationItemReference(item)
	unit, _ := domain.NewHandlingUnitID("U1")
	authority, _ := domain.NewAcceptanceAuthorityReference("A1")
	acceptance, err := domain.DecideCollaborationAcceptance(domain.CollaborationAcceptanceSpec{
		TenantID: tenant, Node: node, Item: ref, Decision: domain.CollaborationAccepted,
		AcceptedUnits: []domain.HandlingUnitID{unit}, AcceptedActions: []domain.CollaborationActionKind{domain.UnsealAction},
		Authority: authority, DecidedAt: time.Date(2026, 10, 27, 8, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	return ports.CollaborationAcceptanceRecord{Key: ports.CollaborationAcceptanceKey{TenantID: tenant, Item: ref}, Round: 1, Acceptance: acceptance}
}

func collaborationForCauses(t *testing.T) *application.AcceptCollaborationHandler {
	t.Helper()
	handler, err := application.NewAcceptCollaborationHandler(application.AcceptCollaborationDeps{
		Acceptances: acceptancesHolding{held: map[string]ports.CollaborationAcceptanceRecord{"I-ELSEWHERE": acceptedAtOtherNode(t, "I-ELSEWHERE")}},
		Facts:       struct{ ports.ExecutionFactStore }{},
		Acknowledge: struct {
			ports.CollaborationAcceptanceHandoff
		}{},
		Executions: struct{ ports.ExecutionFactHandoff }{},
		Clock:      struct{ ports.Clock }{},
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler
}

func collaborationRefusal(t *testing.T, name string, endpoint http.Handler, request *http.Request, wantCause, wantField string) {
	t.Helper()
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, request)
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%s：译响应 %v（%s）", name, err, recorder.Body.String())
	}
	if recorder.Code != http.StatusOK || answer["outcome"] != "SOURCE_NOT_ACCEPTED" {
		t.Fatalf("%s = %d %s, want 200 SOURCE_NOT_ACCEPTED", name, recorder.Code, recorder.Body.String())
	}
	cause, _ := answer["cause"].(string)
	field, _ := answer["field"].(string)
	if cause != wantCause || field != wantField {
		t.Fatalf("%s 的原因与那一格 = %q / %q, want %q / %q", name, cause, field, wantCause, wantField)
	}
}

// Covers: 承接决定口未受理带原因：决定四格组合不成立时说门上的判据。空白的权限、事项、节点与实物在入口就答 400，到不了编排，
// 所以这一口能走到编排的未受理只剩组合不成立这一种。
func TestTheCollaborationAcceptanceFaceNamesWhatIsNotAccepted(t *testing.T) {
	intake, err := nodeopshttp.NewOperatorDecisionIntake(collaborationDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	endpoint := nodeopshttp.NewAcceptCollaborationEndpoint(intake, collaborationForCauses(t))
	post := func(body string) *http.Request {
		return httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	}
	const gate = "承接决定不成立：承接要列实物与动作；部分承接要带依据；拒绝要带依据、不列实物与动作；待补充要列缺什么、不列实物与动作；只有待补充才列缺口；决定时刻要写"
	collaborationRefusal(t, "拒绝却列了实物", endpoint, post(strings.Replace(validAcceptance, `"decision":"ACCEPTED"`, `"decision":"DECLINED"`, 1)), gate, "")
	collaborationRefusal(t, "部分承接没带依据", endpoint,
		post(strings.Replace(validAcceptance, `"decision":"ACCEPTED"`, `"decision":"PARTIALLY_ACCEPTED"`, 1)), gate, "")
}

// Covers: 执行事实登记口未受理带原因与那一格——事项还没承接、承接在别的节点。空白的凭据在入口就答 400。
func TestTheCollaborationExecutionFaceNamesWhatIsNotAccepted(t *testing.T) {
	intake, err := nodeopshttp.NewWorkFactCollaborationIntake(collaborationExecutionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	endpoint := nodeopshttp.NewRecordCollaborationExecutionEndpoint(intake, collaborationForCauses(t))
	atNode := func(body string) *http.Request {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		request.Header.Set("Parcel-Device-Id", "D1")
		request.Header.Set("Parcel-Work-Scope-Kind", "NODE")
		request.Header.Set("Parcel-Work-Scope-Reference", "N1")
		return request
	}
	collaborationRefusal(t, "事项还没承接", endpoint,
		atNode(`{"item":"I1","unit":"U1","action":"UNSEAL","evidence":"E1","performedAt":"2026-10-27T09:00:00Z"}`),
		"这个协作事项还没有承接决定：先承接再执行", "item")
	collaborationRefusal(t, "承接在别的节点", endpoint,
		atNode(`{"item":"I-ELSEWHERE","unit":"U1","action":"UNSEAL","evidence":"E1","performedAt":"2026-10-27T09:00:00Z"}`),
		"执行的节点不是承接这个事项的那个节点", "")
}
