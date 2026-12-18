package identityhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
)

const OperatorGrantCorrectionsPath = "/operator-grant-corrections"

type grantActionBody struct {
	Kind       string `json:"kind"`
	Revision   int    `json:"revision"`
	Issuer     string `json:"issuer"`
	Subject    string `json:"subject"`
	Name       string `json:"name,omitempty"`
	BatchID    string `json:"batchId,omitempty"`
	Basis      string `json:"basis"`
	RecordedAt string `json:"recordedAt"`
}

func OperatorGrantCorrectionsHandler(wired http.Handler) http.Handler {
	return writeHandlerOrUnconfigured(wired)
}

// 原因更正只接受授权编号、前一版本与新依据。租户和操作人一律取自认证结果。
func NewCorrectOperatorGrantEndpoint(auth OperatorAccessAdministrationAuthenticator, tx bentoapp.Transactor, book ai.GrantBasisCorrector) (http.Handler, error) {
	if auth == nil || tx == nil || book == nil {
		return nil, errors.New("operator grant correction needs authentication, transactor and corrector")
	}
	return writeEndpoint(auth, tx, func(ctx context.Context, admin OperatorAccessAdministrator, req *http.Request) (func(context.Context) (ai.OperatorRegistrationOutcome, error), error) {
		var data struct {
			GrantID          string `json:"grantId"`
			Basis            string `json:"basis"`
			BatchID          string `json:"batchId"`
			ExpectedRevision *int   `json:"expectedRevision"`
		}
		if err := decodeClosedDocument(req, &data); err != nil {
			return nil, err
		}
		data.GrantID = strings.TrimSpace(data.GrantID)
		data.Basis = strings.TrimSpace(data.Basis)
		data.BatchID = strings.TrimSpace(data.BatchID)
		if data.GrantID == "" || data.Basis == "" || data.BatchID == "" || len(data.BatchID) > 128 || data.ExpectedRevision == nil || *data.ExpectedRevision < 0 || *data.ExpectedRevision >= 2147483647 {
			return nil, errMalformedPayload
		}
		correction := ai.GrantBasisCorrection{TenantID: admin.TenantID, Actor: admin.Subject, GrantID: data.GrantID, BatchID: data.BatchID, ExpectedRevision: *data.ExpectedRevision, Basis: data.Basis}
		return func(txCtx context.Context) (ai.OperatorRegistrationOutcome, error) {
			return book.CorrectGrantBasis(txCtx, correction)
		}, nil
	}), nil
}
