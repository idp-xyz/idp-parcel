package tfhttp_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

type stubCommissionWorkbench struct {
	look  ports.CommissionWorkbenchLook
	asked bool
}

func (stub *stubCommissionWorkbench) ReadCommissionWorkbench(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, look ports.CommissionWorkbenchLook,
) (ports.CommissionWorkbench, error) {
	stub.look, stub.asked = look, true
	return ports.CommissionWorkbench{Segments: []ports.CommissionWorkbenchSegment{{Segment: "SYN-SEG-1", InControl: true}}}, nil
}

// Covers: 点名与检索的几格原样交给读口、两头的空白不算；段上还有没有货答得出来。查询串解不开答 400，不当成没有条件去读最近一批。
func TestTheCommissionWorkbenchPassesWhatIsAskedFor(t *testing.T) {
	reader := &stubCommissionWorkbench{}
	get := func(target string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		tfhttp.NewQueryCommissionWorkbenchEndpoint(grantedIntake(), reader).ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
		return response
	}
	response := get("/x?commission=SYN-TC-1&segment=SYN-SEG-1&q=%20abc%20&object=SYN-P-1&object=SYN-P-2")
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"inControl":true`) {
		t.Fatalf("答复走样：%d %s", response.Code, response.Body.String())
	}
	want := ports.CommissionWorkbenchLook{Segment: "SYN-SEG-1", Commission: "SYN-TC-1", Keyword: "abc", Objects: []string{"SYN-P-1", "SYN-P-2"}}
	if !reflect.DeepEqual(reader.look, want) {
		t.Fatalf("读口收到 %+v，want %+v", reader.look, want)
	}

	reader.asked = false
	if response := get("/x?q=%zz"); response.Code != http.StatusBadRequest || reader.asked {
		t.Fatalf("解不开的查询串答 %d，读口被问到 %v", response.Code, reader.asked)
	}
}
