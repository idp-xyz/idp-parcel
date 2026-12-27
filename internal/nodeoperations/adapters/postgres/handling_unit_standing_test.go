package postgres_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	adapter "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

const standingNode = "SYN-NODE-SHA-HUB"

// standingVersion 拼一件实物的一版判断；号、候选与冲突随后由各例自己加。
func standingVersion(t *testing.T, unit, version, association, predecessor, first string, at time.Time) ports.ReceptionRecord {
	t.Helper()
	record := intakeWithControl(t, "SYN-SRC-"+version, unit, standingNode, version, association, predecessor, first)
	record.RecordedAt = at
	record.Source = deliverySource(t, unit, "SYN-MARK-"+version, "RECEIVED")
	return record
}

func conflicted(t *testing.T, record ports.ReceptionRecord, candidates ...string) ports.ReceptionRecord {
	t.Helper()
	record.IdentityConflict = true
	for _, candidate := range candidates {
		record.Candidates = append(record.Candidates, ref(t, domain.NewParcelAssociationReference, candidate))
	}
	return record
}

func (fixture *controlFixture) weigh(t *testing.T, unit, sourceID, weight string, at time.Time) {
	t.Helper()
	measurements, err := adapter.NewActualMeasurements(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	like := savedMeasurement(t, sourceID, weight, [3]string{"20", "15", "10"}, at)
	like.Key.TenantID = ref(t, domain.NewTenantID, controlTenant)
	like.Measurement, err = domain.NewActualMeasurement(domain.ActualMeasurementSpec{
		Source: like.Measurement.Source(), ObjectKind: domain.HandlingUnitObject, ObjectID: unit,
		Node: like.Measurement.Node(), Location: like.Measurement.Location(), Basis: like.Measurement.Basis(),
		Weight: like.Measurement.Weight(), Dimensions: like.Measurement.Dimensions(),
	})
	if err != nil {
		t.Fatal(err)
	}
	like.ContentDigest = like.Measurement.ContentDigest()
	inTx(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		_, err := measurements.SaveMeasurement(txCtx, like)
		return err
	})
}

func (fixture *controlFixture) standings(t *testing.T, raw string) ([]ports.HandlingUnitStandingRow, map[string]int64) {
	t.Helper()
	query, err := ports.HandlingUnitStandingPages.DecodeRaw(raw)
	if err != nil {
		t.Fatal(err)
	}
	page, err := fixture.catalogue.ListHandlingUnitStandings(t.Context(), ref(t, domain.NewTenantID, controlTenant), customerscope.All(), 50, query)
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != int64(len(page.Rows)) {
		t.Fatalf("总数 %d 与到手的 %d 行对不上", page.Total, len(page.Rows))
	}
	counts := make(map[string]int64)
	for _, count := range page.Facets["nextStep"] {
		counts[count.Value] = count.Count
	}
	return page.Rows, counts
}

func unitsOf(rows []ports.HandlingUnitStandingRow) string {
	units := make([]string, len(rows))
	for index, row := range rows {
		units[index] = strings.TrimPrefix(row.Unit, "SYN-HU-")
	}
	return strings.Join(units, " ")
}

// 每件收到的货一行，说得出轮到哪一步；前两格与领域在同一批判断上判的缺口逐件相同。
func TestEachHandlingUnitSaysWhatComesNext(t *testing.T) {
	fixture := newControlFixture(t)
	at := func(minutes int) time.Time { return receivedAt.Add(time.Duration(minutes) * time.Minute) }
	version := func(unit, version, association, predecessor, first string, minutes int) ports.ReceptionRecord {
		return standingVersion(t, "SYN-HU-"+unit, version, association, predecessor, first, at(minutes))
	}
	marked := version("CANCELLED", "K1", "SYN-PARCEL-K", "", "K1", 1)
	marked.ServiceMarkers = []string{"CANCELLED"}
	fixture.save(t,
		version("WEIGHED", "A1", "SYN-PARCEL-A", "", "A1", 1),
		version("UNWEIGHED", "B1", "", "", "B1", 1),
		version("UNWEIGHED", "B2", "SYN-PARCEL-B", "B1", "B1", 2),
		version("UNKNOWN", "C1", "", "", "C1", 3),
		conflicted(t, version("CLASH", "D1", "", "", "D1", 4), "SYN-PARCEL-D", "SYN-PARCEL-E"),
		version("SPLIT", "E1", "SYN-PARCEL-E", "", "E1", 5),
		version("SPLIT", "E2", "SYN-PARCEL-F", "", "E2", 6),
		version("TWICE", "G1", "SYN-PARCEL-G", "", "G1", 1),
		version("TWICE", "G2", "SYN-PARCEL-G", "", "G2", 2),
		version("GONE", "H1", "SYN-PARCEL-H", "", "H1", 1),
		version("MOVED", "J1", "SYN-PARCEL-J", "", "J1", 1),
		marked,
	)
	fixture.weigh(t, "SYN-HU-WEIGHED", "SYN-W-1", "1.2", at(10))
	fixture.weigh(t, "SYN-HU-WEIGHED", "SYN-W-2", "1.5", at(20))
	fixture.weigh(t, "SYN-HU-MOVED", "SYN-W-3", "2", at(10))
	handedOver := receivedAt.Add(5 * time.Hour)
	fixture.advance(t, "SYN-HU-GONE", handoverOn(t, "SYN-PARCEL-H", "SYN-SCOPE-H", "SYN-HV-H"), "", "", handedOver)
	fixture.advance(t, "SYN-HU-MOVED", handoverOn(t, "SYN-PARCEL-J", "SYN-SCOPE-J", "SYN-HV-J"), "", "SYN-NODE-SIN-HUB", handedOver)

	rows, counts := fixture.standings(t, "")
	want := map[string]ports.HandlingUnitNextStep{
		"WEIGHED": ports.HandlingUnitNone, "UNWEIGHED": ports.HandlingUnitWeigh, "UNKNOWN": ports.HandlingUnitIdentify,
		"CLASH": ports.HandlingUnitDesignate, "SPLIT": ports.HandlingUnitDesignate, "TWICE": ports.HandlingUnitWeigh,
		"GONE": ports.HandlingUnitNone, "MOVED": ports.HandlingUnitNone, "CANCELLED": ports.HandlingUnitNone,
	}
	if len(rows) != len(want) {
		t.Fatalf("有 %d 件，想要 %d 件：%s", len(rows), len(want), unitsOf(rows))
	}
	identities, err := adapter.NewIntakeIdentities(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	byUnit := make(map[string]ports.HandlingUnitStandingRow)
	for _, row := range rows {
		name := strings.TrimPrefix(row.Unit, "SYN-HU-")
		byUnit[name] = row
		if row.NextStep != want[name] {
			t.Errorf("%s 轮到 %s，想要 %s", name, row.NextStep, want[name])
		}
		observations, err := identities.FindIntakeIdentities(t.Context(), ref(t, domain.NewTenantID, controlTenant), ref(t, domain.NewHandlingUnitID, row.Unit))
		if err != nil {
			t.Fatal(err)
		}
		basis, err := domain.JudgeIdentityBasis(observations)
		if err != nil {
			t.Fatal(err)
		}
		reasons := basis.Cell().Reasons()
		if clash := slices.Contains(reasons, domain.ReasonIdentityConflict); clash != (row.NextStep == ports.HandlingUnitDesignate) {
			t.Errorf("%s：领域判身份冲突=%v，读面说 %s", name, clash, row.NextStep)
		}
		if unknown := slices.Contains(reasons, domain.ReasonPendingIdentification) && !slices.Contains(reasons, domain.ReasonIdentityConflict); unknown != (row.NextStep == ports.HandlingUnitIdentify) {
			t.Errorf("%s：领域判待识别=%v，读面说 %s", name, unknown, row.NextStep)
		}
	}
	if counts["DESIGNATE"] != 2 || counts["IDENTIFY"] != 1 || counts["WEIGH"] != 2 || counts["NONE"] != 4 {
		t.Errorf("分面 %v", counts)
	}

	weighed := byUnit["WEIGHED"]
	if weighed.Measured != 2 || weighed.Measurement == nil || weighed.Measurement.SourceID != "SYN-W-2" || weighed.Parcel != "SYN-PARCEL-A" {
		t.Errorf("称过两次的一件：%d 条，%+v，包裹 %q", weighed.Measured, weighed.Measurement, weighed.Parcel)
	}
	if split := byUnit["SPLIT"]; split.Parcel != "" || len(split.Heads) != 2 || !split.WaitingSince.Equal(at(6)) {
		t.Errorf("关联到两件的：包裹 %q，%d 条链，从 %s 起等", split.Parcel, len(split.Heads), split.WaitingSince)
	}
	if rechecked := byUnit["UNWEIGHED"]; len(rechecked.Heads) != 1 || rechecked.Heads[0].JudgmentVersion != "B2" || rechecked.Heads[0].Mark != "SYN-MARK-B2" {
		t.Errorf("重核过的只剩后一版：%+v", rechecked.Heads)
	}
	if clash := byUnit["CLASH"]; !clash.WaitingSince.Equal(at(4)) || len(clash.Heads[0].Candidates) != 2 {
		t.Errorf("冲突的从 %s 起等，候选 %v", clash.WaitingSince, clash.Heads[0].Candidates)
	}
	if gone := byUnit["GONE"].Control; gone.Node != standingNode || gone.ReleasedAt == nil || !gone.ReleasedAt.Equal(handedOver) || gone.ReleasedBy == "" {
		t.Errorf("交出去的：%+v", gone)
	}
	if moved := byUnit["MOVED"].Control; moved.Node != "SYN-NODE-SIN-HUB" || moved.Kind != "HANDOVER_IN" || moved.ReleasedAt != nil {
		t.Errorf("转到下一个网点的：%+v", moved)
	}

	for raw, units := range map[string]string{
		"nextStep=IDENTIFY":     "UNKNOWN",
		"node=SYN-NODE-SIN-HUB": "MOVED",
		"inHand=false":          "GONE",
		"parcel=SYN-PARCEL-G":   "TWICE",
		"unit=SYN-HU-CLASH":     "CLASH",
		"q=mark-c1":             "UNKNOWN",
		"q=SYN-PARCEL-A":        "",
		"q=mark-c1&parcel=SYN-PARCEL-G&sort=receivedAt":  "TWICE UNKNOWN",
		"nextStep=DESIGNATE&sort=waitingSince":           "CLASH SPLIT",
		"nextStep=DESIGNATE&sort=-waitingSince":          "SPLIT CLASH",
		"nextStep=WEIGH&node=SYN-NODE-SIN-HUB":           "",
		"nextStep=DESIGNATE&nextStep=IDENTIFY&q=mark-c1": "UNKNOWN",
	} {
		if got, _ := fixture.standings(t, raw); unitsOf(got) != units {
			t.Errorf("%s 答 %q，想要 %q", raw, unitsOf(got), units)
		}
	}
	if _, atHub := fixture.standings(t, "node=SYN-NODE-SIN-HUB&nextStep=WEIGH"); atHub["NONE"] != 1 || atHub["WEIGH"] != 0 {
		t.Errorf("分面随网点走，不随自己这一维走：%v", atHub)
	}
}

// 作废了唯一一条实际测量，这件货又轮到称重。
func TestAVoidedMeasurementPutsTheUnitBackToWeighing(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.save(t, standingVersion(t, "SYN-HU-V", "V1", "SYN-PARCEL-V", "", "V1", receivedAt))
	fixture.weigh(t, "SYN-HU-V", "SYN-W-V", "3", receivedAt)
	if rows, _ := fixture.standings(t, "nextStep=WEIGH"); len(rows) != 0 {
		t.Fatalf("称过的不该再轮到称重：%s", unitsOf(rows))
	}
	measurements, err := adapter.NewActualMeasurements(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	invalidation := savedInvalidation(t, "SYN-VOID-V", "SYN-W-V", receivedAt.Add(time.Hour))
	invalidation.Key.TenantID = ref(t, domain.NewTenantID, controlTenant)
	inTx(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		_, err := measurements.SaveInvalidation(txCtx, invalidation)
		return err
	})
	rows, _ := fixture.standings(t, "nextStep=WEIGH")
	if len(rows) != 1 || rows[0].Measurement != nil || rows[0].Measured != 0 {
		t.Fatalf("作废之后：%+v", rows)
	}
}

// 只看得见一家客户的人：关联到那一家的看得见；候选里还有别家的、一个候选都没有的，都看不见。
func TestHandlingUnitsShowOnlyVisibleCustomers(t *testing.T) {
	fixture := newControlFixture(t)
	for account, parcel := range map[string]string{"SYN-ACC-1": "SYN-PARCEL-1", "SYN-ACC-2": "SYN-PARCEL-2"} {
		inTx(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
			executor, err := fixture.db.RequireExecutor(txCtx)
			if err != nil {
				return err
			}
			_, err = executor.Exec(txCtx, `INSERT INTO parcel_shipment.shipment_request
				(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
				 current_submission_version_id, declared_parcel_ids, task_waiting_on)
				VALUES ($1, $2, 'SYN-SOURCE', $3, $3, 1, 2, '{}', now(), 'SYN-V1', ARRAY[$3], 0)`, controlTenant, account, parcel)
			return err
		})
	}
	// 认成了自家那一件，当时对上的候选里还有别家的。
	mine := standingVersion(t, "SYN-HU-MINE", "M1", "SYN-PARCEL-1", "", "M1", receivedAt)
	mine.Candidates = []domain.ParcelAssociationReference{
		ref(t, domain.NewParcelAssociationReference, "SYN-PARCEL-1"), ref(t, domain.NewParcelAssociationReference, "SYN-PARCEL-2"),
	}
	fixture.save(t,
		mine,
		standingVersion(t, "SYN-HU-THEIRS", "N1", "SYN-PARCEL-2", "", "N1", receivedAt),
		conflicted(t, standingVersion(t, "SYN-HU-EITHER", "O1", "", "", "O1", receivedAt), "SYN-PARCEL-1", "SYN-PARCEL-2"),
		standingVersion(t, "SYN-HU-NOBODY", "Q1", "", "", "Q1", receivedAt),
	)
	for who, test := range map[string]struct {
		customers customerscope.Visibility
		units     string
		designate int64
		of        string
	}{
		"只看得见头一家的": {customerscope.New(false, []string{"SYN-ACC-1"}), "MINE", 0, "SYN-PARCEL-1"},
		"两家都看得见的":  {customerscope.New(false, []string{"SYN-ACC-1", "SYN-ACC-2"}), "THEIRS MINE EITHER", 1, "SYN-PARCEL-1 SYN-PARCEL-2"},
		"什么都没授的":   {customerscope.Visibility{}, "", 0, ""},
		"全部看得见的":   {customerscope.All(), "THEIRS NOBODY MINE EITHER", 1, "SYN-PARCEL-1 SYN-PARCEL-2"},
	} {
		query, err := ports.HandlingUnitStandingPages.DecodeRaw("")
		if err != nil {
			t.Fatal(err)
		}
		page, err := fixture.catalogue.ListHandlingUnitStandings(t.Context(), ref(t, domain.NewTenantID, controlTenant), test.customers, 50, query)
		if err != nil {
			t.Fatal(err)
		}
		designate := int64(0)
		for _, count := range page.Facets["nextStep"] {
			if count.Value == "DESIGNATE" {
				designate = count.Count
			}
		}
		if got := unitsOf(page.Rows); got != test.units || designate != test.designate {
			t.Errorf("%s：看见 %q、等人指定的 %d 件，应为 %q、%d 件", who, got, designate, test.units, test.designate)
		}
		for _, row := range page.Rows {
			if got := strings.Join(row.Heads[0].Candidates, " "); row.Unit == "SYN-HU-MINE" && got != test.of {
				t.Errorf("%s：自家那一件的候选 %q，应为 %q", who, got, test.of)
			}
		}
	}
}

// endParcel 直接在托运库里落一件包裹的当前终局或有效取消：本上下文只读托运发布的视图，不经它的写口。
func endParcel(t *testing.T, ctx context.Context, pool *pgxpool.Pool, tenant, parcel, by string, at time.Time) {
	t.Helper()
	statement := `INSERT INTO parcel_shipment.final_outcome
		(tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current, final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, adopted_at)
		VALUES ($1, $2, 'EFFECTIVE_DELIVERY', 'SYN-ORV-1', 'SYN-DIGEST', true, true, 'SYN-FIN-' || $2, 'DELIVERED_FINAL', 'SYN-RULE', 'SYN-DECISION', 'SYN-EXECUTION', $3, $3)`
	if by == "CANCELLED" {
		statement = `INSERT INTO parcel_shipment.parcel_cancellation
		(tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref, requested_at, decided_at)
		VALUES ($1, 'SYN-REQUEST-' || $2, $2, 'SYN-DIGEST', 'PARCEL_CANCELLED', 'SYN-CANCEL-' || $2, 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON', $3, $3)`
	}
	if _, err := pool.Exec(ctx, statement, tenant, parcel, at); err != nil {
		t.Fatalf("落 %s 的了结：%v", parcel, err)
	}
}

// Covers: 托运答本次服务已经了结的，不再等称重、答怎么了结的；终局失效以后又回到等称重。认不出是哪件的不受影响。
func TestAUnitWhoseServiceEndedNoLongerWaitsForWeighing(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.save(t,
		standingVersion(t, "SYN-HU-DONE", "A1", "SYN-PARCEL-A", "", "A1", receivedAt),
		standingVersion(t, "SYN-HU-DROPPED", "B1", "SYN-PARCEL-B", "", "B1", receivedAt),
		standingVersion(t, "SYN-HU-LIVE", "C1", "SYN-PARCEL-C", "", "C1", receivedAt),
		standingVersion(t, "SYN-HU-UNKNOWN", "D1", "", "", "D1", receivedAt),
	)
	endParcel(t, t.Context(), fixture.pool, controlTenant, "SYN-PARCEL-A", "FINAL", receivedAt.Add(time.Hour))
	endParcel(t, t.Context(), fixture.pool, controlTenant, "SYN-PARCEL-B", "CANCELLED", receivedAt.Add(time.Hour))
	endParcel(t, t.Context(), fixture.pool, "SYN-TENANT-ELSEWHERE", "SYN-PARCEL-C", "FINAL", receivedAt.Add(time.Hour))
	expect := func(what string, want map[string]string, weighing int64) {
		t.Helper()
		rows, counts := fixture.standings(t, "")
		for _, row := range rows {
			if got := string(row.NextStep) + "/" + row.ServiceEnded; got != want[row.Unit] {
				t.Errorf("%s：%s 答 %s，要 %s", what, row.Unit, got, want[row.Unit])
			}
		}
		if len(rows) != len(want) || counts["WEIGH"] != weighing {
			t.Errorf("%s：%d 件、等称重 %d 件，要 %d、%d", what, len(rows), counts["WEIGH"], len(want), weighing)
		}
	}
	expect("了结以后", map[string]string{"SYN-HU-DONE": "NONE/FINAL", "SYN-HU-DROPPED": "NONE/CANCELLED", "SYN-HU-LIVE": "WEIGH/", "SYN-HU-UNKNOWN": "IDENTIFY/"}, 1)
	if _, err := fixture.pool.Exec(t.Context(), `UPDATE parcel_shipment.final_outcome SET is_current = false WHERE tenant_id = $1`, controlTenant); err != nil {
		t.Fatal(err)
	}
	expect("终局失效以后", map[string]string{"SYN-HU-DONE": "WEIGH/", "SYN-HU-DROPPED": "NONE/CANCELLED", "SYN-HU-LIVE": "WEIGH/", "SYN-HU-UNKNOWN": "IDENTIFY/"}, 2)
}
