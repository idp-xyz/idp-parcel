package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

type admissionRequestDouble struct {
	requests map[string]ports.ActionAdmissionRequest
	err      error
}

func (double *admissionRequestDouble) FindActionAdmissionRequest(
	_ context.Context, _ domain.TenantID, judgementID string,
) (ports.ActionAdmissionRequest, bool, error) {
	request, found := double.requests[judgementID]
	return request, found, double.err
}

type admissionJudgeDouble struct {
	asked []application.JudgeActionAdmissionCommand
	err   error
}

func (double *admissionJudgeDouble) Handle(
	_ context.Context, command application.JudgeActionAdmissionCommand,
) (application.JudgeActionAdmissionResult, error) {
	double.asked = append(double.asked, command)
	return application.JudgeActionAdmissionResult{}, double.err
}

func rejudgeHandler(t *testing.T, requests ports.ActionAdmissionRequestView, judge application.ActionAdmissionJudge) *application.RejudgeActionAdmissionHandler {
	t.Helper()
	handler, err := application.NewRejudgeActionAdmissionHandler(requests, judge)
	if err != nil {
		t.Fatalf("构造重新检查编排：%v", err)
	}
	return handler
}

// 缺配置时判过一次，配好之后照同一对象、同一动作、同一时点再问：记成新的一份、答过门；没补配置就再问一次，答没变、不另记。
// 时钟走到几天之后，动作时点仍是当时那一刻。
func TestRejudgingAsksTheRecordedActionAgainAgainstTheRegistersAsTheyStand(t *testing.T) {
	fixture := newAdmissionFixture()
	fixture.inUnit(t)
	fixture.conditions.configured = false
	judge := fixture.handler(t)
	command := admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE")
	first, err := judge.Handle(t.Context(), command)
	if err != nil {
		t.Fatalf("首判：%v", err)
	}
	stuck, stuckID := judged(t, first)
	if stuck.Answer() != domain.AdmissionNotConfigured {
		t.Fatalf("首判该答未配置：%s", stuck.Answer())
	}
	requests := &admissionRequestDouble{requests: map[string]ports.ActionAdmissionRequest{
		stuckID: {Object: command.Object, Intent: command.Intent, At: command.At},
	}}
	handler := rejudgeHandler(t, requests, judge)
	again := application.RejudgeActionAdmissionCommand{TenantID: command.TenantID, JudgementID: " " + stuckID + " "}

	fixture.clock.at = fixture.clock.at.Add(72 * time.Hour)
	unchanged, err := handler.Handle(t.Context(), again)
	if err != nil || unchanged.Outcome() != application.ActionAdmissionUnchanged {
		t.Fatalf("没补配置再问 = %s，err = %v", unchanged.Outcome(), err)
	}
	if _, id, formed := unchanged.Judgement(); !formed || id != stuckID || len(fixture.store.recorded) != 1 {
		t.Fatalf("没变要回到同一份、不另记：%s，册上 %d 份", id, len(fixture.store.recorded))
	}

	fixture.conditions.configured = true
	fixture.scopes.scope = domain.ObjectCustomsScope{}
	rejudged, err := handler.Handle(t.Context(), again)
	if err != nil || rejudged.Outcome() != application.ActionAdmissionRejudged {
		t.Fatalf("补好再问 = %s，err = %v", rejudged.Outcome(), err)
	}
	judgement, id, formed := rejudged.Judgement()
	if !formed || id == stuckID || !judgement.Answer().Admits() || len(fixture.store.recorded) != 2 {
		t.Fatalf("补好要另记一份过门的：%s %s，册上 %d 份", id, judgement.Answer(), len(fixture.store.recorded))
	}
	if !judgement.At().Equal(command.At) || judgement.Object() != command.Object || judgement.Intent() != command.Intent {
		t.Fatalf("问的要是当时那一次：%v %s %+v", judgement.At(), judgement.Object(), judgement.Intent())
	}
}

// 判断不在册、标识空着都不去问；请求读不动答读不动；编排报错原样交出；构造门拒 nil。
func TestRejudgingStopsBeforeAskingWhenThereIsNothingToAskAgain(t *testing.T) {
	tenant := mustValue(t, domain.NewTenantID, "SYN-TENANT-01")
	failure := errors.New("dependency down")
	for name, testCase := range map[string]struct {
		requests *admissionRequestDouble
		id       string
		want     application.RejudgeActionAdmissionOutcome
	}{
		"不在册":  {&admissionRequestDouble{}, "SYN-JUDGEMENT-UNKNOWN", application.ActionAdmissionJudgementNotFound},
		"标识空着": {&admissionRequestDouble{}, " ", application.RejudgeActionAdmissionNotAccepted},
		"读不动":  {&admissionRequestDouble{err: failure}, "SYN-JUDGEMENT-01", application.RejudgeActionAdmissionUnreadable},
	} {
		judge := &admissionJudgeDouble{}
		result, err := rejudgeHandler(t, testCase.requests, judge).Handle(t.Context(),
			application.RejudgeActionAdmissionCommand{TenantID: tenant, JudgementID: testCase.id})
		if err != nil || result.Outcome() != testCase.want || len(judge.asked) != 0 {
			t.Errorf("%s = %s，err = %v，问了 %d 次", name, result.Outcome(), err, len(judge.asked))
		}
		if _, _, formed := result.Judgement(); formed {
			t.Errorf("%s 不该带判断", name)
		}
	}

	command := admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE")
	known := &admissionRequestDouble{requests: map[string]ports.ActionAdmissionRequest{
		"SYN-JUDGEMENT-01": {Object: command.Object, Intent: command.Intent, At: command.At},
	}}
	if _, err := rejudgeHandler(t, known, &admissionJudgeDouble{err: failure}).Handle(t.Context(),
		application.RejudgeActionAdmissionCommand{TenantID: tenant, JudgementID: "SYN-JUDGEMENT-01"}); !errors.Is(err, failure) {
		t.Fatalf("编排报错要原样交出：%v", err)
	}
	if _, err := application.NewRejudgeActionAdmissionHandler(nil, nil); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺依赖：%v", err)
	}
}
