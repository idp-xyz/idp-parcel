package main

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
	tfpartycommercial "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/partycommercial"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapplication "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// actualFulfillmentOnHandoverUndecidedSentinels 只给「交接 → TF 实际履约发生项自动形成」这一路（ADR-0218）。与同一封信上
// 别的路的名单分开列：各包各的哨兵再 FanOut，本路会停在采用连线、旅程册、委托、协议核对口与发生项登记册上，那几格别路没有。
//
// 不在名单里：tfinbox.ErrActualFulfillmentFormationDefect（自家键过不了自家门、登记用例答出本路不该见的格）、
// tfapplication.ErrParticipationEndedInSeveralSegments（库面不一致）、domain.ErrAmbiguousJourney（旅程册不一致）、
// tfapplication.ErrAdoptionWithoutCommission（连线指名的委托不在册）——重投都不会变。未配置、不计费、缺采购上下文都不在任何
// 名单里：它们入账不重投，不是错误。
var actualFulfillmentOnHandoverUndecidedSentinels = []error{
	tfinbox.ErrActualFulfillmentFormationUndecided,
}

// actualFulfillmentOnDeliveryUndecidedSentinels 只给「有效交付 → TF 实际履约发生项自动形成」这一路。与交接那一路内容相同
// 也分开列：两路挂在两张扇出上，名单跟着路走，日后一路多一格未决不会顺带宣布到另一路上。不在名单里的同上。
var actualFulfillmentOnDeliveryUndecidedSentinels = []error{
	tfinbox.ErrActualFulfillmentFormationUndecided,
}

// formActualFulfillmentOnHandoverConsumer 接 TF 权威交接登记 → TF 实际履约发生项自动形成（ADR-0218）。
func formActualFulfillmentOnHandoverConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	former, err := productionActualFulfillmentFormer(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	consumer, err := tfinbox.NewActualFulfillmentOnHandoverConsumer(db.Transactor(), inboxStore, former)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual fulfillment on handover consumer: %w", err)
	}
	return consumer, nil
}

// formActualFulfillmentOnDeliveryConsumer 接 TF 有效交付登记 → TF 实际履约发生项自动形成（ADR-0218）。
func formActualFulfillmentOnDeliveryConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	former, err := productionActualFulfillmentFormer(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	consumer, err := tfinbox.NewActualFulfillmentOnDeliveryConsumer(db.Transactor(), inboxStore, former)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual fulfillment on delivery consumer: %w", err)
	}
	return consumer, nil
}

// productionActualFulfillmentFormer 给协议核对口接 PC 的真点读口，其余交 actualFulfillmentFormerOver；外面再包一层按段重算直接成本毛利的
// 请求（rederivingActualFulfillment）。
func productionActualFulfillmentFormer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (rederivingActualFulfillment, error) {
	agreementVersions, err := pcpostgres.NewSupplierAgreementContents(db)
	if err != nil {
		return rederivingActualFulfillment{}, fmt.Errorf("parcel-dispatch: supplier agreement versions for actual fulfillment: %w", err)
	}
	agreements, err := tfpartycommercial.NewSupplierAgreementSource(agreementVersions)
	if err != nil {
		return rederivingActualFulfillment{}, fmt.Errorf("parcel-dispatch: supplier agreement check for actual fulfillment: %w", err)
	}
	former, err := actualFulfillmentFormerOver(db, outboxStore, clock, agreements)
	if err != nil {
		return rederivingActualFulfillment{}, err
	}
	rederive, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return rederivingActualFulfillment{}, fmt.Errorf("parcel-dispatch: direct operating rederives for actual fulfillment: %w", err)
	}
	return rederivingActualFulfillment{inner: former, rederive: rederive, clock: clock}, nil
}

// rederivingActualFulfillment 在形成编排入账的同一笔里，给这一拍点名的每一段记下按段重算直接成本毛利。结算按件看离没离段、运费有没有
// 答复（settlementaccounting 的 segmentReason），这一拍正是两样一起变的时候：自营与没采用委托的段只是离了，没有发生项；协议不计费、答
// 不形成的也没有。只靠已形成信封带起重算，这几种就一直停在旧答案上。形成了的也照记，多算一次答案不变。
//
// 没入账的那几格（未决、缺陷）不记：整笔要回滚。
type rederivingActualFulfillment struct {
	inner    *tfapplication.FormActualFulfillmentOnParticipationEndHandler
	rederive *sapostgres.DirectOperatingRederives
	clock    tfports.Clock
}

var (
	_ tfinbox.ActualFulfillmentFormer  = rederivingActualFulfillment{}
	_ tfinbox.ActualFulfillmentCatchUp = rederivingActualFulfillment{}
)

func (former rederivingActualFulfillment) OnHandover(
	ctx context.Context,
	command tfapplication.FormActualFulfillmentOnHandoverCommand,
) (tfapplication.FormActualFulfillmentResult, error) {
	result, err := former.inner.OnHandover(ctx, command)
	if err != nil {
		return result, err
	}
	return result, former.requestSegments(ctx, command.TenantID, result)
}

func (former rederivingActualFulfillment) OnDelivery(
	ctx context.Context,
	command tfapplication.FormActualFulfillmentOnDeliveryCommand,
) (tfapplication.FormActualFulfillmentResult, error) {
	result, err := former.inner.OnDelivery(ctx, command)
	if err != nil {
		return result, err
	}
	return result, former.requestSegments(ctx, command.TenantID, result)
}

func (former rederivingActualFulfillment) CatchUpOnAdoption(
	ctx context.Context,
	command tfapplication.CatchUpActualFulfillmentOnAdoptionCommand,
) (tfapplication.CatchUpActualFulfillmentResult, error) {
	result, err := former.inner.CatchUpOnAdoption(ctx, command)
	if err != nil {
		return result, err
	}
	return result, former.requestSegments(ctx, command.TenantID, result.Formations()...)
}

func (former rederivingActualFulfillment) CatchUpOnRevision(
	ctx context.Context,
	command tfapplication.CatchUpActualFulfillmentOnRevisionCommand,
) (tfapplication.CatchUpActualFulfillmentResult, error) {
	result, err := former.inner.CatchUpOnRevision(ctx, command)
	if err != nil {
		return result, err
	}
	return result, former.requestSegments(ctx, command.TenantID, result.Formations()...)
}

func (former rederivingActualFulfillment) requestSegments(
	ctx context.Context,
	tenant tfdomain.TenantID,
	formations ...tfapplication.FormActualFulfillmentResult,
) error {
	requested := map[string]bool{}
	for _, formation := range formations {
		segment := formation.Segment()
		if segment == "" || requested[segment] || formation.Disposition() != tfapplication.FormationSettled {
			continue
		}
		requested[segment] = true
		saTenant, err := sadomain.NewTenantID(tenant.String())
		if err != nil {
			return fmt.Errorf("parcel-dispatch: segment rederive tenant: %w", err)
		}
		if err := former.rederive.RequestSegmentRederive(ctx, saTenant, segment, former.clock.Now()); err != nil {
			return fmt.Errorf("parcel-dispatch: segment rederive on actual fulfillment: %w", err)
		}
	}
	return nil
}

// actualFulfillmentFormerOver 把自动形成编排连同它调的登记用例接到给定的协议核对口上。协议核对口之外的接线只有这一处：生产
// 装配交真适配器，真库用例交替身，两边的段、采用、委托、旅程、发生项登记册与 Outbox 交出是同一份接法。
//
// 登记用例照 cmd/parcel-api 的 chargeOccurrenceDeps 另接一份，不跨 main 包复用（理由同 deliveryDispatchOnHandoverConsumer
// 头注）。两份接法要一致：人工登记与自动形成调的是同一个用例、读同一组登记册，同一身份才互相答`已存在`。揽收尝试、派送尝试、
// 订舱与承运答复四口本路用不到（只登实际履约），照接，免得登记用例在本路上出现与人工那一路不同的缺口。
//
// 实际履约未形成册（ADR-0231 决定六）与发生项登记册的「盖住」一问也接在这一处：自动形成与补形成各路共用这一只编排，册只由它写——
// 登记答了「这一次不形成」的在形成后半里写；交接、交付两路缺陷响亮失败，补形成那一路由 recordFormationDefect 记数据缺陷。
//
// 不另包事务：消费门已在 inbox 那一笔事务里调处理方，发生项、已形成信封、未形成册与 inbox 的已处理同笔提交；同一 ctx 带着同一笔。
func actualFulfillmentFormerOver(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock tfports.Clock,
	agreements tfports.SupplierAgreementSource,
) (*tfapplication.FormActualFulfillmentOnParticipationEndHandler, error) {
	pickups, err := tfpostgres.NewPickupAttempts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pickup attempts for actual fulfillment: %w", err)
	}
	deliveries, err := tfpostgres.NewDeliveryAttempts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: delivery attempts for actual fulfillment: %w", err)
	}
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: fulfillment segments for actual fulfillment: %w", err)
	}
	judgments, err := tfpostgres.NewActualCarrierJudgments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual carrier judgments for actual fulfillment: %w", err)
	}
	adoptions, err := tfpostgres.NewSegmentCommissionAdoptions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: segment commission adoptions for actual fulfillment: %w", err)
	}
	commissions, err := tfpostgres.NewTransportCommissions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: transport commissions for actual fulfillment: %w", err)
	}
	bookings, err := tfpostgres.NewBookingRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: booking requests for actual fulfillment: %w", err)
	}
	answers, err := tfpostgres.NewBookingAnswers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: booking answers for actual fulfillment: %w", err)
	}
	answerEntrants, err := tfpostgres.NewBookingAnswerManualEntries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: booking answer entrants for actual fulfillment: %w", err)
	}
	occurrences, err := tfpostgres.NewChargeOccurrences(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge occurrences for actual fulfillment: %w", err)
	}
	handoff, err := tfpostgres.NewOutboxChargeOccurrenceHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge occurrence handoff for actual fulfillment: %w", err)
	}
	handovers, err := tfpostgres.NewTransportHandovers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: transport handovers for actual fulfillment: %w", err)
	}
	journeys, err := tfpostgres.NewAlternateJourneys(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: alternate journeys for actual fulfillment: %w", err)
	}
	unformed, err := tfpostgres.NewActualFulfillmentUnformeds(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: actual fulfillment unformed register: %w", err)
	}
	registration := tfapplication.NewRegisterChargeOccurrenceHandler(tfapplication.RegisterChargeOccurrenceDeps{
		PickupAttempts:   pickups,
		DeliveryAttempts: deliveries,
		Segments:         segments,
		CarrierJudgments: judgments,
		Adoptions:        adoptions,
		Commissions:      commissions,
		Bookings:         bookings,
		BookingAnswers:   answers,
		AnswerEntrants:   answerEntrants,
		Agreements:       agreements,
		Occurrences:      occurrences,
		Handoff:          handoff,
		Clock:            clock,
	})
	return tfapplication.NewFormActualFulfillmentOnParticipationEndHandler(tfapplication.FormActualFulfillmentOnParticipationEndDeps{
		Handovers:             handovers,
		Segments:              segments,
		Adoptions:             adoptions,
		AdoptionsByCommission: adoptions,
		Journeys:              journeys,
		Registration:          registration,
		Coverage:              occurrences,
		Unformed:              unformed,
		Clock:                 clock,
	}), nil
}
