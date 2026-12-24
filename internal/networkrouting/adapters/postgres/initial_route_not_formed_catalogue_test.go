package postgres_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 本文件对真实 PostgreSQL 16 证「没定出路线」的两条读法（迁移 0040）：候选成本待判断时各候选的头一处缺口随登记落库、读回；
// 读面只列至今没定出路线的包裹，并列与已定出路线的不列、他租户的不列；重驱队列只列登记推得动的那几格，按判断键往后翻。

// pendingNotFormed 造一行候选成本待判断：一条候选第 2 段按 SYN-PLAN-01/1 计价，计价侧答缺汇率。
func pendingNotFormed(t *testing.T, key domain.InitialRouteJudgmentKey) ports.InitialRouteNotFormed {
	t.Helper()
	record := notFormed(t, key, "acceptance/decision-pending", ports.NotFormedCandidateCostsPending)
	record.PendingCosts = []ports.CandidateLegCostPending{{
		Candidate: scalar(t, domain.NewCandidateID, "SYN-LINE-A@1"),
		Ordinal:   2,
		Cause:     ports.CostPendingEvaluationPending,
		Plan:      "SYN-PLAN-01/1",
		Issues:    []string{"EXCHANGE_RATE_UNRESOLVED"},
	}}
	return record
}

// Covers: 读面只列至今没定出路线、不是并列的那几件；待判断的缺口逐格读回；按原因筛；他租户不见；limit 非正拒。
func TestTheNotFormedRegisterListsOnlyParcelsStillWithoutARoute(t *testing.T) {
	routes, _, transactor, _ := newRouteStores(t)
	ctx := t.Context()
	pending := routeKey(t, "tenant-1", "parcel-pending")
	unconfigured := routeKey(t, "tenant-1", "parcel-config")
	tie := routeKey(t, "tenant-1", "parcel-tie")
	formedLater := routeKey(t, "tenant-1", "parcel-formed")
	other := routeKey(t, "tenant-2", "parcel-other")
	within(t, transactor, ctx, func(txCtx context.Context) error {
		for _, record := range []ports.InitialRouteNotFormed{
			pendingNotFormed(t, pending),
			notFormed(t, unconfigured, "acceptance/decision-config", ports.NotFormedEvidenceNotConfigured),
			tiedNotFormed(t, tie),
			notFormed(t, formedLater, "acceptance/decision-formed", ports.NotFormedEvidenceNotConfigured),
			notFormed(t, other, "acceptance/decision-other", ports.NotFormedEvidenceNotConfigured),
		} {
			if err := routes.RecordNotFormed(txCtx, record); err != nil {
				return err
			}
		}
		_, err := routes.Save(txCtx, ports.InitialRouteRecord{Key: formedLater, Plan: formedPlan(t, formedLater, "SYN-RPV-98"), HasPlan: true})
		return err
	})

	rows, err := rowsOf(routes.ListInitialRoutesNotFormed(ctx, pending.TenantID, customerscope.All(), 10, firstPage(t, ports.InitialRouteNotFormedPages)))
	if err != nil {
		t.Fatal(err)
	}
	byParcel := map[string]ports.InitialRouteNotFormedCatalogueRow{}
	for _, row := range rows {
		byParcel[row.DeclaredParcelID] = row
	}
	if len(rows) != 2 || byParcel["parcel-pending"].Reason != "CANDIDATE_COSTS_PENDING" ||
		byParcel["parcel-config"].Reason != "ROUTE_EVIDENCE_NOT_CONFIGURED" {
		t.Fatalf("读面 = %+v, want 待判断与未配置两件（并列、已定出路线的不列）", rows)
	}
	gap := byParcel["parcel-pending"].PendingCosts
	if len(gap) != 1 || gap[0].Candidate != "SYN-LINE-A@1" || gap[0].Ordinal != 2 || gap[0].Cause != "EVALUATION_PENDING" ||
		gap[0].Plan != "SYN-PLAN-01/1" || len(gap[0].Issues) != 1 || gap[0].Issues[0] != "EXCHANGE_RATE_UNRESOLVED" {
		t.Fatalf("待判断缺口 = %+v, want 第 2 段 · SYN-PLAN-01/1 · EXCHANGE_RATE_UNRESOLVED", gap)
	}
	if byParcel["parcel-config"].PendingCosts != nil {
		t.Fatalf("未配置那一件带了待判断缺口：%+v", byParcel["parcel-config"].PendingCosts)
	}

	filtered, err := ports.InitialRouteNotFormedPages.DecodeRaw("reason=ROUTE_EVIDENCE_NOT_CONFIGURED")
	if err != nil {
		t.Fatalf("解出按原因筛：%v", err)
	}
	if rows, err := rowsOf(routes.ListInitialRoutesNotFormed(ctx, pending.TenantID, customerscope.All(), 10, filtered)); err != nil ||
		len(rows) != 1 || rows[0].DeclaredParcelID != "parcel-config" {
		t.Fatalf("按原因筛 = %+v err = %v", rows, err)
	}
	if _, err := ports.InitialRouteNotFormedPages.DecodeRaw("reason=CANDIDATES_TIED"); err == nil {
		t.Fatal("并列不在本册的筛选词表里，却解出来了")
	}
	if rows, err := rowsOf(routes.ListInitialRoutesNotFormed(ctx, other.TenantID, customerscope.All(), 10, firstPage(t, ports.InitialRouteNotFormedPages))); err != nil ||
		len(rows) != 1 || rows[0].DeclaredParcelID != "parcel-other" {
		t.Fatalf("他租户 rows = %+v err = %v", rows, err)
	}
	if _, err := routes.ListInitialRoutesNotFormed(ctx, pending.TenantID, customerscope.All(), 0, firstPage(t, ports.InitialRouteNotFormedPages)); err == nil {
		t.Fatal("limit 0 没被拒")
	}
}

// Covers: 待判断缺口只许跟着候选成本待判断那一格：别的格带了是写入方缺陷，响亮报错不落库；库上 CHECK 是第二道网。
func TestPendingCostsRideOnlyOnTheCostsPendingReason(t *testing.T) {
	routes, _, transactor, pool := newRouteStores(t)
	ctx := t.Context()
	key := routeKey(t, "tenant-1", "parcel-1")
	wrong := pendingNotFormed(t, key)
	wrong.Reason = ports.NotFormedEvidenceNotConfigured
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return routes.RecordNotFormed(txCtx, wrong)
	}); err == nil {
		t.Fatal("未配置那一格带着待判断缺口却写进去了")
	}
	_, err := pool.Exec(ctx, `INSERT INTO network_routing.initial_route_not_formed
		(tenant_id, customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
		 correlation_id, reason, accepted_at, settled_at, pending_costs)
		VALUES ('tenant-1', 'c', 'r', 'b', 'p', 's', 'x', 'ROUTE_EVIDENCE_NOT_CONFIGURED', now(), now(), '[]'::jsonb)`)
	if err == nil {
		t.Fatal("库上没拦住别的格带待判断缺口")
	}
}

// Covers: 重驱队列只列登记推得动、至今没定出路线的那几件（并列也列，成本取数侧没接不列，已定出路线的不列），按判断键往后翻。
func TestTheRedriveQueueListsRegistrationDrivenReasonsByKey(t *testing.T) {
	routes, _, transactor, _ := newRouteStores(t)
	ctx := t.Context()
	pending := routeKey(t, "tenant-1", "parcel-b-pending")
	unconfigured := routeKey(t, "tenant-1", "parcel-a-config")
	unwired := routeKey(t, "tenant-1", "parcel-c-unwired")
	tie := routeKey(t, "tenant-1", "parcel-d-tie")
	formedLater := routeKey(t, "tenant-1", "parcel-e-formed")
	within(t, transactor, ctx, func(txCtx context.Context) error {
		for _, record := range []ports.InitialRouteNotFormed{
			pendingNotFormed(t, pending),
			notFormed(t, unconfigured, "acceptance/decision-config", ports.NotFormedEvidenceNotConfigured),
			notFormed(t, unwired, "acceptance/decision-unwired", ports.NotFormedCostSourceNotConfigured),
			tiedNotFormed(t, tie),
			notFormed(t, formedLater, "acceptance/decision-formed", ports.NotFormedRankingFormNotConfigured),
		} {
			if err := routes.RecordNotFormed(txCtx, record); err != nil {
				return err
			}
		}
		_, err := routes.Save(txCtx, ports.InitialRouteRecord{Key: formedLater, Plan: formedPlan(t, formedLater, "SYN-RPV-99"), HasPlan: true})
		return err
	})

	first, err := routes.ListRedrivableNotFormed(ctx, pending.TenantID, nil, 1)
	if err != nil || len(first) != 1 || first[0].Key != unconfigured {
		t.Fatalf("头一页 = %+v err = %v, want 只有 parcel-a-config", first, err)
	}
	second, err := routes.ListRedrivableNotFormed(ctx, pending.TenantID, &first[0].Key, 10)
	if err != nil || len(second) != 2 || second[0].Key != pending || second[0].Reason != ports.NotFormedCandidateCostsPending {
		t.Fatalf("往后一页 = %+v err = %v, want parcel-b-pending 与 parcel-d-tie", second, err)
	}
	if second[1].Key != tie || second[1].Reason != ports.NotFormedCandidatesTied {
		t.Fatalf("并列那一件 = %+v，want parcel-d-tie", second[1])
	}
	if rest, err := routes.ListRedrivableNotFormed(ctx, pending.TenantID, &second[1].Key, 10); err != nil || len(rest) != 0 {
		t.Fatalf("翻到底 = %+v err = %v", rest, err)
	}
}
