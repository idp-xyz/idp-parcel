package commercialhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

type terminationRequest struct {
	Tenant   json.RawMessage `json:"tenantId"`
	ObjectID string          `json:"objectId"`
	Version  string          `json:"version"`
	Reason   string          `json:"reason"`
}

func (i *OperatorRegistryIntake) intakeSupplierTermination(ctx context.Context, r *http.Request) (ports.SupplierTermination, error) {
	op, d, err := authenticateOperatorAndDecode[terminationRequest](ctx, i, r, func(doc terminationRequest) []byte { return doc.Tenant })
	if err != nil {
		return ports.SupplierTermination{}, err
	}
	reason := strings.TrimSpace(d.Reason)
	if strings.TrimSpace(d.ObjectID) == "" || strings.TrimSpace(d.Version) == "" || reason == "" || utf8.RuneCountInString(reason) > 500 {
		return ports.SupplierTermination{}, fmt.Errorf("%w: 请指定协议、版本和终止依据（最多500字）", ErrMalformedRequest)
	}
	return ports.SupplierTermination{Tenant: op.Tenant, ObjectID: d.ObjectID, Version: d.Version, Actor: op.Operator.Reference().String(), Reason: reason}, nil
}

func NewSupplierTerminationEndpoint(i *OperatorRegistryIntake, save func(context.Context, ports.SupplierTermination) (bool, error)) http.Handler {
	return newRegistrationEndpoint(i.intakeSupplierTermination, save, func(w http.ResponseWriter, ok bool) {
		if !ok {
			writeJSON(w, http.StatusOK, map[string]string{"outcome": "NOT_ACCEPTED", "cause": "该版本不存在、尚未生效或已结束，请刷新后核对"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"outcome": "TERMINATED"})
	})
}
