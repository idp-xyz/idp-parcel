package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件证重新受理请求的分格：只有停住的那一版记下请求；版本换代、已不停在这里、还在宽限之内各答各的格且什么都不写。

type rerunRequestStore struct {
	request domain.ShipmentRequest
	found   bool
}

func (store rerunRequestStore) FindBySourceIdentity(context.Context, domain.SourceIdentity) (domain.ShipmentRequest, bool, error) {
	return store.request, store.found, nil
}

type rerunRegisterDouble struct {
	requested []ports.AcceptanceRerunRequest
}

func (register *rerunRegisterDouble) RequestAcceptanceRerun(_ context.Context, request ports.AcceptanceRerunRequest) error {
	register.requested = append(register.requested, request)
	return nil
}

func rerunHandler(t *testing.T, request domain.ShipmentRequest, found bool, now time.Time) (*application.RequestAcceptanceRerunHandler, *rerunRegisterDouble) {
	t.Helper()
	register := &rerunRegisterDouble{}
	handler, err := application.NewRequestAcceptanceRerunHandler(application.RequestAcceptanceRerunDeps{
		Requests: rerunRequestStore{request: request, found: found},
		Register: register,
		Clock:    fixedClock{at: now},
	})
	if err != nil {
		t.Fatalf("装配重新受理：%v", err)
	}
	return handler, register
}

func rerunCommandFor(t *testing.T, request domain.ShipmentRequest) application.RequestAcceptanceRerunCommand {
	t.Helper()
	return application.RequestAcceptanceRerunCommand{
		Identity:          sourceIdentity(t, "SYN-TENANT-01", "SYN-CUSTOMER-01", "portal", "SYN-KEY-01"),
		ShipmentRequestID: request.ShipmentRequestID(),
		SubmissionVersion: request.CurrentSubmissionVersion().VersionID(),
		RequestedBy:       "SYN-ISSUER/SYN-OPERATOR-01",
		Reason:            "  网络定义已补登，重跑受理  ",
	}
}

func TestAStalledRequestRecordsTheRerunForItsCurrentVersion(t *testing.T) {
	request := submittedRequest(t)
	established := request.AcceptanceDecisionTask().EstablishedAt()
	handler, register := rerunHandler(t, request, true, established.Add(application.AcceptanceStallGrace+time.Minute))

	result, err := handler.Handle(t.Context(), rerunCommandFor(t, request))
	if err != nil {
		t.Fatalf("重新受理：%v", err)
	}
	if result.Outcome != application.AcceptanceRerunRequested || result.State != domain.ShipmentRequestSubmitted {
		t.Fatalf("结局 = %+v", result)
	}
	if len(register.requested) != 1 {
		t.Fatalf("记下 %d 份请求，want 1", len(register.requested))
	}
	recorded := register.requested[0]
	if recorded.Tenant.String() != "SYN-TENANT-01" || recorded.ShipmentRequestID != request.ShipmentRequestID() ||
		recorded.SubmissionVersion != request.CurrentSubmissionVersion().VersionID() ||
		recorded.RequestedBy != "SYN-ISSUER/SYN-OPERATOR-01" || recorded.Reason != "网络定义已补登，重跑受理" {
		t.Fatalf("请求变形：%+v", recorded)
	}
}

func TestARerunThatIsNotForAStalledVersionRecordsNothing(t *testing.T) {
	request := submittedRequest(t)
	established := request.AcceptanceDecisionTask().EstablishedAt()
	late := established.Add(application.AcceptanceStallGrace + time.Minute)
	waiting, err := request.AwaitOperatorRegistration()
	if err != nil {
		t.Fatalf("停进等待运营登记：%v", err)
	}

	cases := []struct {
		name    string
		request domain.ShipmentRequest
		now     time.Time
		adjust  func(*application.RequestAcceptanceRerunCommand)
		want    application.AcceptanceRerunOutcome
	}{
		{name: "页面那一版已被取代", request: request, now: late, want: application.AcceptanceRerunVersionSuperseded,
			adjust: func(command *application.RequestAcceptanceRerunCommand) {
				command.SubmissionVersion = mustValue(t, domain.NewSubmissionVersionID, "SYN-VERSION-OLD")
			}},
		{name: "已记下在等运营登记", request: waiting, now: late, want: application.AcceptanceRerunNotStalled},
		{name: "还在宽限之内", request: request, now: established.Add(time.Minute), want: application.AcceptanceRerunStillInProgress},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			handler, register := rerunHandler(t, tc.request, true, tc.now)
			command := rerunCommandFor(t, tc.request)
			if tc.adjust != nil {
				tc.adjust(&command)
			}
			result, err := handler.Handle(t.Context(), command)
			if err != nil {
				t.Fatalf("重新受理：%v", err)
			}
			if result.Outcome != tc.want {
				t.Fatalf("结局 = %s, want %s", result.Outcome, tc.want)
			}
			if len(register.requested) != 0 {
				t.Fatalf("不该记下请求：%+v", register.requested)
			}
		})
	}
	if result, _ := func() (application.RequestAcceptanceRerunResult, error) {
		handler, _ := rerunHandler(t, waiting, true, late)
		return handler.Handle(t.Context(), rerunCommandFor(t, waiting))
	}(); result.WaitingOn != domain.ResumeByOperatorRegistration {
		t.Fatalf("不停在这里时要交回此刻在等谁：%+v", result)
	}
}

func TestARerunWithoutReasonOrTargetIsRefused(t *testing.T) {
	request := submittedRequest(t)
	late := request.AcceptanceDecisionTask().EstablishedAt().Add(application.AcceptanceStallGrace + time.Minute)

	handler, register := rerunHandler(t, request, true, late)
	command := rerunCommandFor(t, request)
	command.Reason = "   "
	if _, err := handler.Handle(t.Context(), command); !errors.Is(err, application.ErrAcceptanceRerunReasonRequired) {
		t.Fatalf("没给理由 err = %v", err)
	}
	missing, _ := rerunHandler(t, request, false, late)
	if _, err := missing.Handle(t.Context(), rerunCommandFor(t, request)); !errors.Is(err, application.ErrAcceptanceRerunTargetNotFound) {
		t.Fatalf("读不回委托 err = %v", err)
	}
	if len(register.requested) != 0 {
		t.Fatalf("不该记下请求：%+v", register.requested)
	}
}
