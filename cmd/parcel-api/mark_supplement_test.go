package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	noports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 本文件对真实 PostgreSQL 16 证补录货物上的号码经生产装配（node-operations「补录货物上的号码」）：录错的号认不出，补录货上的号之后
// 按补录的号识别；补录的号仍认不出也留在册上，日后这个号的关联形成时门铃找得到那一件；不是补录对象的几格照答法不追加。夹具全为
// 合成（S 级）。

const supplementRecorder = "https://id.syn.example#SYN-CLERK"

// fixedTenantSupplementIntake 是只认请求体、租户取合成租户、补录人取合成操作者的 Intake：命令口的认证另有用例，这里证的是编排与答复。
type fixedTenantSupplementIntake struct{}

func (fixedTenantSupplementIntake) IntakeMarkSupplement(_ context.Context, request *http.Request) (nodeopsapp.SupplementMarkCommand, error) {
	var body struct {
		JudgmentVersion string `json:"judgmentVersion"`
		Mark            string `json:"mark"`
		Basis           string `json:"basis"`
	}
	if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
		return nodeopsapp.SupplementMarkCommand{}, err
	}
	version, err := nodomain.NewIntakeResultVersion(body.JudgmentVersion)
	if err != nil {
		return nodeopsapp.SupplementMarkCommand{}, err
	}
	tenant, err := nodomain.NewTenantID("SYN-TENANT-1")
	return nodeopsapp.SupplementMarkCommand{
		TenantID: tenant, Version: version, Mark: body.Mark, RecordedBy: supplementRecorder, Basis: body.Basis,
	}, err
}

func supplementEndpoint(t *testing.T, db *bentopg.DB) http.Handler {
	t.Helper()
	supplement, err := buildMarkSupplementOrchestration(db)
	if err != nil {
		t.Fatalf("装配补录编排：%v", err)
	}
	return nodeopshttp.NewSupplementMarkEndpoint(fixedTenantSupplementIntake{}, supplement)
}

func postMarkSupplement(t *testing.T, endpoint http.Handler, version nodomain.IntakeResultVersion, mark, basis string) (int, map[string]any) {
	t.Helper()
	payload, err := json.Marshal(map[string]string{"judgmentVersion": version.String(), "mark": mark, "basis": basis})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/node-operations/mark-supplements", strings.NewReader(string(payload))))
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%v（%s）", err, response.Body.String())
	}
	return response.Code, body
}

func supplementedMarkOf(body map[string]any) any {
	supplement, _ := body["markSupplement"].(map[string]any)
	return supplement["mark"]
}

func readSupplementVersion(t *testing.T, db *bentopg.DB, pending noports.ReceptionRecord) noports.ReceptionRecord {
	t.Helper()
	receptions, err := nopostgres.NewReceptions(db)
	if err != nil {
		t.Fatalf("构造收寄库：%v", err)
	}
	record, found, err := receptions.FindByKey(t.Context(), noports.ReceptionKey{
		TenantID: pending.Key.TenantID, SourceID: "MARK-SUPPLEMENT/" + pending.JudgmentVersion.String(),
	})
	if err != nil || !found {
		t.Fatalf("补录版没落在派生键上：found %v err %v", found, err)
	}
	return record
}

// Covers: 补录货物上的号码的主路——客户包裹件号已随委托接受入册、送站带着那个客户账户的预报，网点却录成了一个认不出的号，落成零候选
// 的待识别；补录货上的客户包裹件号（两端带空白）之后答 201 INTAKE_FORMED：追加的那一版落在派生键上，前版是原待识别，关联那件包裹，
// 业务时间沿用原收寄时刻，来源里原样扫到的号照留、补录的号去空白后与补录人、所凭依据另记；原待识别那一行一字不改；收寄意图恰一封。
// 同一版照同一个号再补录答 200 EXISTING_RESULT，换一个号答 200 SUPPLEMENT_CONFLICT 并带先补录的那个号，两次都不追加、不交意图。
func TestTheWiredMarkSupplementIdentifiesAMisenteredUnit(t *testing.T) {
	db, pool := identityRecheckDB(t)
	reception, err := buildReceptionOrchestration(db)
	if err != nil {
		t.Fatalf("装配收寄编排：%v", err)
	}
	acceptSubmitted(t, db, submitWithCustomerParcelNumber(t, db, "SYN-CUSTOMER-PARCEL-SUP"))
	basis := preAdviseOnRealDatabase(t, db, "SYN-CUSTOMER-1", "SYN-CUSTOMER-PARCEL-SUP")
	pending := receivePendingOnRealAssembly(t, reception, "SYN-DELIVERY-SUP", "SYN-UNIT-SUP", "SYN-WAYBILL-SUP", basis)
	if pending.Kind != noports.RecordPendingIdentification || pending.IdentityConflict || len(pending.Candidates) != 0 {
		t.Fatalf("录错号的收寄 = %+v, want 零候选的待识别", pending)
	}
	endpoint := supplementEndpoint(t, db)

	status, body := postMarkSupplement(t, endpoint, pending.JudgmentVersion, "  SYN-CUSTOMER-PARCEL-SUP\t", "SYN-CALL-LOG-1")
	if status != http.StatusCreated || body["outcome"] != "INTAKE_FORMED" || body["association"] != "syn-parcel-1" ||
		body["supplementedVersion"] != pending.JudgmentVersion.String() || supplementedMarkOf(body) != "SYN-CUSTOMER-PARCEL-SUP" {
		t.Fatalf("补录答 %d %v, want 201 INTAKE_FORMED 关联 syn-parcel-1", status, body)
	}
	formed := readSupplementVersion(t, db, pending)
	association, associated := formed.Intake.Association()
	if formed.Kind != noports.RecordIntakeFormed || !associated || association.String() != "syn-parcel-1" ||
		formed.Predecessor != pending.JudgmentVersion || !formed.Intake.ReceivedAt().Equal(receptionDeliveredAt) ||
		formed.Control.Basis() != pending.Control.Basis() || body["judgmentVersion"] != formed.JudgmentVersion.String() {
		t.Fatalf("补录追加的一版 = %+v", formed)
	}
	if formed.Source.Mark != "SYN-WAYBILL-SUP" || formed.Source.Supplement != (nodomain.MarkSupplement{
		Mark: "SYN-CUSTOMER-PARCEL-SUP", RecordedBy: supplementRecorder, Basis: "SYN-CALL-LOG-1",
	}) {
		t.Fatalf("补录版的来源 = %+v, want 原号照留、补录另记", formed.Source)
	}
	receptions, err := nopostgres.NewReceptions(db)
	if err != nil {
		t.Fatal(err)
	}
	original, _, err := receptions.FindByKey(t.Context(), pending.Key)
	if err != nil || original.Source != pending.Source || original.Source.Supplement.Present() {
		t.Fatalf("原待识别那一行被改了：%+v（err %v）", original.Source, err)
	}
	if n := envelopeCountOfType(t, db, nodeIntakeEnvelopeType); n != 1 {
		t.Fatalf("收寄意图 %d 封, want 1", n)
	}

	rows := countReceptionRows(t, pool)
	status, body = postMarkSupplement(t, endpoint, pending.JudgmentVersion, "SYN-CUSTOMER-PARCEL-SUP", "SYN-CALL-LOG-2")
	if status != http.StatusOK || body["outcome"] != "EXISTING_RESULT" || body["currentVersion"] != formed.JudgmentVersion.String() {
		t.Fatalf("同号重补答 %d %v, want 200 EXISTING_RESULT 指向 %s", status, body, formed.JudgmentVersion)
	}
	status, body = postMarkSupplement(t, endpoint, pending.JudgmentVersion, "SYN-OTHER-NUMBER", "SYN-CALL-LOG-3")
	if status != http.StatusOK || body["outcome"] != "SUPPLEMENT_CONFLICT" || supplementedMarkOf(body) != "SYN-CUSTOMER-PARCEL-SUP" {
		t.Fatalf("换号重补答 %d %v, want 200 SUPPLEMENT_CONFLICT 带先补录的号", status, body)
	}
	if countReceptionRows(t, pool) != rows || envelopeCountOfType(t, db, nodeIntakeEnvelopeType) != 1 {
		t.Fatal("重补追加了判断或交了意图")
	}
}

// Covers: 补录的号此刻仍认不出——照样追加一版「待识别 · 已核对」（答 201 STILL_PENDING_IDENTIFICATION），补录的号留在册上：待识别册
// 按补录的号检索得到那一版，原样扫到的号与补录的号、补录人、所凭依据分开给。按原样扫到的旧号响门铃找不到它；委托接受、这个号的
// 关联形成之后，按补录的号响门铃重核出关联，前版是补录那一版，意图一封。此后对已被接续的补录版再补录答 EXISTING_RESULT、指向
// 当前有效那一版。
func TestASupplementedMarkStaysOnTheRegisterForTheDoorbell(t *testing.T) {
	db, _ := identityRecheckDB(t)
	reception, err := buildReceptionOrchestration(db)
	if err != nil {
		t.Fatalf("装配收寄编排：%v", err)
	}
	basis := preAdviseOnRealDatabase(t, db, "SYN-CUSTOMER-1", "SYN-CUSTOMER-PARCEL-SUP")
	pending := receivePendingOnRealAssembly(t, reception, "SYN-DELIVERY-SUP", "SYN-UNIT-SUP", "SYN-WAYBILL-SUP", basis)
	endpoint := supplementEndpoint(t, db)

	status, body := postMarkSupplement(t, endpoint, pending.JudgmentVersion, "SYN-CUSTOMER-PARCEL-SUP", "SYN-CALL-LOG-1")
	if status != http.StatusCreated || body["outcome"] != "STILL_PENDING_IDENTIFICATION" || body["identityCheck"] != "CHECKED" {
		t.Fatalf("补录答 %d %v, want 201 STILL_PENDING_IDENTIFICATION 已核对", status, body)
	}
	supplemented := readSupplementVersion(t, db, pending)
	if supplemented.Kind != noports.RecordPendingIdentification || supplemented.Predecessor != pending.JudgmentVersion ||
		supplemented.Source.EffectiveMark() != "SYN-CUSTOMER-PARCEL-SUP" {
		t.Fatalf("补录追加的一版 = %+v", supplemented)
	}

	catalogue, err := nopostgres.NewReviewCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	query, err := noports.UnidentifiedItemPages.Decode(url.Values{"q": {"CUSTOMER-PARCEL-SUP"}})
	if err != nil {
		t.Fatal(err)
	}
	listed, err := catalogue.ListUnidentifiedItems(t.Context(), pending.Key.TenantID, customerscope.All(), 10, query)
	if err != nil {
		t.Fatalf("按补录的号检索待识别册：%v", err)
	}
	if len(listed.Rows) != 1 || listed.Rows[0].JudgmentVersion != supplemented.JudgmentVersion.String() ||
		listed.Rows[0].Mark != "SYN-WAYBILL-SUP" || listed.Rows[0].SupplementaryMark != "SYN-CUSTOMER-PARCEL-SUP" ||
		listed.Rows[0].SupplementRecordedBy != supplementRecorder || listed.Rows[0].SupplementBasis != "SYN-CALL-LOG-1" {
		t.Fatalf("按补录的号检索得到 %+v, want 恰补录那一版、原号与补录分开给", listed.Rows)
	}

	if stale := recheckByMarkOnRealAssembly(t, db, "SYN-WAYBILL-SUP"); len(stale) != 0 {
		t.Fatalf("按原样扫到的旧号响门铃重核了 %d 件", len(stale))
	}
	acceptSubmitted(t, db, submitWithCustomerParcelNumber(t, db, "SYN-CUSTOMER-PARCEL-SUP"))
	results := recheckByMarkOnRealAssembly(t, db, "SYN-CUSTOMER-PARCEL-SUP")
	if len(results) != 1 || results[0].Outcome() != nodeopsapp.RecheckIntakeFormed || results[0].Rechecked() != supplemented.JudgmentVersion {
		t.Fatalf("按补录的号响门铃 = %d 件, want 恰一件 INTAKE_FORMED、重核的是补录那一版", len(results))
	}
	formed, _ := results[0].Record()
	if association, associated := formed.Intake.Association(); !associated || association.String() != "syn-parcel-1" ||
		formed.Source.Supplement != supplemented.Source.Supplement {
		t.Fatalf("门铃重核出的一版 = %+v, want 关联 syn-parcel-1、补录照带", formed)
	}
	if n := envelopeCountOfType(t, db, nodeIntakeEnvelopeType); n != 1 {
		t.Fatalf("收寄意图 %d 封, want 1", n)
	}

	status, body = postMarkSupplement(t, endpoint, supplemented.JudgmentVersion, "SYN-ANOTHER-NUMBER", "SYN-CALL-LOG-2")
	if status != http.StatusOK || body["outcome"] != "EXISTING_RESULT" || body["currentVersion"] != formed.JudgmentVersion.String() ||
		body["recordedOutcome"] != "INTAKE_FORMED" {
		t.Fatalf("对已被接续的补录版再补录答 %d %v, want 200 EXISTING_RESULT 指向 %s", status, body, formed.JudgmentVersion)
	}
}

// Covers: 不是补录对象的几格——记一码两物冲突的待识别答 IDENTITY_CONFLICT_RECORDED，来源保全之前的旧行答 SOURCE_NOT_PRESERVED，
// 已形成的收寄答 NOT_PENDING_IDENTIFICATION，都是 200；册上没有的版本答 404，号码只有空白或没写所凭依据答 400，都不带 outcome。
// 几格都不追加、不交意图。
func TestTheWiredMarkSupplementLeavesNonSubjectsAlone(t *testing.T) {
	db, pool := identityRecheckDB(t)
	reception, err := buildReceptionOrchestration(db)
	if err != nil {
		t.Fatalf("装配收寄编排：%v", err)
	}
	acceptSubmitted(t, db, submitWithCustomerParcelNumber(t, db, "SYN-CUSTOMER-PARCEL-SUP"))
	basis := preAdviseOnRealDatabase(t, db, "SYN-CUSTOMER-1", "SYN-CUSTOMER-PARCEL-SUP")
	first := receivePendingOnRealAssembly(t, reception, "SYN-DELIVERY-SUP-A", "SYN-UNIT-SUP-A", "SYN-CUSTOMER-PARCEL-SUP", basis)
	late := receivePendingOnRealAssembly(t, reception, "SYN-DELIVERY-SUP-B", "SYN-UNIT-SUP-B", "SYN-CUSTOMER-PARCEL-SUP", basis)
	if first.Kind != noports.RecordIntakeFormed || late.Kind != noports.RecordPendingIdentification || !late.IdentityConflict {
		t.Fatalf("先到 %v、后到 %+v, want 先到形成、后到记身份冲突", first.Kind, late)
	}
	sourceless := receivePendingOnRealAssembly(t, reception, "SYN-DELIVERY-SUP-OLD", "SYN-UNIT-SUP-OLD", "SYN-BARCODE-SUP-UNKNOWN",
		nodomain.DeliveryScopeBasisReference{})
	if _, err := pool.Exec(t.Context(),
		`UPDATE node_operations.reception SET source_document = NULL WHERE tenant_id = $1 AND source_id = $2`,
		sourceless.Key.TenantID.String(), sourceless.Key.SourceID); err != nil {
		t.Fatalf("把那一行改回来源保全之前的形状：%v", err)
	}

	endpoint := supplementEndpoint(t, db)
	rows := countReceptionRows(t, pool)
	intents := envelopeCountOfType(t, db, nodeIntakeEnvelopeType)
	for name, testCase := range map[string]struct {
		version nodomain.IntakeResultVersion
		outcome string
	}{
		"记身份冲突的待识别": {late.JudgmentVersion, "IDENTITY_CONFLICT_RECORDED"},
		"来源未保全的旧行":  {sourceless.JudgmentVersion, "SOURCE_NOT_PRESERVED"},
		"已形成的收寄":    {first.JudgmentVersion, "NOT_PENDING_IDENTIFICATION"},
	} {
		status, body := postMarkSupplement(t, endpoint, testCase.version, "SYN-TRACK-SUP", "SYN-CALL-LOG-1")
		if status != http.StatusOK || body["outcome"] != testCase.outcome {
			t.Fatalf("%s：答 %d %v, want 200 %s", name, status, body, testCase.outcome)
		}
	}
	for name, testCase := range map[string]struct {
		version     nodomain.IntakeResultVersion
		mark, basis string
		status      int
	}{
		"册上没有的版本": {mustValue(t, nodomain.NewIntakeResultVersion, "SYN-INTAKEV-SUP-ABSENT"), "SYN-TRACK-SUP", "SYN-CALL-LOG-1", http.StatusNotFound},
		"号码只有空白":  {sourceless.JudgmentVersion, " \t", "SYN-CALL-LOG-1", http.StatusBadRequest},
		"没写所凭依据":  {sourceless.JudgmentVersion, "SYN-TRACK-SUP", "", http.StatusBadRequest},
	} {
		status, body := postMarkSupplement(t, endpoint, testCase.version, testCase.mark, testCase.basis)
		if _, carries := body["outcome"]; status != testCase.status || carries {
			t.Fatalf("%s：答 %d %v, want %d 不带 outcome", name, status, body, testCase.status)
		}
	}
	if countReceptionRows(t, pool) != rows || envelopeCountOfType(t, db, nodeIntakeEnvelopeType) != intents {
		t.Fatal("不补录的几格追加了判断或交了意图")
	}
}
