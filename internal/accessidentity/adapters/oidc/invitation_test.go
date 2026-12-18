package oidc_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
)

func TestInvitationNeedsVerifiedMailboxFromSignedClaims(t *testing.T) {
	now := testNow
	verifier := newVerifier(t, newKeySetDouble(t, rsaKeyA()), &now)
	for _, verified := range []any{nil, false, "true", true} {
		claims := qualifiedClaims()
		claims["email"] = "test@example.invalid"
		claims["email_verified"] = verified
		credential := accessidentity.NewOperatorCredential(sign(t, rsaKeyA(), rsaKeyA().header(), claims))
		subject, email, err := verifier.VerifyInvitationRecipient(context.Background(), credential)
		if err != nil || subject.Subject() != testSubject || (email == "test@example.invalid") != (verified == true) {
			t.Fatalf("邮箱验证 %v 返回 %q %v", verified, email, err)
		}
		if _, err = verifier.VerifyOperatorCredential(context.Background(), credential); err != nil {
			t.Fatal(err)
		}
	}
}
