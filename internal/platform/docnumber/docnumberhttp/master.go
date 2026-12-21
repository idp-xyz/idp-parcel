package docnumberhttp

import (
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber/mastercode"
)

const (
	MasterRulesPath        = "/master-codes/rules"
	MasterPreviewsPath     = "/master-codes/previews"
	MasterRegistrationPath = "/master-codes/rule-registrations"
	MasterAssignmentsPath  = "/master-codes/assignments"
)

type MasterHandlers struct{ Rules, Preview, Register, Assign http.Handler }

func NewMasterHandlers(read OperationsReadAuthenticator, write RegistryWriteAuthenticator, b *mastercode.Service) MasterHandlers {
	if read == nil || write == nil || b == nil {
		return MasterHandlers{}
	}
	return MasterHandlers{
		Rules: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !allow(w, r, http.MethodGet) {
				return
			}
			tenant, ok := authenticateRead(w, r, read)
			if !ok {
				return
			}
			rules, err := b.Read(r.Context(), tenant)
			if err != nil {
				writeProblem(w, 500, codeNoAnswerFormed)
				return
			}
			writeJSON(w, 200, struct {
				Outcome string            `json:"outcome"`
				Rules   []mastercode.Rule `json:"rules"`
			}{"MASTER_RULES", rules})
		}),
		Preview:  masterChangeHandler(read, nil, b),
		Register: masterChangeHandler(nil, write, b),
		Assign: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !allow(w, r, http.MethodPost) {
				return
			}
			actor, ok := authenticateWrite(w, r, write)
			if !ok {
				return
			}
			var body struct {
				Kind      string `json:"kind"`
				Revision  *int   `json:"revision"`
				RequestID string `json:"requestId"`
			}
			if decodeClosedDocument(r, &body) != nil || body.Revision == nil {
				writeProblem(w, 400, codeMalformedRequest)
				return
			}
			result, err := b.Assign(r.Context(), actor.Tenant, actor.Operator, mastercode.Request{Kind: body.Kind, Revision: *body.Revision, RequestID: body.RequestID})
			writeMaster(w, result, err)
		}),
	}
}

func masterChangeHandler(read OperationsReadAuthenticator, write RegistryWriteAuthenticator, b *mastercode.Service) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allow(w, r, http.MethodPost) {
			return
		}
		var actor Registrant
		var ok bool
		if read != nil {
			actor.Tenant, ok = authenticateRead(w, r, read)
		} else {
			actor, ok = authenticateWrite(w, r, write)
		}
		if !ok {
			return
		}
		var body struct {
			Kind        string `json:"kind"`
			Revision    *int   `json:"revision"`
			Prefix      string `json:"prefix"`
			Width       int    `json:"width"`
			Start       int64  `json:"start"`
			AllowManual *bool  `json:"allowManual"`
			Reason      string `json:"reason"`
		}
		if decodeClosedDocument(r, &body) != nil || body.Revision == nil || body.AllowManual == nil {
			writeProblem(w, 400, codeMalformedRequest)
			return
		}
		c := mastercode.Change{Kind: body.Kind, Revision: *body.Revision, Reason: body.Reason, Format: mastercode.Format{
			Prefix: body.Prefix, Width: body.Width, Start: body.Start, AllowManual: *body.AllowManual}}
		if read != nil {
			result, err := b.Preview(r.Context(), actor.Tenant, c)
			writeMaster(w, result, err)
			return
		}
		result, err := b.Register(r.Context(), actor.Tenant, actor.Operator, c)
		writeMaster(w, result, err)
	})
}
func writeMaster(w http.ResponseWriter, result mastercode.Result, err error) {
	switch {
	case errors.Is(err, mastercode.ErrInvalid):
		writeProblem(w, http.StatusBadRequest, codeMalformedRequest)
	case err != nil:
		writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
	case result.Outcome == "REGISTERED":
		writeJSON(w, http.StatusCreated, result)
	default:
		writeJSON(w, http.StatusOK, result)
	}
}
