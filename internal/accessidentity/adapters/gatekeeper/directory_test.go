package gatekeeper

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDirectoryBindsOrganizationAndConfirmedIdentity(t *testing.T) {
	ctx := t.Context()
	const email = "member@example.invalid"
	const org = "SYN-ORG"
	const tenant = "SYN-COMPANY"
	const member = "SYN-USER"
	code := strings.Repeat("a", 43)
	scope, verified, accepted, revoked := org, true, false, false
	listed, status := true, "active"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Header.Get("Authorization") == "Bearer SYN-MEMBERS") != strings.HasPrefix(r.URL.Path, "/mgmt/") {
			t.Error("组织密钥范围不符")
		}
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /mgmt/v1/me":
			fmt.Fprintf(w, `{"tenant_id":%q}`, scope)
		case "GET /mgmt/v1/members":
			if !listed {
				fmt.Fprint(w, `{"members":[]}`)
				return
			}
			fmt.Fprintf(w, `{"members":[{"id":%q,"email":%q,"status":"active"}]}`, member, email)
		case "GET /internal/users/SYN-USER/authz?tenant=SYN-ORG":
			fmt.Fprintf(w, `{"tenant_id":%q,"user_id":%q,"email":%q,"email_verified":%t,"status":%q}`, org, member, email, verified, status)
		case "POST /internal/tenants/SYN-ORG/invitations":
			var req struct {
				Email string
				Roles []string
			}
			if json.NewDecoder(r.Body).Decode(&req) != nil || req.Email != email || len(req.Roles) != 0 {
				t.Error("开户时不应附带登录系统角色")
			}
			fmt.Fprintf(w, `{"token":%q,"invitation":{"tenant_id":%q,"id":"SYN-ID","email":%q}}`, code, org, email)
		case "GET /internal/tenants/SYN-ORG/invitations":
			when := "null"
			if accepted {
				when = `"2026-12-01T00:00:00Z"`
			}
			fmt.Fprintf(w, `{"invitations":[{"tenant_id":%q,"id":"SYN-ID","email":%q,"accepted_at":%s}]}`, org, email, when)
		case "DELETE /internal/tenants/SYN-ORG/invitations/SYN-ID":
			revoked = true
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	d := &Directory{tenant, org, server.URL, "SYN-MEMBERS", server.Client()}
	if _, err := d.Lookup(ctx, "SYN-OTHER", email); err == nil {
		t.Fatal("跨公司查人")
	}
	if user, err := d.Lookup(ctx, tenant, email); err != nil || user != member {
		t.Fatalf("查已有账号 %q %v", user, err)
	}
	if user, err := d.Lookup(ctx, tenant, "absent@example.invalid"); err != nil || user != "" {
		t.Fatal("不应模糊匹配邮箱")
	}
	scope = "SYN-OTHER"
	if _, err := d.Lookup(ctx, tenant, email); err == nil {
		t.Fatal("密钥与组织不匹配")
	}
	scope = org
	verified = false
	if _, err := d.Lookup(ctx, tenant, email); err == nil {
		t.Fatal("邮箱未核验")
	}
	verified = true
	id, token, err := d.Invite(ctx, tenant, email, "SYN-ADMIN")
	if err != nil || id != "SYN-ID" || token != code {
		t.Fatal("未取到邀请")
	}
	if _, err := d.ActivatedMailbox(ctx, tenant, id, member); err == nil {
		t.Fatal("未激活不可入册")
	}
	accepted = true
	if answer, err := d.ActivatedMailbox(ctx, tenant, id, member); err != nil || answer != email {
		t.Fatal("未能核对激活状态")
	}
	if _, err := d.ActivatedMailbox(ctx, tenant, "SYN-DIFFERENT", member); err == nil {
		t.Fatal("不能借另一份邀请入册")
	}
	listed = false
	if _, err := d.ActivatedMailbox(ctx, tenant, id, member); err == nil {
		t.Error("不能仅凭登录邮箱绕过组织成员关系")
	}
	listed = true
	status = "suspended"
	if _, err := d.ActivatedMailbox(ctx, tenant, id, member); err == nil {
		t.Error("组织或账号停用后不能接受邀请")
	}
	if _, err := d.Lookup(ctx, tenant, email); err == nil {
		t.Error("组织或账号停用后不能直接添加")
	}
	if d.Revoke(ctx, tenant, id) != nil || !revoked {
		t.Fatal("未撤销邀请")
	}
}
