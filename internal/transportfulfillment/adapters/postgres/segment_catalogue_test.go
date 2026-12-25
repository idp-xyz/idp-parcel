package postgres_test

import (
	"context"
	"fmt"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证实际履约段那一组查阅册（ports.ActualFulfillmentSegmentPages 等）：段、参与与判断三册走
// catalogue_page_test.go 那套翻页用例；段状况、参与状况、承运商与采用的状况按写侧同一个谓词派生，分面不含自己那一维；采用册
// 一代一行、解除挂在被解除的那一代上。段与参与经段登记册的写口落库，判断经判断登记册，采用与解除经各自的编排；夹具全为 SYN-
// 合成值（S 级）。

type segmentCatalogueStores struct {
	catalogue  *adapter.ReviewCatalogue
	segments   *adapter.FulfillmentSegments
	judgments  *adapter.ActualCarrierJudgments
	transactor bentoapp.Transactor
	pool       *pgxpool.Pool
}

func newSegmentCatalogueStores(t *testing.T) segmentCatalogueStores {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	catalogue, err := adapter.NewReviewCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	segments, err := adapter.NewFulfillmentSegments(db)
	if err != nil {
		t.Fatal(err)
	}
	judgments, err := adapter.NewActualCarrierJudgments(db)
	if err != nil {
		t.Fatal(err)
	}
	return segmentCatalogueStores{catalogue: catalogue, segments: segments, judgments: judgments, transactor: db.Transactor(), pool: pool}
}

// pagedMember 造一条在场的参与：对象凭交接入场，计划段引用随对象。
func pagedMember(t *testing.T, object, basis string, enteredAt time.Time) domain.RehydrateParticipationSpec {
	t.Helper()
	return domain.RehydrateParticipationSpec{
		Object:     segmentRef(t, domain.NewCarriedObjectReference, object),
		Planned:    segmentRef(t, domain.NewPlannedSegmentReference, "SYN-RPV-1#"+object),
		EntryKind:  domain.EnteredByTransportHandover,
		EntryBasis: segmentRef(t, domain.NewParticipationBasisReference, basis),
		EnteredAt:  enteredAt,
	}
}

func deliveredPagedMember(t *testing.T, object, basis string, enteredAt time.Time) domain.RehydrateParticipationSpec {
	t.Helper()
	member := pagedMember(t, object, basis, enteredAt)
	member.EndKind = domain.EndedByEffectiveDelivery
	member.EndBasis = segmentRef(t, domain.NewParticipationBasisReference, "SYN-POD/"+object)
	member.EndedAt = enteredAt.Add(4 * time.Hour)
	return member
}

// saveCatalogueSegment 在 tenant 下首登一段；closedAt 非零即已关段（关段人 SYN-OPERATOR-CLOSE）。
func (stores segmentCatalogueStores) saveCatalogueSegment(
	t *testing.T,
	tenant, segment string,
	action domain.SegmentServiceAction,
	closedAt time.Time,
	members ...domain.RehydrateParticipationSpec,
) {
	t.Helper()
	key := segmentKeyFixture(t, tenant, segment)
	spec := domain.RehydrateActualFulfillmentSegmentSpec{
		TenantID:       key.TenantID,
		Segment:        key.Segment,
		Participations: members,
		ServiceAction:  action,
	}
	if !closedAt.IsZero() {
		spec.Closed = true
		spec.ClosedAt = closedAt
		spec.ClosedBy = segmentRef(t, domain.NewRegistrantReference, "SYN-OPERATOR-CLOSE")
	}
	built, err := domain.RehydrateActualFulfillmentSegment(spec)
	if err != nil {
		t.Fatalf("构造段夹具 %s：%v", segment, err)
	}
	mustSaveSegment(t, stores.transactor, t.Context(), stores.segments,
		ports.FulfillmentSegmentRecord{Key: key, Segment: built, RecordedAt: members[0].EnteredAt})
}

// openCatalogueJudgment 给一段开判断：首版待确认（无合格证据），形成时刻即 formedAt。
func (stores segmentCatalogueStores) openCatalogueJudgment(t *testing.T, tenant, segment string, formedAt time.Time) {
	t.Helper()
	key := segmentKeyFixture(t, tenant, segment)
	judgment, err := domain.OpenActualCarrierJudgment(domain.OpenActualCarrierJudgmentSpec{
		TenantID: key.TenantID, Segment: key.Segment, EstablishedAt: formedAt, FormedAt: formedAt,
	})
	if err != nil {
		t.Fatalf("开判断夹具：%v", err)
	}
	var outcome ports.JudgmentOpenOutcome
	mustWithinSegmentTransaction(t, stores.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		outcome, err = stores.judgments.Open(txCtx, ports.ActualCarrierJudgmentRecord{
			Key:        ports.ActualCarrierJudgmentKey{TenantID: key.TenantID, Segment: key.Segment},
			Judgment:   judgment,
			RecordedAt: formedAt,
		})
		return err
	})
	if outcome != ports.JudgmentOpened {
		t.Fatalf("开判断 outcome = %s", outcome)
	}
}

func segmentQuery(t *testing.T, catalogue *cataloguepage.Catalogue, values url.Values) cataloguepage.Query {
	t.Helper()
	return pageQuery(t, catalogue, values)
}

// Covers: ADR-0144 决定一、四、五——段、参与与判断三册各过一遍翻页用例：空册、翻页中途添行、换可排维、total 随筛选维与 q 变。
func TestSegmentCataloguesPageWithoutRepeatsOrGapsAndCountUnderTheirConditions(t *testing.T) {
	t.Run("actual-fulfillment-segment", func(t *testing.T) {
		stores := newSegmentCatalogueStores(t)
		checkPagedRegister(t, pagedRegister[ports.ActualFulfillmentSegmentCatalogueRow]{
			catalogue: ports.ActualFulfillmentSegmentPages,
			add: func(index int) string {
				segment := fmt.Sprintf("SYN-SEG-%d", index)
				object := fmt.Sprintf("SYN-PARCEL-%d", index)
				stores.saveCatalogueSegment(t, pagedTenant, segment, domain.SegmentServesLinehaul, time.Time{},
					pagedMember(t, object, "SYN-HANDOVER/"+object, pagedAt.Add(time.Duration(index)*time.Minute)))
				return segment
			},
			list: func(tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow], error) {
				return stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenant, customerscope.All(), limit, query)
			},
			key:           func(row ports.ActualFulfillmentSegmentCatalogueRow) string { return row.Segment },
			newestFirst:   true,
			alternateSort: "segment",
			totals: map[string]pagedTotal{
				"都在场":           {url.Values{"standing": {"IN_CONTROL"}}, 6},
				"没有已关的段":        {url.Values{"standing": {"CLOSED"}}, 0},
				"服务动作是干线":       {url.Values{"serviceAction": {"LINEHAUL"}}, 6},
				"未声明服务动作的一段也没有": {url.Values{"serviceAction": {"UNDECLARED"}}, 0},
				"按段号点名两段":       {url.Values{"segment": {"SYN-SEG-2", "SYN-SEG-5"}}, 2},
				"按货点名，载过一件就算":   {url.Values{"object": {"SYN-PARCEL-1", "SYN-PARCEL-4", "SYN-PARCEL-9"}}, 2},
				"q 命中段内的对象":     {url.Values{"q": {"syn-parcel-3"}}, 1},
				"都还没有承运商判断":     {url.Values{"carrierStanding": {"NOT_FORMED"}}, 6},
				"都还没采用":         {url.Values{"adoptionStanding": {"NOT_ADOPTED"}}, 6},
				"q 的 % 按字面":     {url.Values{"q": {"%"}}, 0},
			},
		})
	})

	t.Run("fulfillment-participation", func(t *testing.T) {
		stores := newSegmentCatalogueStores(t)
		checkPagedRegister(t, pagedRegister[ports.FulfillmentParticipationCatalogueRow]{
			catalogue: ports.FulfillmentParticipationPages,
			add: func(index int) string {
				segment := fmt.Sprintf("SYN-SEG-%d", index)
				object := fmt.Sprintf("SYN-PARCEL-%d", index)
				basis := "SYN-HANDOVER/" + object
				stores.saveCatalogueSegment(t, pagedTenant, segment, domain.SegmentServesLinehaul, time.Time{},
					pagedMember(t, object, basis, pagedAt.Add(time.Duration(index)*time.Minute)))
				return segment + "|" + object + "|" + basis
			},
			list: func(tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow], error) {
				return stores.catalogue.ListFulfillmentParticipations(t.Context(), tenant, customerscope.All(), limit, query)
			},
			key: func(row ports.FulfillmentParticipationCatalogueRow) string {
				return row.Segment + "|" + row.Object + "|" + row.EntryBasis
			},
			alternateSort: "-object",
			totals: map[string]pagedTotal{
				"按对象点名":     {url.Values{"object": {"SYN-PARCEL-4"}}, 1},
				"按段点名":      {url.Values{"segment": {"SYN-SEG-1", "SYN-SEG-6"}}, 2},
				"都在场":       {url.Values{"state": {"IN_CONTROL"}}, 6},
				"q 命中计划段引用": {url.Values{"q": {"syn-rpv-1#syn-parcel-2"}}, 1},
				"q 的 % 按字面": {url.Values{"q": {"%"}}, 0},
			},
		})
	})

	t.Run("actual-carrier-judgment", func(t *testing.T) {
		stores := newSegmentCatalogueStores(t)
		checkPagedRegister(t, pagedRegister[ports.ActualCarrierJudgmentVersionRow]{
			catalogue: ports.ActualCarrierJudgmentPages,
			add: func(index int) string {
				segment := fmt.Sprintf("SYN-SEG-%d", index)
				object := fmt.Sprintf("SYN-PARCEL-%d", index)
				at := pagedAt.Add(time.Duration(index) * time.Minute)
				stores.saveCatalogueSegment(t, pagedTenant, segment, domain.SegmentServesLinehaul, time.Time{},
					pagedMember(t, object, "SYN-HANDOVER/"+object, at))
				stores.openCatalogueJudgment(t, pagedTenant, segment, at)
				return segment + "|1"
			},
			list: func(tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow], error) {
				return stores.catalogue.ListActualCarrierJudgmentVersions(t.Context(), tenant, customerscope.All(), limit, query)
			},
			key: func(row ports.ActualCarrierJudgmentVersionRow) string {
				return fmt.Sprintf("%s|%d", row.Segment, row.Version)
			},
			newestFirst:   true,
			alternateSort: "segment",
			totals: map[string]pagedTotal{
				"按段点名":      {url.Values{"segment": {"SYN-SEG-3"}}, 1},
				"q 命中段":     {url.Values{"q": {"syn-seg-4"}}, 1},
				"q 的 % 按字面": {url.Values{"q": {"%"}}, 0},
			},
		})
	})
}

// Covers: 段状况与参与状况的派生——有件在场的段是 IN_CONTROL，件都已离场的是 AWAITING_CLOSURE（领域关段的前置条件），运营关过的
// 是 CLOSED 并带关段人；被替代的旧版是 SUPERSEDED、它的替代版才是在场的那一版，失效版本是 VOIDED，都不计进在场件数；件数只数
// 有效参与（链尾且未失效），改判失效的货不算，货全部失效的段答 0 件；成立时刻仍是全部版本里最早的进段——已成立的段不因后来的
// 更正或失效改时刻；按货检索仍找得到它进过又被改判失效的段（追溯）；段状况的分面不含自己那一维（点了 CLOSED 仍数得出另外两格）；
// 有判断的段答 PENDING 与当时那一版的原因；待关段答它从何时起在等人关。
func TestSegmentStandingsAreDerivedFromTheWriteSidePredicates(t *testing.T) {
	stores := newSegmentCatalogueStores(t)
	const tenant = pagedTenant
	stores.saveCatalogueSegment(t, tenant, "SYN-SEG-OPEN", domain.SegmentServesLinehaul, time.Time{},
		pagedMember(t, "SYN-PARCEL-1", "SYN-HANDOVER/1", pagedAt),
		deliveredPagedMember(t, "SYN-PARCEL-2", "SYN-HANDOVER/2", pagedAt))
	// 待关段上另有一件离场更晚的货，后来被改判失效：失效版本承袭前一版的离场时刻，待关起点不该被它拖晚。
	lateLeaver := deliveredPagedMember(t, "SYN-PARCEL-8", "SYN-HANDOVER/8-v1", pagedAt.Add(3*time.Hour))
	lateLeaverVoided := deliveredPagedMember(t, "SYN-PARCEL-8", "SYN-HANDOVER/8-v2", pagedAt.Add(3*time.Hour))
	lateLeaverVoided.Supersedes = lateLeaver.EntryBasis
	lateLeaverVoided.Voided = true
	stores.saveCatalogueSegment(t, tenant, "SYN-SEG-DONE", domain.SegmentServesFinalDelivery, time.Time{},
		deliveredPagedMember(t, "SYN-PARCEL-3", "SYN-HANDOVER/3", pagedAt.Add(time.Hour)), lateLeaver, lateLeaverVoided)
	stores.saveCatalogueSegment(t, tenant, "SYN-SEG-SHUT", 0, pagedAt.Add(10*time.Hour),
		deliveredPagedMember(t, "SYN-PARCEL-4", "SYN-HANDOVER/4", pagedAt.Add(2*time.Hour)))

	// 替代链：旧版被来源更正替代、更正把进段时刻改晚了半小时，替代版在场；另一件进段更早，它的旧版被一版失效版本替代（失效只能
	// 落在替代版上，库约束）——按全部版本数件数会多出一件；成立时刻却正该落在失效那件的进段上，那一刻段成立过。段的登记时刻取
	// 首个成员（被替代的旧版）的进段（saveCatalogueSegment），与正确答案、只看有效参与的答案都不同，答错时分得出来。
	superseded := pagedMember(t, "SYN-PARCEL-5", "SYN-HANDOVER/5-v1", pagedAt.Add(3*time.Hour))
	successor := pagedMember(t, "SYN-PARCEL-5", "SYN-HANDOVER/5-v2", pagedAt.Add(3*time.Hour+30*time.Minute))
	successor.Supersedes = superseded.EntryBasis
	voidedRoot := pagedMember(t, "SYN-PARCEL-6", "SYN-HANDOVER/6-v1", pagedAt.Add(2*time.Hour+30*time.Minute))
	voided := pagedMember(t, "SYN-PARCEL-6", "SYN-HANDOVER/6-v2", pagedAt.Add(2*time.Hour+30*time.Minute))
	voided.Supersedes = voidedRoot.EntryBasis
	voided.Voided = true
	stores.saveCatalogueSegment(t, tenant, "SYN-SEG-CHAIN", domain.SegmentServesLinehaul, time.Time{},
		superseded, successor, voidedRoot, voided)
	// 段上唯一的一件被改判失效：没有有效参与。
	allVoidedRoot := pagedMember(t, "SYN-PARCEL-7", "SYN-HANDOVER/7-v1", pagedAt.Add(4*time.Hour))
	allVoided := pagedMember(t, "SYN-PARCEL-7", "SYN-HANDOVER/7-v2", pagedAt.Add(4*time.Hour))
	allVoided.Supersedes = allVoidedRoot.EntryBasis
	allVoided.Voided = true
	stores.saveCatalogueSegment(t, tenant, "SYN-SEG-VOID", domain.SegmentServesLinehaul, time.Time{}, allVoidedRoot, allVoided)
	stores.openCatalogueJudgment(t, tenant, "SYN-SEG-OPEN", pagedAt.Add(time.Minute))

	tenantID := segmentRef(t, domain.NewTenantID, tenant)
	listed, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{}))
	if err != nil {
		t.Fatal(err)
	}
	bySegment := map[string]ports.ActualFulfillmentSegmentCatalogueRow{}
	for _, row := range listed.Rows {
		bySegment[row.Segment] = row
	}
	// 离场时刻算得出的待关段系统到时自己关；货全部改判失效的那一段算不出，点名 NONE 只列它。
	stuck, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"standing": {"AWAITING_CLOSURE"}, "departure": {"NONE"}}))
	if err != nil {
		t.Fatal(err)
	}
	if stuck.Total != 1 || stuck.Rows[0].Segment != "SYN-SEG-VOID" {
		t.Fatalf("系统关不了的待关段 = %+v", stuck.Rows)
	}
	// 货全部改判失效的段没有承运过谁，不等人定是谁来运的。
	awaiting, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"adoptionStanding": {"NOT_ADOPTED"}, "goods": {"PRESENT"}}))
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range awaiting.Rows {
		if row.Segment == "SYN-SEG-VOID" {
			t.Fatal("上面没有货的段还列在等人定的那一队里")
		}
	}
	if awaiting.Total == 0 {
		t.Fatal("有货的段一段都没列出来")
	}
	open, done, shut, chain := bySegment["SYN-SEG-OPEN"], bySegment["SYN-SEG-DONE"], bySegment["SYN-SEG-SHUT"], bySegment["SYN-SEG-CHAIN"]
	if open.Standing != ports.SegmentStandingInControl || open.InControl != 1 || open.ObjectCount != 2 || open.ServiceAction != "LINEHAUL" {
		t.Fatalf("有件在场的段 = %+v", open)
	}
	if open.CarrierStanding != ports.CarrierStandingPending || open.AdoptionStanding != ports.AdoptionStandingNotAdopted ||
		done.CarrierStanding != ports.CarrierStandingNotFormed {
		t.Fatalf("承运商与采用的状况：open=%s/%s done=%s", open.CarrierStanding, open.AdoptionStanding, done.CarrierStanding)
	}
	if open.Carrier == nil || open.Carrier.Version != 1 || open.Carrier.PendingReason != "NO_QUALIFIED_EVIDENCE" || open.Carrier.Subject != "" {
		t.Fatalf("有判断的段的承运商头 = %+v", open.Carrier)
	}
	if done.Standing != ports.SegmentStandingAwaitingClosure || done.InControl != 0 || done.Carrier != nil || done.Adoption != nil {
		t.Fatalf("件都已离场的段 = %+v", done)
	}
	if shut.Standing != ports.SegmentStandingClosed || shut.ClosedAt == nil || !shut.ClosedAt.Equal(pagedAt.Add(10*time.Hour)) ||
		shut.ClosedBy != "SYN-OPERATOR-CLOSE" || shut.ServiceAction != ports.SegmentServiceActionUndeclared {
		t.Fatalf("已关的段 = %+v", shut)
	}
	if chain.Standing != ports.SegmentStandingInControl || chain.InControl != 1 || chain.ObjectCount != 1 {
		t.Fatalf("带替代链与失效版本的段 = %+v，件数与在场都只该数替代版那一件", chain)
	}
	if !chain.EstablishedAt.Equal(pagedAt.Add(2*time.Hour + 30*time.Minute)) {
		t.Fatalf("成立时刻取全部版本里最早的进段（后来被改判失效的那次也算，段在那一刻成立过）：%s", chain.EstablishedAt)
	}
	void := bySegment["SYN-SEG-VOID"]
	if void.Standing != ports.SegmentStandingAwaitingClosure || void.ObjectCount != 0 || void.InControl != 0 {
		t.Fatalf("货全部失效的段 = %+v，应答 0 件、待关段", void)
	}
	// 待关段从有效参与里最晚那次离场起在等人关（改判失效的那件离场更晚，不算）；还有件在场的、已关的不答这一格，
	// 段上没有一次有效离场的答不出。
	if done.AwaitingClosureSince == nil || !done.AwaitingClosureSince.Equal(pagedAt.Add(5*time.Hour)) {
		t.Fatalf("待关段应从有效参与里最晚的离场（包裹三进段后四小时）起算，实得 %v", done.AwaitingClosureSince)
	}
	if open.AwaitingClosureSince != nil || shut.AwaitingClosureSince != nil || void.AwaitingClosureSince != nil {
		t.Fatalf("在场的段、已关的段、没有一次离场的段都不该答待关起点：open=%v shut=%v void=%v",
			open.AwaitingClosureSince, shut.AwaitingClosureSince, void.AwaitingClosureSince)
	}
	traced, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"q": {"syn-parcel-6"}}))
	if err != nil || len(traced.Rows) != 1 || traced.Rows[0].Segment != "SYN-SEG-CHAIN" {
		t.Fatalf("按货检索应找得到它进过又被改判失效的段：%+v err=%v", traced.Rows, err)
	}
	if !open.EstablishedAt.Equal(pagedAt) {
		t.Fatalf("成立时刻取段内最早入场：%s", open.EstablishedAt)
	}

	closed, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"standing": {"CLOSED"}}))
	if err != nil || len(closed.Rows) != 1 || closed.Rows[0].Segment != "SYN-SEG-SHUT" {
		t.Fatalf("只看已关：%+v err=%v", closed.Rows, err)
	}
	want := map[string]int64{"IN_CONTROL": 2, "AWAITING_CLOSURE": 2, "CLOSED": 1}
	for _, count := range closed.Facets["standing"] {
		if want[count.Value] != count.Count {
			t.Fatalf("段状况分面 = %+v，应为 %v（不含自己那一维）", closed.Facets["standing"], want)
		}
	}
	pending, err := stores.catalogue.ListActualFulfillmentSegments(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"carrierStanding": {"PENDING"}}))
	if err != nil || len(pending.Rows) != 1 || pending.Rows[0].Segment != "SYN-SEG-OPEN" {
		t.Fatalf("承运商待确认：%+v err=%v", pending.Rows, err)
	}

	participations, err := stores.catalogue.ListFulfillmentParticipations(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.FulfillmentParticipationPages, url.Values{"segment": {"SYN-SEG-CHAIN"}}))
	if err != nil {
		t.Fatal(err)
	}
	states := map[string]ports.FulfillmentParticipationCatalogueRow{}
	for _, row := range participations.Rows {
		states[row.EntryBasis] = row
	}
	if states["SYN-HANDOVER/5-v1"].State != ports.ParticipationStateSuperseded ||
		states["SYN-HANDOVER/5-v2"].State != ports.ParticipationStateInControl ||
		states["SYN-HANDOVER/5-v2"].Supersedes != "SYN-HANDOVER/5-v1" ||
		states["SYN-HANDOVER/6-v1"].State != ports.ParticipationStateSuperseded ||
		states["SYN-HANDOVER/6-v2"].State != ports.ParticipationStateVoided {
		t.Fatalf("参与状况 = %+v", states)
	}
	delivered, err := stores.catalogue.ListFulfillmentParticipations(t.Context(), tenantID, customerscope.All(), 10,
		segmentQuery(t, ports.FulfillmentParticipationPages, url.Values{"object": {"SYN-PARCEL-3"}}))
	if err != nil || len(delivered.Rows) != 1 {
		t.Fatalf("按对象读：%+v err=%v", delivered.Rows, err)
	}
	row := delivered.Rows[0]
	if row.State != ports.ParticipationStateEnded || row.EndKind != "EFFECTIVE_DELIVERY" || row.EndedAt == nil ||
		row.Planned != "SYN-RPV-1#SYN-PARCEL-3" || row.ServiceAction != "FINAL_DELIVERY" || row.SegmentClosed {
		t.Fatalf("离场的一版 = %+v", row)
	}
}

// Covers: 采用册与段头的采用状况——一代一行、新的在前；被解除的那一代带解除（谁解除、委托开始怎么变），段头在解除之后答
// NOT_ADOPTED 并标出最新一代已解除；再采用落成第二代，段头答 ADOPTED。
func TestAdoptionGenerationsAndWithdrawalsAreListedPerSegment(t *testing.T) {
	rig := newWithdrawalRig(t)
	catalogue, err := adapter.NewReviewCatalogue(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	segmentHead := func() ports.ActualFulfillmentSegmentCatalogueRow {
		t.Helper()
		listed, err := catalogue.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
			segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"segment": {"SEG-ADOPT"}}))
		if err != nil || len(listed.Rows) != 1 {
			t.Fatalf("读段头：%+v err=%v", listed.Rows, err)
		}
		return listed.Rows[0]
	}

	if outcome := rig.adopt(t, "SEG-ADOPT", 0); outcome != application.CommissionAdopted {
		t.Fatalf("首次采用 = %q", outcome)
	}
	if head := segmentHead(); head.Adoption == nil || head.Adoption.Generation != 1 || head.Adoption.Withdrawn ||
		head.Adoption.Commission != "commission-1" || head.Adoption.Provider != "partner-1" {
		t.Fatalf("采用之后的段头 = %+v", head.Adoption)
	}
	if _, err := rig.stores.pool.Exec(t.Context(),
		`UPDATE transport_fulfillment.transport_commission SET document_number = 'TC-202611-00009' WHERE commission_id = 'commission-1'`); err != nil {
		t.Fatal(err)
	}
	if found, err := rowsOf(catalogue.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"q": {"tc-202611-00009"}}))); err != nil || len(found) != 1 {
		t.Fatalf("照委托号搜段：%v %d", err, len(found))
	}
	if result := rig.withdraw(t, "SEG-ADOPT", 1); result.Outcome() != application.AdoptionWithdrawn {
		t.Fatalf("解除 = %q", result.Outcome())
	}
	if head := segmentHead(); head.Adoption == nil || !head.Adoption.Withdrawn || head.AdoptionStanding != ports.AdoptionStandingNotAdopted {
		t.Fatalf("解除之后段头应标出最新一代已解除：%+v", head.Adoption)
	}
	notAdopted, err := catalogue.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"adoptionStanding": {"NOT_ADOPTED"}}))
	if err != nil || len(notAdopted.Rows) != 1 {
		t.Fatalf("解除之后应答未采用：%+v err=%v", notAdopted.Rows, err)
	}
	if outcome := rig.adopt(t, "SEG-ADOPT", 1); outcome != application.CommissionAdopted {
		t.Fatalf("再采用 = %q", outcome)
	}
	if head := segmentHead(); head.Adoption == nil || head.Adoption.Generation != 2 || head.Adoption.Withdrawn ||
		head.AdoptionStanding != ports.AdoptionStandingAdopted {
		t.Fatalf("再采用之后的段头 = %+v", head.Adoption)
	}

	listed, err := catalogue.ListSegmentCommissionAdoptions(t.Context(), rig.tenant, customerscope.All(), 10,
		segmentQuery(t, ports.SegmentCommissionAdoptionPages, url.Values{"segment": {"SEG-ADOPT"}}))
	if err != nil || len(listed.Rows) != 2 || listed.Total != 2 {
		t.Fatalf("采用册：%+v err=%v", listed.Rows, err)
	}
	second, first := listed.Rows[0], listed.Rows[1]
	if second.Generation != 2 || second.Withdrawal != nil || first.Generation != 1 || first.Withdrawal == nil {
		t.Fatalf("一代一行、新的在前、解除挂在第一代上：%+v / %+v", second, first)
	}
	if first.Withdrawal.WithdrawnBy != withdrawingOperator || first.Withdrawal.StartChange != "WITHDRAWN" ||
		first.Withdrawal.StartBeforeBasis != "OFFSITE-PICKUP/parcel-1" || first.Withdrawal.StartAfterAt != nil {
		t.Fatalf("解除 = %+v", first.Withdrawal)
	}
	if first.StartBasis != "OFFSITE-PICKUP/parcel-1" || !first.StartedAt.Equal(segmentEnteredAtFixture) {
		t.Fatalf("采用的开始依据 = %s %s", first.StartBasis, first.StartedAt)
	}
}
