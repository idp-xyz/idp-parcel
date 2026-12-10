package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// labelOperatorRecorder 记下到达编排的命令，交回零值结果（`未命名`）——这些用例只看 Intake 译出了什么、拒在了哪一格。
type labelOperatorRecorder struct {
	establishments []application.EstablishLabelTransactionManuallyCommand
	results        []application.RecordLabelChannelResultManuallyCommand
	followUps      []application.AppendLabelFollowUpActionCommand
	selected       []application.EstablishSelectedLabelTransactionCommand
	attachments    []application.AttachLabelDocumentCommand
	// selectedErr 是择优建立口要交回的错误；不给即翻译停下、没有具名格。
	selectedErr error
}

func (recorder *labelOperatorRecorder) EstablishManually(_ context.Context, command application.EstablishLabelTransactionManuallyCommand) (application.LabelTransactionResult, error) {
	recorder.establishments = append(recorder.establishments, command)
	return application.LabelTransactionResult{}, nil
}

func (recorder *labelOperatorRecorder) EstablishSelected(_ context.Context, command application.EstablishSelectedLabelTransactionCommand) (application.SelectedLabelTransactionResult, error) {
	recorder.selected = append(recorder.selected, command)
	if recorder.selectedErr != nil {
		return application.SelectedLabelTransactionResult{}, recorder.selectedErr
	}
	return application.SelectedLabelTransactionResult{}, application.ErrChannelBasisTranslationStopped
}

func (recorder *labelOperatorRecorder) SubmitToChannel(context.Context, application.SubmitLabelTransactionCommand) (application.LabelTransactionResult, error) {
	return application.LabelTransactionResult{}, nil
}

func (recorder *labelOperatorRecorder) MarkResultUncertain(context.Context, application.MarkLabelResultUncertainCommand) (application.LabelTransactionResult, error) {
	return application.LabelTransactionResult{}, nil
}

func (recorder *labelOperatorRecorder) RecordChannelResultManually(_ context.Context, command application.RecordLabelChannelResultManuallyCommand) (application.LabelTransactionResult, error) {
	recorder.results = append(recorder.results, command)
	return application.LabelTransactionResult{}, nil
}

func (recorder *labelOperatorRecorder) AppendFollowUpAction(_ context.Context, command application.AppendLabelFollowUpActionCommand) (application.LabelTransactionResult, error) {
	recorder.followUps = append(recorder.followUps, command)
	return application.LabelTransactionResult{}, nil
}

func (recorder *labelOperatorRecorder) AttachLabelDocument(_ context.Context, command application.AttachLabelDocumentCommand) (application.LabelTransactionResult, error) {
	recorder.attachments = append(recorder.attachments, command)
	return application.LabelTransactionResult{}, nil
}

// Covers: 上传面单文件口按录入渠道结果这一种决定认证；本体 base64 解码后原样进命令、媒体类型缺席时按格式词推；原件必带；
// 粒度只认两格；空本体与坏 base64 是坏报文。
func TestLabelDocumentAttachmentDecodesTheBodyAndRequiresTheOriginal(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	recorder := &labelOperatorRecorder{}
	intake := decisionIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	now := func() time.Time { return time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC) }
	endpoint := shipmenthttp.NewAttachLabelDocumentEndpoint(intake, recorder, now)

	body := `{"transaction":"SYN-LT-1","role":"LABEL","format":"pdf","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","original":"USPS-PORTAL/ORDER-7","body":"JVBERi0xLjQK"}`
	if status, _ := labelPost(t, endpoint, "token", body); status != http.StatusInternalServerError {
		t.Fatalf("status = %d，want 零值结果答 500 UNNAMED_OUTCOME", status)
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionLabelChannelResultEntry {
		t.Fatalf("asked = %v", asked)
	}
	if len(recorder.attachments) != 1 {
		t.Fatalf("到达编排 %d 次", len(recorder.attachments))
	}
	command := recorder.attachments[0]
	if command.TransactionID.String() != "SYN-LT-1" || command.Role.String() != "LABEL" || command.Format.String() != "PDF" ||
		command.MediaType != "application/pdf" || string(command.Body) != "%PDF-1.4\n" || len(command.CoveredParcels) != 1 ||
		command.Entry.Original != "USPS-PORTAL/ORDER-7" || command.Entry.EnteredBy != "OPERATOR/"+decisionOperator {
		t.Fatalf("command = %+v", command)
	}

	for name, body := range map[string]string{
		"no original":  `{"transaction":"SYN-LT-1","role":"LABEL","format":"PDF","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","body":"JVBERi0xLjQK"}`,
		"bad base64":   `{"transaction":"SYN-LT-1","role":"LABEL","format":"PDF","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","original":"X","body":"%%%"}`,
		"empty body":   `{"transaction":"SYN-LT-1","role":"LABEL","format":"PDF","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","original":"X","body":""}`,
		"granularity":  `{"transaction":"SYN-LT-1","role":"LABEL","format":"PDF","granularity":"PER_PAGE","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","original":"X","body":"JVBERi0xLjQK"}`,
		"future time":  `{"transaction":"SYN-LT-1","role":"LABEL","format":"PDF","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T11:00:00Z","original":"X","body":"JVBERi0xLjQK"}`,
		"blank format": `{"transaction":"SYN-LT-1","role":"LABEL","format":" ","granularity":"PER_PARCEL","parcels":["SYN-PARCEL-1"],"observedAt":"2026-12-01T09:00:00Z","original":"X","body":"JVBERi0xLjQK"}`,
	} {
		if status, code := labelPost(t, endpoint, "token", body); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
			t.Fatalf("%s: %d %s，want 400 MALFORMED_REQUEST", name, status, code)
		}
	}
	if len(recorder.attachments) != 1 {
		t.Fatal("坏报文到达了编排")
	}
}

func labelPost(t *testing.T, endpoint http.Handler, token, body string) (int, string) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, request)
	var problem struct {
		Error struct{ Code string } `json:"error"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &problem)
	return response.Code, problem.Error.Code
}

const labelEstablishmentBasis = `"basis":{"channelAccount":"SYN-ACCT","accountHolder":"SYN-HOLDER","channelServicer":"SYN-PROVIDER","settlementCounterparty":"SYN-COUNTERPARTY","contract":"SYN-CONTRACT","rate":"SYN-RATE/v1","responsibilityBasis":"SYN-RESOLUTION"}`

// Covers: dox/decisions.md「产品形态」——手工建立口按经办这一种决定认证；覆盖包裹逐件按信封的租户反查；七类依据译成择优结果
// 同一份对象、候选名缺席时用渠道账号；录入人取认证出的操作者、原件可缺席；原交易关系两格成对；包裹查不到与看不见同答不可见；
// 载荷带身份格即坏报文。
func TestManualLabelEstablishmentTranslatesTheBasisAndLocatesEveryParcel(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	var located []string
	recorder := &labelOperatorRecorder{}
	intake := decisionIntakeWithParcels(t, decisionAuthenticator{asked: &asked}, decisionTargets{}, parcelTargets{asked: &located})
	endpoint := shipmenthttp.NewEstablishLabelTransactionEndpoint(intake, recorder)

	body := `{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1","SYN-PARCEL-2"],"priorTransaction":"SYN-LT-0","priorLink":"RETRY",` + labelEstablishmentBasis + `}`
	if status, _ := labelPost(t, endpoint, "token", body); status != http.StatusInternalServerError {
		t.Fatalf("status = %d，want 零值结果答 500 UNNAMED_OUTCOME", status)
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionLabelTransactionOperation {
		t.Fatalf("asked = %v", asked)
	}
	if strings.Join(located, ",") != decisionTenant+"|SYN-PARCEL-1,"+decisionTenant+"|SYN-PARCEL-2" {
		t.Fatalf("located = %v", located)
	}
	if len(recorder.establishments) != 1 {
		t.Fatalf("到达编排 %d 次", len(recorder.establishments))
	}
	command := recorder.establishments[0]
	if command.Establishment.TransactionID.String() != "SYN-LT-1" || len(command.Establishment.CoveredParcels) != 2 ||
		command.Establishment.Basis.Candidate().String() != "SYN-ACCT" || command.Establishment.Basis.Rate().String() != "SYN-RATE/v1" ||
		command.Establishment.PriorTransactionID.String() != "SYN-LT-0" || command.Establishment.PriorLinkKind.String() != "RETRY" ||
		command.Entry.EnteredBy != "OPERATOR/"+decisionOperator || command.Entry.Original != "" {
		t.Fatalf("command = %+v", command)
	}

	for name, body := range map[string]string{
		"link without prior": `{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1"],"priorLink":"RETRY",` + labelEstablishmentBasis + `}`,
		"unknown link":       `{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1"],"priorTransaction":"SYN-LT-0","priorLink":"AGAIN",` + labelEstablishmentBasis + `}`,
		"no parcels":         `{"transaction":"SYN-LT-1","parcels":[],` + labelEstablishmentBasis + `}`,
		"basis missing rate": `{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1"],"basis":{"channelAccount":"SYN-ACCT","accountHolder":"SYN-HOLDER","channelServicer":"SYN-PROVIDER","settlementCounterparty":"SYN-COUNTERPARTY","contract":"SYN-CONTRACT","responsibilityBasis":"SYN-RESOLUTION"}}`,
		"identity in body":   `{"tenant":"SYN-TENANT-02","transaction":"SYN-LT-1","parcels":["SYN-PARCEL-1"],` + labelEstablishmentBasis + `}`,
	} {
		if status, code := labelPost(t, endpoint, "token", body); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
			t.Fatalf("%s: %d %s，want 400 MALFORMED_REQUEST", name, status, code)
		}
	}
	if len(recorder.establishments) != 1 {
		t.Fatal("坏报文到达了编排")
	}

	missing := shipmenthttp.NewEstablishLabelTransactionEndpoint(decisionIntakeWithParcels(t, decisionAuthenticator{}, decisionTargets{}, parcelTargets{missing: true}), recorder)
	if status, code := labelPost(t, missing, "token", `{"transaction":"SYN-LT-1","parcels":["SYN-PARCEL-9"],`+labelEstablishmentBasis+`}`); status != http.StatusNotFound || code != "SHIPMENT_REQUEST_NOT_VISIBLE" {
		t.Fatalf("包裹查不到 = %d %s，want 404 SHIPMENT_REQUEST_NOT_VISIBLE", status, code)
	}
	if status, code := labelPost(t, endpoint, "", body); status != http.StatusUnauthorized || code != "OPERATOR_CREDENTIAL_REJECTED" {
		t.Fatalf("无令牌 = %d %s", status, code)
	}
}

// Covers: 录入渠道结果口按录入渠道结果这一种决定认证（与经办分开）；原件必带；观察时刻必带且不得晚于现在；逐件结果译成领域的
// 结果规格；后续动作口的种类与时刻同一套门。
func TestManualChannelResultEntryRequiresTheOriginalAndAPastInstant(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	recorder := &labelOperatorRecorder{}
	intake := decisionIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	now := func() time.Time { return time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC) }
	record := shipmenthttp.NewRecordLabelChannelResultEndpoint(intake, recorder, now)

	good := `{"transaction":"SYN-LT-1","outcome":"PARTIALLY_SUCCEEDED","observedAt":"2026-12-01T09:00:00Z","original":"SYN-MAIL-1",` +
		`"parcels":[{"parcel":"SYN-PARCEL-1","accepted":true,"identifier":"SYN-LABEL-1"},{"parcel":"SYN-PARCEL-2","accepted":false,"reason":"SYN-REASON-ADDRESS"}]}`
	labelPost(t, record, "token", good)
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionLabelChannelResultEntry {
		t.Fatalf("asked = %v", asked)
	}
	if len(recorder.results) != 1 {
		t.Fatalf("到达编排 %d 次", len(recorder.results))
	}
	command := recorder.results[0]
	if command.Result.Outcome.String() != "PARTIALLY_SUCCEEDED" || len(command.Result.ParcelResults) != 2 ||
		!command.Result.ParcelResults[0].Accepted || command.Result.ParcelResults[0].Identifier.String() != "SYN-LABEL-1" ||
		command.Result.ParcelResults[1].Accepted || command.Result.ParcelResults[1].Reason.String() != "SYN-REASON-ADDRESS" ||
		!command.Result.ObservedAt.Equal(time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)) ||
		command.Entry.Original != "SYN-MAIL-1" || command.Entry.EnteredBy != "OPERATOR/"+decisionOperator {
		t.Fatalf("command = %+v", command)
	}

	for name, body := range map[string]string{
		"no original":     strings.Replace(good, `"original":"SYN-MAIL-1",`, `"original":"  ",`, 1),
		"future observed": strings.Replace(good, "2026-12-01T09:00:00Z", "2026-12-01T11:00:00Z", 1),
		"no observed":     strings.Replace(good, `"observedAt":"2026-12-01T09:00:00Z",`, "", 1),
		"unknown outcome": strings.Replace(good, "PARTIALLY_SUCCEEDED", "SUBMITTED_TO_CHANNEL", 1),
	} {
		if status, code := labelPost(t, record, "token", body); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
			t.Fatalf("%s: %d %s，want 400 MALFORMED_REQUEST", name, status, code)
		}
	}
	if len(recorder.results) != 1 {
		t.Fatal("坏报文到达了编排")
	}

	followUp := shipmenthttp.NewAppendLabelFollowUpActionEndpoint(intake, recorder, now)
	labelPost(t, followUp, "token", `{"transaction":"SYN-LT-1","kind":"CHANNEL_REFUND","reason":"SYN-REASON-REFUND","occurredAt":"2026-12-01T09:30:00Z"}`)
	if len(recorder.followUps) != 1 || recorder.followUps[0].Kind.String() != "CHANNEL_REFUND" || len(recorder.followUps[0].Parcels) != 0 {
		t.Fatalf("followUps = %+v", recorder.followUps)
	}
	if status, code := labelPost(t, followUp, "token", `{"transaction":"SYN-LT-1","kind":"REPRINT","reason":"SYN-REASON","occurredAt":"2026-12-01T09:30:00Z"}`); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
		t.Fatalf("未知动作种类 = %d %s", status, code)
	}
}

// Covers: 择优建立口把范围、映射、时点与第一件覆盖包裹所属的委托装进择优查询；择优或翻译停下按段标答 503。
func TestSelectedLabelEstablishmentBuildsTheSelectionQueryAndMapsStops(t *testing.T) {
	recorder := &labelOperatorRecorder{}
	intake := decisionIntake(t, decisionAuthenticator{}, decisionTargets{})
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	endpoint := shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intake, recorder, func() time.Time { return at })

	status, code := labelPost(t, endpoint, "token", `{"transaction":"SYN-LT-2","parcels":["SYN-PARCEL-1"],"scope":"SYN-SCOPE","mapping":"SYN-MAPPING"}`)
	if status != http.StatusServiceUnavailable || code != "CHANNEL_BASIS_TRANSLATION_STOPPED" {
		t.Fatalf("status = %d %s，want 503 CHANNEL_BASIS_TRANSLATION_STOPPED", status, code)
	}
	if len(recorder.selected) != 1 {
		t.Fatalf("到达编排 %d 次", len(recorder.selected))
	}
	query := recorder.selected[0].Selection
	if query.Scope.String() != "SYN-SCOPE" || query.Mapping.String() != "SYN-MAPPING" || !query.At.Equal(at) ||
		query.Parcel.String() != "SYN-PARCEL-1" || query.Shipment.TenantID().String() != decisionTenant || query.Tenant.String() != decisionTenant {
		t.Fatalf("query = %+v", query)
	}
	if status, code := labelPost(t, endpoint, "token", `{"transaction":"SYN-LT-2","parcels":["SYN-PARCEL-1"],"mapping":"SYN-MAPPING"}`); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
		t.Fatalf("缺范围 = %d %s", status, code)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——翻译停在具名的一格时，503 带上停因码，管理台据它说去哪里改；
// 依赖故障那样没有具名格的停下不带这一键，不拿空串冒充一格。
func TestATranslationStopNamesTheStoppedCellInTheAnswer(t *testing.T) {
	recorder := &labelOperatorRecorder{selectedErr: fmt.Errorf("%w: %w", application.ErrChannelBasisTranslationStopped,
		fmt.Errorf("select supplier agreement: %w", ports.NewChannelBasisStop("AGREEMENT_NO_VERSION_IN_FORCE", "synthetic stop")))}
	intake := decisionIntake(t, decisionAuthenticator{}, decisionTargets{})
	endpoint := shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intake, recorder, func() time.Time { return time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC) })
	answer := func() (int, map[string]any) {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"transaction":"SYN-LT-3","parcels":["SYN-PARCEL-1"],"scope":"SYN-SCOPE","mapping":"SYN-MAPPING"}`))
		request.Header.Set("Authorization", "Bearer token")
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, request)
		var body struct {
			Error map[string]any `json:"error"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatalf("答复不是 JSON：%v", err)
		}
		return response.Code, body.Error
	}
	if status, problem := answer(); status != http.StatusServiceUnavailable || problem["code"] != "CHANNEL_BASIS_TRANSLATION_STOPPED" || problem["reason"] != "AGREEMENT_NO_VERSION_IN_FORCE" {
		t.Fatalf("具名的停下：%d %v", status, problem)
	}
	recorder.selectedErr = fmt.Errorf("%w: load supplier agreement: synthetic outage", application.ErrChannelBasisTranslationStopped)
	if status, problem := answer(); status != http.StatusServiceUnavailable || problem["code"] != "CHANNEL_BASIS_TRANSLATION_STOPPED" {
		t.Fatalf("没有具名格的停下：%d %v", status, problem)
	} else if _, present := problem["reason"]; present {
		t.Fatalf("没有具名格的停下带了停因码：%v", problem)
	}
}
