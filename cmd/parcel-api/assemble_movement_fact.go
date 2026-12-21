package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	tfcustoms "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/customscompliance"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfnode "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/nodeoperations"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// transactionalMovementFact 先在写事务之外问出发门禁读数，再把移动事实登记包进一笔事务，读数随事实同一笔落册（ADR-0205）。
// 同内容重放的出发不重问关务，取在册那一版的读数（RecordedDepartureReading 说明为什么）；那一问也在池上。
//
// 读数不进写事务：关务的动作准入判断在它自己的事务里记下，嵌进来即拒（transactionalActionAdmissionJudge）；读段与班次也在
// 池上读——跨上下文读在写事务里出一次 SQL 级错误，整笔就进了中止态，读不动于是挡住了落册，而已经发生的出发必须照记。
// 写那一半的理由随 transactionalDelivery：登记册的写口按框架合同无事务即拒，事务边界归装配点；编排返回 error 时整笔回滚。
type transactionalMovementFact struct {
	transactor bentoapp.Transactor
	gate       *tfapp.DepartureGateReader
	inner      *tfapp.RecordMovementFactHandler
}

var _ tfhttp.MovementFactHandler = transactionalMovementFact{}

func (movement transactionalMovementFact) Record(
	ctx context.Context,
	command tfapp.RecordMovementFactCommand,
) (tfapp.RecordMovementFactResult, error) {
	reading, replayed := movement.inner.RecordedDepartureReading(ctx, command)
	if !replayed {
		var err error
		if reading, err = movement.gate.Read(ctx, command); err != nil {
			return tfapp.RecordMovementFactResult{}, err
		}
	}
	var result tfapp.RecordMovementFactResult
	err := movement.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := movement.inner.Record(txCtx, command, reading)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.RecordMovementFactResult{}, err
	}
	return result, nil
}

// buildMovementFactOrchestration 装配 `/transport-fulfillment/movement-facts` 背后的真编排（票 tf-segment-lifecycle-closure/05、
// demo-chain-gaps/32、33）。登记那一半的缝是移动事实登记册、已形成信封与时钟；出发读数那一半见 buildDepartureGateReader。
// 信封与事实同一笔入队，消费它的是派发进程里全程追踪的投影派生（ADR-0205 决定五）。
func buildMovementFactOrchestration(db *bentopg.DB) (tfhttp.MovementFactHandler, error) {
	facts, err := tfpostgres.NewMovementFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: movement facts: %w", err)
	}
	gate, err := buildDepartureGateReader(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: movement facts: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: movement facts: outbox store: %w", err)
	}
	handoff, err := tfpostgres.NewOutboxMovementFactHandoff(db, store, systemClock{})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: movement facts: %w", err)
	}
	handler := tfapp.NewRecordMovementFactHandler(tfapp.RecordMovementFactDeps{
		Facts:   facts,
		Handoff: handoff,
		Clock:   systemClock{},
	})
	return transactionalMovementFact{transactor: db.Transactor(), gate: gate, inner: handler}, nil
}

// buildDepartureGateReader 装出发门禁读数编排：本上下文的段册、班次册与交接册（核班次是不是载着这一段，ADR-0237），再经消费侧
// 适配器问节点作业的集运成员关系与收寄身份（ADR-0225）、关务的动作准入判断——全接真。
// 出发登记与出发前问询（buildDepartureGatePreview，ADR-0219）都从这里取，各取一份、接的是同一批真适配器与同一个库：
// 两口读数同一套，装配上也只有这一处定义。
//
// 关务那一口在这里另装一份，不从 main 的 customsAdmission 传进来：几份接的是同一批真适配器、同一个库，无状态；传进来就要
// 改 main 里既有几行的次序。
func buildDepartureGateReader(db *bentopg.DB) (*tfapp.DepartureGateReader, error) {
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: fulfillment segments: %w", err)
	}
	schedules, err := tfpostgres.NewTransportSchedules(db)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: transport schedules: %w", err)
	}
	handovers, err := tfpostgres.NewTransportHandovers(db)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: transport handovers: %w", err)
	}
	customsAdmission, err := buildCustomsAdmissionOrchestration(db)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: %w", err)
	}
	customs, err := tfcustoms.NewDepartureGateView(customsAdmission.actionAdmission)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: %w", err)
	}
	members, err := buildConsolidationMembershipView(db)
	if err != nil {
		return nil, fmt.Errorf("departure gate reader: %w", err)
	}
	return tfapp.NewDepartureGateReader(tfapp.DepartureGateReadDeps{
		Segments:  segments,
		Schedules: schedules,
		Handovers: handovers,
		Members:   members,
		Customs:   customs,
	})
}

// buildConsolidationMembershipView 装门禁读数问集运成员关系的那一口：节点作业按时点答的成员关系与收寄身份。出发与交出两种读数
// 取同一份，成员关系与身份的读法不会在两种读数之间漂开。
func buildConsolidationMembershipView(db *bentopg.DB) (*tfnode.ConsolidationMembershipView, error) {
	memberships, err := nopostgres.NewConsolidationMembershipsAt(db)
	if err != nil {
		return nil, fmt.Errorf("consolidation memberships: %w", err)
	}
	identities, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		return nil, fmt.Errorf("intake identities: %w", err)
	}
	return tfnode.NewConsolidationMembershipView(memberships, identities)
}
