package pricinghttp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
)

// 参考序列公布周期的登记口 `/pricing-reference-series-schedule-registrations`，登记册配置写。读面不另开口：公布周期只在
// 判「数值够不够用」时有意义，随覆盖读口一起交出。

// SeriesPublicationScheduleRegistrationIntake 把一次已认证的接入请求翻译成登记命令。租户与登记人只来自认证结果。
type SeriesPublicationScheduleRegistrationIntake interface {
	IntakeSeriesPublicationScheduleRegistration(ctx context.Context, request *http.Request) (application.RegisterSeriesPublicationScheduleCommand, error)
}

// SeriesPublicationScheduleRegistrar 是登记口转交的编排；事务边界在装配侧给出。
type SeriesPublicationScheduleRegistrar interface {
	Handle(ctx context.Context, command application.RegisterSeriesPublicationScheduleCommand) (application.RegisterSeriesPublicationScheduleResult, error)
}

var (
	_ SeriesPublicationScheduleRegistrationIntake = (*OperatorRegistryIntake)(nil)
	_ SeriesPublicationScheduleRegistrar          = (*application.RegisterSeriesPublicationScheduleHandler)(nil)
)

// SeriesPublicationSchedulePayload 是登记载荷。GraceDays 是指针：缺这一格要答坏报文，不当成零天。
type SeriesPublicationSchedulePayload struct {
	SeriesID  string `json:"seriesId"`
	Kind      string `json:"kind"`
	Cadence   string `json:"cadence"`
	GraceDays *int   `json:"graceDays"`
	TimeZone  string `json:"timeZone"`
}

// DecodeSeriesPublicationSchedulePayload 封闭解码：未知键与尾随内容都答坏报文。
func DecodeSeriesPublicationSchedulePayload(body io.Reader) (SeriesPublicationSchedulePayload, error) {
	var payload SeriesPublicationSchedulePayload
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&payload); err != nil {
		return SeriesPublicationSchedulePayload{}, fmt.Errorf("%w: series publication schedule payload: %v", ErrMalformedRequest, err)
	}
	if decoder.More() {
		return SeriesPublicationSchedulePayload{}, fmt.Errorf("%w: series publication schedule payload: trailing content", ErrMalformedRequest)
	}
	if payload.GraceDays == nil {
		return SeriesPublicationSchedulePayload{}, fmt.Errorf("%w: series publication schedule payload: graceDays is required", ErrMalformedRequest)
	}
	return payload, nil
}

func (intake *OperatorRegistryIntake) IntakeSeriesPublicationScheduleRegistration(
	ctx context.Context,
	request *http.Request,
) (application.RegisterSeriesPublicationScheduleCommand, error) {
	operator, body, err := intake.authenticate(ctx, request)
	if err != nil {
		return application.RegisterSeriesPublicationScheduleCommand{}, err
	}
	if operator.Tenant.String() == "" || operator.Operator == "" {
		return application.RegisterSeriesPublicationScheduleCommand{}, ErrOperatorIdentityMissing
	}
	payload, err := DecodeSeriesPublicationSchedulePayload(body)
	if err != nil {
		return application.RegisterSeriesPublicationScheduleCommand{}, err
	}
	return application.RegisterSeriesPublicationScheduleCommand{
		Tenant: operator.Tenant, Registrant: operator.Operator,
		SeriesID: payload.SeriesID, Kind: payload.Kind,
		Cadence: payload.Cadence, GraceDays: *payload.GraceDays, TimeZone: payload.TimeZone,
	}, nil
}

type seriesPublicationScheduleAnswer struct {
	Outcome  string `json:"outcome"`
	SeriesID string `json:"seriesId,omitempty"`
	Field    string `json:"field,omitempty"`
}

// NewRegisterSeriesPublicationScheduleEndpoint 交回公布周期登记的 HTTP 入口。判据同本包其余登记口：`已登记`取 201，
// 重放与`未受理`是治理答案取 200。
func NewRegisterSeriesPublicationScheduleEndpoint(
	intake SeriesPublicationScheduleRegistrationIntake,
	registrar SeriesPublicationScheduleRegistrar,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeSeriesPublicationScheduleRegistration(request.Context(), request)
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		result, err := registrar.Handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		answer := seriesPublicationScheduleAnswer{Outcome: string(result.Outcome), Field: result.Field}
		if result.Outcome != application.SeriesPublicationScheduleNotAccepted {
			answer.SeriesID = command.SeriesID
		}
		status := http.StatusOK
		if result.Outcome == application.SeriesPublicationScheduleRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, answer)
	})
}
