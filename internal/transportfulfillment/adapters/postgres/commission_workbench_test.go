package postgres_test

import (
	"testing"

	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// Covers: 运输委托签的读面——段在采用之前答没采用，采用之后带当前那一代，解除之后又答没采用；委托连同成员与服务方列出。
func TestTheCommissionWorkbenchShowsWhichSegmentsStillNeedACommission(t *testing.T) {
	rig := newWithdrawalRig(t)
	workbench, err := adapter.NewCommissionWorkbench(rig.stores.db)
	if err != nil {
		t.Fatal(err)
	}
	current := func() (string, int) {
		t.Helper()
		segments, _, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant)
		if err != nil {
			t.Fatalf("读工作清单：%v", err)
		}
		for _, segment := range segments {
			if segment.Segment == "SEG-ADOPT" {
				if !segment.HasStarted || len(segment.Objects) == 0 {
					t.Fatalf("段没带开始时刻或对象：%+v", segment)
				}
				return segment.Commission, segment.Generation
			}
		}
		t.Fatal("清单里没有 SEG-ADOPT")
		return "", 0
	}

	if commission, _ := current(); commission != "" {
		t.Fatalf("还没采用就答了委托 %s", commission)
	}
	if rig.adopt(t, "SEG-ADOPT", 0) != application.CommissionAdopted {
		t.Fatal("采用不成")
	}
	if commission, generation := current(); commission != "commission-1" || generation != 1 {
		t.Fatalf("采用之后 = %s 第 %d 代，want commission-1 第 1 代", commission, generation)
	}
	if result := rig.withdraw(t, "SEG-ADOPT", 1); result.Outcome() != application.AdoptionWithdrawn {
		t.Fatalf("解除 = %s", result.Outcome())
	}
	if commission, _ := current(); commission != "" {
		t.Fatalf("解除之后仍答委托 %s", commission)
	}

	_, commissions, err := workbench.ReadCommissionWorkbench(t.Context(), rig.tenant)
	if err != nil || len(commissions) != 1 {
		t.Fatalf("委托 %d 份，err = %v", len(commissions), err)
	}
	if commissions[0].Commission != "commission-1" || commissions[0].Provider == "" || len(commissions[0].Members) == 0 {
		t.Fatalf("委托要点不全：%+v", commissions[0])
	}
}
