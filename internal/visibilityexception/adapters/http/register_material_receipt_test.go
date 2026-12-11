package visibilityhttp_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 材料收讫两口的传输面：答案代数比目录登记多「已在场」两格，逐名转写与状态码分格只有走真用例才看得见——这里用
// registrationjson 译出的真命令穿过真用例，写入口替身给代数。未配置 403 由 unconfigured_intake_test.go 那张表覆盖。

// unreachableReceiptRegistrar 是收讫两口共用的「被调即失败」编排替身，判据同 unreachableRegistrar。
type unreachableReceiptRegistrar[Command any] struct{ t *testing.T }

func (registrar unreachableReceiptRegistrar[Command]) Handle(
	context.Context,
	Command,
) (application.MaterialReceiptResult, error) {
	registrar.t.Fatal("a request passed the unconfigured intake and reached the material receipt orchestration")
	return application.MaterialReceiptResult{}, nil
}

type receiptRegistryStub struct {
	outcome ports.MaterialReceiptWriteOutcome
}

func (stub receiptRegistryStub) RegisterReceipt(
	context.Context, domain.TenantID, ports.MaterialReceipt,
) (ports.MaterialReceiptWriteOutcome, error) {
	return stub.outcome, nil
}

func (stub receiptRegistryStub) RevokeReceipt(
	context.Context, domain.TenantID, ports.MaterialReceiptRevocation,
) (ports.MaterialReceiptWriteOutcome, error) {
	return stub.outcome, nil
}

type receiptIntakeDouble struct {
	command application.RegisterMaterialReceiptCommand
	err     error
}

func (double receiptIntakeDouble) IntakeMaterialReceiptRegistration(
	context.Context, *http.Request,
) (application.RegisterMaterialReceiptCommand, error) {
	return double.command, double.err
}

type revocationIntakeDouble struct {
	command application.RevokeMaterialReceiptCommand
}

func (double revocationIntakeDouble) IntakeMaterialReceiptRevocation(
	context.Context, *http.Request,
) (application.RevokeMaterialReceiptCommand, error) {
	return double.command, nil
}

type receiptUseCase struct {
	service *application.MaterialReceiptRegistration
}

func (useCase receiptUseCase) Handle(
	ctx context.Context, command application.RegisterMaterialReceiptCommand,
) (application.MaterialReceiptResult, error) {
	return useCase.service.RegisterReceipt(ctx, command)
}

type revocationUseCase struct {
	service *application.MaterialReceiptRegistration
}

func (useCase revocationUseCase) Handle(
	ctx context.Context, command application.RevokeMaterialReceiptCommand,
) (application.MaterialReceiptResult, error) {
	return useCase.service.RevokeReceipt(ctx, command)
}

// 两份快照身份全取 SYN- 前缀，隔离合成只记 `S`；形状与 CLI -input 同一份。
const materialReceiptSnapshot = `{
	"tenantId": "SYN-TEN-VE-RECEIPT",
	"batch": "SYN-CLAIM-BATCH-1",
	"item": "SYN-CLAIM-ITEM-1",
	"material": "SYN-MAT-PHOTO",
	"receivedAt": "2026-09-01T08:00:00Z",
	"receivedBy": "SYN-OPS-CLAIMS"
}`

const materialReceiptSnapshotWithoutResponsible = `{
	"tenantId": "SYN-TEN-VE-RECEIPT",
	"batch": "SYN-CLAIM-BATCH-1",
	"item": "SYN-CLAIM-ITEM-1",
	"material": "SYN-MAT-PHOTO",
	"receivedAt": "2026-09-01T08:00:00Z",
	"receivedBy": " "
}`

const materialReceiptRevocationSnapshot = `{
	"tenantId": "SYN-TEN-VE-RECEIPT",
	"batch": "SYN-CLAIM-BATCH-1",
	"item": "SYN-CLAIM-ITEM-1",
	"material": "SYN-MAT-PHOTO",
	"receivedAt": "2026-09-01T08:00:00Z",
	"revokedBy": "SYN-OPS-CLAIMS",
	"revokedAt": "2026-09-02T08:00:00Z"
}`

func receiptService(t *testing.T, outcome ports.MaterialReceiptWriteOutcome) *application.MaterialReceiptRegistration {
	t.Helper()
	service, err := application.NewMaterialReceiptRegistration(receiptRegistryStub{outcome: outcome})
	if err != nil {
		t.Fatalf("构造收讫用例：%v", err)
	}
	return service
}

func TestMaterialReceiptEndpointsTranscribeTheUseCaseAnswersVerbatim(t *testing.T) {
	registerOver := func(t *testing.T, snapshot string, outcome ports.MaterialReceiptWriteOutcome) http.Handler {
		command, err := registrationjson.MaterialReceiptFromJSON([]byte(snapshot))
		if err != nil {
			t.Fatalf("译收讫快照：%v", err)
		}
		return visibilityhttp.NewRegisterMaterialReceiptEndpoint(
			receiptIntakeDouble{command: command}, receiptUseCase{service: receiptService(t, outcome)})
	}
	revokeOver := func(t *testing.T, outcome ports.MaterialReceiptWriteOutcome) http.Handler {
		command, err := registrationjson.MaterialReceiptRevocationFromJSON([]byte(materialReceiptRevocationSnapshot))
		if err != nil {
			t.Fatalf("译撤销快照：%v", err)
		}
		return visibilityhttp.NewRevokeMaterialReceiptEndpoint(
			revocationIntakeDouble{command: command}, revocationUseCase{service: receiptService(t, outcome)})
	}

	cases := []struct {
		name       string
		endpoint   func(t *testing.T) http.Handler
		wantStatus int
		wantAnswer string
		wantReason string
	}{
		{"收讫落库答 201", func(t *testing.T) http.Handler {
			return registerOver(t, materialReceiptSnapshot, ports.MaterialReceiptRecorded)
		}, http.StatusCreated, "REGISTERED", ""},
		{"同五件重登是续办，答 200 不带拒绝理由", func(t *testing.T) http.Handler {
			return registerOver(t, materialReceiptSnapshot, ports.MaterialReceiptAlreadyRecorded)
		}, http.StatusOK, "ALREADY_REGISTERED", ""},
		{"缺经手声明由用例拒，理由原名过线", func(t *testing.T) http.Handler {
			return registerOver(t, materialReceiptSnapshotWithoutResponsible, ports.MaterialReceiptRecorded)
		}, http.StatusOK, "REFUSED", "RESPONSIBLE_MISSING"},
		{"撤销落库答 201", func(t *testing.T) http.Handler {
			return revokeOver(t, ports.MaterialReceiptRevocationRecorded)
		}, http.StatusCreated, "REVOKED", ""},
		{"重撤是续办", func(t *testing.T) http.Handler {
			return revokeOver(t, ports.MaterialReceiptRevocationAlreadyRecorded)
		}, http.StatusOK, "ALREADY_REVOKED", ""},
		{"指名的收讫行不在册是治理答案", func(t *testing.T) http.Handler {
			return revokeOver(t, ports.MaterialReceiptUnknown)
		}, http.StatusOK, "REFUSED", "RECEIPT_NOT_FOUND"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			testCase.endpoint(t).ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/probe", nil))
			if recorder.Code != testCase.wantStatus {
				t.Fatalf("答 %d, want %d（body %s）", recorder.Code, testCase.wantStatus, recorder.Body)
			}
			body := registrationAnswer(t, recorder)
			if body.Outcome != testCase.wantAnswer || body.RefusalReason != testCase.wantReason {
				t.Fatalf("answer = %+v, want %s/%s", body, testCase.wantAnswer, testCase.wantReason)
			}
		})
	}
}

func TestMaterialReceiptEndpointMapsMalformedIntakeToBadRequest(t *testing.T) {
	endpoint := visibilityhttp.NewRegisterMaterialReceiptEndpoint(
		receiptIntakeDouble{err: fmt.Errorf("载荷缺格: %w", visibilityhttp.ErrMalformedRegistration)},
		unreachableReceiptRegistrar[application.RegisterMaterialReceiptCommand]{t: t},
	)
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/probe", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("畸形请求答 %d, want 400", recorder.Code)
	}
	if code := problemCode(t, recorder); code != "MALFORMED_REQUEST" {
		t.Fatalf("错误码 = %q", code)
	}
}
