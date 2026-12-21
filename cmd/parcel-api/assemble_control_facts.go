package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	tfcustoms "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/customscompliance"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 控制事实入口三条编排的装配（票 tf-segment-lifecycle-closure/04）：交接判断登记（含更正）、
// 单对象揽收登记、一次到访多对象揽收执行。三条各包一笔事务，理由随 transactionalDelivery：
// 登记库与段登记册的写口按框架合同无事务即拒，事务边界归装配点；意图交付失败不翻结果——
// 编排把它吞成续办引用后照常交回业务答案，事务照常提交；编排返回 error 时整笔回滚。
//
// **段登记册在这里接真，而且是这三条第一次在生产上接真。** 三条编排的 Deps 都允许 Segments
// 缺席（缺席时交接 / 收寄照登、不立段），这份装配偏不让它缺席：进段那道门
// （enterFulfillmentSegment）在生产上只从这三条编排走得到，装配点若把 Segments 留空，票 04
// 接上的就只是来源保全那一半，CONTEXT 生命周期「实际履约段与履约参与关系」一节的立段与加入段两句仍然没有任何路走到。
//
// **实际承运商判断登记册同理不让缺席**（票 tf-segment-lifecycle-closure/02）。首版只在段成立那一刻
// 从进段那道门铸出，装配点若把 Judgments 留空，CONTEXT「实际履约段成立时即形成首个判断版本」在
// 生产上就没有一条路走到，而三条编排的答案照样是成功——缺席被设计成不红，只有这里能补上它。

// transactionalHandover 先在写事务之外问交出门禁读数，再把交接登记（首登或更正）包进一笔事务，读数随`已交接`那一版
// 同一笔落册（ADR-0213 决定四）。同内容重放不重问关务，取在册那一版的读数（RecordedHandoverGateReading 说明为什么）；
// 那一问也在池上。读数不进写事务的理由与出发登记相同（transactionalMovementFact）：关务的判断在它自己的事务里记下，
// 嵌进来即拒；跨上下文读在写事务里出一次 SQL 级错误，整笔进中止态，读不动反而挡住了交接落册。
type transactionalHandover struct {
	transactor bentoapp.Transactor
	gate       *tfapp.HandoverGateReader
	inner      *tfapp.RegisterTransportHandoverHandler
	// rederive 在更正落册的同一笔里记下按段重算直接成本毛利（segmentRederiveRequester）。更正可能让一件货从没走过这一段，而它此后不再有
	// 这一段的任何事实来带起重算。首登不用记：它带进段的货此后还要离段，离段那一侧会记。
	rederive segmentRederiveRequester
}

var _ tfhttp.HandoverHandler = transactionalHandover{}

func (handover transactionalHandover) Register(
	ctx context.Context,
	command tfapp.RegisterTransportHandoverCommand,
) (tfapp.RegisterTransportHandoverResult, error) {
	reading, replayed := handover.inner.RecordedHandoverGateReading(ctx, command)
	if !replayed {
		var err error
		if reading, err = handover.gate.ReadRegistration(ctx, command); err != nil {
			return tfapp.RegisterTransportHandoverResult{}, err
		}
	}
	var result tfapp.RegisterTransportHandoverResult
	err := handover.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := handover.inner.RegisterWithGateReading(txCtx, command, reading)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.RegisterTransportHandoverResult{}, err
	}
	return result, nil
}

func (handover transactionalHandover) Correct(
	ctx context.Context,
	command tfapp.CorrectTransportHandoverCommand,
) (tfapp.RegisterTransportHandoverResult, error) {
	reading, replayed := handover.inner.RecordedCorrectionGateReading(ctx, command)
	if !replayed {
		var err error
		if reading, err = handover.gate.ReadCorrection(ctx, command); err != nil {
			return tfapp.RegisterTransportHandoverResult{}, err
		}
	}
	var result tfapp.RegisterTransportHandoverResult
	err := handover.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := handover.inner.CorrectWithGateReading(txCtx, command, reading)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		if record, landed := handled.Record(); landed && handled.Outcome() == tfapp.HandoverCorrected && record.SegmentDeclaration.Segment != "" {
			return requestSegmentRederive(txCtx, handover.rederive, command.TenantID, record.SegmentDeclaration.Segment)
		}
		return nil
	})
	if err != nil {
		return tfapp.RegisterTransportHandoverResult{}, err
	}
	return result, nil
}

type transactionalPickupRegistration struct {
	transactor bentoapp.Transactor
	inner      *tfapp.RegisterOffsitePickupHandler
}

var _ tfhttp.PickupRegistrationHandler = transactionalPickupRegistration{}

func (pickup transactionalPickupRegistration) Register(
	ctx context.Context,
	command tfapp.RegisterOffsitePickupCommand,
) (tfapp.RegisterOffsitePickupResult, error) {
	var result tfapp.RegisterOffsitePickupResult
	err := pickup.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := pickup.inner.Register(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.RegisterOffsitePickupResult{}, err
	}
	return result, nil
}

type transactionalPickupAttempt struct {
	transactor bentoapp.Transactor
	inner      *tfapp.PerformOffsitePickupHandler
}

var _ tfhttp.PickupAttemptHandler = transactionalPickupAttempt{}

func (pickup transactionalPickupAttempt) Handle(
	ctx context.Context,
	command tfapp.PerformOffsitePickupCommand,
) (tfapp.PerformOffsitePickupResult, error) {
	var result tfapp.PerformOffsitePickupResult
	err := pickup.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := pickup.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.PerformOffsitePickupResult{}, err
	}
	return result, nil
}

// controlFactOrchestrations 是三条编排一次装配的产物；三个字段分收而不合成一个类型，装配点
// 与装配测试才盖得住「某一口接错了编排」。
type controlFactOrchestrations struct {
	handover           tfhttp.HandoverHandler
	pickupRegistration tfhttp.PickupRegistrationHandler
	pickupAttempt      tfhttp.PickupAttemptHandler
}

// buildControlFactOrchestrations 装配 `/transport-fulfillment/handovers`、
// `/transport-fulfillment/handover-corrections`、`/transport-fulfillment/offsite-pickups` 与
// `/transport-fulfillment/offsite-pickup-attempts` 背后的真编排。
//
// 缝全接真：交接登记册、揽收登记册、揽收尝试库、段登记册、实际承运商判断登记册、结果版本签发
// （一只 ResultVersions 担揽收与交付两个签发端口，按端口各自注入）、三条 Outbox 意图交付、时钟。
// 本笔没有「显式未配置」缝：控制事实引用的都是本上下文自己的事实，没有等租户参数的实例半边。
//
// 交接那一条另接交出门禁读数：经消费侧适配器问关务的动作准入判断（ADR-0213 决定四）。关务那一口在这里另装一份，
// 理由同 buildMovementFactOrchestration——同一批真适配器、同一个库、无状态，传进来就要改 main 里既有几行的次序。
// 节点关务区域没登记时关务按 ADR-0206 决定二作答，读数照记，不是本笔的未配置缝。
func buildControlFactOrchestrations(db *bentopg.DB) (controlFactOrchestrations, error) {
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: fulfillment segments: %w", err)
	}
	judgments, err := tfpostgres.NewActualCarrierJudgments(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: actual carrier judgments: %w", err)
	}
	versions, err := tfpostgres.NewResultVersions(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: pickup result versions: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	clock := systemClock{}

	handovers, err := tfpostgres.NewTransportHandovers(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: transport handovers: %w", err)
	}
	handoverDownstream, err := tfpostgres.NewOutboxTransportHandoverRegistrationHandoff(db, store, clock)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: transport handover handoff: %w", err)
	}
	participationEnds, err := buildParticipationEnder(db, clock)
	if err != nil {
		return controlFactOrchestrations{}, err
	}
	handoverGate, err := buildHandoverGateReader(db, handovers)
	if err != nil {
		return controlFactOrchestrations{}, err
	}

	pickups, err := tfpostgres.NewOffsitePickupRegistrations(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: offsite pickup registrations: %w", err)
	}
	pickupRegistrationDownstream, err := tfpostgres.NewOutboxOffsitePickupRegistrationHandoff(db, store, clock)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: offsite pickup registration handoff: %w", err)
	}

	attempts, err := tfpostgres.NewPickupAttempts(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: pickup attempts: %w", err)
	}
	pickupAttemptDownstream, err := tfpostgres.NewOutboxOffsitePickupHandoff(db, store, clock)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: offsite pickup handoff: %w", err)
	}

	manualEntries, err := tfpostgres.NewManualControlFactEntries(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: manual control fact entries: %w", err)
	}

	rederive, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return controlFactOrchestrations{}, fmt.Errorf("parcel-api: direct operating rederives: %w", err)
	}

	transactor := db.Transactor()
	return controlFactOrchestrations{
		handover: transactionalHandover{
			transactor: transactor,
			gate:       handoverGate,
			rederive:   rederive,
			inner: tfapp.NewRegisterTransportHandoverHandler(tfapp.RegisterTransportHandoverDeps{
				Handovers:         handovers,
				Segments:          segments,
				Judgments:         judgments,
				Downstream:        handoverDownstream,
				Clock:             clock,
				ParticipationEnds: participationEnds,
				ManualEntries:     manualEntries,
			}),
		},
		pickupRegistration: transactionalPickupRegistration{
			transactor: transactor,
			inner: tfapp.NewRegisterOffsitePickupHandler(tfapp.RegisterOffsitePickupDeps{
				Pickups:    pickups,
				Segments:   segments,
				Judgments:  judgments,
				Versions:   versions,
				Downstream: pickupRegistrationDownstream,
				Clock:      clock,
			}),
		},
		pickupAttempt: transactionalPickupAttempt{
			transactor: transactor,
			inner: tfapp.NewPerformOffsitePickupHandler(tfapp.PerformOffsitePickupDeps{
				Attempts:   attempts,
				Segments:   segments,
				Judgments:  judgments,
				Versions:   versions,
				Downstream: pickupAttemptDownstream,
				Clock:      clock,
			}),
		},
	}, nil
}

// buildHandoverGateReader 装交出门禁读数那一侧：交接登记册（更正取前版）、节点作业的集运成员关系与关务动作准入判断的消费侧
// 适配器。另成一个函数，让与生产装配同形的测试装配取的是同一份，而不是各抄一遍。
func buildHandoverGateReader(db *bentopg.DB, handovers *tfpostgres.TransportHandovers) (*tfapp.HandoverGateReader, error) {
	customsAdmission, err := buildCustomsAdmissionOrchestration(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: transport handover gate: %w", err)
	}
	customs, err := tfcustoms.NewHandoverGateView(customsAdmission.actionAdmission)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: transport handover gate: %w", err)
	}
	members, err := buildConsolidationMembershipView(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: transport handover gate: %w", err)
	}
	gate, err := tfapp.NewHandoverGateReader(tfapp.HandoverGateReadDeps{Handovers: handovers, Members: members, Customs: customs})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: transport handover gate: %w", err)
	}
	return gate, nil
}
