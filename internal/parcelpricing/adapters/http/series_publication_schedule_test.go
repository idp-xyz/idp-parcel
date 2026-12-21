package pricinghttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
)

type seriesScheduleRegistrarDouble struct {
	result   application.RegisterSeriesPublicationScheduleResult
	commands []application.RegisterSeriesPublicationScheduleCommand
}

func (double *seriesScheduleRegistrarDouble) Handle(_ context.Context, command application.RegisterSeriesPublicationScheduleCommand) (application.RegisterSeriesPublicationScheduleResult, error) {
	double.commands = append(double.commands, command)
	return double.result, nil
}

// Covers: 公布周期登记口取认证出的租户与登记人；自报租户与缺宽限天数都答坏报文；已登记 201，未受理 200 点名那一格。
func TestTheSeriesScheduleMouthTakesTheAuthenticatedIdentity(t *testing.T) {
	const pattern = "/pricing-reference-series-schedule-registrations"
	const body = `{"seriesId": "SYN-FUEL", "kind": "FUEL_RATE", "cadence": "WEEKLY", "graceDays": 0, "timeZone": "Asia/Shanghai"}`
	intake, err := pricinghttp.NewOperatorRegistryIntake(registryAuthenticator{grants: []string{"REGISTRY_CONFIGURATION_WRITE"}})
	if err != nil {
		t.Fatal(err)
	}
	post := func(result application.RegisterSeriesPublicationScheduleResult) (*httptest.ResponseRecorder, *seriesScheduleRegistrarDouble) {
		t.Helper()
		registrar := &seriesScheduleRegistrarDouble{result: result}
		recorder := httptest.NewRecorder()
		pricinghttp.NewRegisterSeriesPublicationScheduleEndpoint(intake, registrar).ServeHTTP(recorder, closureRequest("t", pattern, body))
		return recorder, registrar
	}
	recorded, registrar := post(application.RegisterSeriesPublicationScheduleResult{Outcome: application.SeriesPublicationScheduleRecorded})
	if recorded.Code != http.StatusCreated || !strings.Contains(recorded.Body.String(), `"seriesId":"SYN-FUEL"`) {
		t.Fatalf("登记 = %d %s", recorded.Code, recorded.Body)
	}
	if len(registrar.commands) != 1 {
		t.Fatalf("命令 = %+v", registrar.commands)
	}
	if command := registrar.commands[0]; command.Tenant.String() != "SYN-TENANT-01" || command.Registrant == "" ||
		command.Kind != "FUEL_RATE" || command.Cadence != "WEEKLY" || command.TimeZone != "Asia/Shanghai" {
		t.Fatalf("命令 = %+v", command)
	}
	refused, _ := post(application.RegisterSeriesPublicationScheduleResult{Outcome: application.SeriesPublicationScheduleNotAccepted, Field: "timeZone"})
	if refused.Code != http.StatusOK || !strings.Contains(refused.Body.String(), `"field":"timeZone"`) || strings.Contains(refused.Body.String(), "seriesId") {
		t.Fatalf("未受理 = %d %s", refused.Code, refused.Body)
	}
	for name, malformed := range map[string]string{
		"自报租户":  strings.Replace(body, "{", `{"tenant": "SYN-TENANT-02", `, 1),
		"缺宽限天数": strings.Replace(body, `"graceDays": 0, `, "", 1),
		"尾随内容":  body + `{}`,
	} {
		if _, err := intake.IntakeSeriesPublicationScheduleRegistration(t.Context(), closureRequest("t", pattern, malformed)); !errors.Is(err, pricinghttp.ErrMalformedRequest) {
			t.Errorf("%s：err = %v", name, err)
		}
	}
}
