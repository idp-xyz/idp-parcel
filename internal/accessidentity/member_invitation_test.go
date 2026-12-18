package accessidentity

import (
	"testing"
	"time"
)

func TestInvitationRequiresMatchingVerifiedAddressAndLiveIssuer(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	box, _ := NewOperatorSubject("SYN-ISSUER", "SYN-ADMIN")
	invite, secret, err := NewMemberInvitation("SYN-TENANT", box, " Enroll@Example.invalid ", "新成员", "新员工入职", []byte("[]"), now)
	if err != nil {
		t.Fatal(err)
	}
	if !invite.Accepts("SYN-ISSUER", "enroll@example.invalid", secret, now) {
		t.Fatal("匹配的已核验邮箱不能加入")
	}
	for _, tc := range []struct {
		issuer, email, key string
		at                 time.Time
	}{
		{"SYN-OTHER", "enroll@example.invalid", secret, now},
		{"SYN-ISSUER", "other@example.invalid", secret, now},
		{"SYN-ISSUER", "enroll@example.invalid", "SYN-INVALID", now},
		{"SYN-ISSUER", "enroll@example.invalid", secret, invite.ExpiresAt},
	} {
		if invite.Accepts(tc.issuer, tc.email, tc.key, tc.at) {
			t.Fatal("意外接受无效邀请")
		}
	}
	for _, email := range []string{"a", "a <b@c.io>", "aa@", "a,b@example.invalid", "a@b.io\r\nCc: x@y.org"} {
		if _, _, err := NewMemberInvitation("SYN-TENANT", box, email, "新成员", "新员工入职", []byte("[]"), now); err == nil {
			t.Fatal(email)
		}
	}
}
