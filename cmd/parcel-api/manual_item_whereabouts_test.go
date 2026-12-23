package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	noports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// arrangeMoved 经节点作业的真适配器摆出一件在 from 收寄、随后交接进 to 的包裹：两个网点各成立过一份控制，此刻在 to。
func (fixture *postIntakeE2E) arrangeMoved(t *testing.T, parcel, from, to string) {
	t.Helper()
	receptions, err := nopostgres.NewReceptions(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	transitions, err := nopostgres.NewPhysicalControlTransitions(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	receivedAt := time.Now().UTC().Add(-3 * time.Hour).Truncate(time.Microsecond)
	tenant, unit := mustValue(t, nodomain.NewTenantID, pidTenant), mustValue(t, nodomain.NewHandlingUnitID, "SYN-HU-"+parcel)
	version := mustValue(t, nodomain.NewIntakeResultVersion, "SYN-INTAKEV-"+parcel)
	intake, err := nodomain.FormNodeIntake(nodomain.NodeIntakeSpec{
		TenantID: tenant, Unit: unit, Node: mustValue(t, nodomain.NewNodeReference, from),
		DeliveredBy: mustValue(t, nodomain.NewDeliveringPartyReference, "SYN-CUSTOMER"),
		Evidence:    mustValue(t, nodomain.NewReceptionEvidenceReference, "SYN-SIGN"),
		Version:     version, ReceivedAt: receivedAt,
		Association: mustValue(t, nodomain.NewParcelAssociationReference, parcel),
	})
	if err != nil {
		t.Fatal(err)
	}
	control, err := nodomain.EstablishPhysicalControl(nodomain.PhysicalControlSpec{
		TenantID: tenant, Unit: unit, Node: intake.Node(), Kind: nodomain.EstablishedByNodeIntake,
		Basis: mustValue(t, nodomain.NewControlBasisReference, "NODE-INTAKE/"+version.String()), EstablishedAt: receivedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	handover, err := nodomain.NewAuthoritativeHandoverReference(parcel, "SYN-SCOPE", "SYN-HOV-"+parcel)
	if err != nil {
		t.Fatal(err)
	}
	at := receivedAt.Add(time.Hour)
	out, err := nodomain.JudgeTransferOut(tenant, unit, []nodomain.PhysicalControl{control}, handover,
		mustValue(t, nodomain.NewTransferOutReference, "TRANSPORT-HANDOVER/"+handover.Version()), control.Node(), at)
	if err != nil {
		t.Fatal(err)
	}
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		if _, err := receptions.Save(txCtx, noports.ReceptionRecord{
			Key: noports.ReceptionKey{TenantID: tenant, SourceID: "SYN-SRC-" + parcel}, ContentDigest: "SYN-DIGEST-" + parcel,
			Kind: noports.RecordIntakeFormed, JudgmentVersion: version, Intake: intake, Control: control,
			ServiceResultCheck: noports.ServiceResultsChecked, RecordedAt: receivedAt,
		}); err != nil {
			return err
		}
		if _, err := transitions.Save(txCtx, noports.ControlTransitionRecord{Transition: out, RecordedAt: at}); err != nil {
			return err
		}
		known, err := transitions.FindUnitControls(txCtx, tenant, unit)
		if err != nil {
			return err
		}
		in, err := nodomain.JudgeTransferIn(tenant, unit, known, handover, mustValue(t, nodomain.NewNodeReference, to), at)
		if err != nil {
			return err
		}
		_, err = transitions.Save(txCtx, noports.ControlTransitionRecord{Transition: in, RecordedAt: at})
		return err
	}); err != nil {
		t.Fatalf("摆出在 %s 的包裹：%v", to, err)
	}
}

func withNode(body, node string) string {
	return strings.TrimSuffix(body, "}") + `,"node":"` + node + `"}`
}

// Covers: 货已交接进新加坡网点之后，登「在上海装了回程车」答 409 GOODS_ELSEWHERE 且不落册，不报网点答 409 NODE_NOT_STATED，两者都带货在哪；
// 报新加坡登得成，读回带网点；登「无法处理」不核网点。清单上先摆出货在哪、先前待过哪与要报哪一种网点。
func TestAHandledResultIsRefusedWhenTheGoodsAreElsewhere(t *testing.T) {
	fixture := newPostIntakeE2E(t)
	const parcel = "SYN-PARCEL-WHERE"
	fixture.arrangeCrossed(t, parcel, "cancel-key-where")
	fixture.arrangeMoved(t, parcel, "SYN-NODE-SHA", "SYN-NODE-SIN")
	if status, raw := fixture.post(pidDecider, pidBody(parcel, 0, "RETURN", "cancel-key-where", "")); status != http.StatusCreated {
		t.Fatalf("决定 = %d %s", status, raw)
	}
	status, raw := fixture.manualGet(pidDecider, "")
	// 此刻在的网点排在前面，先前离开的上海带着离开时刻跟在后面：决定之后才离开的网点也选得到。
	here, before := strings.Index(raw, `{"node":"SYN-NODE-SIN","since":`), strings.Index(raw, `{"node":"SYN-NODE-SHA","since":`)
	if status != http.StatusOK || here < 0 || before < here || strings.Count(raw, `"leftAt":`) != strings.Count(raw, `"node":"SYN-NODE-SHA"`) ||
		!strings.Contains(raw, `"nodeQuestion":"HANDLED_AT"`) || !strings.Contains(raw, `"nodeQuestion":"DEPARTS_FROM"`) {
		t.Fatalf("清单 = %d %s, want 每项带货在新加坡、先前离开上海与要报的网点", status, raw)
	}

	loaded := manualResultBody(parcel, 1, "NODE_OPERATIONS", "LOAD_FOR_RETURN", "HANDLED", "上海收寄点装回程车")
	for body, want := range map[string]string{withNode(loaded, "SYN-NODE-SHA"): "GOODS_ELSEWHERE", loaded: "NODE_NOT_STATED"} {
		status, raw := fixture.manualPost(pidHandler, body)
		if status != http.StatusConflict || !strings.Contains(raw, want) || !strings.Contains(raw, "SYN-NODE-SIN") {
			t.Fatalf("登记 %s = %d %s, want 409 %s 且带货在哪", body, status, raw, want)
		}
	}
	var rows int
	if err := fixture.pool.QueryRow(t.Context(), `SELECT count(*) FROM parcel_shipment.post_intake_disposition_manual_result`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("被拦下的登记落了 %d 行（%v）", rows, err)
	}

	accepted := withNode(manualResultBody(parcel, 1, "NODE_OPERATIONS", "LOAD_FOR_RETURN", "HANDLED", "新加坡装回程车"), "SYN-NODE-SIN")
	if status, raw := fixture.manualPost(pidHandler, accepted); status != http.StatusCreated || !strings.Contains(raw, `"REGISTERED"`) {
		t.Fatalf("在货所在的网点登记 = %d %s, want 201", status, raw)
	}
	if status, raw := fixture.manualPost(pidHandler, accepted); status != http.StatusOK || !strings.Contains(raw, `"ALREADY_REGISTERED"`) {
		t.Fatalf("重放 = %d %s, want 200", status, raw)
	}
	if status, raw := fixture.manualPost(pidHandler, manualResultBody(parcel, 1, "NETWORK_ROUTING", "PLAN_RETURN_ROUTE", "UNABLE", "没有回程班次")); status != http.StatusCreated {
		t.Fatalf("无法处理不核网点 = %d %s, want 201", status, raw)
	}
}
