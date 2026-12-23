package postgres_test

import (
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
)

// Covers: 一件包裹在哪些网点的控制之下待过，最近的在前——收寄在身时是收寄网点；交接进另一个网点之后接收网点在前，收寄网点带离开时刻留在
// 后面；再交出去没有接收网点时两段都已离开。没做过节点收寄的包裹不在答案里，别的租户看不见。
func TestParcelControlsFollowAParcelFromNodeToNode(t *testing.T) {
	fixture := newControlFixture(t)
	view, err := adapter.NewParcelControls(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	parcel := ref(t, domain.NewParcelAssociationReference, "SYN-PARCEL-LC")
	unknown := ref(t, domain.NewParcelAssociationReference, "SYN-PARCEL-LC-UNKNOWN")
	read := func(tenant string) []domain.PhysicalControl {
		t.Helper()
		controls, err := view.LoadParcelControls(t.Context(), ref(t, domain.NewTenantID, tenant), []domain.ParcelAssociationReference{parcel, unknown})
		if err != nil {
			t.Fatalf("读各份控制：%v", err)
		}
		if _, present := controls[unknown]; present {
			t.Fatal("没有控制记录的包裹出现在答案里")
		}
		return controls[parcel]
	}
	expect := func(step string, active bool, nodes ...string) {
		t.Helper()
		controls := read(controlTenant)
		if len(controls) != len(nodes) {
			t.Fatalf("%s：控制 = %+v，要 %v 各一份", step, controls, nodes)
		}
		for index, control := range controls {
			// 只有最近的那一份可能还在身。
			if control.Node().String() != nodes[index] || control.Active() != (active && index == 0) {
				t.Fatalf("%s：第 %d 份 = %+v，要在 %s", step, index, control, nodes[index])
			}
		}
	}

	fixture.save(t, intakeWithControl(t, "SYN-SRC-LC", "SYN-HU-LC", "SYN-NODE-SHA", "SYN-INTAKEV-LC", "SYN-PARCEL-LC", "", "SYN-INTAKEV-LC"))
	expect("收寄之后", true, "SYN-NODE-SHA")

	arrived := receivedAt.Add(5 * time.Hour)
	fixture.advance(t, "SYN-HU-LC", handoverOn(t, "SYN-PARCEL-LC", "SYN-SCOPE-IN", "SYN-HOV-1"), "SYN-NODE-SHA", "SYN-NODE-SIN", arrived)
	expect("交接进新加坡之后", true, "SYN-NODE-SIN", "SYN-NODE-SHA")

	left := arrived.Add(2 * time.Hour)
	fixture.advance(t, "SYN-HU-LC", handoverOn(t, "SYN-PARCEL-LC", "SYN-SCOPE-OUT", "SYN-HOV-2"), "SYN-NODE-SIN", "", left)
	expect("交承运商之后", false, "SYN-NODE-SIN", "SYN-NODE-SHA")
	if _, leftAt, released := read(controlTenant)[0].Release(); !released || !leftAt.Equal(left) {
		t.Fatalf("离开时刻 = %v（%v），要 %v", leftAt, released, left)
	}
	if foreign := read("SYN-TENANT-FOREIGN"); len(foreign) != 0 {
		t.Fatalf("别的租户读到了 %+v", foreign)
	}
}
