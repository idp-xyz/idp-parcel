package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

var selectionDecidedAtFixture = time.Date(2026, 9, 4, 18, 30, 0, 0, time.UTC)

// channelSelectionIntakeDouble 只交出租户与页大小——本端点的 Intake 接口就只有这些。它不能用委托查阅那个
// Intake 顶替：择优对象是商业范围与产品—渠道映射，不是客户账户，收一个必带账户维的作用域等于在类型上
// 声称会按账户过滤而它不会（与面单交易查阅同一条理由）。
type channelSelectionIntakeDouble struct {
	tenant domain.TenantID
	limit  int
	err    error
}

func (double *channelSelectionIntakeDouble) IntakeChannelSelectionDecisionQuery(
	_ context.Context,
	_ *http.Request,
) (shipmenthttp.ChannelSelectionDecisionQuery, error) {
	if double.err != nil {
		return shipmenthttp.ChannelSelectionDecisionQuery{}, double.err
	}
	return shipmenthttp.ChannelSelectionDecisionQuery{Scope: wholeTenantScope(double.tenant), Limit: double.limit}, nil
}

func channelSelectionIntake(t *testing.T) *channelSelectionIntakeDouble {
	t.Helper()
	return &channelSelectionIntakeDouble{
		tenant: mustValue(t, domain.NewTenantID, "TENANT-1"),
		limit:  50,
	}
}

type channelSelectionReaderDouble struct {
	listed []domain.ChannelSelectionDecision
	found  domain.ChannelSelectionDecision
	has    bool
	err    error

	tenant   domain.TenantID
	scope    domain.ShipmentReadScope
	filter   ports.TiedChannelSelectionFilter
	limit    int
	askedFor domain.ChannelSelectionDecisionID
	parcel   domain.DeclaredParcelID

	rulings    []domain.ChannelTieRuling
	rulingsErr error
	ruledFor   []domain.ChannelSelectionDecisionID

	followUps    []ports.ChannelTieFollowUp
	followUpsErr error
	followedUp   []domain.ChannelSelectionDecisionID
}

func (double *channelSelectionReaderDouble) ListChannelTieRulings(
	_ context.Context,
	_ domain.TenantID,
	decisions []domain.ChannelSelectionDecisionID,
) ([]domain.ChannelTieRuling, error) {
	double.ruledFor = decisions
	return double.rulings, double.rulingsErr
}

func (double *channelSelectionReaderDouble) ListChannelTieFollowUps(
	_ context.Context,
	_ domain.TenantID,
	decisions []domain.ChannelSelectionDecisionID,
) ([]ports.ChannelTieFollowUp, error) {
	double.followedUp = decisions
	return double.followUps, double.followUpsErr
}

func (double *channelSelectionReaderDouble) ListTiedChannelSelectionDecisions(
	_ context.Context,
	scope domain.ShipmentReadScope,
	filter ports.TiedChannelSelectionFilter,
	limit int,
	_ cataloguepage.Query,
) (cataloguepage.Result[domain.ChannelSelectionDecision], error) {
	double.tenant, double.scope, double.filter, double.limit = scope.TenantID(), scope, filter, limit
	if double.err != nil {
		return cataloguepage.Result[domain.ChannelSelectionDecision]{}, double.err
	}
	return cataloguepage.Result[domain.ChannelSelectionDecision]{Rows: double.listed}, nil
}

func (double *channelSelectionReaderDouble) ListChannelSelectionDecisionsOfParcel(
	_ context.Context,
	scope domain.ShipmentReadScope,
	parcel domain.DeclaredParcelID,
	limit int,
) ([]domain.ChannelSelectionDecision, error) {
	double.tenant, double.scope, double.parcel, double.limit = scope.TenantID(), scope, parcel, limit
	return double.listed, double.err
}

func (double *channelSelectionReaderDouble) FindChannelSelectionDecision(
	_ context.Context,
	scope domain.ShipmentReadScope,
	id domain.ChannelSelectionDecisionID,
) (domain.ChannelSelectionDecision, bool, error) {
	double.tenant, double.scope, double.askedFor = scope.TenantID(), scope, id
	if double.err != nil {
		return domain.ChannelSelectionDecision{}, false, double.err
	}
	return double.found, double.has, nil
}

func selectionSubject(t *testing.T, scope, mapping string) domain.ChannelSelectionSubject {
	t.Helper()
	subject, err := domain.NewChannelSelectionSubject(
		mustValue(t, domain.NewCommercialScopeReference, scope),
		mustValue(t, domain.NewProductChannelMappingReference, mapping),
	)
	if err != nil {
		t.Fatalf("造对象引用：%v", err)
	}
	return subject
}

func pricedCandidate(t *testing.T, id, amount, evaluation string) domain.ChannelCandidateCost {
	t.Helper()
	cost, err := domain.PricedChannelCandidate(
		mustValue(t, domain.NewChannelCandidateID, id),
		mustValue(t, domain.NewChannelCostAmount, amount),
		mustValue(t, domain.NewChannelCostCurrency, "SYN"),
	)
	if err != nil {
		t.Fatalf("造已定价候选 %s：%v", id, err)
	}
	if evaluation == "" {
		return cost
	}
	cost, err = cost.WithEvaluation(mustValue(t, domain.NewChannelCostEvaluationReference, evaluation))
	if err != nil {
		t.Fatalf("带评价引用：%v", err)
	}
	return cost
}

func excludedCandidate(t *testing.T, id string, grade domain.ChannelCostUnavailability) domain.ChannelCandidateCost {
	t.Helper()
	cost, err := domain.UnpriceableChannelCandidate(mustValue(t, domain.NewChannelCandidateID, id), grade)
	if err != nil {
		t.Fatalf("造不可计价候选 %s：%v", id, err)
	}
	return cost
}

func decisionOf(t *testing.T, id string, decidedAt time.Time, costs ...domain.ChannelCandidateCost) domain.ChannelSelectionDecision {
	t.Helper()
	return decisionForParcel(t, id, "", decidedAt, costs...)
}

// decisionForParcel 同 decisionOf，另记下是给哪件包裹比的；parcel 给空串即不记。
func decisionForParcel(t *testing.T, id, parcel string, decidedAt time.Time, costs ...domain.ChannelCandidateCost) domain.ChannelSelectionDecision {
	t.Helper()
	spec := domain.ChannelSelectionDecisionSpec{
		ID:            mustValue(t, domain.NewChannelSelectionDecisionID, id),
		Tenant:        mustValue(t, domain.NewTenantID, "TENANT-1"),
		Subject:       selectionSubject(t, "scope-a", "mapping-1"),
		AssembledAsOf: decidedAt.Add(-time.Minute),
		DecidedAt:     decidedAt,
		Costs:         costs,
	}
	if parcel != "" {
		spec.Parcel = mustValue(t, domain.NewDeclaredParcelID, parcel)
	}
	decision, err := domain.FormChannelSelectionDecision(spec)
	if err != nil {
		t.Fatalf("形成决定 %s：%v", id, err)
	}
	return decision
}

// tiedDecision 是一条并列冲突：两家同价并列，一家出局带因由。
func tiedDecision(t *testing.T, id string, decidedAt time.Time) domain.ChannelSelectionDecision {
	t.Helper()
	return decisionOf(t, id, decidedAt,
		pricedCandidate(t, "cand-a", "10.00", "eval-a"),
		pricedCandidate(t, "cand-b", "10.00", ""),
		excludedCandidate(t, "cand-c", domain.ChannelCostRatecardExclusion),
	)
}

func getChannelSelectionDecisions(
	t *testing.T,
	intake shipmenthttp.ChannelSelectionDecisionQueryIntake,
	reader shipmenthttp.ChannelSelectionDecisionsReader,
	method, target string,
) *httptest.ResponseRecorder {
	t.Helper()
	endpoint := shipmenthttp.NewQueryChannelSelectionDecisionsEndpoint(intake, reader)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(method, target, nil))
	return response
}

type channelSelectionDecisionBody struct {
	DecisionID        string `json:"decisionId"`
	Scope             string `json:"scope"`
	Mapping           string `json:"mapping"`
	Parcel            string `json:"parcel"`
	TieStanding       string `json:"tieStanding"`
	Unselected        string `json:"unselectedStanding"`
	EstablishedIn     string `json:"establishedTransaction"`
	ShipmentRequest   string `json:"shipmentRequest"`
	DocumentNumber    string `json:"documentNumber"`
	AssembledAsOf     string `json:"assembledAsOf"`
	Rule              string `json:"rule"`
	DecidedAt         string `json:"decidedAt"`
	Conclusion        string `json:"conclusion"`
	SelectedCandidate string `json:"selectedCandidate"`
	Candidates        []struct {
		Candidate  string `json:"candidate"`
		Evaluation string `json:"evaluation"`
		Outcome    string `json:"outcome"`
		Exclusion  string `json:"exclusion"`
		Cost       *struct {
			Amount   string `json:"amount"`
			Currency string `json:"currency"`
		} `json:"cost"`
	} `json:"candidates"`
	Ruling *struct {
		Candidate string `json:"candidate"`
		Basis     string `json:"basis"`
		RuledBy   string `json:"ruledBy"`
		RuledAt   string `json:"ruledAt"`
	} `json:"ruling"`
}

type channelSelectionListBody struct {
	Outcome   string                         `json:"outcome"`
	Decisions []channelSelectionDecisionBody `json:"decisions"`
}

type channelSelectionDetailBody struct {
	Outcome  string                        `json:"outcome"`
	Decision *channelSelectionDecisionBody `json:"decision"`
}

func decodeInto(t *testing.T, response *httptest.ResponseRecorder, target any) {
	t.Helper()
	if got := response.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", got)
	}
	if err := json.Unmarshal(response.Body.Bytes(), target); err != nil {
		t.Fatalf("decode response %s: %v", response.Body.Bytes(), err)
	}
}

// Covers: 并列冲突列表——视图词 tied 必备；每条决定整份透出（头部 + 逐候选四格、出局因由、评价引用有则带
// 无则缺席、当时比的成本，出局的不带）；读口收到的是（租户，不收窄，limit）。
func TestTiedDecisionsListTransmitsEachDecisionWithItsCandidates(t *testing.T) {
	reader := &channelSelectionReaderDouble{listed: []domain.ChannelSelectionDecision{
		tiedDecision(t, "CSDN-2", selectionDecidedAtFixture.Add(time.Hour)),
		tiedDecision(t, "CSDN-1", selectionDecidedAtFixture),
	}}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader,
		http.MethodGet, "/channel-selection-decisions?view=tied")

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200；body = %s", response.Code, response.Body)
	}
	var body channelSelectionListBody
	decodeInto(t, response, &body)
	if body.Outcome != "TIED_CHANNEL_SELECTION_DECISIONS_LISTED" {
		t.Fatalf("outcome = %q", body.Outcome)
	}
	if len(body.Decisions) != 2 || body.Decisions[0].DecisionID != "CSDN-2" || body.Decisions[1].DecisionID != "CSDN-1" {
		t.Fatalf("应按读口交回的顺序原样透出两条：%+v", body.Decisions)
	}

	first := body.Decisions[0]
	if first.Scope != "scope-a" || first.Mapping != "mapping-1" || first.Rule != "COST_ONLY" || first.Conclusion != "TIED" {
		t.Fatalf("头部透出不对：%+v", first)
	}
	if first.DecidedAt != selectionDecidedAtFixture.Add(time.Hour).Format(time.RFC3339Nano) ||
		first.AssembledAsOf != selectionDecidedAtFixture.Add(59*time.Minute).Format(time.RFC3339Nano) {
		t.Fatalf("两个时刻透出不对：%+v", first)
	}
	if first.SelectedCandidate != "" {
		t.Fatalf("并列冲突没有选中者，却透出了 %q", first.SelectedCandidate)
	}
	if len(first.Candidates) != 3 {
		t.Fatalf("逐候选 %d 条，want 3", len(first.Candidates))
	}
	if first.Candidates[0].Candidate != "cand-a" || first.Candidates[0].Outcome != "TIED" || first.Candidates[0].Evaluation != "eval-a" {
		t.Fatalf("并列且带评价引用的候选透出不对：%+v", first.Candidates[0])
	}
	if first.Candidates[1].Candidate != "cand-b" || first.Candidates[1].Outcome != "TIED" || first.Candidates[1].Evaluation != "" {
		t.Fatalf("并列且无评价引用的候选透出不对：%+v", first.Candidates[1])
	}
	if first.Candidates[2].Candidate != "cand-c" || first.Candidates[2].Outcome != "EXCLUDED" || first.Candidates[2].Exclusion != "RATECARD_EXCLUSION" {
		t.Fatalf("出局候选应带因由：%+v", first.Candidates[2])
	}

	if reader.tenant.String() != "TENANT-1" || reader.limit != 50 {
		t.Fatalf("读口收到的作用域不对：tenant = %s, limit = %d", reader.tenant, reader.limit)
	}
	if _, narrowed := reader.filter.Subject(); narrowed {
		t.Fatal("没给对象参数却收窄了")
	}

	if cost := first.Candidates[0].Cost; cost == nil || cost.Amount != "10.00" || cost.Currency != "SYN" {
		t.Fatalf("参选的候选应带当时比的成本：%+v", first.Candidates[0])
	}
	if first.Candidates[2].Cost != nil {
		t.Fatalf("出局的候选没有成本可带：%+v", first.Candidates[2])
	}
}

// Covers: 按对象收窄要范围与映射同时给——只给一半是说不清对象的请求，拒在传输形状上；两个都给时读口收到
// 收窄后的过滤器。视图词是封闭集：缺席或集外一律 400，「没传就当全部」是隐含默认。
func TestTiedDecisionsListNarrowsBySubjectOnlyWhenBothHalvesAreGiven(t *testing.T) {
	reader := &channelSelectionReaderDouble{}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader,
		http.MethodGet, "/channel-selection-decisions?view=tied&scope=scope-a&mapping=mapping-1")
	if response.Code != http.StatusOK {
		t.Fatalf("收窄 status = %d, want 200；body = %s", response.Code, response.Body)
	}
	subject, narrowed := reader.filter.Subject()
	if !narrowed || subject.Scope().String() != "scope-a" || subject.Mapping().String() != "mapping-1" {
		t.Fatalf("读口应收到收窄对象：%v/%v", subject, narrowed)
	}

	for _, target := range []string{
		"/channel-selection-decisions?view=tied&scope=scope-a",
		"/channel-selection-decisions?view=tied&mapping=mapping-1",
		"/channel-selection-decisions",
		"/channel-selection-decisions?view=all",
		"/channel-selection-decisions?view=TIED",
	} {
		malformed := getChannelSelectionDecisions(t, channelSelectionIntake(t), &channelSelectionReaderDouble{}, http.MethodGet, target)
		if malformed.Code != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want 400", target, malformed.Code)
		}
		if got := problemCode(t, malformed); got != "MALFORMED_REQUEST" {
			t.Fatalf("%s: code = %q", target, got)
		}
		assertNoOutcomeField(t, malformed)
	}
}

// Covers: 没有冲突是答案不是错误——200 + 空数组（ADR-0077 Decision 四），与「接入渠道未配置」（403）在答复上
// 分得开。
func TestNoTiedDecisionsIsAnAnswerNotAnError(t *testing.T) {
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), &channelSelectionReaderDouble{},
		http.MethodGet, "/channel-selection-decisions?view=tied")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", response.Code)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &fields); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if string(fields["decisions"]) != "[]" {
		t.Fatalf("decisions = %s, want []（空数组不是 null）", fields["decisions"])
	}
}

// Covers: 按标识取一条——`decisionId` 在场即走单份分支；整份透出含选中者；找不到答 404 + 单一 code、不带
// outcome（`统一不可见结果`：不存在与属别的租户同答，ADR-0029）；空标识拒在传输形状上。
func TestASingleDecisionIsServedByIdentity(t *testing.T) {
	found := decisionOf(t, "CSDN-9", selectionDecidedAtFixture,
		pricedCandidate(t, "cand-a", "8.00", "eval-a"),
		pricedCandidate(t, "cand-b", "9.00", "eval-b"),
	)
	reader := &channelSelectionReaderDouble{found: found, has: true}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader,
		http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-9")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200；body = %s", response.Code, response.Body)
	}
	var body channelSelectionDetailBody
	decodeInto(t, response, &body)
	if body.Outcome != "CHANNEL_SELECTION_DECISION" || body.Decision == nil {
		t.Fatalf("单份答复不对：%+v", body)
	}
	if body.Decision.DecisionID != "CSDN-9" || body.Decision.Conclusion != "SELECTED" || body.Decision.SelectedCandidate != "cand-a" {
		t.Fatalf("选出唯一者的记录透出不对：%+v", body.Decision)
	}
	if len(body.Decision.Candidates) != 2 || body.Decision.Candidates[0].Outcome != "SELECTED" || body.Decision.Candidates[1].Outcome != "NOT_SELECTED" {
		t.Fatalf("逐候选四格透出不对：%+v", body.Decision.Candidates)
	}
	if reader.askedFor.String() != "CSDN-9" || reader.tenant.String() != "TENANT-1" {
		t.Fatalf("读口收到的键不对：%s / %s", reader.tenant, reader.askedFor)
	}

	missing := getChannelSelectionDecisions(t, channelSelectionIntake(t), &channelSelectionReaderDouble{},
		http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-404")
	if missing.Code != http.StatusNotFound {
		t.Fatalf("找不到 status = %d, want 404", missing.Code)
	}
	if got := problemCode(t, missing); got != "CHANNEL_SELECTION_DECISION_NOT_VISIBLE" {
		t.Fatalf("找不到 code = %q", got)
	}
	assertNoOutcomeField(t, missing)

	blank := getChannelSelectionDecisions(t, channelSelectionIntake(t), &channelSelectionReaderDouble{},
		http.MethodGet, "/channel-selection-decisions?decisionId=%20")
	if blank.Code != http.StatusBadRequest {
		t.Fatalf("空标识 status = %d, want 400", blank.Code)
	}
}

// Covers: ADR-0055 未配置即拒与 ADR-0029 的分格——两条分支在渠道未配置时同答 403，坏选择器、空标识与集外参数也一样
// （ADR-0055 决定三：答复不随请求内容变）；读口答不出答 5xx；非 GET 拒在方法门上。
func TestChannelSelectionDecisionsAnswersSplitByRecoveryAction(t *testing.T) {
	for _, target := range []string{
		"/channel-selection-decisions?view=tied",
		"/channel-selection-decisions?decisionId=CSDN-1",
		"/channel-selection-decisions",
		"/channel-selection-decisions?view=all",
		"/channel-selection-decisions?view=tied&scope=scope-a",
		"/channel-selection-decisions?view=tied&sort=scope",
		"/channel-selection-decisions?decisionId=%20",
	} {
		unconfigured := getChannelSelectionDecisions(t, shipmenthttp.UnconfiguredIntake{},
			&channelSelectionReaderDouble{}, http.MethodGet, target)
		if unconfigured.Code != http.StatusForbidden {
			t.Fatalf("%s 未配置渠道 status = %d, want 403", target, unconfigured.Code)
		}
		if got := problemCode(t, unconfigured); got != "ACCESS_CHANNEL_NOT_CONFIGURED" {
			t.Fatalf("%s 未配置渠道 code = %q", target, got)
		}
		assertNoOutcomeField(t, unconfigured)
	}

	failing := getChannelSelectionDecisions(t, channelSelectionIntake(t),
		&channelSelectionReaderDouble{err: errors.New("库连不上")}, http.MethodGet, "/channel-selection-decisions?view=tied")
	if failing.Code != http.StatusInternalServerError {
		t.Fatalf("读口失败 status = %d, want 500", failing.Code)
	}
	if got := problemCode(t, failing); got != "NO_ANSWER_FORMED" {
		t.Fatalf("读口失败 code = %q", got)
	}
	assertNoOutcomeField(t, failing)

	failingDetail := getChannelSelectionDecisions(t, channelSelectionIntake(t),
		&channelSelectionReaderDouble{err: errors.New("库连不上")}, http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-1")
	if failingDetail.Code != http.StatusInternalServerError || problemCode(t, failingDetail) != "NO_ANSWER_FORMED" {
		t.Fatalf("单份读口失败应答 5xx NO_ANSWER_FORMED 而不是伪装成不可见：%d %s", failingDetail.Code, failingDetail.Body)
	}

	posted := getChannelSelectionDecisions(t, channelSelectionIntake(t),
		&channelSelectionReaderDouble{}, http.MethodPost, "/channel-selection-decisions?view=tied")
	if posted.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", posted.Code)
	}
	if got := posted.Header().Get("Allow"); got != http.MethodGet {
		t.Fatalf("Allow = %q, want GET；本端点只有读", got)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道并列裁决」读面——并列的决定上有裁决的带出裁给了谁、依据、裁的人与时刻，
// 没裁过的那一格缺席；裁决不改结论，也不冒充选中者。读口一次问这一页全部并列的决定；裁决读不回答未形成答案，不把
// 决定当成没裁过交出去。
func TestTiedDecisionsCarryTheirRulings(t *testing.T) {
	ruledDecision := tiedDecision(t, "CSDN-2", selectionDecidedAtFixture.Add(time.Hour))
	ruledAt := selectionDecidedAtFixture.Add(61 * time.Minute)
	ruling, err := domain.RuleChannelTie(ruledDecision, mustValue(t, domain.NewChannelCandidateID, "cand-b"), "SYN-BASIS-CAPACITY", "OPERATOR/SYN-RULER", ruledAt)
	if err != nil {
		t.Fatalf("形成裁决：%v", err)
	}
	reader := &channelSelectionReaderDouble{
		listed:  []domain.ChannelSelectionDecision{tiedDecision(t, "CSDN-3", selectionDecidedAtFixture.Add(2*time.Hour)), ruledDecision},
		rulings: []domain.ChannelTieRuling{ruling},
	}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, "/channel-selection-decisions?view=tied")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200；body = %s", response.Code, response.Body)
	}
	var body channelSelectionListBody
	decodeInto(t, response, &body)
	if len(body.Decisions) != 2 {
		t.Fatalf("两条并列都该在：%+v", body.Decisions)
	}
	unruled, ruled := body.Decisions[0], body.Decisions[1]
	if ruled.Ruling == nil || ruled.Ruling.Candidate != "cand-b" || ruled.Ruling.Basis != "SYN-BASIS-CAPACITY" ||
		ruled.Ruling.RuledBy != "OPERATOR/SYN-RULER" || ruled.Ruling.RuledAt != ruledAt.Format(time.RFC3339Nano) {
		t.Fatalf("裁过的决定应带出裁决：%+v", ruled.Ruling)
	}
	if ruled.Conclusion != "TIED" || ruled.SelectedCandidate != "" {
		t.Fatalf("裁决不改结论、不冒充选中者：%+v", ruled)
	}
	if unruled.Ruling != nil {
		t.Fatalf("没裁过的决定不该带裁决：%+v", unruled.Ruling)
	}
	if len(reader.ruledFor) != 2 || reader.ruledFor[0].String() != "CSDN-3" || reader.ruledFor[1].String() != "CSDN-2" {
		t.Fatalf("应一次问这一页全部并列的决定：%v", reader.ruledFor)
	}

	single := &channelSelectionReaderDouble{found: ruledDecision, has: true, rulings: []domain.ChannelTieRuling{ruling}}
	detail := getChannelSelectionDecisions(t, channelSelectionIntake(t), single, http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-2")
	var detailBody channelSelectionDetailBody
	decodeInto(t, detail, &detailBody)
	if detail.Code != http.StatusOK || detailBody.Decision == nil || detailBody.Decision.Ruling == nil || detailBody.Decision.Ruling.Candidate != "cand-b" {
		t.Fatalf("按标识取一条也带出裁决：%d %s", detail.Code, detail.Body)
	}

	selected := &channelSelectionReaderDouble{
		found: decisionOf(t, "CSDN-9", selectionDecidedAtFixture, pricedCandidate(t, "cand-a", "8.00", "eval-a"), pricedCandidate(t, "cand-b", "9.00", "eval-b")),
		has:   true, rulingsErr: errors.New("不该被问到"),
	}
	unasked := getChannelSelectionDecisions(t, channelSelectionIntake(t), selected, http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-9")
	if unasked.Code != http.StatusOK || selected.ruledFor != nil {
		t.Fatalf("选出唯一者的决定没有可裁的，不去读裁决册：%d %v", unasked.Code, selected.ruledFor)
	}

	for _, target := range []string{"/channel-selection-decisions?view=tied", "/channel-selection-decisions?decisionId=CSDN-2"} {
		failing := getChannelSelectionDecisions(t, channelSelectionIntake(t),
			&channelSelectionReaderDouble{listed: []domain.ChannelSelectionDecision{ruledDecision}, found: ruledDecision, has: true, rulingsErr: errors.New("库连不上")},
			http.MethodGet, target)
		if failing.Code != http.StatusInternalServerError || problemCode(t, failing) != "NO_ANSWER_FORMED" {
			t.Fatalf("%s 裁决读不回应答未形成答案：%d %s", target, failing.Code, failing.Body)
		}
	}
}

// Covers: 视图词封闭两格——awaiting 让读口只留还等人裁的，tied 列全部并列；按对象收窄与它并存。
func TestTheAwaitingViewAsksOnlyForTiesStillAwaited(t *testing.T) {
	for target, awaiting := range map[string]bool{
		"/channel-selection-decisions?view=awaiting":                                 true,
		"/channel-selection-decisions?view=tied":                                     false,
		"/channel-selection-decisions?view=awaiting&scope=scope-a&mapping=mapping-1": true,
	} {
		reader := &channelSelectionReaderDouble{}
		response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, target)
		if response.Code != http.StatusOK || reader.filter.Awaiting() != awaiting {
			t.Fatalf("%s：status = %d，读口收到的只留等人裁 = %v，want %v", target, response.Code, reader.filter.Awaiting(), awaiting)
		}
		if _, narrowed := reader.filter.Subject(); narrowed != strings.Contains(target, "scope=") {
			t.Fatalf("%s：按对象收窄 = %v", target, narrowed)
		}
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道并列裁决」读面上的去向——并列的决定带出比的那件包裹与去向四格之一，已
// 建成交易的另带那笔交易；没在读口交回里的（没记包裹的）判不出。去向按决定标识对回，不按次序。选出唯一者的决定没有
// 去向，也不去问。事实读不回答未形成答案，不把决定当成还等人裁交出去。
func TestTiedDecisionsCarryTheirParcelAndStanding(t *testing.T) {
	tied := func(id, parcel string, after time.Duration) domain.ChannelSelectionDecision {
		return decisionForParcel(t, id, parcel, selectionDecidedAtFixture.Add(after),
			pricedCandidate(t, "cand-a", "10.00", ""), pricedCandidate(t, "cand-b", "10.00", ""))
	}
	idOf := func(id string) domain.ChannelSelectionDecisionID {
		return mustValue(t, domain.NewChannelSelectionDecisionID, id)
	}
	listed := []domain.ChannelSelectionDecision{
		tied("CSDN-4", "DPCL-4", 3*time.Hour), tied("CSDN-3", "DPCL-3", 2*time.Hour), tied("CSDN-2", "DPCL-2", time.Hour), tied("CSDN-1", "", 0),
	}
	reader := &channelSelectionReaderDouble{listed: listed, followUps: []ports.ChannelTieFollowUp{
		{Decision: idOf("CSDN-2"), Superseded: true},
		{Decision: idOf("CSDN-3"), Superseded: true, Established: true, Transaction: mustValue(t, domain.NewLabelTransactionID, "LT-3")},
		{Decision: idOf("CSDN-4")},
	}}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, "/channel-selection-decisions?view=tied")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200；body = %s", response.Code, response.Body)
	}
	var body channelSelectionListBody
	decodeInto(t, response, &body)
	type shown struct{ id, parcel, standing, transaction string }
	var got []shown
	for _, decision := range body.Decisions {
		got = append(got, shown{decision.DecisionID, decision.Parcel, decision.TieStanding, decision.EstablishedIn})
	}
	want := []shown{
		{"CSDN-4", "DPCL-4", "AWAITING", ""},
		{"CSDN-3", "DPCL-3", "ESTABLISHED", "LT-3"},
		{"CSDN-2", "DPCL-2", "SUPERSEDED", ""},
		{"CSDN-1", "", "UNTRACEABLE", ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("包裹与去向 = %+v，want %+v", got, want)
	}
	if len(reader.followedUp) != 4 {
		t.Fatalf("应一次问这一页全部并列的决定：%v", reader.followedUp)
	}

	selected := &channelSelectionReaderDouble{
		found: decisionForParcel(t, "CSDN-9", "DPCL-9", selectionDecidedAtFixture, pricedCandidate(t, "cand-a", "8.00", ""), pricedCandidate(t, "cand-b", "9.00", "")),
		has:   true, followUpsErr: errors.New("不该被问到"),
	}
	single := getChannelSelectionDecisions(t, channelSelectionIntake(t), selected, http.MethodGet, "/channel-selection-decisions?decisionId=CSDN-9")
	var detail channelSelectionDetailBody
	decodeInto(t, single, &detail)
	if single.Code != http.StatusOK || detail.Decision == nil || detail.Decision.Parcel != "DPCL-9" || detail.Decision.TieStanding != "" || selected.followedUp != nil {
		t.Fatalf("选出唯一者的决定带包裹、没有去向、不去问事实：%d %s %v", single.Code, single.Body, selected.followedUp)
	}

	for _, target := range []string{"/channel-selection-decisions?view=awaiting", "/channel-selection-decisions?decisionId=CSDN-4"} {
		failing := getChannelSelectionDecisions(t, channelSelectionIntake(t),
			&channelSelectionReaderDouble{listed: listed[:1], found: listed[0], has: true, followUpsErr: errors.New("库连不上")},
			http.MethodGet, target)
		if failing.Code != http.StatusInternalServerError || problemCode(t, failing) != "NO_ANSWER_FORMED" {
			t.Fatalf("%s 事实读不回应答未形成答案：%d %s", target, failing.Code, failing.Body)
		}
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优决定」读面上的没选出——view=unselected 只问没选出、且此后既没再比过也没
// 建成交易的那些，答复另一个词；每条带比的那件包裹所属的运单与去向，逐候选的出局因由原样透出，不问裁决。
func TestTheUnselectedViewListsDecisionsWithNoQualifiedCandidateAndTheirShipment(t *testing.T) {
	unselected := decisionForParcel(t, "CSDN-7", "DPCL-7", selectionDecidedAtFixture,
		excludedCandidate(t, "cand-a", domain.ChannelCostPendingEvidence), excludedCandidate(t, "cand-b", domain.ChannelCostConflict))
	reader := &channelSelectionReaderDouble{
		listed:     []domain.ChannelSelectionDecision{unselected},
		followUps:  []ports.ChannelTieFollowUp{{Decision: unselected.ID(), ShipmentRequest: "SR-7", DocumentNumber: "SYN-WB-7"}},
		rulingsErr: errors.New("没选出的决定不该问裁决"),
	}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, "/channel-selection-decisions?view=unselected")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d，body = %s", response.Code, response.Body)
	}
	if reader.filter.Conclusion() != domain.ChannelSelectionConcludedNoneQualified || !reader.filter.Awaiting() {
		t.Fatalf("读口收到的结论 = %s、只留未处理 = %v", reader.filter.Conclusion(), reader.filter.Awaiting())
	}
	var body channelSelectionListBody
	decodeInto(t, response, &body)
	if body.Outcome != "UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED" || len(body.Decisions) != 1 {
		t.Fatalf("答复 = %s", response.Body)
	}
	got := body.Decisions[0]
	if got.Conclusion != "NONE_QUALIFIED" || got.Unselected != "AWAITING" || got.TieStanding != "" ||
		got.ShipmentRequest != "SR-7" || got.DocumentNumber != "SYN-WB-7" || got.Parcel != "DPCL-7" {
		t.Fatalf("没选出的决定 = %+v", got)
	}
	if len(got.Candidates) != 2 || got.Candidates[0].Exclusion != "PENDING_EVIDENCE" || got.Candidates[1].Exclusion != "CONFLICT" {
		t.Fatalf("逐候选出局因由 = %+v", got.Candidates)
	}
	if reader.ruledFor != nil {
		t.Fatalf("没选出的决定不该问裁决：%v", reader.ruledFor)
	}

	tiedReader := &channelSelectionReaderDouble{}
	if getChannelSelectionDecisions(t, channelSelectionIntake(t), tiedReader, http.MethodGet, "/channel-selection-decisions?view=tied").Code != http.StatusOK ||
		tiedReader.filter.Conclusion() != domain.ChannelSelectionConcludedTied {
		t.Fatalf("tied 视图仍问并列：%s", tiedReader.filter.Conclusion())
	}
}

// Covers: 带 parcel 时列这件包裹比过的各次，与并列清单同一种行，不要求 view；包裹号读不成的答 400；读口出错答 500。
func TestTheParcelBranchListsWhatWasComparedForIt(t *testing.T) {
	reader := &channelSelectionReaderDouble{listed: []domain.ChannelSelectionDecision{tiedDecision(t, "CSDN-1", selectionDecidedAtFixture)}}
	response := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, "/channel-selection-decisions?parcel=SYN-PARCEL-1")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200；body = %s", response.Code, response.Body)
	}
	var body channelSelectionListBody
	decodeInto(t, response, &body)
	if body.Outcome != "CHANNEL_SELECTION_DECISIONS_OF_PARCEL" || len(body.Decisions) != 1 || body.Decisions[0].DecisionID != "CSDN-1" {
		t.Fatalf("body = %+v", body)
	}
	if reader.parcel.String() != "SYN-PARCEL-1" || reader.limit < 1 {
		t.Fatalf("读口收到包裹 %q、limit %d", reader.parcel, reader.limit)
	}
	if blank := getChannelSelectionDecisions(t, channelSelectionIntake(t), reader, http.MethodGet, "/channel-selection-decisions?parcel="); blank.Code != http.StatusBadRequest {
		t.Fatalf("空包裹号 status = %d, want 400", blank.Code)
	}
	broken := &channelSelectionReaderDouble{err: errors.New("db down")}
	if failed := getChannelSelectionDecisions(t, channelSelectionIntake(t), broken, http.MethodGet, "/channel-selection-decisions?parcel=SYN-PARCEL-1"); failed.Code != http.StatusInternalServerError {
		t.Fatalf("读不动 status = %d, want 500", failed.Code)
	}
}
