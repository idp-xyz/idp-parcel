package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件钉面单交易经办口`未受理`时随答案带回的原因与那一格：光秃秃的 INPUT_NOT_ACCEPTED 让经办的人猜该改哪一格。
// 编排用真的，依赖只给到那条路走得到的为止；没给的依赖一旦被碰就是空接口调用，用例会当场炸，说明那条路不再早停。

// noLabelTransactions 是面单交易册的替身：哪一笔都不在册上。
type noLabelTransactions struct {
	ports.LabelTransactionRepository
}

func (noLabelTransactions) FindByID(context.Context, domain.TenantID, domain.LabelTransactionID) (domain.LabelTransaction, bool, error) {
	return domain.LabelTransaction{}, false, nil
}

// labelStepsOf 把真的两只编排接成经办口要的那一面；这里用不到的几口留空。
type labelStepsOf struct {
	shipmenthttp.LabelTransactionOperator
	manual *application.ManualLabelTransactionHandler
	steps  *application.LabelTransactionHandler
}

func (operator labelStepsOf) EstablishManually(ctx context.Context, command application.EstablishLabelTransactionManuallyCommand) (application.LabelTransactionResult, error) {
	return operator.manual.EstablishManually(ctx, command)
}

func (operator labelStepsOf) SubmitToChannel(ctx context.Context, command application.SubmitLabelTransactionCommand) (application.LabelTransactionResult, error) {
	return operator.steps.SubmitToChannel(ctx, command)
}

func labelOperatorForCauses(t *testing.T) labelStepsOf {
	t.Helper()
	steps, err := application.NewLabelTransactionHandler(application.LabelTransactionDeps{
		Transactions: noLabelTransactions{},
		Judgments: struct {
			ports.LabelTransactionJudgmentHandoff
		}{},
		Registers: struct {
			ports.ContinuedAttemptRegisterView
		}{},
		Finals:        struct{ ports.CurrentFinalView }{},
		Cancellations: struct{ ports.ParcelCancellationView }{},
		Clock:         struct{ ports.Clock }{},
	})
	if err != nil {
		t.Fatal(err)
	}
	manual, err := application.NewManualLabelTransactionHandler(application.ManualLabelTransactionDeps{
		Steps: steps, Entries: struct{ ports.ManualLabelEntryLedger }{}, Clock: struct{ ports.Clock }{},
	})
	if err != nil {
		t.Fatal(err)
	}
	return labelStepsOf{manual: manual, steps: steps}
}

func labelRefusal(t *testing.T, name string, endpoint http.Handler, body, wantCause, wantField string) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer token")
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, request)
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%s：译响应 %v（%s）", name, err, recorder.Body.String())
	}
	if recorder.Code != http.StatusOK || answer["outcome"] != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("%s = %d %s, want 200 INPUT_NOT_ACCEPTED", name, recorder.Code, recorder.Body.String())
	}
	cause, _ := answer["cause"].(string)
	field, _ := answer["field"].(string)
	if cause != wantCause || field != wantField {
		t.Fatalf("%s 的原因与那一格 = %q / %q, want %q / %q", name, cause, field, wantCause, wantField)
	}
}

// Covers: 面单交易经办口未受理带原因与那一格——回指的原交易不在册、要提交渠道的交易不在册。
func TestTheLabelTransactionFacesNameWhatIsNotAccepted(t *testing.T) {
	operator := labelOperatorForCauses(t)
	intake := decisionIntakeWithParcels(t, decisionAuthenticator{}, decisionTargets{}, parcelTargets{})
	establish := shipmenthttp.NewEstablishLabelTransactionEndpoint(intake, operator)
	labelRefusal(t, "原交易不在册", establish,
		`{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1"],"priorTransaction":"SYN-LT-0","priorLink":"RETRY",`+labelEstablishmentBasis+`}`,
		"册上没有这笔原交易：SYN-LT-0", "priorTransaction")
	submit := shipmenthttp.NewSubmitLabelTransactionEndpoint(intake, operator)
	labelRefusal(t, "要提交的交易不在册", submit, `{"transaction":"SYN-LT-9"}`, "册上没有这笔面单交易：SYN-LT-9", "transaction")
}
