package tfhttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 撤销签收（POST /transport-fulfillment-delivery-revocations）：与登签收同一种运营决定——能照签收单登妥投的人，照原件撤销登错的那一份。

// DeliveryRevocationIntake 把一次已认证的接入请求翻译成撤销命令。
type DeliveryRevocationIntake interface {
	IntakeDeliveryRevocation(ctx context.Context, request *http.Request) (application.RevokeEffectiveDeliveryCommand, error)
}

// DeliveryRevocationHandler 是本适配器转交的应用编排；真实装配外面包一笔事务。
type DeliveryRevocationHandler interface {
	Handle(ctx context.Context, command application.RevokeEffectiveDeliveryCommand) (application.RevokeEffectiveDeliveryResult, error)
}

var _ DeliveryRevocationIntake = ManualControlFactIntake{}

type deliveryRevocationPayload struct {
	Object           string `json:"object"`
	Attempt          string `json:"attempt"`
	Version          string `json:"version"`
	RevokedAt        string `json:"revokedAt"`
	Reason           string `json:"reason"`
	OriginalDocument string `json:"originalDocument"`
}

// IntakeDeliveryRevocation 译撤销签收。撤销人取出示的操作者，载荷里不收。
func (manual ManualControlFactIntake) IntakeDeliveryRevocation(ctx context.Context, request *http.Request) (application.RevokeEffectiveDeliveryCommand, error) {
	var payload deliveryRevocationPayload
	operator, err := manual.entrant(ctx, request, &payload)
	if err != nil {
		return application.RevokeEffectiveDeliveryCommand{}, err
	}
	if err := originalRequired(payload.OriginalDocument); err != nil {
		return application.RevokeEffectiveDeliveryCommand{}, err
	}
	revokedAt, err := time.Parse(time.RFC3339Nano, payload.RevokedAt)
	if err != nil {
		return application.RevokeEffectiveDeliveryCommand{}, fmt.Errorf("%w: revokedAt: %v", ErrMalformedRequest, err)
	}
	return application.RevokeEffectiveDeliveryCommand{
		TenantID: operator.Tenant, Attempt: payload.Attempt, Object: payload.Object, Version: payload.Version,
		RevokedAt: revokedAt, Reason: payload.Reason, Original: payload.OriginalDocument, RevokedBy: operator.Operator,
	}, nil
}

type deliveryRevocationResponse struct {
	Outcome string `json:"outcome"`
	// Version 是在册那一版：版本已变时是现行的那一版，操作者据它重新核对。
	Version    string                  `json:"version,omitempty"`
	Revocation *deliveryRevocationBody `json:"revocation,omitempty"`
}

// deliveryRevocationBody 是一份签收的撤销：哪天起不算数、为什么、照哪份原件、谁撤的。
type deliveryRevocationBody struct {
	RevokedAt        string `json:"revokedAt"`
	Reason           string `json:"reason"`
	OriginalDocument string `json:"originalDocument"`
	RevokedBy        string `json:"revokedBy"`
	RecordedAt       string `json:"recordedAt"`
}

func deliveryRevocationBodyOf(revocation *ports.DeliveryRevocation) *deliveryRevocationBody {
	if revocation == nil {
		return nil
	}
	return &deliveryRevocationBody{
		RevokedAt: rfc3339(revocation.RevokedAt), Reason: revocation.Reason, OriginalDocument: revocation.Original,
		RevokedBy: revocation.RevokedBy, RecordedAt: rfc3339(revocation.RecordedAt),
	}
}

// NewRevokeEffectiveDeliveryEndpoint 交回撤销签收的 HTTP 入口。
func NewRevokeEffectiveDeliveryEndpoint(intake DeliveryRevocationIntake, handler DeliveryRevocationHandler) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.RevokeEffectiveDeliveryResult, error, bool) {
		command, err := intake.IntakeDeliveryRevocation(request.Context(), request)
		if err != nil {
			return application.RevokeEffectiveDeliveryResult{}, err, false
		}
		result, err := handler.Handle(request.Context(), command)
		return result, err, true
	}, func(response http.ResponseWriter, result application.RevokeEffectiveDeliveryResult) {
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := deliveryRevocationResponse{Outcome: outcome}
		if record, present := result.Record(); present {
			body.Version, body.Revocation = record.Delivery.Version().String(), deliveryRevocationBodyOf(record.Revocation)
		}
		status := http.StatusOK
		if result.Outcome() == application.DeliveryRevocationRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
