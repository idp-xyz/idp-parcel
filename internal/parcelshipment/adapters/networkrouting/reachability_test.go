package networkrouting_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	nrapplication "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/networkrouting"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

var (
	reachAsOfAt = time.Date(2026, 6, 2, 8, 0, 0, 0, time.UTC)
	judgedAt    = time.Date(2026, 6, 2, 9, 30, 0, 0, time.UTC)
)

func value[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	built, err := construct(raw)
	if err != nil {
		t.Fatalf("construct %q: %v", raw, err)
	}
	return built
}

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

type eligibilityDouble struct {
	eligibility nrdomain.NetworkEligibility
	err         error
	resolution  nrdomain.CommercialResolutionReference
}

func (double *eligibilityDouble) AssessNetworkEligibility(
	_ context.Context,
	_ nrdomain.ReachabilityJudgmentKey,
	resolution nrdomain.CommercialResolutionReference,
) (nrdomain.NetworkEligibility, error) {
	double.resolution = resolution
	if double.err != nil {
		return nrdomain.NetworkEligibility{}, double.err
	}
	return double.eligibility, nil
}

type evidenceDouble struct {
	areas         []nrdomain.ServiceAreaResolution
	revision      string
	err           error
	notConfigured bool
	constraints   []nrdomain.HardConstraintFinding
	lastCarried   nrports.RequestCarriedContent
}

func (double *evidenceDouble) LoadNetworkEvidence(
	_ context.Context,
	_ nrdomain.ReachabilityJudgmentKey,
	carried nrports.RequestCarriedContent,
) (nrports.NetworkEvidence, bool, error) {
	double.lastCarried = carried
	if double.err != nil {
		return nrports.NetworkEvidence{}, false, double.err
	}
	if double.notConfigured {
		return nrports.NetworkEvidence{}, false, nil
	}
	revision := double.revision
	if revision == "" {
		revision = "net-view-rev-1"
	}
	return nrports.NetworkEvidence{
		ServiceAreas:    double.areas,
		HardConstraints: double.constraints,
		ViewRevision:    mustRevision(revision),
	}, true, nil
}

func mustRevision(raw string) nrdomain.NetworkViewRevision {
	revision, err := nrdomain.NewNetworkViewRevision(raw)
	if err != nil {
		panic(err)
	}
	return revision
}

// memoryStore 是真持有状态的判断库替身：形成半边写进去、重校半边按关联读回来——两口
// 共用同一份中间状态正是 ADR-0027 的形状，各造各的假状态就测不出这条链。
type memoryStore struct {
	records map[string]nrports.ReachabilityJudgmentRecord
}

func newMemoryStore() *memoryStore {
	return &memoryStore{records: map[string]nrports.ReachabilityJudgmentRecord{}}
}

func (store *memoryStore) FindByCorrelation(
	_ context.Context,
	_ nrdomain.TenantID,
	correlation nrdomain.RequestCorrelationID,
) (nrports.ReachabilityJudgmentRecord, bool, error) {
	record, found := store.records[correlation.String()]
	return record, found, nil
}

func (store *memoryStore) Save(
	_ context.Context,
	correlation nrdomain.RequestCorrelationID,
	record nrports.ReachabilityJudgmentRecord,
) (nrports.ReachabilityJudgmentSaveOutcome, error) {
	if _, exists := store.records[correlation.String()]; exists {
		return nrports.ReachabilityJudgmentAlreadyRecorded, nil
	}
	store.records[correlation.String()] = record
	return nrports.ReachabilityJudgmentSaved, nil
}

type handoffDouble struct{ intents int }

func (double *handoffDouble) HandOffReachabilityJudgment(
	_ context.Context,
	_ nrports.ReachabilityJudgmentHandoffIntent,
) error {
	double.intents++
	return nil
}

type reachabilityFixture struct {
	adapter     *adapter.ReachabilityAdapter
	eligibility *eligibilityDouble
	evidence    *evidenceDouble
	store       *memoryStore
}

func coveringArea(t *testing.T, id string) nrdomain.ServiceAreaResolution {
	t.Helper()
	resolution, err := nrdomain.NewServiceAreaResolution(nrdomain.ServiceAreaResolutionSpec{
		Candidate:   value(t, nrdomain.NewCandidateID, id),
		Outcome:     nrdomain.AreaCoversDestination,
		AreaVersion: value(t, nrdomain.NewServiceAreaVersionReference, "AREA-V1"),
	})
	if err != nil {
		t.Fatalf("new service area resolution: %v", err)
	}
	return resolution
}

func newReachabilityFixture(t *testing.T) *reachabilityFixture {
	t.Helper()
	eligibility, err := nrdomain.NewNetworkEligibility(nrdomain.NetworkJudgmentRequired, nrdomain.EligibilityBasisReference{})
	if err != nil {
		t.Fatalf("new network eligibility: %v", err)
	}
	fixture := &reachabilityFixture{
		eligibility: &eligibilityDouble{eligibility: eligibility},
		evidence:    &evidenceDouble{areas: []nrdomain.ServiceAreaResolution{coveringArea(t, "candidate-1")}},
		store:       newMemoryStore(),
	}
	fixture.adapter = adapter.NewReachabilityAdapter(adapter.ReachabilityAdapterDeps{
		Assess: nrapplication.NewAssessParcelReachabilityHandler(
			fixture.eligibility, fixture.evidence, fixture.store, &handoffDouble{}, fixedClock{at: judgedAt}),
		Revalidate: nrapplication.NewValidateReachabilityJudgmentHandler(fixture.evidence, fixture.store),
		Purpose:    value(t, nrdomain.NewServicePurpose, "NETWORK_SERVICE"),
	})
	return fixture
}

func (fixture *reachabilityFixture) request(t *testing.T) psports.ReachabilityRequest {
	t.Helper()
	identity, err := psdomain.NewSourceIdentity(
		value(t, psdomain.NewTenantID, "tenant-1"),
		value(t, psdomain.NewCustomerAccountID, "customer-1"),
		value(t, psdomain.NewSource, "source-a"),
		value(t, psdomain.NewSourceRequestKey, "key-1"),
	)
	if err != nil {
		t.Fatalf("new source identity: %v", err)
	}
	echoed, err := psdomain.NewEchoedAsOfPolicy(
		psdomain.ReachabilityJudgmentKind,
		value(t, psdomain.NewAsOfSemanticsReference, "CURRENT_SUBMISSION_RECEIVED_AT"),
		value(t, psdomain.NewAsOfPolicyVersion, "asof-strategy-v1"),
	)
	if err != nil {
		t.Fatalf("new echoed policy: %v", err)
	}
	asOf, err := psdomain.NewJudgmentAsOf(reachAsOfAt, echoed)
	if err != nil {
		t.Fatalf("new judgment as-of: %v", err)
	}
	return psports.ReachabilityRequest{
		Identity:          identity,
		ShipmentRequestID: value(t, psdomain.NewShipmentRequestID, "request-1"),
		SubmissionVersion: value(t, psdomain.NewSubmissionVersionID, "version-1"),
		DeclaredParcelID:  value(t, psdomain.NewDeclaredParcelID, "parcel-1"),
		AsOf:              asOf,
	}
}

func (fixture *reachabilityFixture) revalidationQuery(t *testing.T) psports.ReachabilityRevalidationQuery {
	t.Helper()
	request := fixture.request(t)
	return psports.ReachabilityRevalidationQuery{
		Identity:          request.Identity,
		ShipmentRequestID: request.ShipmentRequestID,
		SubmissionVersion: request.SubmissionVersion,
		DeclaredParcelID:  request.DeclaredParcelID,
		AsOf:              request.AsOf,
	}
}

// Covers: 同一提交版本两次请求的投影摘要一致；地址改版后摘要变；判断记录对得上摘要与所用服务区域版本。
func TestAReachabilityJudgmentAttestsTheCarriedProjectionDigest(t *testing.T) {
	fixture := newReachabilityFixture(t)
	request := fixture.request(t)
	request.Geo = psdomain.NewCarriedGeoProjection(
		psdomain.NewCarriedGeoSide("CN", true, "100000", true),
		psdomain.NewCarriedGeoSide("US", true, "10001", true),
	)

	if _, err := fixture.adapter.AssessParcelReachability(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	if _, err := fixture.adapter.AssessParcelReachability(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	if len(fixture.store.records) != 1 {
		t.Fatalf("records = %d, want 1", len(fixture.store.records))
	}
	var recorded nrports.ReachabilityJudgmentRecord
	for _, record := range fixture.store.records {
		recorded = record
	}
	want := fixture.evidence.lastCarried.Geo.ContentDigest()
	if recorded.GeoProjectionDigest != want || want == "" {
		t.Fatalf("digest = %s, want %s", recorded.GeoProjectionDigest, want)
	}
	if len(recorded.ServiceAreaVersions) != 1 || recorded.ServiceAreaVersions[0] != "AREA-V1" {
		t.Fatalf("service area versions = %v", recorded.ServiceAreaVersions)
	}
	country, present := fixture.evidence.lastCarried.Geo.Delivery().Country()
	if !present || country != "US" {
		t.Fatalf("delivery country = %q present=%v", country, present)
	}

	revised := request
	revised.SubmissionVersion = value(t, psdomain.NewSubmissionVersionID, "version-2")
	revised.Geo = psdomain.NewCarriedGeoProjection(
		psdomain.NewCarriedGeoSide("CN", true, "100000", true),
		psdomain.NewCarriedGeoSide("US", true, "10002", true),
	)
	if _, err := fixture.adapter.AssessParcelReachability(context.Background(), revised); err != nil {
		t.Fatal(err)
	}
	if fixture.evidence.lastCarried.Geo.ContentDigest() == want {
		t.Fatal("the revised address kept the first digest")
	}
}

// Covers: UC-NR-002 与 UC-PS-001 的可达性衔接经第一个真实翻译打通——三值结论逐名译回、
// 判断标识取请求关联（提供方不签发判断号，关联即回指入口，ADR-0027）、重放交回同一份。
func TestAFormedFindingBecomesAReachabilityJudgment(t *testing.T) {
	fixture := newReachabilityFixture(t)

	assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("assess parcel reachability: %v", err)
	}

	if assessment.Outcome != psports.ReachabilityAssessed {
		t.Fatalf("outcome = %q reason = %q, want ASSESSED", assessment.Outcome, assessment.Reason)
	}
	if assessment.Judgment.Value() != psdomain.ReachabilityReachable {
		t.Fatalf("value = %q, want REACHABLE", assessment.Judgment.Value())
	}
	if assessment.Judgment.JudgmentID().String() != "request-1/version-1/parcel-1" {
		t.Fatalf("judgment ID = %q, want the request correlation", assessment.Judgment.JudgmentID())
	}
	if !assessment.Judgment.AsOf().At().Equal(reachAsOfAt) {
		t.Fatalf("as-of = %s, want the declared judgment time", assessment.Judgment.AsOf().At())
	}

	replay, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if replay.Outcome != psports.ReachabilityAssessed ||
		replay.Judgment.JudgmentID() != assessment.Judgment.JudgmentID() {
		t.Fatal("重放没有交回同一份判断")
	}
}

func TestAdoptedResolutionIsCarriedBesideTheJudgmentKey(t *testing.T) {
	fixture := newReachabilityFixture(t)
	request := fixture.request(t)
	request.Resolution = value(t, psdomain.NewCommercialResolutionID, "RES-adopted")

	if _, err := fixture.adapter.AssessParcelReachability(context.Background(), request); err != nil {
		t.Fatalf("assess: %v", err)
	}
	if got := fixture.eligibility.resolution.String(); got != "RES-adopted" {
		t.Fatalf("resolution carried = %q, want RES-adopted", got)
	}
	if assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), request); err != nil {
		t.Fatalf("assess: %v", err)
	} else if assessment.Judgment.JudgmentID().String() != "request-1/version-1/parcel-1/RES-adopted" {
		t.Fatalf("judgment ID = %q, want the correlation with the resolution", assessment.Judgment.JudgmentID())
	}
}

// Covers: ADR-0156——解析标识不进判断键。换一个解析是另一次请求，不把上一次的判断交回。
func TestAnotherResolutionIsNotAReplayOfTheFirstJudgment(t *testing.T) {
	fixture := newReachabilityFixture(t)
	firstRequest := fixture.request(t)
	firstRequest.Resolution = value(t, psdomain.NewCommercialResolutionID, "RES-1")
	first, err := fixture.adapter.AssessParcelReachability(context.Background(), firstRequest)
	if err != nil {
		t.Fatalf("assess first: %v", err)
	}
	if first.Judgment.JudgmentID().String() != "request-1/version-1/parcel-1/RES-1" {
		t.Fatalf("first ID = %q", first.Judgment.JudgmentID())
	}

	secondRequest := fixture.request(t)
	secondRequest.Resolution = value(t, psdomain.NewCommercialResolutionID, "RES-2")
	second, err := fixture.adapter.AssessParcelReachability(context.Background(), secondRequest)
	if err != nil {
		t.Fatalf("assess second: %v", err)
	}
	if second.Judgment.JudgmentID().String() != "request-1/version-1/parcel-1/RES-2" {
		t.Fatalf("second ID = %q, want a different request", second.Judgment.JudgmentID())
	}

	replay, err := fixture.adapter.AssessParcelReachability(context.Background(), firstRequest)
	if err != nil {
		t.Fatalf("replay first: %v", err)
	}
	if replay.Judgment.JudgmentID() != first.Judgment.JudgmentID() {
		t.Fatal("同一解析的重放没有交回原判断")
	}
}

// Covers: `AT-PS-037`「被有效新版本或限制推翻 → 原结果不再用于接受」的适配器一环——同一
// 关联重校：视图没换代确认，换代判`已换代`；查无此判断按未找回译回。
func TestARevalidationTracksTheEvidenceViewRevision(t *testing.T) {
	fixture := newReachabilityFixture(t)
	if _, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t)); err != nil {
		t.Fatalf("assess: %v", err)
	}

	still, err := fixture.adapter.RevalidateReachabilityJudgment(context.Background(), fixture.revalidationQuery(t))
	if err != nil {
		t.Fatalf("revalidate: %v", err)
	}
	if still.Outcome != psports.ReachabilityJudgmentStillCurrent {
		t.Fatalf("outcome = %q, want STILL_CURRENT", still.Outcome)
	}

	fixture.evidence.revision = "net-view-rev-2"
	superseded, err := fixture.adapter.RevalidateReachabilityJudgment(context.Background(), fixture.revalidationQuery(t))
	if err != nil {
		t.Fatalf("revalidate after revision change: %v", err)
	}
	if superseded.Outcome != psports.ReachabilityJudgmentSuperseded {
		t.Fatalf("outcome = %q, want SUPERSEDED", superseded.Outcome)
	}

	t.Run("a judgment never formed is not found", func(t *testing.T) {
		fresh := newReachabilityFixture(t)
		revalidation, err := fresh.adapter.RevalidateReachabilityJudgment(context.Background(), fresh.revalidationQuery(t))
		if err != nil {
			t.Fatalf("revalidate: %v", err)
		}
		if revalidation.Outcome != psports.ReachabilityRevalidationJudgmentNotFound {
			t.Fatalf("outcome = %q, want JUDGMENT_NOT_FOUND", revalidation.Outcome)
		}
	})
}

// Covers: ADR-0025「翻译必须是全函数」在可达性一侧——不适用带依据、未形成带 NR- 前缀
// 原因、依赖失败经重校译成`无法判定`。
func TestEveryProviderAnswerLandsOnItsOwnConsumerValue(t *testing.T) {
	t.Run("not applicable carries the eligibility basis", func(t *testing.T) {
		fixture := newReachabilityFixture(t)
		eligibility, err := nrdomain.NewNetworkEligibility(
			nrdomain.NetworkJudgmentNotRequired,
			value(t, nrdomain.NewEligibilityBasisReference, "PC-NO-NETWORK-BASIS-1"),
		)
		if err != nil {
			t.Fatalf("new network eligibility: %v", err)
		}
		fixture.eligibility.eligibility = eligibility

		assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("assess: %v", err)
		}
		if assessment.Outcome != psports.ReachabilityAssessed ||
			assessment.Judgment.Value() != psdomain.ReachabilityNotApplicable {
			t.Fatalf("outcome = %q value = %q, want ASSESSED/NOT_APPLICABLE", assessment.Outcome, assessment.Judgment.Value())
		}
		if assessment.Judgment.Basis().String() != "PC-NO-NETWORK-BASIS-1" {
			t.Fatalf("basis = %q, want the eligibility basis carried through", assessment.Judgment.Basis())
		}
	})

	t.Run("not formed carries the provider reason", func(t *testing.T) {
		fixture := newReachabilityFixture(t)
		fixture.evidence.err = errors.New("evidence down")

		assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("assess: %v", err)
		}
		if assessment.Outcome != psports.ReachabilityNotFormed {
			t.Fatalf("outcome = %q, want NOT_FORMED", assessment.Outcome)
		}
		if assessment.Reason.String() != "NR-NETWORK_EVIDENCE_UNAVAILABLE" {
			t.Fatalf("reason = %q, want NR-NETWORK_EVIDENCE_UNAVAILABLE", assessment.Reason)
		}
	})

	// 网络定义还没登落端口的`未配置`格：它等租户登记、由登记信封重驱，与等依赖回来的`未形成`恢复动作相反，
	// 压成一格就会对着一个空目录内部重试到信封被弃置。提供方原因照样带过来，页面与续办引用都要它。
	t.Run("an unregistered network definition lands in the not configured cell", func(t *testing.T) {
		fixture := newReachabilityFixture(t)
		fixture.evidence.notConfigured = true

		assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("assess: %v", err)
		}
		if assessment.Outcome != psports.ReachabilityNotConfigured {
			t.Fatalf("outcome = %q, want NOT_CONFIGURED", assessment.Outcome)
		}
		if assessment.Reason.String() != "NR-NETWORK_EVIDENCE_NOT_CONFIGURED" {
			t.Fatalf("reason = %q, want NR-NETWORK_EVIDENCE_NOT_CONFIGURED", assessment.Reason)
		}
	})

	// 租户自己的关务目录没登齐另占一格：它不是`资料不足`，向客户要资料要不来，等的是口岸或申报路径的登记。
	t.Run("an incomplete customs catalogue lands in its own not configured cell", func(t *testing.T) {
		fixture := newReachabilityFixture(t)
		finding, err := nrdomain.NewHardConstraintFinding(nrdomain.HardConstraintFindingSpec{
			Candidate:          fixture.evidence.areas[0].Candidate(),
			Outcome:            nrdomain.ConstraintStatusUnknown,
			Missing:            value(t, nrdomain.NewEvidenceGapReference, "CUSTOMS_PORT_COUNTRY_MISSING/SYN-PORT-01"),
			Reassess:           value(t, nrdomain.NewReassessmentCondition, "CUSTOMS_PORT_COUNTRY_REGISTERED"),
			AwaitsRegistration: true,
		})
		if err != nil {
			t.Fatalf("new hard constraint finding: %v", err)
		}
		fixture.evidence.constraints = []nrdomain.HardConstraintFinding{finding}

		assessment, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("assess: %v", err)
		}
		if assessment.Outcome != psports.ReachabilityCustomsNotConfigured {
			t.Fatalf("outcome = %q, want CUSTOMS_NOT_CONFIGURED", assessment.Outcome)
		}
		if assessment.Reason.String() != "NR-CUSTOMS_CATALOG_NOT_CONFIGURED" {
			t.Fatalf("reason = %q, want NR-CUSTOMS_CATALOG_NOT_CONFIGURED", assessment.Reason)
		}
	})

	t.Run("an unreadable authority keeps the revalidation undetermined", func(t *testing.T) {
		fixture := newReachabilityFixture(t)
		if _, err := fixture.adapter.AssessParcelReachability(context.Background(), fixture.request(t)); err != nil {
			t.Fatalf("assess: %v", err)
		}
		fixture.evidence.err = errors.New("evidence down")

		revalidation, err := fixture.adapter.RevalidateReachabilityJudgment(context.Background(), fixture.revalidationQuery(t))
		if err != nil {
			t.Fatalf("revalidate: %v", err)
		}
		if revalidation.Outcome != psports.ReachabilityRevalidationUndetermined {
			t.Fatalf("outcome = %q, want UNDETERMINED", revalidation.Outcome)
		}
		if revalidation.Reason.String() != "NR-NETWORK_EVIDENCE_UNAVAILABLE" {
			t.Fatalf("reason = %q", revalidation.Reason)
		}
	})
}

// Covers: 实例半边纪律——服务目的由产品定义，未配置时形成停`未形成`、重校停`无法判定`，
// 且都不问提供方（问一次就读了这个客户的网络资格）。
func TestAnUnconfiguredPurposeStopsWithoutAskingTheProvider(t *testing.T) {
	fixture := newReachabilityFixture(t)
	unconfigured := adapter.NewReachabilityAdapter(adapter.ReachabilityAdapterDeps{
		Assess: nrapplication.NewAssessParcelReachabilityHandler(
			fixture.eligibility, fixture.evidence, fixture.store, &handoffDouble{}, fixedClock{at: judgedAt}),
		Revalidate: nrapplication.NewValidateReachabilityJudgmentHandler(fixture.evidence, fixture.store),
	})

	assessment, err := unconfigured.AssessParcelReachability(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("assess: %v", err)
	}
	if assessment.Outcome != psports.ReachabilityNotFormed ||
		assessment.Reason.String() != "REACHABILITY_PURPOSE_NOT_CONFIGURED" {
		t.Fatalf("assessment = %q/%q, want NOT_FORMED/REACHABILITY_PURPOSE_NOT_CONFIGURED",
			assessment.Outcome, assessment.Reason)
	}

	revalidation, err := unconfigured.RevalidateReachabilityJudgment(context.Background(), fixture.revalidationQuery(t))
	if err != nil {
		t.Fatalf("revalidate: %v", err)
	}
	if revalidation.Outcome != psports.ReachabilityRevalidationUndetermined ||
		revalidation.Reason.String() != "REACHABILITY_PURPOSE_NOT_CONFIGURED" {
		t.Fatalf("revalidation = %q/%q", revalidation.Outcome, revalidation.Reason)
	}
	if len(fixture.store.records) != 0 {
		t.Fatal("目的未配置却形成了判断")
	}
}

// Covers: 网络视图换代后的重判——时点按提交接收形成、同一版本不变，首判关联重问拿回的永远是被推翻的那一份；带上
// Supersedes 之后适配器从被顶替的标识派生新关联：提供方形成一份新判断，重校它仍然当前；同一份被顶替的判断重放落同
// 一个关联，不多出第三份；新判断再被推翻时从它派生下一代，各代互不相撞。
func TestARejudgeAsksUnderACorrelationDerivedFromTheSupersededJudgment(t *testing.T) {
	ctx := context.Background()
	fixture := newReachabilityFixture(t)
	request := fixture.request(t)
	request.Resolution = value(t, psdomain.NewCommercialResolutionID, "RES-1")
	first, err := fixture.adapter.AssessParcelReachability(ctx, request)
	if err != nil {
		t.Fatalf("assess: %v", err)
	}
	revalidate := func(id psdomain.ReachabilityJudgmentID) psports.ReachabilityRevalidationOutcome {
		t.Helper()
		query := fixture.revalidationQuery(t)
		query.JudgmentID = id
		answer, err := fixture.adapter.RevalidateReachabilityJudgment(ctx, query)
		if err != nil {
			t.Fatalf("revalidate: %v", err)
		}
		return answer.Outcome
	}

	fixture.evidence.revision = "net-view-rev-2"
	if got := revalidate(first.Judgment.JudgmentID()); got != psports.ReachabilityJudgmentSuperseded {
		t.Fatalf("换代后重校 = %q, want SUPERSEDED", got)
	}
	if replay, err := fixture.adapter.AssessParcelReachability(ctx, request); err != nil || replay.Judgment.JudgmentID() != first.Judgment.JudgmentID() {
		t.Fatalf("首判关联重问 = %q（err %v），want 仍是被推翻的 %q——这正是重判要另起关联的原因", replay.Judgment.JudgmentID(), err, first.Judgment.JudgmentID())
	}

	rejudge := request
	rejudge.Supersedes = first.Judgment.JudgmentID()
	second, err := fixture.adapter.AssessParcelReachability(ctx, rejudge)
	if err != nil || second.Outcome != psports.ReachabilityAssessed {
		t.Fatalf("重判 outcome = %q err = %v, want ASSESSED", second.Outcome, err)
	}
	if !strings.HasPrefix(second.Judgment.JudgmentID().String(), first.Judgment.JudgmentID().String()+"/RJ-") {
		t.Fatalf("重判标识 = %q, want 首判关联后接 /RJ- 摘要", second.Judgment.JudgmentID())
	}
	if got := revalidate(second.Judgment.JudgmentID()); got != psports.ReachabilityJudgmentStillCurrent {
		t.Fatalf("重判之后重校 = %q, want STILL_CURRENT", got)
	}
	again, err := fixture.adapter.AssessParcelReachability(ctx, rejudge)
	if err != nil || again.Judgment.JudgmentID() != second.Judgment.JudgmentID() {
		t.Fatalf("同一份被顶替的判断重放 = %q（err %v），want 原重判 %q", again.Judgment.JudgmentID(), err, second.Judgment.JudgmentID())
	}
	if len(fixture.store.records) != 2 {
		t.Fatalf("提供方记了 %d 份判断, want 2（首判与一次重判）", len(fixture.store.records))
	}

	fixture.evidence.revision = "net-view-rev-3"
	next := request
	next.Supersedes = second.Judgment.JudgmentID()
	third, err := fixture.adapter.AssessParcelReachability(ctx, next)
	if err != nil {
		t.Fatalf("再重判：%v", err)
	}
	if id := third.Judgment.JudgmentID(); id == second.Judgment.JudgmentID() || id == first.Judgment.JudgmentID() ||
		len(id.String()) != len(second.Judgment.JudgmentID().String()) {
		t.Fatalf("下一代标识 = %q, want 与前两代都不同、长度不随代数增长", id)
	}
}
