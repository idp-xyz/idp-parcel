package shipmenthttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

type dispositionChainReaderDouble struct {
	chain []domain.PostIntakeDisposition
	err   error
	asked string
}

func (double *dispositionChainReaderDouble) ListVisiblePostIntakeDispositionChain(
	_ context.Context, _ domain.ShipmentReadScope, parcel domain.DeclaredParcelID,
) ([]domain.PostIntakeDisposition, error) {
	double.asked = parcel.String()
	return double.chain, double.err
}

func (double *dispositionChainReaderDouble) ListVisiblePostIntakeCompletions(
	context.Context, domain.ShipmentReadScope, domain.DeclaredParcelID,
) ([]ports.PostIntakeCompletion, error) {
	return nil, nil
}

// Covers: 处置决定链查阅的传输形状——逐份给出版本、取代、去向、来源、理由与决定人，空链仍答 LISTED；没指名包裹答 400；
// 读不回答 500 而不是空链；渠道未配置答 403。
func TestTheDispositionChainEndpointListsTheChainOfOneParcel(t *testing.T) {
	disposition, err := domain.DecidePostIntakeDisposition(domain.PostIntakeDispositionSpec{
		Tenant:              must(t, domain.NewTenantID, "tenant-1"),
		Parcel:              must(t, domain.NewDeclaredParcelID, "parcel-1"),
		Version:             1,
		Direction:           domain.PostIntakeReturn,
		Source:              domain.PostIntakeOperatorInitiated,
		ResponsibilityStart: must(t, domain.NewSourceResultVersion, "intake-result/v1"),
		Decider:             must(t, domain.NewPostIntakeDispositionDeciderReference, "https://id.syn.example#alice"),
		Basis:               must(t, domain.NewPostIntakeDispositionBasis, "SYN-BASIS"),
		DecidedAt:           time.Date(2026, 12, 9, 5, 27, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	serve := func(intake shipmenthttp.PostIntakeDispositionRequestQueryIntake, reader *dispositionChainReaderDouble, target string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		shipmenthttp.NewQueryPostIntakeDispositionChainEndpoint(intake, reader).
			ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		return recorder
	}

	reader := &dispositionChainReaderDouble{chain: []domain.PostIntakeDisposition{disposition}}
	got := serve(postIntakeRequestIntakeDouble{limit: 20}, reader, "/post-intake-disposition-chains?parcel=parcel-1")
	if got.Code != http.StatusOK || reader.asked != "parcel-1" {
		t.Fatalf("status=%d asked=%q body=%s", got.Code, reader.asked, got.Body.String())
	}
	want := `{"outcome":"POST_INTAKE_DISPOSITION_CHAIN_LISTED","parcelId":"parcel-1","decisions":[{"version":1,"supersedes":0,` +
		`"direction":"RETURN","source":"OPERATOR_INITIATED","decidedBy":"https://id.syn.example#alice","basis":"SYN-BASIS",` +
		`"decidedAt":"2026-12-09T05:27:00Z"}],"completions":[]}`
	if strings.TrimSpace(got.Body.String()) != want {
		t.Fatalf("body = %s\nwant %s", got.Body.String(), want)
	}

	empty := serve(postIntakeRequestIntakeDouble{limit: 20}, &dispositionChainReaderDouble{}, "/post-intake-disposition-chains?parcel=parcel-1")
	if empty.Code != http.StatusOK || !strings.Contains(empty.Body.String(), `"decisions":[]`) {
		t.Fatalf("空链：status=%d body=%s", empty.Code, empty.Body.String())
	}
	if missing := serve(postIntakeRequestIntakeDouble{limit: 20}, reader, "/post-intake-disposition-chains"); missing.Code != http.StatusBadRequest {
		t.Fatalf("没指名包裹：status=%d", missing.Code)
	}
	broken := serve(postIntakeRequestIntakeDouble{limit: 20}, &dispositionChainReaderDouble{err: errors.New("down")}, "/post-intake-disposition-chains?parcel=parcel-1")
	if broken.Code != http.StatusInternalServerError {
		t.Fatalf("读不回：status=%d", broken.Code)
	}
	if refused := serve(shipmenthttp.UnconfiguredIntake{}, reader, "/post-intake-disposition-chains?parcel=parcel-1"); refused.Code != http.StatusForbidden {
		t.Fatalf("渠道未配置：status=%d", refused.Code)
	}
}
