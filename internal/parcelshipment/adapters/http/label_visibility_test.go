package shipmenthttp_test

import (
	"context"
	"encoding/json"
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

// 本文件证面单经办与面单这一族的读口按件看客户可见范围（ADR-0385）。合成数据，只记 `S`。

// labelOwners 造一批「包裹=客户账户」；账户给空串即这件包裹没有所属的委托。
func labelOwners(t *testing.T, pairs ...string) []ports.LabelParcelOwner {
	t.Helper()
	owners := make([]ports.LabelParcelOwner, 0, len(pairs))
	for _, pair := range pairs {
		parcel, account, _ := strings.Cut(pair, "=")
		owner := ports.LabelParcelOwner{Parcel: mustValue(t, domain.NewDeclaredParcelID, parcel)}
		if account != "" {
			owner.Account, owner.Owned = mustValue(t, domain.NewCustomerAccountID, account), true
		}
		owners = append(owners, owner)
	}
	return owners
}

func labelDecisionRequest(body string) *http.Request {
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer token")
	return request
}

// Covers: 面单经办各步按件看操作者的客户可见范围——这一步动到的件全看得见才译出命令：指名整笔交易或整张清单的步要每一件都
// 看得见，点了件的步只看点到的那几件；交易或清单不在、点到的件不在其中、件没有所属的委托，与看不见同答不可见。
func TestLabelOperationsOnlyActOnParcelsTheOperatorSees(t *testing.T) {
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	const (
		step       = `{"transaction":"SYN-LT-1"}`
		result     = `{"transaction":"SYN-LT-1","outcome":"SUCCEEDED","observedAt":"2026-12-01T09:00:00Z","original":"SYN-MAIL-1","parcels":[{"parcel":"SYN-PARCEL-1","accepted":true,"identifier":"SYN-LABEL-1"}]}`
		followUp   = `{"transaction":"SYN-LT-1","kind":"CHANNEL_REFUND","parcels":%s,"reason":"SYN-REASON","occurredAt":"2026-12-01T09:30:00Z"}`
		attachment = `{"transaction":"SYN-LT-1","role":"LABEL","format":"pdf","granularity":"PER_PARCEL","parcels":%s,"observedAt":"2026-12-01T09:00:00Z","original":"SYN-ORDER-7","body":"JVBERi0xLjQK"}`
		void       = `{"transaction":"SYN-LT-1","parcel":"%s","reason":"SYN-REASON"}`
		manifest   = `{"manifest":"SYN-MF-1"}`
		settled    = `{"manifest":"SYN-MF-1","accepted":true,"channelReference":"SYN-SCAN-1","observedAt":"2026-12-01T09:00:00Z","original":"SYN-RECEIPT-1"}`
		establish  = `{"manifest":"SYN-MF-1","channelAccount":"SYN-ACCT","labels":[{"transaction":"SYN-LT-1","parcel":"SYN-PARCEL-1"},{"transaction":"SYN-LT-2","parcel":"SYN-PARCEL-2"}],"handoverDate":"2026-12-01","entryPostalCode":"10001"}`
	)
	fill := func(template, value string) string { return strings.Replace(template, "%s", value, 1) }
	own := []string{"SYN-PARCEL-1=SYN-ACCOUNT-01", "SYN-PARCEL-2=SYN-ACCOUNT-01"}
	mixed := []string{"SYN-PARCEL-1=SYN-ACCOUNT-01", "SYN-PARCEL-2=SYN-ACCOUNT-02"}
	unowned := []string{"SYN-PARCEL-1=SYN-ACCOUNT-01", "SYN-PARCEL-2="}

	steps := map[string]func(*shipmenthttp.OperatorDecisionIntake, string) error{
		"提交渠道": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelSubmission(t.Context(), labelDecisionRequest(body))
			return err
		},
		"结果不确定": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelResultUncertainty(t.Context(), labelDecisionRequest(body))
			return err
		},
		"发往渠道": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelChannelDispatch(t.Context(), labelDecisionRequest(body))
			return err
		},
		"查渠道结果": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelChannelSettlement(t.Context(), labelDecisionRequest(body))
			return err
		},
		"录入渠道结果": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelChannelResult(t.Context(), labelDecisionRequest(body), now)
			return err
		},
		"后续动作": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelFollowUpAction(t.Context(), labelDecisionRequest(body), now)
			return err
		},
		"上传面单文件": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelDocumentAttachment(t.Context(), labelDecisionRequest(body), now)
			return err
		},
		"渠道作废": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelChannelVoid(t.Context(), labelDecisionRequest(body))
			return err
		},
		"清单发往渠道": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelManifestDispatch(t.Context(), labelDecisionRequest(body))
			return err
		},
		"清单录入结果": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelManifestResult(t.Context(), labelDecisionRequest(body), now)
			return err
		},
		"建立清单": func(intake *shipmenthttp.OperatorDecisionIntake, body string) error {
			_, err := intake.IntakeLabelManifestEstablishment(t.Context(), labelDecisionRequest(body))
			return err
		},
	}
	for _, probe := range []struct {
		step, body string
		owners     []string
		seen       bool
		asked      string
	}{
		{"提交渠道", step, own, true, "SYN-TENANT-01|transaction|SYN-LT-1"},
		{"提交渠道", step, mixed, false, ""},
		{"提交渠道", step, unowned, false, ""},
		{"提交渠道", step, nil, false, ""},
		{"结果不确定", step, own, true, ""},
		{"结果不确定", step, mixed, false, ""},
		{"发往渠道", step, own, true, ""},
		{"发往渠道", step, mixed, false, ""},
		{"查渠道结果", step, own, true, ""},
		{"查渠道结果", step, mixed, false, ""},
		// 渠道结果定的是整笔：逐件结果只点了看得见的那件也不行。
		{"录入渠道结果", result, own, true, ""},
		{"录入渠道结果", result, mixed, false, ""},
		// 点了件的步只看点到的那几件。
		{"后续动作", fill(followUp, `["SYN-PARCEL-1"]`), mixed, true, ""},
		{"后续动作", fill(followUp, `["SYN-PARCEL-2"]`), mixed, false, ""},
		{"后续动作", fill(followUp, `[]`), mixed, false, ""},
		{"后续动作", fill(followUp, `[]`), own, true, ""},
		{"后续动作", fill(followUp, `["SYN-PARCEL-9"]`), own, false, ""},
		{"上传面单文件", fill(attachment, `["SYN-PARCEL-1"]`), mixed, true, ""},
		{"上传面单文件", fill(attachment, `["SYN-PARCEL-2"]`), mixed, false, ""},
		{"渠道作废", fill(void, "SYN-PARCEL-1"), mixed, true, ""},
		{"渠道作废", fill(void, "SYN-PARCEL-2"), mixed, false, ""},
		{"渠道作废", fill(void, "SYN-PARCEL-9"), mixed, false, ""},
		{"渠道作废", fill(void, "SYN-PARCEL-1"), nil, false, ""},
		{"清单发往渠道", manifest, own, true, "SYN-TENANT-01|manifest|SYN-MF-1"},
		{"清单发往渠道", manifest, mixed, false, ""},
		{"清单发往渠道", manifest, nil, false, ""},
		{"清单录入结果", settled, own, true, ""},
		{"清单录入结果", settled, mixed, false, ""},
		{"建立清单", establish, own, true, "SYN-TENANT-01|parcels|SYN-PARCEL-1|SYN-PARCEL-2"},
		{"建立清单", establish, mixed, false, ""},
		{"建立清单", establish, unowned, false, ""},
	} {
		var asked []string
		restricted := decisionIntakeWithParcels(t, decisionAuthenticator{sees: []string{"SYN-ACCOUNT-01"}}, decisionTargets{},
			parcelTargets{owners: labelOwners(t, probe.owners...), labelAsks: &asked})
		err := steps[probe.step](restricted, probe.body)
		if probe.seen && err != nil {
			t.Errorf("%s·%v：%v，want 译出命令", probe.step, probe.owners, err)
		}
		if !probe.seen && !errors.Is(err, shipmenthttp.ErrShipmentRequestNotVisible) {
			t.Errorf("%s·%v：%v，want 不可见", probe.step, probe.owners, err)
		}
		if probe.asked != "" && strings.Join(asked, ";") != probe.asked {
			t.Errorf("%s：问的是 %v，want %s", probe.step, asked, probe.asked)
		}
	}

	// 看得见全部客户的人不查：他没有看不见的件，交易或清单在不在由编排答。寻址读口坏了也不碍他的事。
	for name, body := range map[string]string{
		"提交渠道": step, "录入渠道结果": result, "后续动作": fill(followUp, `[]`), "渠道作废": fill(void, "SYN-PARCEL-9"),
		"清单发往渠道": manifest, "清单录入结果": settled, "建立清单": establish,
	} {
		var asked []string
		everything := decisionIntakeWithParcels(t, decisionAuthenticator{}, decisionTargets{},
			parcelTargets{ownersErr: errors.New("读不动"), labelAsks: &asked})
		if err := steps[name](everything, body); err != nil || len(asked) != 0 {
			t.Errorf("看得见全部的人·%s：%v，问了 %v，want 译出命令且不查", name, err, asked)
		}
	}

	// 只看得见一部分客户的人，寻址读口读不动是依赖故障，不折成不可见。
	broken := decisionIntakeWithParcels(t, decisionAuthenticator{sees: []string{"SYN-ACCOUNT-01"}}, decisionTargets{},
		parcelTargets{ownersErr: errors.New("读不动")})
	for _, name := range []string{"提交渠道", "清单发往渠道", "建立清单"} {
		body := map[string]string{"提交渠道": step, "清单发往渠道": manifest, "建立清单": establish}[name]
		if err := steps[name](broken, body); err == nil || errors.Is(err, shipmenthttp.ErrShipmentRequestNotVisible) {
			t.Errorf("读不动·%s：%v，want 依赖故障", name, err)
		}
	}
}

// Covers: 建立面单交易逐件按操作者的客户可见范围核覆盖包裹，看不见的件与查不到同答 404；指名的原交易要整笔看得见。
func TestLabelEstablishmentOnlyCoversParcelsTheOperatorSees(t *testing.T) {
	recorder := &labelOperatorRecorder{}
	body := `{"transaction":"SYN-LT-2","parcels":["SYN-PARCEL-1"],` + labelEstablishmentBasis + `}`
	replacing := `{"transaction":"SYN-LT-2","parcels":["SYN-PARCEL-1"],"priorTransaction":"SYN-LT-1","priorLink":"RETRY",` + labelEstablishmentBasis + `}`

	// parcelTargets 查得到的包裹都落在 SYN-ACCOUNT-01 名下。
	unseeing := shipmenthttp.NewEstablishLabelTransactionEndpoint(
		decisionIntakeWithParcels(t, decisionAuthenticator{sees: []string{"SYN-ACCOUNT-02"}}, decisionTargets{}, parcelTargets{}), recorder)
	if status, code := labelPost(t, unseeing, "token", body); status != http.StatusNotFound || code != "SHIPMENT_REQUEST_NOT_VISIBLE" {
		t.Fatalf("覆盖看不见的件 = %d %s，want 404 SHIPMENT_REQUEST_NOT_VISIBLE", status, code)
	}
	seeing := func(owners ...string) http.Handler {
		return shipmenthttp.NewEstablishLabelTransactionEndpoint(decisionIntakeWithParcels(t, decisionAuthenticator{sees: []string{"SYN-ACCOUNT-01"}},
			decisionTargets{}, parcelTargets{owners: labelOwners(t, owners...)}), recorder)
	}
	// 记录用的编排替身不给结果名，到达它的请求答 500 UNNAMED_OUTCOME；到没到看它记下的命令数。
	if status, code := labelPost(t, seeing(), "token", body); len(recorder.establishments) != 1 {
		t.Fatalf("覆盖看得见的件 = %d %s，want 到达编排", status, code)
	}
	if status, code := labelPost(t, seeing("SYN-PARCEL-1=SYN-ACCOUNT-01", "SYN-PARCEL-2=SYN-ACCOUNT-02"), "token", replacing); status != http.StatusNotFound || code != "SHIPMENT_REQUEST_NOT_VISIBLE" {
		t.Fatalf("原交易里有看不见的件 = %d %s，want 404 SHIPMENT_REQUEST_NOT_VISIBLE", status, code)
	}
	if len(recorder.establishments) != 1 {
		t.Fatalf("原交易里有看不见的件却到达了编排（%d 次）", len(recorder.establishments))
	}
	if status, code := labelPost(t, seeing("SYN-PARCEL-1=SYN-ACCOUNT-01"), "token", replacing); len(recorder.establishments) != 2 {
		t.Fatalf("原交易整笔看得见 = %d %s，want 到达编排", status, code)
	}
}

type labelManifestsReaderDouble struct {
	listings []ports.LabelManifestListing
	scope    domain.ShipmentReadScope
}

func (double *labelManifestsReaderDouble) List(_ context.Context, scope domain.ShipmentReadScope, _ int) ([]ports.LabelManifestListing, error) {
	double.scope = scope
	return double.listings, nil
}

type labelDocumentGateDouble struct {
	visible bool
	scope   domain.ShipmentReadScope
}

func (double *labelDocumentGateDouble) LabelDocumentVisible(_ context.Context, scope domain.ShipmentReadScope, _ domain.LabelDocumentDigest) (bool, error) {
	double.scope = scope
	return double.visible, nil
}

type labelDocumentReaderDouble struct{ read bool }

func (double *labelDocumentReaderDouble) FindLabelDocument(context.Context, domain.TenantID, domain.LabelDocumentDigest) (ports.LabelDocumentBody, bool, error) {
	double.read = true
	format, err := domain.NewLabelDocumentFormat("PDF")
	return ports.LabelDocumentBody{Format: format, MediaType: "application/pdf", Bytes: []byte("%PDF")}, err == nil, err
}

// Covers: 清单查看口把读作用域原样交给读面，一行只带读的人看得见的那些件；清单上还有他看不见的件时不带清单文件那两格。
// 面单文件下载口先问给不给：不给与本体不在同答 404，且不去读本体。
func TestLabelManifestAndDocumentReadsFollowTheReadScope(t *testing.T) {
	restricted := &labelTransactionIntakeDouble{scope: seeingCustomerScope(t, "TENANT-1", "ACCOUNT-1"), limit: 50}

	digest, err := domain.DigestLabelDocumentBody([]byte("%PDF-SYN"))
	if err != nil {
		t.Fatal(err)
	}
	mine := mustLabelManifestEntry(t, "SYN-LT-1", "SYN-PARCEL-1", "CH-1")
	theirs := mustLabelManifestEntry(t, "SYN-LT-2", "SYN-PARCEL-2", "CH-2")
	settledManifest := mustSettledLabelManifest(t, digest, mine, theirs)
	reader := &labelManifestsReaderDouble{listings: []ports.LabelManifestListing{
		{Manifest: settledManifest, Visible: []domain.LabelManifestEntry{mine}, Partial: true},
		{Manifest: settledManifest, Visible: []domain.LabelManifestEntry{mine, theirs}},
	}}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/label-manifests", nil)
	request.Header.Set("Authorization", "Bearer token")
	shipmenthttp.NewQueryLabelManifestsEndpoint(restricted, reader).ServeHTTP(response, request)
	var listed struct {
		Rows []struct {
			Entries        []struct{ Parcel string } `json:"entries"`
			DocumentDigest string                    `json:"documentDigest"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil || response.Code != http.StatusOK || len(listed.Rows) != 2 {
		t.Fatalf("查看 = %d %s（%v）", response.Code, response.Body.String(), err)
	}
	if accounts, narrowed := reader.scope.RestrictedAccounts(); !narrowed || len(accounts) != 1 || accounts[0].String() != "ACCOUNT-1" {
		t.Fatalf("读面拿到的作用域 = %v（收窄 %v），want 只看得见 ACCOUNT-1", accounts, narrowed)
	}
	if partial := listed.Rows[0]; len(partial.Entries) != 1 || partial.Entries[0].Parcel != "SYN-PARCEL-1" || partial.DocumentDigest != "" {
		t.Fatalf("没看全的那一张 = %+v，want 只带 SYN-PARCEL-1、不带清单文件", partial)
	}
	if whole := listed.Rows[1]; len(whole.Entries) != 2 || whole.DocumentDigest != digest.String() {
		t.Fatalf("看全的那一张 = %+v，want 两件、带清单文件", whole)
	}

	for name, probe := range map[string]struct {
		visible bool
		status  int
		read    bool
	}{"给": {true, http.StatusOK, true}, "不给": {false, http.StatusNotFound, false}} {
		gate, bodies := &labelDocumentGateDouble{visible: probe.visible}, &labelDocumentReaderDouble{}
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/label-documents?digest="+digest.String(), nil)
		request.Header.Set("Authorization", "Bearer token")
		shipmenthttp.NewReadLabelDocumentEndpoint(restricted, bodies, gate).ServeHTTP(response, request)
		if response.Code != probe.status || bodies.read != probe.read {
			t.Errorf("%s：%d（读了本体 %v），want %d（读本体 %v）", name, response.Code, bodies.read, probe.status, probe.read)
		}
		if accounts, narrowed := gate.scope.RestrictedAccounts(); !narrowed || len(accounts) != 1 {
			t.Errorf("%s：门拿到的作用域 = %v（收窄 %v）", name, accounts, narrowed)
		}
		if !probe.visible && !strings.Contains(response.Body.String(), "LABEL_DOCUMENT_NOT_FOUND") {
			t.Errorf("不给 = %s，want 与本体不在同答 LABEL_DOCUMENT_NOT_FOUND", response.Body.String())
		}
	}
}

func seeingCustomerScope(t *testing.T, tenant string, accounts ...string) domain.ShipmentReadScope {
	t.Helper()
	reference, err := domain.NewQueryScopeReference("test-seeing-customers")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewOperatorCustomerVisibilityScope(reference, mustValue(t, domain.NewTenantID, tenant), false, accounts)
	if err != nil {
		t.Fatal(err)
	}
	return scope
}

func mustLabelManifestEntry(t *testing.T, transaction, parcel, identifier string) domain.LabelManifestEntry {
	t.Helper()
	entry, err := domain.NewLabelManifestEntry(mustValue(t, domain.NewLabelTransactionID, transaction),
		mustValue(t, domain.NewDeclaredParcelID, parcel), mustValue(t, domain.NewChannelParcelIdentifier, identifier))
	if err != nil {
		t.Fatal(err)
	}
	return entry
}

// mustSettledLabelManifest 造一张已受理的清单，定局带回清单文件的摘要。
func mustSettledLabelManifest(t *testing.T, digest domain.LabelDocumentDigest, entries ...domain.LabelManifestEntry) domain.LabelManifest {
	t.Helper()
	establishedAt := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	manifest, err := domain.EstablishLabelManifest(domain.EstablishLabelManifestSpec{
		Tenant: mustValue(t, domain.NewTenantID, "TENANT-1"), ID: mustValue(t, domain.NewLabelManifestID, "SYN-MF-1"),
		ChannelAccount:  mustValue(t, domain.NewChannelAccountReference, "SYN-ACCT"),
		ServiceProvider: mustValue(t, domain.NewChannelServiceProviderReference, "SYN-PROVIDER"),
		Entries:         entries, HandoverDate: "2026-12-01", EntryPostalCode: "10001",
		Origin:        domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"},
		EstablishedAt: establishedAt,
	})
	if err != nil {
		t.Fatalf("建立清单：%v", err)
	}
	submitted, err := manifest.SubmitToChannel(establishedAt.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	accepted, err := submitted.Accept(domain.LabelManifestSettlement{
		Reference: mustValue(t, domain.NewLabelManifestChannelReference, "SYN-SCAN-1"), DocumentDigest: digest,
		DocumentFormat: mustValue(t, domain.NewLabelDocumentFormat, "PDF"), EnteredBy: "SYN-OPERATOR", Original: "SYN-RECEIPT-1",
		SettledAt: establishedAt.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	return accepted
}
