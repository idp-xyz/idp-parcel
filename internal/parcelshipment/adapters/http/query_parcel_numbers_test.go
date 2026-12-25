package shipmenthttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

type parcelNumbersDouble struct {
	matches []ports.ParcelNumberMatch
	err     error
	asked   []string
}

func (double *parcelNumbersDouble) LookUpParcelNumbers(_ context.Context, _ domain.ShipmentReadScope, numbers []string) ([]ports.ParcelNumberMatch, error) {
	double.asked = numbers
	return double.matches, double.err
}

func getParcelNumbers(t *testing.T, reader *parcelNumbersDouble, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	shipmenthttp.NewQueryParcelNumbersEndpoint(&viewsIntakeDouble{scope: viewsScope(t)}, reader).
		ServeHTTP(response, httptest.NewRequest(method, target, nil))
	return response
}

func TestParcelNumbersAreAskedOnceEachAndAnsweredByNumber(t *testing.T) {
	parcel, err := domain.NewDeclaredParcelID("DPCL-SYN-1")
	if err != nil {
		t.Fatal(err)
	}
	request, err := domain.NewShipmentRequestID("SHR-SYN-1")
	if err != nil {
		t.Fatal(err)
	}
	customer, err := domain.NewCustomerAccountID("SYN-CUST-1")
	if err != nil {
		t.Fatal(err)
	}
	reader := &parcelNumbersDouble{matches: []ports.ParcelNumberMatch{{
		Number: "1Z-SYN", Kind: "CHANNEL_PARCEL_NUMBER", Parcel: parcel, Cancelled: true, ShipmentRequestID: request, DocumentNumber: "P1",
		CustomerAccountID: customer,
	}}}
	response := getParcelNumbers(t, reader, http.MethodGet, "/shipment-parcel-numbers?numbers=1Z-SYN,%20SYN-TYPO%20,1Z-SYN")
	if response.Code != http.StatusOK || !slices.Equal(reader.asked, []string{"1Z-SYN", "SYN-TYPO"}) {
		t.Fatalf("status = %d asked = %q", response.Code, reader.asked)
	}
	want := `{"outcome":"LISTED","matches":[{"number":"1Z-SYN","kind":"CHANNEL_PARCEL_NUMBER","parcel":"DPCL-SYN-1","cancelled":true,` +
		`"shipmentRequestId":"SHR-SYN-1","documentNumber":"P1","customerAccountId":"SYN-CUST-1"}]}`
	if got := strings.TrimSpace(response.Body.String()); got != want {
		t.Fatalf("body = %s\nwant %s", got, want)
	}
	if empty := getParcelNumbers(t, &parcelNumbersDouble{}, http.MethodGet, "/shipment-parcel-numbers?numbers=SYN-TYPO"); empty.Code != http.StatusOK ||
		strings.TrimSpace(empty.Body.String()) != `{"outcome":"LISTED","matches":[]}` {
		t.Fatalf("认不到 = %d %s", empty.Code, empty.Body.String())
	}
}

func TestParcelNumbersRefuseAShapeTheyCannotAnswerWhole(t *testing.T) {
	many := strings.TrimSuffix(strings.Repeat("N,", 101), ",")
	for name, target := range map[string]string{
		"没带":   "/shipment-parcel-numbers",
		"空段":   "/shipment-parcel-numbers?numbers=A,,B",
		"给了两格": "/shipment-parcel-numbers?numbers=A&numbers=B",
		"太多":   "/shipment-parcel-numbers?numbers=" + many,
		"太长":   "/shipment-parcel-numbers?numbers=" + strings.Repeat("N", 101),
	} {
		reader := &parcelNumbersDouble{}
		if response := getParcelNumbers(t, reader, http.MethodGet, target); response.Code != http.StatusBadRequest || reader.asked != nil {
			t.Errorf("%s = %d，问了 %q", name, response.Code, reader.asked)
		}
	}
	if response := getParcelNumbers(t, &parcelNumbersDouble{err: errors.New("down")}, http.MethodGet, "/shipment-parcel-numbers?numbers=A"); response.Code != http.StatusInternalServerError {
		t.Errorf("读不动 = %d，want 500——不能答成认不到", response.Code)
	}
	if response := getParcelNumbers(t, &parcelNumbersDouble{}, http.MethodPost, "/shipment-parcel-numbers?numbers=A"); response.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", response.Code)
	}
}
