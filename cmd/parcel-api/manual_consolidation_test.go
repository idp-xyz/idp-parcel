package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	nodeopsdomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	noports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

type consolidationClerk struct{}

func (consolidationClerk) AuthenticateOperatorDecision(_ context.Context, _ string, decision nodeopshttp.OperatorDecision) (nodeopshttp.OperatorIdentity, error) {
	if decision != nodeopshttp.OperatorDecisionManualConsolidationEntry {
		return nodeopshttp.OperatorIdentity{}, errors.New("wrong decision kind")
	}
	tenant, err := nodeopsdomain.NewTenantID("SYN-TENANT-01")
	return nodeopshttp.OperatorIdentity{Tenant: tenant, Operator: "https://id.syn.example#SYN-CLERK"}, err
}

type consolidationAnswer struct {
	Outcome string `json:"outcome"`
	Unit    struct {
		UnitID      string `json:"unitId"`
		Phase       string `json:"phase"`
		MemberCount int    `json:"memberCount"`
	} `json:"unit"`
	Elsewhere string `json:"elsewhere"`
	NotBefore string `json:"notBefore"`
}

type consolidationPress func(sourceID, action, unit string, cells map[string]string) (int, consolidationAnswer)

// consolidationDesk 是生产装配的手工登记集包口接在一个真库上，按一次送一步；cells 里的格盖过缺省的那几格。
func consolidationDesk(t *testing.T) (*pgxpool.Pool, *bentopg.DB, consolidationPress) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	handler, err := buildConsolidationOrchestration(db)
	if err != nil {
		t.Fatalf("装配集运编排：%v", err)
	}
	intake, err := nodeopshttp.NewOperatorDecisionIntake(consolidationClerk{})
	if err != nil {
		t.Fatal(err)
	}
	endpoint := nodeopshttp.NewManualConsolidationEndpoint(intake, handler)
	press := func(sourceID, action, unit string, cells map[string]string) (int, consolidationAnswer) {
		body := map[string]string{
			"sourceId": sourceID, "action": action, "unit": unit, "performedBy": "SYN-PACKER-01",
			"originalDocument": "SYN-PACKING-SLIP-1", "occurredAt": "2026-12-20T10:00:00+08:00",
		}
		for cell, value := range cells {
			body[cell] = value
		}
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Error(err)
		}
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(encoded))))
		var got consolidationAnswer
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Errorf("答复不是 JSON：%s：%v", response.Body.String(), err)
		}
		return response.Code, got
	}
	return pool, db, press
}

// Covers: 手工登记集包走生产装配与真实 PostgreSQL：开袋、装两件、封袋、开封、取一件、再封、取空、关掉，一步一次请求。每一步答办完
// 以后袋子的现状；录入人取出示的操作者，与原件一起留在作业事实上；两次封袋各交出一份快照意图；再按一次答已有结果，不多一行。同一
// 件货装进第二只袋子答它现在在哪一只；沿用旧封签再封不收。测试输入是隔离合成，只记 `S`。
func TestManualConsolidationPacksABagOneStepARequestAgainstARealDatabase(t *testing.T) {
	pool, db, press := consolidationDesk(t)

	const bag = "SYN-BAG-01"
	for _, step := range []struct {
		sourceID, action string
		cells            map[string]string
		outcome, phase   string
		members          int
	}{
		{"SYN-W-1", "OPEN_UNIT", map[string]string{"asset": "SYN-SACK-7"}, "OPENED", "OPEN", 0},
		{"SYN-W-2", "ADD_MEMBER", map[string]string{"member": "SYN-HU-1"}, "MEMBER_ADDED", "OPEN", 1},
		{"SYN-W-3", "ADD_MEMBER", map[string]string{"member": "SYN-HU-2"}, "MEMBER_ADDED", "OPEN", 2},
		{"SYN-W-4", "SEAL_UNIT", map[string]string{"seal": "SYN-SEAL-1", "basis": "SYN-PACKING-SLIP-1"}, "SEALED", "SEALED", 2},
		{"SYN-W-5", "UNSEAL_UNIT", map[string]string{"basis": "SYN-UNSEAL-SLIP-1"}, "UNSEALED", "OPEN", 2},
		{"SYN-W-6", "REMOVE_MEMBER", map[string]string{"member": "SYN-HU-2"}, "MEMBER_REMOVED", "OPEN", 1},
	} {
		status, got := press(step.sourceID, step.action, bag, step.cells)
		if status != http.StatusCreated || got.Outcome != step.outcome || got.Unit.UnitID != bag || got.Unit.Phase != step.phase || got.Unit.MemberCount != step.members {
			t.Fatalf("%s 答 %d %+v，要 201 %s／%s／%d 件", step.action, status, got, step.outcome, step.phase, step.members)
		}
	}
	if status, got := press("SYN-W-3", "ADD_MEMBER", bag, map[string]string{"member": "SYN-HU-2"}); status != http.StatusOK || got.Outcome != "EXISTING_RESULT" {
		t.Fatalf("再按一次答 %d %+v，要 200 EXISTING_RESULT", status, got)
	}
	if status, got := press("SYN-W-7", "SEAL_UNIT", bag, map[string]string{"seal": "SYN-SEAL-1", "basis": "SYN-PACKING-SLIP-1"}); status != http.StatusOK || got.Outcome != "NOT_ACCEPTED" {
		t.Fatalf("沿用旧封签答 %d %+v，要 200 NOT_ACCEPTED", status, got)
	}
	if status, got := press("SYN-W-8", "SEAL_UNIT", bag, map[string]string{"seal": "SYN-SEAL-2", "basis": "SYN-PACKING-SLIP-1"}); status != http.StatusCreated || got.Outcome != "SEALED" {
		t.Fatalf("换新封签答 %d %+v，要 201 SEALED", status, got)
	}
	if status, got := press("SYN-W-9", "OPEN_UNIT", "SYN-BAG-02", map[string]string{"asset": "SYN-SACK-8"}); status != http.StatusCreated {
		t.Fatalf("开第二只袋子答 %d %+v", status, got)
	}
	if status, got := press("SYN-W-10", "ADD_MEMBER", "SYN-BAG-02", map[string]string{"member": "SYN-HU-1"}); status != http.StatusOK || got.Outcome != "MEMBER_ELSEWHERE_CONTAINED" || got.Elsewhere != bag {
		t.Fatalf("同一件货装进第二只袋子答 %d %+v，要说它在 %s", status, got, bag)
	}
	if status, got := press("SYN-W-11", "CLOSE_UNIT", "SYN-BAG-02", nil); status != http.StatusCreated || got.Outcome != "CLOSED" || got.Unit.Phase != "CLOSED" {
		t.Fatalf("关掉空袋子答 %d %+v，要 201 CLOSED", status, got)
	}
	if status, got := press("SYN-W-12", "ADD_MEMBER", "SYN-BAG-404", map[string]string{"member": "SYN-HU-1"}); status != http.StatusOK || got.Outcome != "UNIT_NOT_FOUND" {
		t.Fatalf("不在册的袋子答 %d %+v，要 200 UNIT_NOT_FOUND", status, got)
	}

	facts, err := nopostgres.NewConsolidationFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := nodeopsdomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	record, found, err := facts.FindByKey(t.Context(), noports.ConsolidationFactKey{TenantID: tenant, SourceID: "SYN-W-2"})
	if err != nil || !found {
		t.Fatalf("读回移入事实：found=%v err=%v", found, err)
	}
	if record.Entry.EnteredBy() != "https://id.syn.example#SYN-CLERK" || record.Entry.OriginalDocument() != "SYN-PACKING-SLIP-1" ||
		record.PerformedBy.String() != "SYN-PACKER-01" || record.Evidence.String() != "SYN-PACKING-SLIP-1" {
		t.Fatalf("移入事实的出处走样：%+v", record)
	}
	var rows, handedOff int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM node_operations.consolidation_fact`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM bento.outbox WHERE event_type = 'node-operations.sealed-snapshot.recorded'`).Scan(&handedOff); err != nil {
		t.Fatal(err)
	}
	if rows != 9 || handedOff != 2 {
		t.Fatalf("作业事实 %d 行、快照意图 %d 份，要 9 行、2 份", rows, handedOff)
	}
}

// Covers: 登得比前一步早的不收，袋子不动、答最早能登成的时刻；改对时间再登就成。否则取出来的货按时点读还在原来那一袋里，再装进
// 另一袋就同时在两袋。
func TestAManualTakeOutEarlierThanThePackingIsRefusedAgainstARealDatabase(t *testing.T) {
	_, _, press := consolidationDesk(t)
	step := func(sourceID, action, at string, cells map[string]string) consolidationAnswer {
		t.Helper()
		all := map[string]string{"occurredAt": "2026-12-20T" + at + "+08:00"}
		for cell, value := range cells {
			all[cell] = value
		}
		_, got := press(sourceID, action, "SYN-BAG-01", all)
		return got
	}
	item := map[string]string{"member": "SYN-HU-1"}
	step("SYN-W-1", "OPEN_UNIT", "10:00:00", map[string]string{"asset": "SYN-SACK-7"})
	step("SYN-W-2", "ADD_MEMBER", "11:00:00", item)
	if got := step("SYN-W-3", "REMOVE_MEMBER", "10:30:00", item); got.Outcome != "EARLIER_THAN_PRECEDING_STEP" || got.NotBefore != "2026-12-20T03:00:00Z" {
		t.Fatalf("取出登得比装进早答 %+v，要 EARLIER_THAN_PRECEDING_STEP、2026-12-20T03:00:00Z", got)
	}
	if got := step("SYN-W-4", "SEAL_UNIT", "10:30:00", map[string]string{"seal": "SYN-SEAL-1", "basis": "SYN-PACKING-SLIP-1"}); got.Outcome != "EARLIER_THAN_PRECEDING_STEP" {
		t.Fatalf("封得比装进早答 %+v，要 EARLIER_THAN_PRECEDING_STEP", got)
	}
	if got := step("SYN-W-3", "REMOVE_MEMBER", "11:00:00", item); got.Outcome != "MEMBER_REMOVED" || got.Unit.MemberCount != 0 || got.Unit.Phase != "OPEN" {
		t.Fatalf("改对时间再登答 %+v，要 MEMBER_REMOVED、开着、0 件", got)
	}
}

// Covers: 同一来源标识的两份内容同时到，后到的那份答来源冲突，它写下的单元那一步整笔退回：袋子与作业事实始终一样多。
func TestTheLosingHalfOfASourceConflictLeavesNoUnitBehindAgainstARealDatabase(t *testing.T) {
	pool, _, press := consolidationDesk(t)
	for round := range 12 {
		source := fmt.Sprintf("SYN-RACE-%d", round)
		outcomes := make([]string, 2)
		var racing sync.WaitGroup
		for side := range outcomes {
			racing.Go(func() {
				_, got := press(source, "OPEN_UNIT", fmt.Sprintf("SYN-BAG-%d-%d", round, side), map[string]string{"asset": "SYN-SACK-7"})
				outcomes[side] = got.Outcome
			})
		}
		racing.Wait()
		slices.Sort(outcomes)
		if !slices.Equal(outcomes, []string{"OPENED", "SOURCE_CONFLICT"}) {
			t.Fatalf("第 %d 轮答 %v，要一成一冲突", round, outcomes)
		}
	}
	var units, facts int
	if err := pool.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM node_operations.consolidation_unit), (SELECT count(*) FROM node_operations.consolidation_fact)`).Scan(&units, &facts); err != nil {
		t.Fatal(err)
	}
	if units != 12 || facts != 12 {
		t.Fatalf("袋子 %d 只、作业事实 %d 条，要各 12", units, facts)
	}
}
