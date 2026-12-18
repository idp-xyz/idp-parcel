package postgres_test

import (
	"context"
	"testing"
	"time"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
)

func TestGrantActionsKeepAttributionAndNeverOverwrite(t *testing.T) {
	book := newOperatorRegister(t)
	who := subjectOf(t, syntheticIssuer, "SYN-ADMIN")
	target := subjectOf(t, syntheticIssuer, "SYN-TARGET")
	for _, sub := range []ai.OperatorSubject{who, target} {
		expectOutcome(t, "绑定", book.bind(t, bindingOf(t, sub, tenantOne, "SYN-BIND")), ai.OperatorRegistrationRecorded)
	}
	const id = "SYN-G"
	grant := grantOf(t, tenantOne, id, target, ai.CapabilityMasterDataAndOperationsRead, grantStartsAt.Truncate(time.Microsecond), time.Time{}).AttributedTo(who, "SYN-A")
	temporary, err := ai.NewOperatorGrant(tenantOne, "SYN-TEMP", target, ai.CapabilityMasterDataAndOperationsRead, grant.Interval(), "临时授权 · SYN-01")
	if err != nil {
		t.Fatal(err)
	}
	expectOutcome(t, "临时授予缺结束时间", book.grant(t, temporary.AttributedTo(who, "SYN-TEMPORARY")), ai.OperatorGrantInvalidPeriod)
	expectOutcome(t, "授予", book.grant(t, grant), ai.OperatorRegistrationRecorded)
	expectOutcome(t, "重试", book.grant(t, grant), ai.OperatorRegistrationAlreadyRegistered)
	correct := func(tenant, batch, basis string, version int) ai.OperatorRegistrationOutcome {
		return book.within(t, func(ctx context.Context) (ai.OperatorRegistrationOutcome, error) {
			return book.registry.CorrectGrantBasis(ctx, ai.GrantBasisCorrection{TenantID: tenant, GrantID: id, BatchID: batch, Actor: who, Basis: basis, ExpectedRevision: version})
		})
	}
	expectOutcome(t, "隔离", correct(tenantTwo, "SYN-B", "岗位调整", 0), ai.OperatorGrantNotRegistered)
	expectOutcome(t, "原因更正", correct(tenantOne, "SYN-B", "岗位调整", 0), ai.OperatorRegistrationRecorded)
	expectOutcome(t, "更正重试", correct(tenantOne, "SYN-B", "岗位调整", 0), ai.OperatorRegistrationAlreadyRegistered)
	expectOutcome(t, "冲突", correct(tenantOne, "SYN-C", "其他", 0), ai.OperatorRegistrationContentConflict)
	expectOutcome(t, "有效期冲突", correct(tenantOne, "SYN-C", "临时授权", 1), ai.OperatorGrantInvalidPeriod)
	expectOutcome(t, "再次更正", correct(tenantOne, "SYN-C", "其他", 1), ai.OperatorRegistrationRecorded)
	expectOutcome(t, "过期", book.grant(t, grantOf(t, tenantOne, "SYN-OLD", target, ai.CapabilityMasterDataAndOperationsRead, grantStartsAt, grantStartsAt.Add(time.Hour)).AttributedTo(who, "SYN-X")), ai.OperatorGrantInvalidPeriod)
	recorded, found, err := book.registry.FindGrant(t.Context(), tenantOne, id)
	if err != nil || !found || recorded.Grant().Basis() != grant.Basis() || !recorded.Grant().Interval().StartsAt().Equal(grant.Interval().StartsAt()) {
		t.Fatalf("更正改变了原授予 %v %v", recorded, err)
	}
	rev := revocationOf(t, tenantOne, id, grantStartsAt.Add(time.Hour), "SYN-END").AttributedTo(who, "SYN-D")
	expectOutcome(t, "撤销", book.revoke(t, rev), ai.OperatorRegistrationRecorded)
	expectOutcome(t, "撤销重放", book.revoke(t, rev), ai.OperatorRegistrationAlreadyRegistered)
	page, err := book.registry.ListOperators(t.Context(), tenantOne, 20, firstPage(t, ai.OperatorCataloguePages))
	if err != nil {
		t.Fatal(err)
	}
	var foundActions int
	for _, op := range page.Rows {
		for _, g := range op.Grants() {
			history := g.Actions()
			foundActions += len(history)
			if len(history) != 4 || history[0].BatchID != "SYN-A" || history[1].Basis != "岗位调整" || history[2].Revision != 2 || history[3].Kind != "REVOKE" || history[3].Subject != who.Subject() || history[3].RecordedAt.IsZero() {
				t.Fatalf("历史不全 %v", history)
			}
		}
	}
	if foundActions != 4 {
		t.Fatalf("事件数 %d", foundActions)
	}
}
