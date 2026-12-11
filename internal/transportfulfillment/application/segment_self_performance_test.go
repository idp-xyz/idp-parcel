package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 声明本段由本公司自营与解除它的编排用例。证据只记 S。

const selfPerformingOperator = "https://dex.syn.example#SYN-OPERATOR-SELF-RUN-01"

// selfPerformanceStoreDouble 照迁移 TF 0066 办：各代排成一条线，只有最后一代可能没解除；新一代只在上一代已解除且恰是下一代时落。
type selfPerformanceStoreDouble struct {
	generations map[string][]ports.SegmentSelfPerformanceRecord
	findErr     error
	saves       int
}

func newSelfPerformanceStore() *selfPerformanceStoreDouble {
	return &selfPerformanceStoreDouble{generations: map[string][]ports.SegmentSelfPerformanceRecord{}}
}

func selfPerformanceKey(key ports.SegmentSelfPerformanceKey) string {
	return key.TenantID.String() + "|" + key.Segment.String()
}

func (double *selfPerformanceStoreDouble) FindLatestSelfPerformance(
	_ context.Context, key ports.SegmentSelfPerformanceKey,
) (ports.SegmentSelfPerformanceRecord, bool, error) {
	if double.findErr != nil {
		return ports.SegmentSelfPerformanceRecord{}, false, double.findErr
	}
	chain := double.generations[selfPerformanceKey(key)]
	if len(chain) == 0 {
		return ports.SegmentSelfPerformanceRecord{}, false, nil
	}
	return chain[len(chain)-1], true, nil
}

func (double *selfPerformanceStoreDouble) FindSelfPerformanceGeneration(
	_ context.Context, key ports.SegmentSelfPerformanceKey, generation int,
) (ports.SegmentSelfPerformanceRecord, bool, error) {
	chain := double.generations[selfPerformanceKey(key)]
	if generation < 1 || generation > len(chain) {
		return ports.SegmentSelfPerformanceRecord{}, false, nil
	}
	return chain[generation-1], true, nil
}

func (double *selfPerformanceStoreDouble) SaveSelfPerformance(
	_ context.Context, record ports.SegmentSelfPerformanceRecord,
) (ports.SelfPerformanceSaveOutcome, error) {
	double.saves++
	chain := double.generations[selfPerformanceKey(record.Key)]
	if (len(chain) > 0 && chain[len(chain)-1].Current()) || record.Generation != len(chain)+1 {
		return ports.SelfPerformanceAlreadyRegistered, nil
	}
	double.generations[selfPerformanceKey(record.Key)] = append(chain, record)
	return ports.SelfPerformanceSaved, nil
}

func (double *selfPerformanceStoreDouble) SaveSelfPerformanceWithdrawal(
	_ context.Context, record ports.SegmentSelfPerformanceWithdrawalRecord,
) (ports.SelfPerformanceSaveOutcome, error) {
	chain := double.generations[selfPerformanceKey(record.Key)]
	generation := record.Withdrawal.Generation()
	if generation < 1 || generation > len(chain) {
		return ports.SelfPerformanceSaveOutcomeInvalid, errors.New("那一代声明不在册")
	}
	if !chain[generation-1].Current() {
		return ports.SelfPerformanceAlreadyRegistered, nil
	}
	withdrawn := record
	chain[generation-1].Withdrawal = &withdrawn
	return ports.SelfPerformanceSaved, nil
}

type selfPerformanceRig struct {
	*commissionAdoptionFixture
	declarer  *application.DeclareSegmentSelfPerformanceHandler
	withdrawn *application.WithdrawSegmentSelfPerformanceHandler
}

func newSelfPerformanceRig(t *testing.T) selfPerformanceRig {
	t.Helper()
	fixture := newCommissionAdoptionFixture(t)
	return selfPerformanceRig{
		commissionAdoptionFixture: fixture,
		declarer: application.NewDeclareSegmentSelfPerformanceHandler(application.DeclareSegmentSelfPerformanceDeps{
			SelfPerformances: fixture.selfPerformances, Adoptions: fixture.adoptions, Segments: fixture.segments,
			SegmentLock: fixture.scopes, Clock: commissionClock{at: commissionNowAt},
		}),
		withdrawn: application.NewWithdrawSegmentSelfPerformanceHandler(application.WithdrawSegmentSelfPerformanceDeps{
			SelfPerformances: fixture.selfPerformances, SegmentLock: fixture.scopes, Clock: commissionClock{at: commissionNowAt},
		}),
	}
}

func declareCommand(segment, basis string, after int) application.DeclareSegmentSelfPerformanceCommand {
	tenant, _ := domain.NewTenantID("tenant-1")
	return application.DeclareSegmentSelfPerformanceCommand{
		TenantID: tenant, Operator: selfPerformingOperator, Segment: segment, Basis: basis, AfterGeneration: after,
	}
}

func withdrawSelfPerformanceCommand(segment string, generation int) application.WithdrawSegmentSelfPerformanceCommand {
	tenant, _ := domain.NewTenantID("tenant-1")
	return application.WithdrawSegmentSelfPerformanceCommand{TenantID: tenant, Operator: selfPerformingOperator, Segment: segment, Generation: generation}
}

func (rig selfPerformanceRig) declare(t *testing.T, command application.DeclareSegmentSelfPerformanceCommand) application.SelfPerformanceDeclarationResult {
	t.Helper()
	result, err := rig.declarer.Declare(context.Background(), command)
	if err != nil {
		t.Fatalf("声明：%v", err)
	}
	return result
}

func (rig selfPerformanceRig) withdraw(t *testing.T, segment string, generation int) application.SelfPerformanceWithdrawalResult {
	t.Helper()
	result, err := rig.withdrawn.Withdraw(context.Background(), withdrawSelfPerformanceCommand(segment, generation))
	if err != nil {
		t.Fatalf("解除：%v", err)
	}
	return result
}

// 声明落成第一代，记下依据与声明人，在段锁下判；同一句依据原样重交答已有，换一句答冲突并回显在册那一代，都不多落一行。
func TestDeclaringSelfPerformanceRecordsTheFirstGenerationAndAnswersReplays(t *testing.T) {
	rig := newSelfPerformanceRig(t)

	declared := rig.declare(t, declareCommand("SEG-1", "SYN 本公司车队跑这一程", 0))
	record, present := declared.Declaration()
	if declared.Outcome() != application.SelfPerformanceDeclared || !present || record.Generation != 1 ||
		record.Declaration.Basis() != "SYN 本公司车队跑这一程" || record.Declaration.DeclaredBy().String() != selfPerformingOperator {
		t.Fatalf("声明 = %q %+v", declared.Outcome(), record)
	}
	if len(rig.scopes.held) != 1 || rig.scopes.held[0].String() != "SEG-1" {
		t.Fatalf("声明没在段锁下判：%v", rig.scopes.held)
	}

	if again := rig.declare(t, declareCommand("SEG-1", "SYN 本公司车队跑这一程", 0)); again.Outcome() != application.SelfPerformanceDeclarationExisting {
		t.Fatalf("原样重交 = %q", again.Outcome())
	}
	conflict := rig.declare(t, declareCommand("SEG-1", "SYN 另一句依据", 0))
	if stored, _ := conflict.Declaration(); conflict.Outcome() != application.SelfPerformanceDeclarationConflict || stored.Declaration.Basis() != "SYN 本公司车队跑这一程" {
		t.Fatalf("换依据 = %q", conflict.Outcome())
	}
	if rig.selfPerformances.saves != 1 {
		t.Fatalf("落了 %d 次声明，want 1", rig.selfPerformances.saves)
	}
}

// 依据空白、段不在册、取不到段锁各成一格，都不落声明。
func TestADeclarationWithoutBasisOrSegmentOrLockLeavesNothing(t *testing.T) {
	rig := newSelfPerformanceRig(t)
	if blank := rig.declare(t, declareCommand("SEG-1", "  ", 0)); blank.Outcome() != application.SelfPerformanceDeclarationNotAccepted || blank.NotAcceptedField() != "basis" {
		t.Fatalf("依据空白 = %q %q", blank.Outcome(), blank.NotAcceptedField())
	}
	if missing := rig.declare(t, declareCommand("SEG-UNKNOWN", "SYN 依据", 0)); missing.Outcome() != application.SelfPerformanceDeclarationSegmentNotFound {
		t.Fatalf("段不在册 = %q", missing.Outcome())
	}
	rig.scopes.err = errors.New("锁不可用")
	if locked := rig.declare(t, declareCommand("SEG-1", "SYN 依据", 0)); locked.Outcome() != application.SelfPerformanceDeclarationUndecided ||
		locked.UndecidedReason() != application.SelfPerformanceSegmentLockUnavailable {
		t.Fatalf("取不到段锁 = %q %q", locked.Outcome(), locked.UndecidedReason())
	}
	if rig.selfPerformances.saves != 0 {
		t.Fatalf("落了 %d 次声明", rig.selfPerformances.saves)
	}
}

// 自营与外包互斥，两个方向都拒：段上有当前采用，声明答段已采用委托并回显那一代采用；段上有当前自营声明，采用答段已声明自营并回显
// 那一代声明，不落连线、不动委托。
func TestSelfPerformanceAndCommissionAdoptionExcludeEachOther(t *testing.T) {
	rig := newSelfPerformanceRig(t)

	adopted, err := rig.adopter.Adopt(context.Background(), adoptCommand("SEG-1", "commission-1", "partner-1"))
	if err != nil || adopted.Outcome() != application.CommissionAdopted {
		t.Fatalf("采用 = %q %v", adopted.Outcome(), err)
	}
	refused := rig.declare(t, declareCommand("SEG-1", "SYN 依据", 0))
	adoption, present := refused.Adoption()
	if refused.Outcome() != application.SelfPerformanceDeclarationSegmentAdopted || !present || adoption.Adoption.Commission().String() != "commission-1" {
		t.Fatalf("已采用的段上声明自营 = %q", refused.Outcome())
	}
	if rig.selfPerformances.saves != 0 {
		t.Fatal("已采用的段上落了自营声明")
	}

	if declared := rig.declare(t, declareCommand("SEG-2", "SYN 依据", 0)); declared.Outcome() != application.SelfPerformanceDeclared {
		t.Fatalf("声明 SEG-2 = %q", declared.Outcome())
	}
	adoptionSaves := rig.adoptions.saves
	blocked, err := rig.adopter.Adopt(context.Background(), adoptCommand("SEG-2", "commission-1", "partner-1"))
	echoed, present := blocked.SelfPerformance()
	if err != nil || blocked.Outcome() != application.CommissionAdoptionSegmentSelfPerformed || !present || echoed.Generation != 1 {
		t.Fatalf("自营的段上采用 = %q %v", blocked.Outcome(), err)
	}
	if rig.adoptions.saves != adoptionSaves {
		t.Fatal("自营的段上落了采用连线")
	}
	if got := blocked.Outcome().String(); got != "SEGMENT_SELF_PERFORMED" {
		t.Fatalf("线上词 = %q", got)
	}
}

// 解除点名代次，总是允许：解除成立、原样重交答重放；点名不存在的一代答代次不是当前并回显最近那一代；从没声明过答不在册。解除之后
// 解除之前那一次声明原样重交答已被解除，点名接在第一代之后落成第二代；解除之后同一段可以改为采用委托。
func TestWithdrawingSelfPerformanceNamesItsGenerationAndReopensTheSegment(t *testing.T) {
	rig := newSelfPerformanceRig(t)
	if none := rig.withdraw(t, "SEG-1", 1); none.Outcome() != application.SelfPerformanceWithdrawalNotFound {
		t.Fatalf("从没声明过 = %q", none.Outcome())
	}
	rig.declare(t, declareCommand("SEG-1", "SYN 依据", 0))

	withdrawn := rig.withdraw(t, "SEG-1", 1)
	record, _ := withdrawn.Declaration()
	if withdrawn.Outcome() != application.SelfPerformanceWithdrawn || record.Withdrawal == nil ||
		record.Withdrawal.Withdrawal.WithdrawnBy().String() != selfPerformingOperator {
		t.Fatalf("解除 = %q %+v", withdrawn.Outcome(), record)
	}
	if again := rig.withdraw(t, "SEG-1", 1); again.Outcome() != application.SelfPerformanceWithdrawalExisting {
		t.Fatalf("原样重交解除 = %q", again.Outcome())
	}
	if wrong := rig.withdraw(t, "SEG-1", 2); wrong.Outcome() != application.SelfPerformanceWithdrawalGenerationNotCurrent {
		t.Fatalf("点名不存在的一代 = %q", wrong.Outcome())
	}

	replayed := rig.declare(t, declareCommand("SEG-1", "SYN 依据", 0))
	if latest, _ := replayed.Declaration(); replayed.Outcome() != application.SelfPerformanceDeclarationAlreadyWithdrawn || latest.Generation != 1 {
		t.Fatalf("解除之后旧声明重交 = %q", replayed.Outcome())
	}
	second := rig.declare(t, declareCommand("SEG-1", "SYN 依据", 1))
	if record, _ := second.Declaration(); second.Outcome() != application.SelfPerformanceDeclared || record.Generation != 2 {
		t.Fatalf("接在第一代之后 = %q", second.Outcome())
	}
	if withdrawn := rig.withdraw(t, "SEG-1", 2); withdrawn.Outcome() != application.SelfPerformanceWithdrawn {
		t.Fatalf("解除第二代 = %q", withdrawn.Outcome())
	}
	adopted, err := rig.adopter.Adopt(context.Background(), adoptCommand("SEG-1", "commission-1", "partner-1"))
	if err != nil || adopted.Outcome() != application.CommissionAdopted {
		t.Fatalf("解除自营之后采用 = %q %v", adopted.Outcome(), err)
	}
}
