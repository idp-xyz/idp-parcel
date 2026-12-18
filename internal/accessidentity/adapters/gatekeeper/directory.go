// Package gatekeeper 只处理公司成员的登录身份。密码设置和登录会话始终由统一登录系统处理。
package gatekeeper

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

var key = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")
var unavailable = errors.New("gatekeeper member directory unavailable")

type Directory struct {
	tenant, organization, base, bearer string
	client                             *http.Client
}

// 每套连接明确指定本产品公司和统一登录组织。仅组织管理接口使用组织级只读密钥。
func Open(getenv func(string) string) (*Directory, error) {
	get := func(k string) string { return strings.TrimSpace(getenv("IDP_PARCEL_GATEKEEPER_" + k)) }
	base, tenant, org := get("API"), get("TENANT"), get("ORGANIZATION")
	if base == "" && tenant == "" && org == "" && get("MEMBERS_KEY") == "" && get("CERT") == "" && get("KEY") == "" && get("CA") == "" {
		return nil, nil
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !key.MatchString(org) || tenant == "" || get("MEMBERS_KEY") == "" {
		return nil, errors.New("incomplete or invalid gatekeeper configuration")
	}
	pair, err := tls.LoadX509KeyPair(get("CERT"), get("KEY"))
	if err != nil {
		return nil, err
	}
	ca, err := os.ReadFile(get("CA"))
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return nil, errors.New("invalid gatekeeper CA")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots, Certificates: []tls.Certificate{pair}}, IdleConnTimeout: time.Minute}
	return &Directory{tenant: tenant, organization: org, base: strings.TrimRight(base, "/"), bearer: get("MEMBERS_KEY"),
		client: &http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (d *Directory) Enabled(tenant string) bool { return d != nil && tenant == d.tenant }

func (d *Directory) request(ctx context.Context, method, path string, body, out any) error {
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, d.base+path, &buf)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.HasPrefix(path, "/mgmt/") {
		req.Header.Set("Authorization", "Bearer "+d.bearer)
	}
	res, err := d.client.Do(req)
	if err != nil {
		return unavailable
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return unavailable
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out)
}

func (d *Directory) mailbox(ctx context.Context, tenant, id string) (string, error) {
	if !d.Enabled(tenant) || !key.MatchString(id) {
		return "", unavailable
	}
	var user struct {
		ID       string `json:"user_id"`
		Org      string `json:"tenant_id"`
		Email    string `json:"email"`
		Verified bool   `json:"email_verified"`
		Status   string `json:"status"`
	}
	if d.request(ctx, "GET", "/internal/users/"+id+"/authz?tenant="+d.organization, nil, &user) != nil || user.ID != id || user.Org != d.organization || user.Status != "active" || !user.Verified {
		return "", unavailable
	}
	return strings.ToLower(strings.TrimSpace(user.Email)), nil
}

func (d *Directory) Lookup(ctx context.Context, tenant, email string) (string, error) {
	var scope struct {
		Org string `json:"tenant_id"`
	}
	if !d.Enabled(tenant) || d.request(ctx, "GET", "/mgmt/v1/me", nil, &scope) != nil || scope.Org != d.organization {
		return "", unavailable
	}
	var list struct {
		Members []struct{ ID, Email, Status string }
	}
	if d.request(ctx, "GET", "/mgmt/v1/members", nil, &list) != nil || list.Members == nil {
		return "", unavailable
	}
	var found string
	for _, user := range list.Members {
		if !strings.EqualFold(user.Email, email) {
			continue
		}
		if found != "" || user.Status != "active" || !key.MatchString(user.ID) {
			return "", unavailable
		}
		found = user.ID
	}
	if found != "" {
		verified, err := d.mailbox(ctx, tenant, found)
		if err != nil || verified != email {
			return "", unavailable
		}
	}
	return found, nil
}

func (d *Directory) Invite(ctx context.Context, tenant, email, by string) (string, string, error) {
	if !d.Enabled(tenant) {
		return "", "", unavailable
	}
	var value struct {
		Token      string
		Invitation struct {
			ID, Email string
			Org       string `json:"tenant_id"`
		}
	}
	err := d.request(ctx, "POST", "/internal/tenants/"+d.organization+"/invitations", map[string]any{"email": email, "roles": []string{}, "invited_by": by}, &value)
	if err != nil || !key.MatchString(value.Invitation.ID) || value.Invitation.Org != d.organization || value.Invitation.Email != email || len(value.Token) != 43 || !key.MatchString(value.Token) {
		return "", "", unavailable
	}
	return value.Invitation.ID, value.Token, nil
}

// 只接受本组织中这一份已被本人激活的邀请，再核对当前登录主体的邮箱。
func (d *Directory) ActivatedMailbox(ctx context.Context, tenant, invitation, subject string) (string, error) {
	if !d.Enabled(tenant) || !key.MatchString(invitation) {
		return "", unavailable
	}
	var reply struct {
		Invitations []struct {
			ID, Email  string
			Org        string     `json:"tenant_id"`
			AcceptedAt *time.Time `json:"accepted_at"`
		}
	}
	if d.request(ctx, "GET", "/internal/tenants/"+d.organization+"/invitations", nil, &reply) != nil {
		return "", unavailable
	}
	for _, v := range reply.Invitations {
		if v.ID == invitation && v.Org == d.organization && v.AcceptedAt != nil {
			// 组织编号由查询方传入，单独查用户不能证明仍在本组织。
			id, err := d.Lookup(ctx, tenant, v.Email)
			if err == nil && id != "" && id == subject {
				return v.Email, nil
			}
			break
		}
	}
	return "", unavailable
}

func (d *Directory) Revoke(ctx context.Context, tenant, id string) error {
	if !d.Enabled(tenant) || !key.MatchString(id) {
		return unavailable
	}
	return d.request(ctx, "DELETE", "/internal/tenants/"+d.organization+"/invitations/"+id, nil, nil)
}
