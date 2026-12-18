package identityhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/accessidentity/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type MemberBook interface {
	ai.MemberInvitations
	ai.OperatorRegistry
	ai.OperatorRegistrar
	ai.OperatorNameBook
}

type recipientVerifier interface {
	VerifyInvitationRecipient(context.Context, ai.OperatorCredential) (ai.OperatorSubject, string, error)
}

// 登录系统按部署绑定到租户，浏览器不能指定组织、发行方或被授予人的主体。
type MemberDirectory interface {
	Enabled(string) bool
	ActivatedMailbox(context.Context, string, string, string) (string, error)
	Lookup(context.Context, string, string) (string, error)
	Invite(context.Context, string, string, string) (string, string, error)
	Revoke(context.Context, string, string) error
}

type memberRequest struct {
	Action  string                       `json:"action"`
	Mailbox string                       `json:"email"`
	Name    string                       `json:"name"`
	Basis   string                       `json:"basis"`
	ID      string                       `json:"id"`
	Grants  []registrationjson.GrantItem `json:"grants"`
}

type memberService struct {
	tx        bentoapp.Transactor
	book      MemberBook
	directory MemberDirectory
}

type memberResult struct {
	Company    string          `json:"company,omitempty"`
	Name       string          `json:"name,omitempty"`
	Outcome    string          `json:"outcome"`
	Signup     bool            `json:"signup,omitempty"`
	Pending    []pendingMember `json:"pending,omitempty"`
	Token      string          `json:"token,omitempty"`
	Activation string          `json:"activation,omitempty"`
	ExpiresAt  *time.Time      `json:"expiresAt,omitempty"`
}

type pendingMember struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	ExpiresAt time.Time `json:"expiresAt"`
}

func memberReply(w http.ResponseWriter, result memberResult, err error) {
	if err != nil {
		if errors.Is(err, ai.ErrInvalidInvitation) {
			writeProblem(w, 400, codeMalformedRequest)
		} else {
			writeProblem(w, 500, codeNoAnswerFormed)
		}
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func MemberEndpoints(auth OperatorAccessAdministrationAuthenticator, verifier ai.OperatorCredentialVerifier, tx bentoapp.Transactor, book MemberBook, directory MemberDirectory) (http.Handler, http.Handler) {
	service := memberService{tx, book, directory}
	admin := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !allowMethod(w, r, http.MethodPost) {
			return
		}
		actor, err := auth.AuthenticateAccessAdministration(r.Context(), httpapi.BearerToken(r))
		if err != nil {
			writeCatalogueProblem(w, err)
			return
		}
		var req memberRequest
		if err = decodeClosedDocument(r, &req); err != nil {
			writeProblem(w, 400, codeMalformedRequest)
			return
		}
		res, err := service.manage(r.Context(), actor, req)
		memberReply(w, res, err)
	})
	recipient, ok := verifier.(recipientVerifier)
	if !ok {
		return admin, unconfiguredOperatorWrite()
	}
	accept := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !allowMethod(w, r, http.MethodPost) {
			return
		}
		who, email, err := recipient.VerifyInvitationRecipient(r.Context(), ai.NewOperatorCredential(httpapi.BearerToken(r)))
		if err != nil {
			writeCatalogueProblem(w, err)
			return
		}
		var req struct {
			Token   string `json:"token"`
			Preview bool   `json:"preview"`
		}
		if err = decodeClosedDocument(r, &req); err != nil || len(req.Token) != 52 {
			writeProblem(w, 400, codeMalformedRequest)
			return
		}
		result, err := service.accept(r.Context(), who, email, req.Token, req.Preview)
		memberReply(w, result, err)
	})
	return admin, accept
}

func (s memberService) manage(ctx context.Context, actor OperatorAccessAdministrator, req memberRequest) (memberResult, error) {
	tenant, issuer := actor.TenantID, actor.Subject.Issuer()
	connected := s.directory != nil && s.directory.Enabled(tenant)
	switch req.Action {
	case "LIST", "CANCEL":
		pending, err := s.book.PendingInvitations(ctx, tenant, issuer)
		if err != nil {
			return memberResult{}, err
		}
		result := memberResult{Outcome: "LISTED", Signup: connected}
		for _, v := range pending {
			if req.Action == "CANCEL" && req.ID == v.ID {
				var done bool
				err = s.tx.WithinTransaction(ctx, func(ctx context.Context) error {
					var e error
					done, e = s.book.CloseInvitation(ctx, tenant, v.ID, actor.Subject.Subject(), "CANCELLED")
					return e
				})
				if err != nil || !done {
					return memberResult{Outcome: "UNAVAILABLE"}, err
				}
				if v.ProviderInvitation != "" && (!connected || s.directory.Revoke(ctx, tenant, v.ProviderInvitation) != nil) {
					return memberResult{Outcome: "CANCELLED_LOCALLY"}, nil
				}
				return memberResult{Outcome: "CANCELLED"}, nil
			}
			result.Pending = append(result.Pending, pendingMember{v.ID, v.Name, v.ExpiresAt})
		}
		if req.Action == "CANCEL" {
			return memberResult{Outcome: "UNAVAILABLE"}, nil
		}
		return result, nil
	case "INVITE", "EXISTING", "LINK":
	default:
		return memberResult{}, ai.ErrInvalidInvitation
	}
	email, err := ai.NormalizeMailbox(req.Mailbox)
	if err != nil {
		return memberResult{}, err
	}
	if (connected && req.Action == "LINK") || (!connected && req.Action != "LINK") {
		return memberResult{Outcome: "SIGNUP_UNAVAILABLE"}, nil
	}
	now := time.Now().UTC()
	raw, err := json.Marshal(req.Grants)
	if err != nil {
		return memberResult{}, err
	}
	invite, secret, err := ai.NewMemberInvitation(tenant, actor.Subject, email, req.Name, req.Basis, raw, now)
	if err != nil {
		return memberResult{}, err
	}
	// 待接受时还没有被授予主体，先过一次权限构造门。写入时重新核对，主体只取当次验证结果。
	if _, err = invitationGrants(invite, actor.Subject, now); err != nil {
		return memberResult{}, err
	}
	result := memberResult{Outcome: "PENDING", Token: secret, ExpiresAt: &invite.ExpiresAt}
	if connected {
		id, err := s.directory.Lookup(ctx, tenant, email)
		if err != nil {
			return memberResult{Outcome: "DIRECTORY_UNAVAILABLE"}, nil
		}
		if id != "" {
			if req.Action == "INVITE" {
				return memberResult{Outcome: "USE_EXISTING"}, nil
			}
			subject, err := ai.NewOperatorSubject(issuer, id)
			if err != nil {
				return memberResult{}, err
			}
			return s.add(ctx, invite, subject)
		}
		if req.Action == "EXISTING" {
			return memberResult{Outcome: "ACCOUNT_NOT_FOUND"}, nil
		}
		invite.ProviderInvitation, result.Activation, err = s.directory.Invite(ctx, tenant, email, actor.Subject.Subject())
		if err != nil {
			return memberResult{Outcome: "DIRECTORY_UNAVAILABLE"}, nil
		}
	}
	var stored bool
	err = s.tx.WithinTransaction(ctx, func(ctx context.Context) error {
		var e error
		stored, e = s.book.IssueInvitation(ctx, invite)
		return e
	})
	if err != nil || !stored {
		if invite.ProviderInvitation != "" {
			if cancelErr := s.directory.Revoke(context.WithoutCancel(ctx), tenant, invite.ProviderInvitation); cancelErr != nil {
				return memberResult{Outcome: "CANCELLED_LOCALLY"}, nil
			}
		}
		return memberResult{Outcome: "ALREADY_PENDING"}, err
	}
	return result, nil
}

func invitationGrants(v ai.MemberInvitation, who ai.OperatorSubject, now time.Time) ([]ai.OperatorGrant, error) {
	var list []registrationjson.GrantItem
	if err := json.Unmarshal(v.Plan, &list); err != nil || len(list) == 0 || len(list) > 256 {
		return nil, ai.ErrInvalidInvitation
	}
	actor, err := ai.NewOperatorSubject(v.Issuer, v.Inviter)
	if err != nil {
		return nil, err
	}
	result := make([]ai.OperatorGrant, 0, len(list))
	for i, line := range list {
		if line.Subject != "" || line.Issuer != "" || line.GrantID != "" || strings.TrimSpace(line.Basis) != v.Basis || line.EffectiveStartsAt.IsZero() {
			return nil, ai.ErrInvalidInvitation
		}
		if line.EffectiveStartsAt.Before(now) {
			line.EffectiveStartsAt = now
		}
		line.Subject = who.Subject()
		line.Issuer = who.Issuer()
		line.GrantID = fmt.Sprintf("member-%s-%d", v.ID, i+1)
		grant, err := registrationjson.GrantFrom(v.Tenant, line)
		if err != nil {
			return nil, ai.ErrInvalidInvitation
		}
		result = append(result, grant.AttributedTo(actor, v.ID))
	}
	return result, nil
}

var errMemberConflict = errors.New("member already registered")
var errOtherTenant = errors.New("member bound to another tenant")

func memberOutcome(result memberResult, err error) (memberResult, error) {
	switch {
	case errors.Is(err, errOtherTenant):
		return memberResult{Outcome: ai.OperatorSubjectBoundToAnotherTenant.String()}, nil
	case errors.Is(err, errMemberConflict):
		return memberResult{Outcome: "ALREADY_REGISTERED"}, nil
	case errors.Is(err, ai.ErrInvalidInvitation):
		return memberResult{Outcome: "UNAVAILABLE"}, nil
	default:
		return result, err
	}
}

func (s memberService) add(ctx context.Context, v ai.MemberInvitation, who ai.OperatorSubject) (memberResult, error) {
	err := s.tx.WithinTransaction(ctx, func(ctx context.Context) error { return s.record(ctx, v, who) })
	return memberOutcome(memberResult{Outcome: "ADDED"}, err)
}

func (s memberService) accept(ctx context.Context, who ai.OperatorSubject, email, secret string, preview bool) (memberResult, error) {
	result := memberResult{Outcome: "UNAVAILABLE"}
	err := s.tx.WithinTransaction(ctx, func(ctx context.Context) error {
		v, found, err := s.book.LockInvitation(ctx, ai.InvitationDigest(secret))
		if err != nil || !found {
			return err
		}
		if v.ProviderInvitation != "" {
			if s.directory == nil || !s.directory.Enabled(v.Tenant) || who.Issuer() != v.Issuer {
				result.Outcome = "DIRECTORY_UNAVAILABLE"
				return nil
			}
			email, err = s.directory.ActivatedMailbox(ctx, v.Tenant, v.ProviderInvitation, who.Subject())
			if err != nil {
				result.Outcome = "DIRECTORY_UNAVAILABLE"
				return nil
			}
		}
		if email == "" {
			result.Outcome = "EMAIL_NOT_VERIFIED"
			return nil
		}
		if !v.Accepts(who.Issuer(), email, secret, time.Now()) {
			result.Outcome = "ACCOUNT_MISMATCH"
			return nil
		}
		if preview {
			standing, found, e := s.book.FindOperator(ctx, who)
			if e != nil {
				return e
			}
			if found {
				if standing.Binding().TenantID() != v.Tenant {
					return errOtherTenant
				}
				return errMemberConflict
			}
			result = memberResult{Outcome: "READY", Company: v.Tenant, Name: v.Name, ExpiresAt: &v.ExpiresAt}
			return nil
		}
		if err = s.record(ctx, v, who); err != nil {
			return err
		}
		ok, err := s.book.CloseInvitation(ctx, v.Tenant, v.ID, who.Subject(), "ACCEPTED")
		if err != nil {
			return err
		}
		if !ok {
			return ai.ErrInvalidInvitation
		}
		result.Outcome = "ADDED"
		return nil
	})
	return memberOutcome(result, err)
}

func (s memberService) record(ctx context.Context, v ai.MemberInvitation, who ai.OperatorSubject) error {
	now := time.Now().UTC()
	admin, err := ai.NewOperatorSubject(v.Issuer, v.Inviter)
	if err != nil {
		return err
	}
	// 待确认期间管理员可能已离职或失去管理权限，不能凭旧邀请继续发权。
	standing, ok, err := s.book.FindOperator(ctx, admin)
	if err != nil {
		return err
	}
	if !ok || standing.Binding().TenantID() != v.Tenant || !standing.HoldsAt(ai.CapabilityOperatorAccessAdministration, now) {
		return ai.ErrInvalidInvitation
	}
	binding, err := ai.NewOperatorBinding(who, v.Tenant, v.Basis)
	if err != nil {
		return err
	}
	grants, err := invitationGrants(v, who, now)
	if err != nil {
		return err
	}
	outcome, err := s.book.RegisterOperator(ctx, binding)
	if err != nil {
		return err
	}
	if outcome == ai.OperatorSubjectBoundToAnotherTenant {
		return errOtherTenant
	}
	if outcome != ai.OperatorRegistrationRecorded {
		return errMemberConflict
	}
	named, err := s.book.SaveOperatorName(ctx, v.Tenant, who, v.Name, admin.Issuer()+"#"+admin.Subject())
	if err != nil {
		return err
	}
	if named != ai.OperatorNameRecorded {
		return ai.ErrInvalidInvitation
	}
	for _, grant := range grants {
		outcome, err = s.book.RegisterGrant(ctx, grant)
		if err != nil {
			return err
		}
		if outcome != ai.OperatorRegistrationRecorded {
			return ai.ErrInvalidInvitation
		}
	}
	return nil
}
