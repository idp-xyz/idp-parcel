package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// RegisterSeriesPublicationScheduleOutcome 是登记一条序列公布周期的答复。
type RegisterSeriesPublicationScheduleOutcome string

const (
	SeriesPublicationScheduleRecorded        RegisterSeriesPublicationScheduleOutcome = "REGISTERED"
	SeriesPublicationScheduleAlreadyRecorded RegisterSeriesPublicationScheduleOutcome = "ALREADY_REGISTERED"
	SeriesPublicationScheduleNotAccepted     RegisterSeriesPublicationScheduleOutcome = "NOT_ACCEPTED"
)

// RegisterSeriesPublicationScheduleCommand 是一次登记：租户与登记人取自操作者信封，其余取自表单。
type RegisterSeriesPublicationScheduleCommand struct {
	Tenant     domain.TenantID
	Registrant string
	SeriesID   string
	Kind       string
	Cadence    string
	GraceDays  int
	TimeZone   string
}

// RegisterSeriesPublicationScheduleResult 是登记结果。未受理时 Field 点名立不住的那一格；seriesId 是这条序列一版都没登过。
type RegisterSeriesPublicationScheduleResult struct {
	Outcome RegisterSeriesPublicationScheduleOutcome
	Field   string
}

type RegisterSeriesPublicationScheduleHandler struct {
	schedules ports.SeriesPublicationScheduleRegister
	clock     ports.Clock
}

func NewRegisterSeriesPublicationScheduleHandler(
	schedules ports.SeriesPublicationScheduleRegister,
	clock ports.Clock,
) (*RegisterSeriesPublicationScheduleHandler, error) {
	if schedules == nil || clock == nil {
		return nil, errors.New("parcel pricing: series publication schedule registration needs the register and a clock")
	}
	return &RegisterSeriesPublicationScheduleHandler{schedules: schedules, clock: clock}, nil
}

func (handler *RegisterSeriesPublicationScheduleHandler) Handle(
	ctx context.Context,
	command RegisterSeriesPublicationScheduleCommand,
) (RegisterSeriesPublicationScheduleResult, error) {
	refused := func(field string) (RegisterSeriesPublicationScheduleResult, error) {
		return RegisterSeriesPublicationScheduleResult{Outcome: SeriesPublicationScheduleNotAccepted, Field: field}, nil
	}
	if command.Tenant.String() == "" || strings.TrimSpace(command.Registrant) == "" {
		return refused("")
	}
	schedule, err := domain.NewSeriesPublicationSchedule(domain.PublicationCadence(command.Cadence), command.GraceDays, command.TimeZone)
	switch {
	case errors.Is(err, domain.ErrInvalidPublicationCadence):
		return refused("cadence")
	case errors.Is(err, domain.ErrInvalidPublicationGrace):
		return refused("graceDays")
	case errors.Is(err, domain.ErrInvalidPublicationTimeZone):
		return refused("timeZone")
	case err != nil:
		return RegisterSeriesPublicationScheduleResult{}, fmt.Errorf("register series publication schedule: %w", err)
	}
	saved, err := handler.schedules.SaveSeriesPublicationSchedule(ctx, ports.SeriesPublicationScheduleRegistration{
		Tenant: command.Tenant, SeriesID: command.SeriesID, Kind: domain.ReferenceSeriesKind(command.Kind),
		Schedule: schedule, RegisteredBy: command.Registrant, RegisteredAt: handler.clock.Now(),
	})
	if err != nil {
		return RegisterSeriesPublicationScheduleResult{}, fmt.Errorf("register series publication schedule: %w", err)
	}
	switch saved {
	case ports.SeriesPublicationScheduleRegistered:
		return RegisterSeriesPublicationScheduleResult{Outcome: SeriesPublicationScheduleRecorded}, nil
	case ports.SeriesPublicationScheduleReplayed:
		return RegisterSeriesPublicationScheduleResult{Outcome: SeriesPublicationScheduleAlreadyRecorded}, nil
	case ports.SeriesPublicationScheduleSeriesUnknown:
		return refused("seriesId")
	default:
		return RegisterSeriesPublicationScheduleResult{}, fmt.Errorf("register series publication schedule: unexpected outcome %q", saved)
	}
}
