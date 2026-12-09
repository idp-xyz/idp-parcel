package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

type operatorTrackedParcelsDouble struct {
	tracked bool
	err     error
}

func (double operatorTrackedParcelsDouble) ParcelTracked(context.Context, domain.TenantID, domain.TrackedParcelReference) (bool, error) {
	return double.tracked, double.err
}

type operatorSignalRaiserDouble struct {
	asked []application.RaiseSignalCommand
}

func (double *operatorSignalRaiserDouble) Handle(_ context.Context, command application.RaiseSignalCommand) (application.RaiseSignalResult, error) {
	double.asked = append(double.asked, command)
	return application.RaiseSignalResult{}, nil
}

// Covers: 手工登记先认人、认包裹再进信号编排——说明空着、认不出包裹、追踪记录读不动三格都不进编排；进了编排的那一次，规则
// 版本是「人工登记」、因果条件取所凭原件、事实依据记登记人与经过、判断时间取服务端时钟。
func TestAnOperatorSignalIsCheckedBeforeItReachesTheSignalRaiser(t *testing.T) {
	at := time.Date(2026, 12, 9, 6, 0, 0, 0, time.UTC)
	command := application.RecordOperatorSignalCommand{
		TenantID:   mustValue(t, domain.NewTenantID, "SYN-TENANT-1"),
		Parcel:     mustValue(t, domain.NewTrackedParcelReference, "SYN-PARCEL-1"),
		Kind:       mustValue(t, domain.NewExceptionSignalKindReference, "DAMAGE_REPORTED"),
		Confidence: mustValue(t, domain.NewConfidenceReference, "CUSTOMER_REPORTED"),
		Original:   mustValue(t, domain.NewSourceFactReference, "SYN-TICKET-9"),
		Account:    " 客户来电：外箱压坏 ",
		Operator:   "https://issuer#alice",
	}
	run := func(parcels operatorTrackedParcelsDouble, command application.RecordOperatorSignalCommand) (application.RecordOperatorSignalOutcome, *operatorSignalRaiserDouble) {
		t.Helper()
		raiser := &operatorSignalRaiserDouble{}
		handler, err := application.NewRecordOperatorSignalHandler(application.RecordOperatorSignalDeps{
			Parcels: parcels, Signals: raiser, Clock: fixedClock{at: at},
		})
		if err != nil {
			t.Fatal(err)
		}
		result, err := handler.Handle(t.Context(), command)
		if err != nil && !errors.Is(err, application.ErrUnexpectedTriageOutcome) {
			t.Fatal(err)
		}
		return result.Outcome(), raiser
	}

	blank := command
	blank.Account = "  "
	for name, check := range map[string]struct {
		parcels operatorTrackedParcelsDouble
		command application.RecordOperatorSignalCommand
		want    application.RecordOperatorSignalOutcome
	}{
		"说明空着":    {operatorTrackedParcelsDouble{tracked: true}, blank, application.OperatorSignalNotAccepted},
		"认不出包裹":   {operatorTrackedParcelsDouble{tracked: false}, command, application.OperatorSignalParcelNotTracked},
		"追踪记录读不动": {operatorTrackedParcelsDouble{err: errors.New("down")}, command, application.OperatorSignalUndecided},
	} {
		outcome, raiser := run(check.parcels, check.command)
		if outcome != check.want || len(raiser.asked) != 0 {
			t.Fatalf("%s：outcome = %v、进编排 %d 次, want %v、不进编排", name, outcome, len(raiser.asked), check.want)
		}
	}

	_, raiser := run(operatorTrackedParcelsDouble{tracked: true}, command)
	if len(raiser.asked) != 1 {
		t.Fatalf("进编排 %d 次, want 1", len(raiser.asked))
	}
	raised := raiser.asked[0]
	basis := raised.Basis
	if raised.Rule.String() != domain.OperatorRecordSignalRule || raised.Cause.String() != "operator-record/SYN-TICKET-9" ||
		!raised.HitAt.Equal(at) || len(basis) != 1 || basis[0].Source != domain.SourceOperatorRecord ||
		basis[0].Version.String() != "https://issuer#alice" || basis[0].Judgement != "客户来电：外箱压坏" {
		t.Fatalf("交给编排的命中 = %+v", raised)
	}
}
