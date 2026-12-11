package tfhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// freeSegmentLock 是段锁的替身：线格式用例里没有并发。
type freeSegmentLock struct{}

func (freeSegmentLock) HoldOccurrenceScope(context.Context, domain.TenantID, domain.ChargeOccurrenceReason, domain.OccurrenceScopeReference) error {
	return nil
}

// noSelfPerformances 是自营声明册的替身：线格式用例里的段从没声明过自营。
type noSelfPerformances struct{}

func (noSelfPerformances) FindLatestSelfPerformance(context.Context, ports.SegmentSelfPerformanceKey) (ports.SegmentSelfPerformanceRecord, bool, error) {
	return ports.SegmentSelfPerformanceRecord{}, false, nil
}

// 声明口与解除口各按自己那一种运营决定认证，租户与操作者取认证结果；载荷夹带租户一律 400。编排答未受理时是 200。
func TestTheSelfPerformanceFacesTranslateUnderTheirOwnDecisions(t *testing.T) {
	var asked []tfhttp.OperatorDecision
	intake := operatorIntake(t, authenticatorFake{asked: &asked})
	declared, err := intake.IntakeSegmentSelfPerformanceDeclaration(context.Background(),
		bearerRequest("t", `{"segment":"SYN-SEG-SZX-SIN-01","basis":"SYN 本公司车队","afterGeneration":1}`))
	if err != nil {
		t.Fatal(err)
	}
	if declared.TenantID.String() != operatorTenant || declared.Operator != operatorSubject || declared.Segment != "SYN-SEG-SZX-SIN-01" ||
		declared.Basis != "SYN 本公司车队" || declared.AfterGeneration != 1 {
		t.Fatalf("声明命令 = %+v", declared)
	}
	withdrawn, err := intake.IntakeSegmentSelfPerformanceWithdrawal(context.Background(),
		bearerRequest("t", `{"segment":"SYN-SEG-SZX-SIN-01","generation":2}`))
	if err != nil {
		t.Fatal(err)
	}
	if withdrawn.Operator != operatorSubject || withdrawn.Segment != "SYN-SEG-SZX-SIN-01" || withdrawn.Generation != 2 {
		t.Fatalf("解除命令 = %+v", withdrawn)
	}
	if len(asked) != 2 || asked[0] != tfhttp.OperatorDecisionSegmentSelfPerformanceDeclaration ||
		asked[1] != tfhttp.OperatorDecisionSegmentSelfPerformanceWithdrawal {
		t.Fatalf("问的决定 = %v", asked)
	}
	if _, err := intake.IntakeSegmentSelfPerformanceDeclaration(context.Background(),
		bearerRequest("t", `{"segment":"s","basis":"b","tenantId":"SYN-TENANT-02"}`)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
		t.Fatalf("夹带租户：err = %v", err)
	}

	endpoint := tfhttp.NewDeclareSegmentSelfPerformanceEndpoint(intake,
		application.NewDeclareSegmentSelfPerformanceHandler(application.DeclareSegmentSelfPerformanceDeps{}))
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, bearerRequest("t", `{"segment":"SYN-SEG-SZX-SIN-01","basis":"  "}`))
	if recorder.Code != http.StatusOK || !jsonHas(t, recorder, "outcome", "INPUT_NOT_ACCEPTED") || !jsonHas(t, recorder, "field", "basis") {
		t.Fatalf("依据空白 = %d %s", recorder.Code, recorder.Body.String())
	}
}
