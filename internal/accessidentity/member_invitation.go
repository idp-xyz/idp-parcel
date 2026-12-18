package accessidentity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"net/mail"
	"strings"
	"time"
)

var ErrInvalidInvitation = errors.New("invalid member invitation")

// 邀请只是一份待确认的授权意向。邮箱仅用于与登录系统已核验的地址核对，身份取自接受者的登录凭据。
type MemberInvitation struct {
	ID, Tenant, Issuer, Inviter, Name, Basis        string
	SecretDigest, MailboxDigest, ProviderInvitation string
	ExpiresAt                                       time.Time
	Plan                                            []byte
}

func InvitationDigest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func NormalizeMailbox(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	address, err := mail.ParseAddress(value)
	_, domain, ok := strings.Cut(value, "@")
	if err != nil || address.Address != value || len(value) > 254 || strings.ContainsAny(value, "\r\n\t ,;<>") || strings.Count(value, "@") != 1 || !ok || !strings.Contains(domain, ".") {
		return "", ErrInvalidInvitation
	}
	return value, nil
}

func NewMemberInvitation(tenant string, admin OperatorSubject, mailbox, name, basis string, plan []byte, now time.Time) (MemberInvitation, string, error) {
	mailbox, err := NormalizeMailbox(mailbox)
	if err != nil {
		return MemberInvitation{}, "", err
	}
	display, err := NewOperatorName(name)
	basis = strings.TrimSpace(basis)
	if err != nil || strings.TrimSpace(tenant) == "" || admin.Subject() == "" || basis == "" || len(basis) > 1024 || len(plan) == 0 {
		return MemberInvitation{}, "", ErrInvalidInvitation
	}
	var key [32]byte
	if _, err := rand.Read(key[:]); err != nil {
		return MemberInvitation{}, "", err
	}
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(key[:])
	return MemberInvitation{
		ID: rand.Text(), Tenant: tenant, Issuer: admin.Issuer(), Inviter: admin.Subject(), Name: display, Basis: basis,
		SecretDigest: InvitationDigest(secret), MailboxDigest: InvitationDigest(tenant + "\x00" + mailbox),
		ExpiresAt: now.UTC().Add(7 * 24 * time.Hour), Plan: plan,
	}, secret, nil
}

func (invite MemberInvitation) Accepts(issuer, verifiedMailbox, secret string, now time.Time) bool {
	email, err := NormalizeMailbox(verifiedMailbox)
	return err == nil && issuer == invite.Issuer && now.Before(invite.ExpiresAt) &&
		invite.SecretDigest == InvitationDigest(secret) && invite.MailboxDigest == InvitationDigest(invite.Tenant+"\x00"+email)
}

type MemberInvitations interface {
	IssueInvitation(context.Context, MemberInvitation) (bool, error)
	PendingInvitations(context.Context, string, string) ([]MemberInvitation, error)
	LockInvitation(context.Context, string) (MemberInvitation, bool, error)
	CloseInvitation(context.Context, string, string, string, string) (bool, error)
}
