package postgres_test

import (
	"context"
	"errors"
	"net/url"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证本段由本公司自营（迁移 TF 0066）：声明与解除的编排接真声明册、真采用册、真段册与真段锁；段册的采用
// 状况答 SELF_PERFORMED 且不落在 NOT_ADOPTED 里，按件的成本状况读出自营；解除之后两处都回到没说法。夹具全为合成登记（S 级）。

const selfPerformingOperator = "https://id.syn.example/dex#SYN-OPERATOR-SELF-RUN-01"

type selfPerformanceRig struct {
	withdrawalRig
	declarer  *application.DeclareSegmentSelfPerformanceHandler
	withdrawn *application.WithdrawSegmentSelfPerformanceHandler
	catalogue *adapter.ReviewCatalogue
	standings *adapter.SegmentCostStandings
}

func newSelfPerformanceRig(t *testing.T) selfPerformanceRig {
	t.Helper()
	rig := newWithdrawalRig(t)
	catalogue, err := adapter.NewReviewCatalogue(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	standings, err := adapter.NewSegmentCostStandings(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	clock := fixedAdoptionClock{at: segmentEnteredAtFixture.Add(24 * time.Hour)}
	return selfPerformanceRig{
		withdrawalRig: rig,
		declarer: application.NewDeclareSegmentSelfPerformanceHandler(application.DeclareSegmentSelfPerformanceDeps{
			SelfPerformances: rig.stores.selfPerformances, Adoptions: rig.stores.adoptions, Segments: rig.stores.segments,
			SegmentLock: rig.stores.scopes, Clock: clock,
		}),
		withdrawn: application.NewWithdrawSegmentSelfPerformanceHandler(application.WithdrawSegmentSelfPerformanceDeps{
			SelfPerformances: rig.stores.selfPerformances, SegmentLock: rig.stores.scopes, Clock: clock,
		}),
		catalogue: catalogue,
		standings: standings,
	}
}

func (rig selfPerformanceRig) declare(t *testing.T, basis string, after int) application.SelfPerformanceDeclarationResult {
	t.Helper()
	var result application.SelfPerformanceDeclarationResult
	mustWithinDeliveryTransaction(t, rig.stores.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		result, err = rig.declarer.Declare(txCtx, application.DeclareSegmentSelfPerformanceCommand{
			TenantID: rig.tenant, Operator: selfPerformingOperator, Segment: "SEG-ADOPT", Basis: basis, AfterGeneration: after,
		})
		return err
	})
	return result
}

func (rig selfPerformanceRig) withdrawSelfPerformance(t *testing.T, generation int) application.SelfPerformanceWithdrawalResult {
	t.Helper()
	var result application.SelfPerformanceWithdrawalResult
	mustWithinDeliveryTransaction(t, rig.stores.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		result, err = rig.withdrawn.Withdraw(txCtx, application.WithdrawSegmentSelfPerformanceCommand{
			TenantID: rig.tenant, Operator: selfPerformingOperator, Segment: "SEG-ADOPT", Generation: generation,
		})
		return err
	})
	return result
}

func (rig selfPerformanceRig) head(t *testing.T) ports.ActualFulfillmentSegmentCatalogueRow {
	t.Helper()
	listed, err := rig.catalogue.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"segment": {"SEG-ADOPT"}}))
	if err != nil || len(listed.Rows) != 1 {
		t.Fatalf("读段头：%+v err=%v", listed.Rows, err)
	}
	return listed.Rows[0]
}

func (rig selfPerformanceRig) notAdopted(t *testing.T) int {
	t.Helper()
	listed, err := rig.catalogue.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
		segmentQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"adoptionStanding": {"NOT_ADOPTED"}}))
	if err != nil {
		t.Fatal(err)
	}
	return len(listed.Rows)
}

func (rig selfPerformanceRig) standing(t *testing.T) ports.SegmentCostStanding {
	t.Helper()
	standings, err := rig.standings.SegmentCostStandingsOfObjects(t.Context(), rig.tenant, []string{"parcel-1"})
	if err != nil || len(standings) != 1 {
		t.Fatalf("成本状况：%+v err=%v", standings, err)
	}
	return standings[0]
}

// 声明落成第一代、原样重交不多一行；段头答 SELF_PERFORMED 并带那一代，未采用一筛不再点名它，按件的成本状况读出自营；段上声明着
// 自营时采用答 SEGMENT_SELF_PERFORMED、不落连线。解除之后段头回到 NOT_ADOPTED、标出那一代已解除，成本状况不再自营；接在第一代
// 之后再声明落成第二代。
func TestASelfPerformanceDeclarationIsReadBackByTheCatalogueAndTheCostStanding(t *testing.T) {
	rig := newSelfPerformanceRig(t)
	if rig.notAdopted(t) != 1 {
		t.Fatal("声明之前 SEG-ADOPT 应答未采用")
	}
	if declared := rig.declare(t, "SYN 本公司车队跑这一程", 0); declared.Outcome() != application.SelfPerformanceDeclared {
		t.Fatalf("声明 = %q", declared.Outcome())
	}
	if again := rig.declare(t, "SYN 本公司车队跑这一程", 0); again.Outcome() != application.SelfPerformanceDeclarationExisting {
		t.Fatalf("原样重交 = %q", again.Outcome())
	}
	if rows := rig.count(t, "segment_self_performance"); rows != 1 {
		t.Fatalf("声明册 %d 行，want 1", rows)
	}
	head := rig.head(t)
	if head.AdoptionStanding != ports.AdoptionStandingSelfPerformed || head.SelfPerformance == nil || head.SelfPerformance.Generation != 1 ||
		head.SelfPerformance.Withdrawn || head.SelfPerformance.Basis != "SYN 本公司车队跑这一程" || head.SelfPerformance.DeclaredBy != selfPerformingOperator {
		t.Fatalf("声明之后的段头 = %s %+v", head.AdoptionStanding, head.SelfPerformance)
	}
	if rig.notAdopted(t) != 0 {
		t.Fatal("自营的段仍落在未采用一筛里")
	}
	if standing := rig.standing(t); !standing.SelfPerformed || standing.Commissioned {
		t.Fatalf("声明之后的成本状况 = %+v", standing)
	}
	if outcome := rig.adopt(t, "SEG-ADOPT", 0); outcome != application.CommissionAdoptionSegmentSelfPerformed {
		t.Fatalf("自营的段上采用 = %q", outcome)
	}
	if rows := rig.count(t, "segment_commission_adoption"); rows != 0 {
		t.Fatalf("自营的段上落了 %d 行采用", rows)
	}

	if withdrawn := rig.withdrawSelfPerformance(t, 1); withdrawn.Outcome() != application.SelfPerformanceWithdrawn {
		t.Fatalf("解除 = %q", withdrawn.Outcome())
	}
	if again := rig.withdrawSelfPerformance(t, 1); again.Outcome() != application.SelfPerformanceWithdrawalExisting {
		t.Fatalf("原样重交解除 = %q", again.Outcome())
	}
	head = rig.head(t)
	if head.AdoptionStanding != ports.AdoptionStandingNotAdopted || head.SelfPerformance == nil || !head.SelfPerformance.Withdrawn {
		t.Fatalf("解除之后的段头 = %s %+v", head.AdoptionStanding, head.SelfPerformance)
	}
	if standing := rig.standing(t); standing.SelfPerformed {
		t.Fatalf("解除之后的成本状况 = %+v", standing)
	}
	if replayed := rig.declare(t, "SYN 本公司车队跑这一程", 0); replayed.Outcome() != application.SelfPerformanceDeclarationAlreadyWithdrawn {
		t.Fatalf("解除之后旧声明重交 = %q", replayed.Outcome())
	}
	second := rig.declare(t, "SYN 本公司车队跑这一程", 1)
	if record, _ := second.Declaration(); second.Outcome() != application.SelfPerformanceDeclared || record.Generation != 2 {
		t.Fatalf("接在第一代之后 = %q", second.Outcome())
	}
	if rows, withdrawals := rig.count(t, "segment_self_performance"), rig.count(t, "segment_self_performance_withdrawal"); rows != 2 || withdrawals != 1 {
		t.Fatalf("声明 %d 行、解除 %d 行，want 2 / 1", rows, withdrawals)
	}
}

// 册的 Save 不越过代次链：这一段还有当前声明、或代次不是下一代，答已登记、不落行。
func TestTheSelfPerformanceRegisterKeepsOneCurrentGenerationPerSegment(t *testing.T) {
	rig := newSelfPerformanceRig(t)
	if declared := rig.declare(t, "SYN 依据", 0); declared.Outcome() != application.SelfPerformanceDeclared {
		t.Fatalf("声明 = %q", declared.Outcome())
	}
	record, _ := rig.declare(t, "SYN 依据", 0).Declaration()
	for name, generation := range map[string]int{"同一代": 1, "跳过当前那一代": 2} {
		attempt := record
		attempt.Generation = generation
		var outcome ports.SelfPerformanceSaveOutcome
		mustWithinDeliveryTransaction(t, rig.stores.transactor, t.Context(), func(txCtx context.Context) error {
			var err error
			outcome, err = rig.stores.selfPerformances.SaveSelfPerformance(txCtx, attempt)
			return err
		})
		if outcome != ports.SelfPerformanceAlreadyRegistered {
			t.Fatalf("%s：outcome = %d", name, outcome)
		}
	}
}

// Covers: PBC-08——声明册的两把写口在事务之外一律拒，断言指名 ErrTransactionRequired。
func TestSelfPerformanceWritesRefuseToRunOutsideATransaction(t *testing.T) {
	stores := newAdoptionStores(t)
	selfPerformances, err := adapter.NewSegmentSelfPerformances(stores.db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := deliveryValue(t, domain.NewTenantID, "tenant-1")
	segment := deliveryValue(t, domain.NewFulfillmentSegmentReference, "SEG-ADOPT")
	by := deliveryValue(t, domain.NewRegistrantReference, selfPerformingOperator)
	declaration, err := domain.RehydrateSegmentSelfPerformance(domain.RehydrateSegmentSelfPerformanceSpec{
		TenantID: tenant, Segment: segment, Basis: "SYN 依据", DeclaredBy: by,
	})
	if err != nil {
		t.Fatal(err)
	}
	key := ports.SegmentSelfPerformanceKey{TenantID: tenant, Segment: segment}
	if _, err := selfPerformances.SaveSelfPerformance(t.Context(), ports.SegmentSelfPerformanceRecord{
		Key: key, ContentDigest: "SYN-DIGEST", Declaration: declaration, RecordedAt: segmentEnteredAtFixture, Generation: 1,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务落声明应返回 ErrTransactionRequired，实得：%v", err)
	}
	withdrawal, err := domain.RehydrateSegmentSelfPerformanceWithdrawal(tenant, segment, 1, by)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := selfPerformances.SaveSelfPerformanceWithdrawal(t.Context(), ports.SegmentSelfPerformanceWithdrawalRecord{
		Key: key, Withdrawal: withdrawal, RecordedAt: segmentEnteredAtFixture,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务落解除应返回 ErrTransactionRequired，实得：%v", err)
	}
}
