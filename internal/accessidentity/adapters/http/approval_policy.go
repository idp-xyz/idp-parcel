package identityhttp

import (
	"context"
	"net/http"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 审批管理与授予管理共用管理员认证。租户及经办人均从信封取。
func ApprovalPolicyEndpoints(auth OperatorAccessAdministrationAuthenticator, tx bentoapp.Transactor, policies accessidentity.ApprovalPolicies) (http.Handler, http.Handler) {
	read := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowMethod(w, r, http.MethodGet) {
			return
		}
		admin, err := auth.AuthenticateAccessAdministration(r.Context(), httpapi.BearerToken(r))
		if err != nil {
			writeCatalogueProblem(w, err)
			return
		}
		rules, err := policies.History(r.Context(), admin.TenantID)
		if err != nil {
			writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		access, err := policies.Roster.ApprovalAccess(r.Context(), admin.TenantID)
		if err != nil {
			writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]any{"outcome": "APPROVAL_POLICIES_LISTED", "rules": rules, "access": access,
			"actor": admin.Subject.Issuer() + "#" + admin.Subject.Subject(), "now": time.Now().UTC()})
	})
	write := writeEndpoint(auth, tx, func(_ context.Context, admin OperatorAccessAdministrator, r *http.Request) (func(context.Context) (accessidentity.OperatorRegistrationOutcome, error), error) {
		var c accessidentity.ApprovalChange
		if err := decodeClosedDocument(r, &c); err != nil || !c.Valid() {
			return nil, errMalformedPayload
		}
		return func(ctx context.Context) (accessidentity.OperatorRegistrationOutcome, error) {
			out, err := policies.Change(ctx, admin.TenantID, admin.Subject, c)
			return accessidentity.OperatorRegistrationOutcome(out), err
		}, nil
	})
	return read, write
}
