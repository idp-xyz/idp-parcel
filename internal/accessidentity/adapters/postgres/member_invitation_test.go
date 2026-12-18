package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

type invitedIdentity struct {
	actor, recipient ai.OperatorSubject
	email            string
}

func (v *invitedIdentity) AuthenticateAccessAdministration(_ context.Context, bearer string) (identityhttp.OperatorAccessAdministrator, error) {
	if bearer != "SYN-ADMIN" {
		return identityhttp.OperatorAccessAdministrator{}, ai.ErrCredentialRejected
	}
	return identityhttp.OperatorAccessAdministrator{TenantID: tenantOne, Subject: v.actor}, nil
}
func (v *invitedIdentity) VerifyOperatorCredential(_ context.Context, c ai.OperatorCredential) (ai.OperatorSubject, error) {
	if c.Token() != "SYN-LOGIN" {
		return ai.OperatorSubject{}, ai.ErrCredentialRejected
	}
	return v.recipient, nil
}
func (v *invitedIdentity) VerifyInvitationRecipient(ctx context.Context, c ai.OperatorCredential) (ai.OperatorSubject, string, error) {
	subject, err := v.VerifyOperatorCredential(ctx, c)
	return subject, v.email, err
}

type memberReply struct {
	Outcome, Token, Activation, Company, Name string
	Pending                                   []struct{ ID, Name string }
}

func memberCall(t *testing.T, h http.Handler, auth, payload string, status int, outcome string) memberReply {
	t.Helper()
	rr := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/", strings.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+auth)
	h.ServeHTTP(rr, req)
	var answer memberReply
	if rr.Code != status || json.Unmarshal(rr.Body.Bytes(), &answer) != nil || answer.Outcome != outcome || strings.Contains(rr.Body.String(), "@example.invalid") {
		t.Fatalf("预期 %d %s, 实际 %d %s", status, outcome, rr.Code, rr.Body.String())
	}
	return answer
}

type memberDirectory struct {
	existing string
	revoked  bool
}

func (*memberDirectory) Enabled(t string) bool { return t == tenantOne }
func (d *memberDirectory) Lookup(context.Context, string, string) (string, error) {
	return d.existing, nil
}
func (*memberDirectory) ActivatedMailbox(context.Context, string, string, string) (string, error) {
	return "syn@example.invalid", nil
}
func (*memberDirectory) Invite(context.Context, string, string, string) (string, string, error) {
	return "SYN-INVT", "SYN-CODE", nil
}
func (d *memberDirectory) Revoke(context.Context, string, string) error { d.revoked = true; return nil }

func TestMemberInvitationAcceptance(t *testing.T) {
	r := newOperatorRegister(t)
	v := &invitedIdentity{actor: subjectOf(t, syntheticIssuer, "SYN-ADMIN"), recipient: subjectOf(t, syntheticIssuer, "SYN-NEW")}
	r.bind(t, bindingOf(t, v.actor, tenantOne, "SYN-START"))
	r.grant(t, grantOf(t, tenantOne, "SYN-ADMIN-GRANT", v.actor, ai.CapabilityOperatorAccessAdministration, time.Now().Add(-time.Hour), time.Now().Add(time.Hour)))
	admin, claim := identityhttp.MemberEndpoints(v, v, r.transactor, r.registry, nil)
	create := `{"action":"LINK","name":"测试成员","basis":"新员工入职","email":"syn@example.invalid","grants":[{"capabilityFace":"MASTER_DATA_AND_OPERATIONS_READ","basis":"新员工入职","effectiveStartsAt":"2026-01-01T00:00:00Z"}]}`
	list := `{"action":"LIST"}`
	memberCall(t, admin, "SYN-LOGIN", list, 401, "")
	memberCall(t, admin, "SYN-ADMIN", strings.Replace(create, "新员工入职", "", 1), 400, "")
	memberCall(t, admin, "SYN-ADMIN", strings.Replace(create, "capabilityFace", `subject":"SYN-OTHER","capabilityFace`, 1), 400, "")
	memberCall(t, admin, "SYN-ADMIN", strings.Replace(create, "LINK", "INVITE", 1), 200, "SIGNUP_UNAVAILABLE")
	makeInvite := func() string {
		token := memberCall(t, admin, "SYN-ADMIN", create, 200, "PENDING").Token
		if len(token) != 52 {
			t.Fatal("无效链接")
		}
		return `{"token":"` + token + `"}`
	}
	payload := makeInvite()
	memberCall(t, admin, "SYN-ADMIN", create, 200, "ALREADY_PENDING")
	cancel := func() {
		rows := memberCall(t, admin, "SYN-ADMIN", list, 200, "LISTED").Pending
		if len(rows) != 1 || rows[0].Name != "测试成员" {
			t.Fatal(rows)
		}
		memberCall(t, admin, "SYN-ADMIN", `{"action":"CANCEL","id":"`+rows[0].ID+`"}`, 200, "CANCELLED")
	}
	cancel()
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "UNAVAILABLE")
	payload = makeInvite()
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "EMAIL_NOT_VERIFIED")
	v.email = "other@example.invalid"
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "ACCOUNT_MISMATCH")
	if _, ok, err := r.registry.FindOperator(t.Context(), v.recipient); ok || err != nil {
		t.Fatal("接受前意外落册", err)
	}
	v.email = "syn@example.invalid"
	preview := memberCall(t, claim, "SYN-LOGIN", strings.Replace(payload, "{", `{"preview":true,`, 1), 200, "READY")
	if preview.Company != tenantOne || preview.Name != "测试成员" {
		t.Fatal("确认前没有公司和姓名")
	}
	if _, found, err := r.registry.FindOperator(t.Context(), v.recipient); err != nil || found {
		t.Fatal("预览就落册了", err)
	}
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "ADDED")
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "UNAVAILABLE")
	standing := r.standing(t, v.recipient)
	if standing.Binding().TenantID() != tenantOne || !standing.HoldsAt(ai.CapabilityMasterDataAndOperationsRead, time.Now()) {
		t.Fatal("入册或授权缺失")
	}
	previous := v.recipient
	v.recipient = subjectOf(t, syntheticIssuer, "SYN-ELSEWHERE")
	r.bind(t, bindingOf(t, v.recipient, "SYN-OTHER-TENANT", "SYN-JOINED"))
	other := makeInvite()
	memberCall(t, claim, "SYN-LOGIN", strings.Replace(other, "{", `{"preview":true,`, 1), 200, "SUBJECT_BOUND_TO_ANOTHER_TENANT")
	memberCall(t, claim, "SYN-LOGIN", other, 200, "SUBJECT_BOUND_TO_ANOTHER_TENANT")
	cancel()
	dir := &memberDirectory{existing: previous.Subject()}
	admin, claim = identityhttp.MemberEndpoints(v, v, r.transactor, r.registry, dir)
	createLink := create
	create = strings.Replace(create, "LINK", "EXISTING", 1)
	memberCall(t, admin, "SYN-ADMIN", create, 200, "ALREADY_REGISTERED")
	dir.existing = v.recipient.Subject()
	memberCall(t, admin, "SYN-ADMIN", create, 200, "SUBJECT_BOUND_TO_ANOTHER_TENANT")
	dir.existing = "SYN-DIRECT"
	memberCall(t, admin, "SYN-ADMIN", create, 200, "ADDED")
	dir.existing = ""
	newUser := strings.Replace(create, "EXISTING", "INVITE", 1)
	memberCall(t, admin, "SYN-ADMIN", newUser, 200, "PENDING")
	cancel()
	if !dir.revoked {
		t.Fatal("未撤销统一登录邀请")
	}
	reply := memberCall(t, admin, "SYN-ADMIN", newUser, 200, "PENDING")
	if reply.Activation != "SYN-CODE" {
		t.Fatal("缺少激活凭据")
	}
	v.recipient = subjectOf(t, syntheticIssuer, "SYN-SIGNUP")
	v.email = ""
	memberCall(t, claim, "SYN-LOGIN", `{"token":"`+reply.Token+`"}`, 200, "ADDED")
	create = createLink
	admin, claim = identityhttp.MemberEndpoints(v, v, r.transactor, r.registry, nil)
	payload = makeInvite()
	v.recipient = subjectOf(t, syntheticIssuer, "SYN-LATE")
	v.email = "syn@example.invalid"
	r.revoke(t, revocationOf(t, tenantOne, "SYN-ADMIN-GRANT", time.Now(), "SYN-LEFT"))
	memberCall(t, claim, "SYN-LOGIN", payload, 200, "UNAVAILABLE")
	if _, ok, err := r.registry.FindOperator(t.Context(), v.recipient); ok || err != nil {
		t.Fatal("管理员已离职", err)
	}
}

// Covers: PBC-08——创建、锁定及关闭邀请都必须在事务中执行。
func TestMemberInvitationsRequireTransaction(t *testing.T) {
	r := newOperatorRegister(t)
	if _, err := r.registry.IssueInvitation(t.Context(), ai.MemberInvitation{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务创建邀请 %v", err)
	}
	if _, _, err := r.registry.LockInvitation(t.Context(), "SYN-DIGEST"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务锁定邀请 %v", err)
	}
	if _, err := r.registry.CloseInvitation(t.Context(), tenantOne, "SYN-INVITE", "SYN-ADMIN", "CANCELLED"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务关闭邀请 %v", err)
	}
}
