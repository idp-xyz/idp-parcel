package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件证承运商调整成本的登记与撤下，以及它怎样并进账单逐行匹配取预期成本的那一问。册是下面的内存替身，没有事务。

var costAdjustmentAt = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

type costAdjustmentStoreDouble struct {
	stored  map[string]domain.SupplierCostAdjustment
	payable map[string]bool
	// locked 依次记下被锁过的版本，found 依次记下被不带锁读过的版本。
	locked []string
	found  []string
	// evaluated 是按协议已经算出报关费的批次。
	evaluated map[string]bool
}

func newCostAdjustmentStoreDouble() *costAdjustmentStoreDouble {
	return &costAdjustmentStoreDouble{stored: map[string]domain.SupplierCostAdjustment{}, payable: map[string]bool{}}
}

func (double *costAdjustmentStoreDouble) FindSupplierCostAdjustment(_ context.Context, _ domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error) {
	double.found = append(double.found, version.String())
	adjustment, found := double.stored[version.String()]
	return adjustment, found, nil
}

func (double *costAdjustmentStoreDouble) LockSupplierCostAdjustment(_ context.Context, _ domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error) {
	double.locked = append(double.locked, version.String())
	adjustment, found := double.stored[version.String()]
	return adjustment, found, nil
}

func (double *costAdjustmentStoreDouble) InsertSupplierCostAdjustment(_ context.Context, _ domain.TenantID, adjustment domain.SupplierCostAdjustment) (bool, error) {
	if _, exists := double.stored[adjustment.Version().String()]; exists {
		return false, nil
	}
	double.stored[adjustment.Version().String()] = adjustment
	return true, nil
}

func (double *costAdjustmentStoreDouble) WithdrawSupplierCostAdjustment(_ context.Context, _ domain.TenantID, adjustment domain.SupplierCostAdjustment) (ports.SupplierCostAdjustmentWithdrawOutcome, error) {
	current, exists := double.stored[adjustment.Version().String()]
	if !exists || double.payable[adjustment.Version().String()] {
		return ports.SupplierCostAdjustmentNotWithdrawable, nil
	}
	if _, already := current.Withdrawal(); already {
		return ports.SupplierCostAdjustmentNotWithdrawable, nil
	}
	double.stored[adjustment.Version().String()] = adjustment
	return ports.SupplierCostAdjustmentWithdrawn, nil
}

func (double *costAdjustmentStoreDouble) HasPayableOnSupplierCostAdjustment(_ context.Context, _ domain.TenantID, version domain.SupplierCostVersionID) (bool, error) {
	return double.payable[version.String()], nil
}

func (double *costAdjustmentStoreDouble) StandingCustomsFee(_ context.Context, _ domain.TenantID, declaration string) (ports.StandingCustomsFee, error) {
	standing := ports.StandingCustomsFee{Evaluated: double.evaluated[declaration]}
	for version, adjustment := range double.stored {
		if _, withdrawn := adjustment.Withdrawal(); !withdrawn && adjustment.Kind() == domain.CustomsFeeCost && adjustment.Declaration() == declaration {
			standing.Manual = version
		}
	}
	return standing, nil
}

func (double *costAdjustmentStoreDouble) ListSupplierCostAdjustments(context.Context, domain.TenantID, ports.SupplierCostAdjustmentFilter, int) ([]domain.SupplierCostAdjustment, error) {
	return nil, nil
}

var _ ports.SupplierCostAdjustmentStore = (*costAdjustmentStoreDouble)(nil)

// parcelNotices 记下按件直接成本被通知重选料的包裹。
type parcelNotices struct{ parcels []string }

func (notices *parcelNotices) AfterParcel(_ context.Context, _ domain.TenantID, parcel domain.ParcelReference) error {
	notices.parcels = append(notices.parcels, parcel.String())
	return nil
}

func (notices *parcelNotices) AfterOccurrence(context.Context, domain.TenantID, domain.ChargeOccurrenceID, domain.OccurrenceVersion) error {
	return nil
}

func (notices *parcelNotices) AfterCharge(context.Context, domain.TenantID, domain.CustomerChargeID) error {
	return nil
}

func (notices *parcelNotices) AfterPayable(context.Context, domain.TenantID, domain.PayableID) error {
	return nil
}

func (notices *parcelNotices) RederiveParcels(_ context.Context, _ domain.TenantID, parcels []domain.ParcelReference) error {
	for _, parcel := range parcels {
		notices.parcels = append(notices.parcels, parcel.String())
	}
	return nil
}

type costAdjustmentFixture struct {
	tenant  domain.TenantID
	store   *costAdjustmentStoreDouble
	notices *parcelNotices
	handler *application.SupplierCostAdjustmentHandler
}

func newCostAdjustmentFixture(t *testing.T) *costAdjustmentFixture {
	t.Helper()
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	fixture := &costAdjustmentFixture{tenant: tenant, store: newCostAdjustmentStoreDouble(), notices: &parcelNotices{}}
	fixture.handler, err = application.NewSupplierCostAdjustmentHandler(application.SupplierCostAdjustmentDeps{
		Adjustments: fixture.store, FeeItems: cataloguedFeeItems{"SYN-FEE-RESIDENTIAL"}, Clock: billClock{at: costAdjustmentAt},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler.NoticeDirectOperating(fixture.notices)
	return fixture
}

func (fixture *costAdjustmentFixture) command(adjustment string) application.RegisterSupplierCostAdjustmentCommand {
	return application.RegisterSupplierCostAdjustmentCommand{
		TenantID: fixture.tenant, Adjustment: adjustment, Supplier: "SYN-PARTY-CARRIER", Parcels: []string{"SYN-PARCEL-1"},
		FeeItem: "SYN-FEE-RESIDENTIAL", Kind: "SURCHARGE", Basis: "residential delivery surcharge", Currency: "USD", AmountMinor: 550,
		Original: "SYN-CARRIER-NOTICE-1", EnteredBy: "OPERATOR/SYN-CLERK",
	}
}

// Covers: 登记——成立的落一笔，版本是 ADJ/ 加登记的人起的标识，并通知那件包裹重选料；同一标识同内容再投原样读回、不再
// 通知；同一标识另一份内容答冲突、不覆盖；缺格、种类词不认得、金额不为正都未受理并说哪一格。
func TestRegisteringASupplierCostAdjustmentIsIdempotentAndNeverOverwrites(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	registered, err := fixture.handler.Register(context.Background(), fixture.command(" SYN-ADJ-1 "))
	if err != nil || registered.Outcome() != application.SupplierCostAdjustmentRegistered {
		t.Fatalf("登记：%s %q %v", registered.Outcome(), registered.Refusal(), err)
	}
	adjustment, _ := registered.Adjustment()
	if adjustment.Version().String() != "ADJ/SYN-ADJ-1" || !adjustment.RegisteredAt().Equal(costAdjustmentAt) || len(fixture.notices.parcels) != 1 || fixture.notices.parcels[0] != "SYN-PARCEL-1" {
		t.Fatalf("登下的 = %+v，通知 %v", adjustment, fixture.notices.parcels)
	}

	replay := fixture.command("SYN-ADJ-1")
	replay.EnteredBy = "OPERATOR/SYN-OTHER"
	if again, err := fixture.handler.Register(context.Background(), replay); err != nil || again.Outcome() != application.SupplierCostAdjustmentAlreadyRegistered || len(fixture.notices.parcels) != 1 {
		t.Fatalf("同内容再投：%s %v（通知 %d 次）", again.Outcome(), err, len(fixture.notices.parcels))
	}
	changed := fixture.command("SYN-ADJ-1")
	changed.AmountMinor = 900
	conflict, err := fixture.handler.Register(context.Background(), changed)
	kept, _ := conflict.Adjustment()
	if _, amount := kept.Amount(); err != nil || conflict.Outcome() != application.SupplierCostAdjustmentConflict || amount != 550 {
		t.Fatalf("另一份内容：%s %v，册上金额 %d", conflict.Outcome(), err, amount)
	}

	for name, reshape := range map[string]func(*application.RegisterSupplierCostAdjustmentCommand){
		"no identifier": func(command *application.RegisterSupplierCostAdjustmentCommand) { command.Adjustment = " " },
		"unknown kind":  func(command *application.RegisterSupplierCostAdjustmentCommand) { command.Kind = "REFUND" },
		"zero amount":   func(command *application.RegisterSupplierCostAdjustmentCommand) { command.AmountMinor = 0 },
		"no original":   func(command *application.RegisterSupplierCostAdjustmentCommand) { command.Original = "" },
		"no parcel":     func(command *application.RegisterSupplierCostAdjustmentCommand) { command.Parcels = nil },
	} {
		command := fixture.command("SYN-ADJ-X")
		reshape(&command)
		if refused, err := fixture.handler.Register(context.Background(), command); err != nil ||
			refused.Outcome() != application.SupplierCostAdjustmentNotAccepted || refused.Refusal() == "" {
			t.Errorf("%s: %s %q %v", name, refused.Outcome(), refused.Refusal(), err)
		}
	}
	if len(fixture.store.stored) != 1 {
		t.Fatalf("未受理却落了：%d 笔", len(fixture.store.stored))
	}
}

// Covers: 撤下——登错了撤一次，记原因与撤的人，并通知那件包裹重选料；再撤原样读回；没有这一笔如实答；已经有审核应付依着
// 它的撤不了。每一次撤下都先锁住那一笔再查应付。
func TestWithdrawingASupplierCostAdjustmentIsRefusedOnceAPayableReliesOnIt(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	for _, name := range []string{"SYN-ADJ-1", "SYN-ADJ-2"} {
		if _, err := fixture.handler.Register(context.Background(), fixture.command(name)); err != nil {
			t.Fatal(err)
		}
	}
	withdraw := func(adjustment, reason string) application.SupplierCostAdjustmentResult {
		t.Helper()
		result, err := fixture.handler.Withdraw(context.Background(), application.WithdrawSupplierCostAdjustmentCommand{
			TenantID: fixture.tenant, Adjustment: adjustment, Reason: reason, WithdrawnBy: "OPERATOR/SYN-CLERK",
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}

	if result := withdraw("SYN-ADJ-MISSING", "SYN-WRONG-PARCEL"); result.Outcome() != application.SupplierCostAdjustmentNotFound {
		t.Fatalf("没有这一笔：%s", result.Outcome())
	}
	if result := withdraw("SYN-ADJ-1", " "); result.Outcome() != application.SupplierCostAdjustmentNotAccepted {
		t.Fatalf("不带原因：%s", result.Outcome())
	}
	withdrawn := withdraw("SYN-ADJ-1", "SYN-WRONG-PARCEL")
	adjustment, _ := withdrawn.Adjustment()
	withdrawal, has := adjustment.Withdrawal()
	if withdrawn.Outcome() != application.SupplierCostAdjustmentWithdrawnNow || !has || withdrawal.Reason != "SYN-WRONG-PARCEL" ||
		!withdrawal.WithdrawnAt.Equal(costAdjustmentAt) || len(fixture.notices.parcels) != 3 {
		t.Fatalf("撤下：%s %+v（通知 %d 次）", withdrawn.Outcome(), withdrawal, len(fixture.notices.parcels))
	}
	if result := withdraw("SYN-ADJ-1", "SYN-AGAIN"); result.Outcome() != application.SupplierCostAdjustmentAlreadyWithdrawn {
		t.Fatalf("再撤：%s", result.Outcome())
	}

	if locked := strings.Join(fixture.store.locked, " "); locked != "ADJ/SYN-ADJ-MISSING ADJ/SYN-ADJ-1 ADJ/SYN-ADJ-1 ADJ/SYN-ADJ-1" {
		t.Fatalf("撤下锁过的 = %q", locked)
	}

	fixture.store.payable["ADJ/SYN-ADJ-2"] = true
	relied := withdraw("SYN-ADJ-2", "SYN-WRONG-AMOUNT")
	kept, _ := relied.Adjustment()
	if _, gone := kept.Withdrawal(); relied.Outcome() != application.SupplierCostAdjustmentPayableFormed || gone {
		t.Fatalf("应付已形成：%s（撤下了 = %v）", relied.Outcome(), gone)
	}
}

type evaluatedCostsDouble struct {
	known map[string]bool
	err   error
	asked []string
}

func (double *evaluatedCostsDouble) LoadExpectedCost(_ context.Context, _ domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierExpectedCost, bool, error) {
	double.asked = append(double.asked, version.String())
	return domain.SupplierExpectedCost{}, double.known[version.String()], double.err
}

// Covers: 账单逐行匹配取预期成本的那一问——先问评价形成的，有就用它；没有而版本带调整成本的前缀，再问调整成本册，交回
// 的那一份标明出自调整成本；撤下的照样交回并带失效标记；不带前缀的不去问调整成本册；评价那一侧读不动原样上抛。
func TestBillMatchingFindsAnAdjustmentWhereNoEvaluatedCostExists(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	if _, err := fixture.handler.Register(context.Background(), fixture.command("SYN-ADJ-1")); err != nil {
		t.Fatal(err)
	}
	evaluated := &evaluatedCostsDouble{known: map[string]bool{"SYN-BUYSC-1": true}}
	costs := application.MatchableExpectedCosts{Evaluated: evaluated, Adjustments: fixture.store}
	load := func(version string) (domain.SupplierExpectedCost, bool, error) {
		id, err := domain.NewSupplierCostVersionID(version)
		if err != nil {
			t.Fatal(err)
		}
		return costs.LoadExpectedCost(context.Background(), fixture.tenant, id)
	}

	if cost, found, err := load("SYN-BUYSC-1"); err != nil || !found || cost.FromAdjustment() {
		t.Fatalf("评价形成的那一版：found = %v fromAdjustment = %v %v", found, cost.FromAdjustment(), err)
	}
	cost, found, err := load("ADJ/SYN-ADJ-1")
	_, amount := cost.SettlementAmount()
	if err != nil || !found || !cost.FromAdjustment() || amount != 550 || cost.Withdrawn() {
		t.Fatalf("调整成本：found = %v %+v %v", found, cost, err)
	}
	fixture.store.found = nil
	if _, found, err := load("SYN-UNKNOWN"); err != nil || found || len(fixture.store.found) != 0 {
		t.Fatalf("两边都没有、不带前缀的版本：found = %v %v，问过调整成本册 %v", found, err, fixture.store.found)
	}
	if asked := strings.Join(evaluated.asked, " "); asked != "SYN-BUYSC-1 ADJ/SYN-ADJ-1 SYN-UNKNOWN" {
		t.Fatalf("评价那一侧被问过的 = %q，每一问都该先到它", asked)
	}
	if _, found, err := load("ADJ/SYN-ADJ-MISSING"); err != nil || found {
		t.Fatalf("带前缀而册上没有：found = %v %v", found, err)
	}
	if _, err := fixture.handler.Withdraw(context.Background(), application.WithdrawSupplierCostAdjustmentCommand{
		TenantID: fixture.tenant, Adjustment: "SYN-ADJ-1", Reason: "SYN-WRONG-PARCEL", WithdrawnBy: "OPERATOR/SYN-CLERK",
	}); err != nil {
		t.Fatal(err)
	}
	if cost, found, err := load("ADJ/SYN-ADJ-1"); err != nil || !found || !cost.Withdrawn() {
		t.Fatalf("撤下的调整成本：found = %v withdrawn = %v %v", found, cost.Withdrawn(), err)
	}
	evaluated.err = errors.New("synthetic: cost register unavailable")
	if _, _, err := load("ADJ/SYN-ADJ-1"); err == nil || !strings.Contains(err.Error(), "unavailable") {
		t.Fatalf("评价那一侧读不动没有上抛：%v", err)
	}
}

// declaredParcelsDouble 按报关批次答它载着哪几件。
type declaredParcelsDouble map[string][]string

func (double declaredParcelsDouble) DeclaredParcels(_ context.Context, _ domain.TenantID, declaration string) ([]string, bool, error) {
	parcels, found := double[declaration]
	return parcels, found, nil
}

// Covers: 登一笔指着报关批次的费用——落在那一批的成员上，登下之后那几件都重选料；再列包裹、没有这个批次、没接上关务各有一句原因；
// 一个批次只有一笔报关费：已按协议算出、已经登过都不再登，同一标识同内容再投仍读回原样；同一批的服务费不受这条限制；撤下之后
// 可以重登。
func TestAManualCustomsFeeLandsOnTheDeclaredParcelsOncePerDeclaration(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	fixture.store.evaluated = map[string]bool{"SYN-DU-AUTO": true}
	customs := func(adjustment, declaration string) application.RegisterSupplierCostAdjustmentCommand {
		command := fixture.command(adjustment)
		command.Parcels, command.Kind, command.Declaration = nil, "CUSTOMS_FEE", declaration
		command.IncurredAt = costAdjustmentAt.Add(-time.Hour)
		return command
	}
	register := func(command application.RegisterSupplierCostAdjustmentCommand) application.SupplierCostAdjustmentResult {
		t.Helper()
		result, err := fixture.handler.Register(context.Background(), command)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if unwired := register(customs("SYN-CUS-1", "SYN-DU-1")); unwired.Outcome() != application.SupplierCostAdjustmentNotAccepted {
		t.Fatalf("没接上关务：%s", unwired.Outcome())
	}
	fixture.handler.WithDeclarations(declaredParcelsDouble{
		"SYN-DU-1": {"SYN-PARCEL-2", "SYN-PARCEL-1"}, "SYN-DU-AUTO": {"SYN-PARCEL-3"},
	})

	registered := register(customs("SYN-CUS-1", " SYN-DU-1 "))
	adjustment, _ := registered.Adjustment()
	if registered.Outcome() != application.SupplierCostAdjustmentRegistered || adjustment.Declaration() != "SYN-DU-1" ||
		strings.Join(fixture.notices.parcels, " ") != "SYN-PARCEL-1 SYN-PARCEL-2" {
		t.Fatalf("登记 = %s %q，通知 %v", registered.Outcome(), registered.Refusal(), fixture.notices.parcels)
	}
	if replayed := register(customs("SYN-CUS-1", "SYN-DU-1")); replayed.Outcome() != application.SupplierCostAdjustmentAlreadyRegistered {
		t.Fatalf("同内容再投 = %s", replayed.Outcome())
	}

	listed := customs("SYN-CUS-2", "SYN-DU-1")
	listed.Parcels = []string{"SYN-PARCEL-1"}
	for name, refused := range map[string]struct {
		command application.RegisterSupplierCostAdjustmentCommand
		says    string
	}{
		"列了包裹":   {listed, "不再列包裹"},
		"没有这一批":  {customs("SYN-CUS-2", "SYN-DU-NONE"), "没有这个报关批次"},
		"已按协议算出": {customs("SYN-CUS-2", "SYN-DU-AUTO"), "自动算出"},
		"已经登过":   {customs("SYN-CUS-2", "SYN-DU-1"), "ADJ/SYN-CUS-1"},
	} {
		if result := register(refused.command); result.Outcome() != application.SupplierCostAdjustmentNotAccepted || !strings.Contains(result.Refusal(), refused.says) {
			t.Errorf("%s = %s %q，want 含 %q", name, result.Outcome(), result.Refusal(), refused.says)
		}
	}

	inspection := customs("SYN-INSPECTION-1", "SYN-DU-AUTO")
	inspection.Kind = "SERVICE_FEE"
	if result := register(inspection); result.Outcome() != application.SupplierCostAdjustmentRegistered {
		t.Fatalf("同一批另外的查验费 = %s %q", result.Outcome(), result.Refusal())
	}
	if _, err := fixture.handler.Withdraw(context.Background(), application.WithdrawSupplierCostAdjustmentCommand{
		TenantID: fixture.tenant, Adjustment: "SYN-CUS-1", Reason: "SYN-WRONG-AMOUNT", WithdrawnBy: "OPERATOR/SYN-CLERK",
	}); err != nil {
		t.Fatal(err)
	}
	if again := register(customs("SYN-CUS-2", "SYN-DU-1")); again.Outcome() != application.SupplierCostAdjustmentRegistered {
		t.Fatalf("撤下之后重登 = %s %q", again.Outcome(), again.Refusal())
	}
}
