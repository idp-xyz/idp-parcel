package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件证「在渠道上作废」：先调渠道、渠道受理才记`渠道作废`；渠道答了不作废或说不清都不记；没有受理的面单、已经记过、
// 渠道没有作废口各占一格，且都不调渠道。

// voidingGatewayDouble 在 gatewayDouble 上多一个作废口。
type voidingGatewayDouble struct {
	*gatewayDouble
	answer outbound.Outcome
	voided []string
}

func (double *voidingGatewayDouble) VoidLabel(_ context.Context, _ ports.LabelChannelRequest, identifier string) (outbound.Outcome, error) {
	double.voided = append(double.voided, identifier)
	return double.answer, nil
}

type voidFixture struct {
	*dispatchFixture
	handler *application.VoidLabelAtChannelHandler
	voider  *voidingGatewayDouble
}

// newVoidFixture 交回一笔已经经出向编排买到两张面单（TRACK-1、TRACK-2）的交易 LT-1，渠道换成带作废口的那只。
func newVoidFixture(t *testing.T) *voidFixture {
	t.Helper()
	fixture := newDispatchFixture(t)
	transaction := fixture.base.mustEstablish(t, "LT-1")
	fixture.registerEndpoint(t, transaction)
	fixture.gateway.answer = ports.LabelSubmissionOutcome{
		Outcome: outbound.Accept(),
		ParcelOutcomes: []ports.LabelChannelParcelOutcome{
			{Parcel: fixture.base.parcels[0], HasResult: true, Accepted: true, Identifier: "TRACK-1"},
			{Parcel: fixture.base.parcels[1], HasResult: true, Accepted: true, Identifier: "TRACK-2"},
		},
	}
	if result := fixture.dispatch(t, "LT-1"); result.Outcome() != application.LabelDispatchResultRecorded {
		t.Fatalf("夹具买面单 = %s", result.Outcome())
	}
	voider := &voidingGatewayDouble{gatewayDouble: fixture.gateway, answer: outbound.Accept()}
	fixture.resolver.gateway = voider
	handler, err := application.NewVoidLabelAtChannelHandler(fixture.handler, fixture.base.handler)
	if err != nil {
		t.Fatalf("构造作废编排：%v", err)
	}
	return &voidFixture{dispatchFixture: fixture, handler: handler, voider: voider}
}

func (fixture *voidFixture) void(t *testing.T, id string, parcel domain.DeclaredParcelID) application.LabelVoidResult {
	t.Helper()
	result, err := fixture.handler.Void(context.Background(), application.VoidLabelAtChannelCommand{
		Tenant: fixture.base.tenant, TransactionID: mustValue(t, domain.NewLabelTransactionID, id), Parcel: parcel,
		Reason: mustValue(t, domain.NewChannelResultReasonReference, "SYN-REASON-VOID"),
	})
	if err != nil {
		t.Fatalf("void: %v", err)
	}
	return result
}

// Covers: 渠道受理作废——按那一件的面单号调渠道，交易上追加一条只指名那一件的`渠道作废`，另一件的结果不动；同一件再作废
// 一次答已记过、渠道不再被调。
func TestVoidRecordsAChannelVoidOnceTheChannelAcceptsIt(t *testing.T) {
	fixture := newVoidFixture(t)
	first := fixture.base.parcels[0]

	result := fixture.void(t, "LT-1", first)
	if result.Outcome() != application.LabelVoidRecorded || result.Disposition() != outbound.Accepted {
		t.Fatalf("outcome = %s disposition = %s", result.Outcome(), result.Disposition())
	}
	if len(fixture.voider.voided) != 1 || fixture.voider.voided[0] != "TRACK-1" {
		t.Fatalf("渠道收到的作废 = %v", fixture.voider.voided)
	}
	saved := fixture.base.repository.stored[mustValue(t, domain.NewLabelTransactionID, "LT-1")]
	actions := saved.FollowUpActions()
	if len(actions) != 1 || actions[0].Kind() != domain.ChannelVoidAction || len(actions[0].Parcels()) != 1 || actions[0].Parcels()[0] != first ||
		actions[0].Reason().String() != "SYN-REASON-VOID" || !actions[0].OccurredAt().Equal(handlerClockAt) {
		t.Fatalf("后续动作 = %+v", actions)
	}
	if saved.State() != domain.LabelTransactionSucceeded || len(saved.ParcelResults()) != 2 {
		t.Fatalf("作废改了原结果：%s %+v", saved.State(), saved.ParcelResults())
	}

	again := fixture.void(t, "LT-1", first)
	if again.Outcome() != application.LabelVoidAlreadyRecorded || len(fixture.voider.voided) != 1 {
		t.Fatalf("再作废 = %s，渠道被调 %d 次", again.Outcome(), len(fixture.voider.voided))
	}
}

// Covers: 渠道答了不作废（拒绝、请求没到）带原因、说不清不带——三格都不在交易上记任何动作。
func TestVoidRecordsNothingUnlessTheChannelAcceptedIt(t *testing.T) {
	cases := []struct {
		name     string
		answer   outbound.Outcome
		outcome  application.LabelVoidOutcome
		evidence string
	}{
		{"rejected", outbound.Reject("HTTP 404: not found"), application.LabelVoidRefused, "HTTP 404: not found"},
		{"proven not accepted", outbound.NotAccepted("connection refused"), application.LabelVoidRefused, "connection refused"},
		{"undetermined", outbound.Undetermined(), application.LabelVoidUncertain, ""},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			fixture := newVoidFixture(t)
			fixture.voider.answer = testCase.answer

			result := fixture.void(t, "LT-1", fixture.base.parcels[1])
			if result.Outcome() != testCase.outcome || result.Evidence() != testCase.evidence {
				t.Fatalf("outcome = %s evidence = %q", result.Outcome(), result.Evidence())
			}
			if fixture.voider.voided[0] != "TRACK-2" {
				t.Fatalf("渠道收到的作废 = %v", fixture.voider.voided)
			}
			if actions := fixture.base.repository.stored[mustValue(t, domain.NewLabelTransactionID, "LT-1")].FollowUpActions(); len(actions) != 0 {
				t.Fatalf("没受理却记了动作：%+v", actions)
			}
		})
	}
}

// Covers: 不调渠道的四格——这件包裹在这笔交易上没有受理的面单；交易不在；渠道的适配器没有作废口；渠道账号没登端点。
func TestVoidStopsBeforeTheChannelWhenThereIsNothingItCanVoid(t *testing.T) {
	fixture := newVoidFixture(t)

	fixture.base.mustEstablish(t, "LT-2")
	if result := fixture.void(t, "LT-2", fixture.base.parcels[0]); result.Outcome() != application.LabelVoidNoAcceptedLabel {
		t.Fatalf("还没结果的交易 = %s, want NO_ACCEPTED_LABEL", result.Outcome())
	}
	if result := fixture.void(t, "LT-9", fixture.base.parcels[0]); result.Outcome() != application.LabelVoidStepRefused || result.Step().Outcome() != application.LabelTransactionNotAccepted {
		t.Fatalf("不在的交易 = %s / %s", result.Outcome(), result.Step().Outcome())
	}

	fixture.resolver.gateway = fixture.gateway
	if result := fixture.void(t, "LT-1", fixture.base.parcels[0]); result.Outcome() != application.LabelVoidNotOfferedByChannel {
		t.Fatalf("没有作废口的渠道 = %s, want VOID_NOT_OFFERED_BY_CHANNEL", result.Outcome())
	}

	delete(fixture.registry.records, fixture.base.repository.stored[mustValue(t, domain.NewLabelTransactionID, "LT-1")].ChannelAccount().String())
	if result := fixture.void(t, "LT-1", fixture.base.parcels[0]); result.Outcome() != application.LabelVoidChannelNotConfigured {
		t.Fatalf("没登端点 = %s, want CHANNEL_NOT_CONFIGURED", result.Outcome())
	}
	if len(fixture.voider.voided) != 0 {
		t.Fatalf("不该调渠道的四格调了渠道：%v", fixture.voider.voided)
	}
}

// voidStepsDouble 让追加动作那一步出错，或把它引到一笔不存在的交易上（06 编排因此拒）。
type voidStepsDouble struct {
	inner    application.LabelVoidSteps
	failWith error
	redirect domain.LabelTransactionID
}

func (double voidStepsDouble) AppendFollowUpAction(ctx context.Context, command application.AppendLabelFollowUpActionCommand) (application.LabelTransactionResult, error) {
	if double.failWith != nil {
		return application.LabelTransactionResult{}, double.failWith
	}
	command.TransactionID = double.redirect
	return double.inner.AppendFollowUpAction(ctx, command)
}

// Covers: 渠道已经作废而动作没记下——追加动作那一步出错或被拒，都答 VOIDED_AT_CHANNEL_NOT_RECORDED 并带着渠道的受理，
// 不当成没形成答案；交易上没有这条动作，等操作员补记。
func TestVoidSaysTheChannelVoidedTheLabelWhenTheActionWasNotRecorded(t *testing.T) {
	cases := []struct {
		name  string
		steps func(fixture *voidFixture) voidStepsDouble
		step  application.LabelTransactionOutcome
	}{
		{"step failed", func(*voidFixture) voidStepsDouble { return voidStepsDouble{failWith: errors.New("store unavailable")} }, application.LabelTransactionAlreadyApplied},
		{"step refused", func(fixture *voidFixture) voidStepsDouble {
			return voidStepsDouble{inner: fixture.base.handler, redirect: mustValue(t, domain.NewLabelTransactionID, "LT-9")}
		}, application.LabelTransactionNotAccepted},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			fixture := newVoidFixture(t)
			handler, err := application.NewVoidLabelAtChannelHandler(fixture.dispatchFixture.handler, testCase.steps(fixture))
			if err != nil {
				t.Fatalf("构造作废编排：%v", err)
			}
			fixture.handler = handler

			result := fixture.void(t, "LT-1", fixture.base.parcels[0])
			if result.Outcome() != application.LabelVoidChannelVoidedNotRecorded || result.Disposition() != outbound.Accepted || result.Step().Outcome() != testCase.step {
				t.Fatalf("outcome = %s disposition = %s step = %s", result.Outcome(), result.Disposition(), result.Step().Outcome())
			}
			if len(fixture.voider.voided) != 1 {
				t.Fatalf("渠道被调 %d 次", len(fixture.voider.voided))
			}
			if actions := fixture.base.repository.stored[mustValue(t, domain.NewLabelTransactionID, "LT-1")].FollowUpActions(); len(actions) != 0 {
				t.Fatalf("没记下却有动作：%+v", actions)
			}
		})
	}
}
