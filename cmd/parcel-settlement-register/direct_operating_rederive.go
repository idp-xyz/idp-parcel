package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/operatingconversion"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// buildDirectOperatingRederive 装存量重算口：与派发进程在事实落定之后调的是同一只派生编排、同一套册，判据只有一份。
func buildDirectOperatingRederive(db *bentopg.DB, outboxStore *outbox.Store) (*application.DeriveDirectOperatingResultsHandler, error) {
	adoptions, err := sapostgres.NewOperatingBasisAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("构造经营口径采用册：%w", err)
	}
	facts, err := sapostgres.NewParcelDirectFacts(db)
	if err != nil {
		return nil, fmt.Errorf("构造包裹直接成本事实：%w", err)
	}
	dispositions, err := sapostgres.NewDirectOperatingDispositions(db)
	if err != nil {
		return nil, fmt.Errorf("构造答不出毛利的答案册：%w", err)
	}
	results, err := sapostgres.NewOperatingResults(db)
	if err != nil {
		return nil, fmt.Errorf("构造经营结果册：%w", err)
	}
	allocations, err := sapostgres.NewCostAllocations(db)
	if err != nil {
		return nil, fmt.Errorf("构造成本分摊册：%w", err)
	}
	rules, err := sapostgres.NewAllocationRuleApplicability(db)
	if err != nil {
		return nil, fmt.Errorf("构造分摊规则册：%w", err)
	}
	handoff, err := sapostgres.NewOutboxOperatingHandoff(db, outboxStore, systemClock{})
	if err != nil {
		return nil, fmt.Errorf("构造经营结果交接：%w", err)
	}
	handler, err := application.NewDeriveDirectOperatingResultsHandler(application.DeriveDirectOperatingResultsDeps{
		Adoptions: adoptions, Facts: facts, Dispositions: dispositions, Results: results,
		Allocate: application.NewAllocateCostsHandler(application.AllocateCostsDeps{
			Allocations: allocations, Results: results, Rules: rules, Downstream: handoff, Clock: systemClock{},
		}),
		Clock: systemClock{},
	})
	if err != nil {
		return nil, fmt.Errorf("构造直接成本经营结果派生：%w", err)
	}
	if err := operatingconversion.Wire(db, handler); err != nil {
		return nil, fmt.Errorf("构造经营核算换算：%w", err)
	}
	return handler, nil
}

// directOperatingRederiveCommand 点名租户，按当前判据把它有金额的每一件包裹重算一遍直接成本毛利。派生判据随产品升级
// 改过之后，存量包裹不会再有事实去触发它们，由运维补这一次；同内容重算不写新快照，重跑无害。它不登任何租户取值。
func directOperatingRederiveCommand(raw []byte) (dispatchFunc, error) {
	var input struct {
		TenantID string `json:"tenantId"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return nil, fmt.Errorf("读不出输入：%w", err)
	}
	tenant, err := sadomain.NewTenantID(strings.TrimSpace(input.TenantID))
	if err != nil {
		return nil, fmt.Errorf("tenantId：%w", err)
	}
	return func(ctx context.Context, registrar registrar) (string, int, error) {
		count, err := registrar.rederive.RederiveTenant(ctx, tenant)
		if err != nil {
			// 交回错误让 execute 回滚这一笔，原样重跑。
			return fmt.Sprintf("%s: 未决，整笔回滚：%v", commandDirectOperatingRederive, err), exitUndecided, err
		}
		return fmt.Sprintf("%s: 按当前判据重算了 %d 件包裹", commandDirectOperatingRederive, count), exitRegistered, nil
	}, nil
}
