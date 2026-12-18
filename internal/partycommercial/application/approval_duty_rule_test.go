package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// dutyRuleBook 是规则册的内存替身：一租户一条，判据同真册。
type dutyRuleBook struct {
	records map[string]ports.ApprovalDutyRuleRecord
}

func (book *dutyRuleBook) ReadApprovalDutyRuleRecord(_ context.Context, tenant domain.TenantID) (ports.ApprovalDutyRuleRecord, bool, error) {
	record, found := book.records[tenant.String()]
	return record, found, nil
}

func (book *dutyRuleBook) RegisterApprovalDutyRule(
	_ context.Context,
	rule domain.ApprovalDutyRule,
	registrant domain.OperatorSubjectReference,
) (ports.ApprovalDutyRuleSaveOutcome, error) {
	if book.records == nil {
		book.records = map[string]ports.ApprovalDutyRuleRecord{}
	}
	existing, found := book.records[rule.Tenant().String()]
	if !found {
		book.records[rule.Tenant().String()] = ports.ApprovalDutyRuleRecord{
			Rule: rule, RegisteredAt: time.Date(2026, 12, 3, 8, 0, 0, 0, time.UTC), Registrant: registrant,
		}
		return ports.ApprovalDutyRuleSaved, nil
	}
	existingLevel, _ := existing.Rule.RequiredApproverLevel()
	level, _ := rule.RequiredApproverLevel()
	if existing.Rule.RequiresDistinctSubjects() == rule.RequiresDistinctSubjects() && existingLevel == level {
		return ports.ApprovalDutyRuleAlreadyRegistered, nil
	}
	return ports.ApprovalDutyRuleContentConflict, nil
}

type holdableLevels []domain.AuthorityLevel

func (levels holdableLevels) HoldableApproverLevels() []domain.AuthorityLevel { return levels }

func dutyRuleValue[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	value, err := construct(raw)
	if err != nil {
		t.Fatalf("构造 %q：%v", raw, err)
	}
	return value
}

// Covers: 审批职责规则在管理台上的登记——头一次登上并记下登记人；同样的一条再登是重放；换一条登是冲突，册上不动，
// 答案带着册上现在的那一条。
func TestTheApprovalDutyRuleIsRegisteredOnceAndNeverOverwritten(t *testing.T) {
	book := &dutyRuleBook{}
	writer := dutyRuleValue(t, domain.NewAuthorityLevel, "REGISTRY_CONFIGURATION_WRITE")
	handler, err := application.NewRegisterApprovalDutyRuleHandler(book, holdableLevels{writer})
	if err != nil {
		t.Fatal(err)
	}
	tenant := dutyRuleValue(t, domain.NewTenantID, "SYN-TENANT-01")
	admin := dutyRuleValue(t, domain.NewOperatorSubjectReference, "issuer#admin")
	other := dutyRuleValue(t, domain.NewOperatorSubjectReference, "issuer#other-admin")

	first, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: tenant, RequiresDistinctSubjects: true, Registrant: admin,
	})
	if err != nil || first.Outcome != application.ApprovalDutyRuleRegistrationRecorded || !first.OnRegister {
		t.Fatalf("头一次登记：%+v err=%v", first, err)
	}
	if first.Record.Registrant != admin || !first.Record.Rule.RequiresDistinctSubjects() {
		t.Fatalf("登上的不是这一条：%+v", first.Record)
	}

	replay, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: tenant, RequiresDistinctSubjects: true, Registrant: other,
	})
	if err != nil || replay.Outcome != application.ApprovalDutyRuleRegistrationAlreadyOnRegister {
		t.Fatalf("同一条再登：%+v err=%v", replay, err)
	}
	if replay.Record.Registrant != admin {
		t.Fatalf("重放换掉了登记人：%v", replay.Record.Registrant)
	}

	conflict, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: tenant, RequiresDistinctSubjects: false, Registrant: other,
	})
	if err != nil || conflict.Outcome != application.ApprovalDutyRuleRegistrationConflict {
		t.Fatalf("换一条登：%+v err=%v", conflict, err)
	}
	if !conflict.Record.Rule.RequiresDistinctSubjects() || conflict.Record.Registrant != admin {
		t.Fatalf("冲突的答案没带册上原先那一条：%+v", conflict.Record)
	}
}

// Covers: 要求的等级没有任何操作者持得到时不登——登了就谁也批不了，而规则撞键不覆盖。持得到的等级照登。
func TestARuleThatNoApproverCouldEverSatisfyIsNotRegistered(t *testing.T) {
	book := &dutyRuleBook{}
	writer := dutyRuleValue(t, domain.NewAuthorityLevel, "REGISTRY_CONFIGURATION_WRITE")
	handler, err := application.NewRegisterApprovalDutyRuleHandler(book, holdableLevels{writer})
	if err != nil {
		t.Fatal(err)
	}
	tenant := dutyRuleValue(t, domain.NewTenantID, "SYN-TENANT-01")
	admin := dutyRuleValue(t, domain.NewOperatorSubjectReference, "issuer#admin")

	refused, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: tenant, RequiresDistinctSubjects: false,
		RequiredApproverLevel: dutyRuleValue(t, domain.NewAuthorityLevel, "SYN-LEVEL-NOBODY-HOLDS"), Registrant: admin,
	})
	if err != nil || refused.Outcome != application.ApprovalDutyRuleRegistrationLevelNotHoldable || refused.OnRegister {
		t.Fatalf("持不到的等级：%+v err=%v", refused, err)
	}
	if len(book.records) != 0 {
		t.Fatal("持不到的等级还是登上了")
	}

	taken, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: tenant, RequiresDistinctSubjects: false, RequiredApproverLevel: writer, Registrant: admin,
	})
	if err != nil || taken.Outcome != application.ApprovalDutyRuleRegistrationRecorded {
		t.Fatalf("持得到的等级：%+v err=%v", taken, err)
	}
	if level, required := taken.Record.Rule.RequiredApproverLevel(); !required || level != writer {
		t.Fatalf("登上的等级不对：%v %v", level, required)
	}
}

// Covers: 登记人只能来自认证结果，缺了不登；读回在册上没有时答未登记而不是错误，并带出可以要求的等级。
func TestTheRuleNeedsARegistrantAndReadsBackAsNotRegisteredWhenAbsent(t *testing.T) {
	book := &dutyRuleBook{}
	writer := dutyRuleValue(t, domain.NewAuthorityLevel, "REGISTRY_CONFIGURATION_WRITE")
	handler, err := application.NewRegisterApprovalDutyRuleHandler(book, holdableLevels{writer})
	if err != nil {
		t.Fatal(err)
	}
	tenant := dutyRuleValue(t, domain.NewTenantID, "SYN-TENANT-01")
	if _, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{Tenant: tenant}); err == nil {
		t.Fatal("没有登记人也登了")
	}

	query, err := application.NewQueryApprovalDutyRuleHandler(book, holdableLevels{writer})
	if err != nil {
		t.Fatal(err)
	}
	readback, err := query.Handle(t.Context(), tenant)
	if err != nil || readback.OnRegister {
		t.Fatalf("空册读回：%+v err=%v", readback, err)
	}
	if len(readback.HoldableLevels) != 1 || readback.HoldableLevels[0] != writer {
		t.Fatalf("可以要求的等级：%v", readback.HoldableLevels)
	}
}

type inactiveFirstVersion struct{ dutyRuleBook }

func (*inactiveFirstVersion) RegisterApprovalDutyRule(context.Context, domain.ApprovalDutyRule, domain.OperatorSubjectReference) (ports.ApprovalDutyRuleSaveOutcome, error) {
	return ports.ApprovalDutyRuleContentConflict, nil
}

func TestLegacyRegistrationConflictsBeforeFirstVersionIsActive(t *testing.T) {
	handler, err := application.NewRegisterApprovalDutyRuleHandler(&inactiveFirstVersion{}, holdableLevels{dutyRuleValue(t, domain.NewAuthorityLevel, "REGISTRY_CONFIGURATION_WRITE")})
	if err != nil {
		t.Fatal(err)
	}
	result, err := handler.Handle(t.Context(), application.RegisterApprovalDutyRuleCommand{
		Tenant: dutyRuleValue(t, domain.NewTenantID, "SYN-TENANT-01"), Registrant: dutyRuleValue(t, domain.NewOperatorSubjectReference, "SYN-ISS#SYN-ADMIN"),
	})
	if err != nil || result.Outcome != application.ApprovalDutyRuleRegistrationConflict || result.OnRegister {
		t.Fatal(result, err)
	}
}
