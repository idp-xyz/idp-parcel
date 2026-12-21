package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

type closureStoreDouble struct {
	answers  map[string]domain.AdmissionAnswer
	closures map[string]domain.ActionAdmissionClosure
	readErr  error
	saveErr  error
}

func (double *closureStoreDouble) FindActionAdmissionAnswer(
	_ context.Context, _ domain.TenantID, judgementID string,
) (domain.AdmissionAnswer, bool, error) {
	answer, found := double.answers[judgementID]
	return answer, found, double.readErr
}

func (double *closureStoreDouble) SaveActionAdmissionClosure(
	_ context.Context, _ domain.TenantID, judgementID string, closure domain.ActionAdmissionClosure,
) (bool, error) {
	if double.saveErr != nil {
		return false, double.saveErr
	}
	if _, taken := double.closures[judgementID]; taken {
		return false, nil
	}
	double.closures[judgementID] = closure
	return true, nil
}

func (double *closureStoreDouble) FindActionAdmissionClosure(
	_ context.Context, _ domain.TenantID, judgementID string,
) (domain.ActionAdmissionClosure, bool, error) {
	closure, found := double.closures[judgementID]
	return closure, found, nil
}

type closureClock struct{ at time.Time }

func (clock closureClock) Now() time.Time { return clock.at }

func closeHandler(t *testing.T, store *closureStoreDouble) *application.CloseActionAdmissionHandler {
	t.Helper()
	if store.closures == nil {
		store.closures = map[string]domain.ActionAdmissionClosure{}
	}
	handler, err := application.NewCloseActionAdmissionHandler(store, closureClock{at: time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatalf("构造了结编排：%v", err)
	}
	return handler
}

// 没过门的一份可以了结：记下原因、了结人与时间；第二个人再了结同一份，得到先到那一条，自己写的没有落下。
func TestClosingAnUnadmittedJudgementRecordsWhoAndWhyOnce(t *testing.T) {
	store := &closureStoreDouble{answers: map[string]domain.AdmissionAnswer{"SYN-JUDGEMENT-01": domain.AdmissionUndecided}}
	handler := closeHandler(t, store)
	command := application.CloseActionAdmissionCommand{
		TenantID: mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), JudgementID: " SYN-JUDGEMENT-01 ",
		Reason: " 货已送达，当时没建清关单 ", ClosedBy: "SYN-ISSUER#SYN-OPERATOR-01",
	}
	first, err := handler.Handle(t.Context(), command)
	closure, recorded := first.Closure()
	if err != nil || first.Outcome() != application.ActionAdmissionClosed || !recorded ||
		closure.Reason() != "货已送达，当时没建清关单" || closure.ClosedBy() != "SYN-ISSUER#SYN-OPERATOR-01" || closure.ClosedAt().IsZero() {
		t.Fatalf("了结 = %s %+v，err = %v", first.Outcome(), closure, err)
	}
	command.Reason, command.ClosedBy = "另一个原因", "SYN-ISSUER#SYN-OPERATOR-02"
	second, err := handler.Handle(t.Context(), command)
	earlier, recorded := second.Closure()
	if err != nil || second.Outcome() != application.ActionAdmissionAlreadyClosed || !recorded || earlier != closure {
		t.Fatalf("再了结 = %s %+v，err = %v", second.Outcome(), earlier, err)
	}
}

// 过了门的不用了结，不在册的说不在册，没写原因、原因过长或带不可见字符的不受理，读不动答读不动；这几格都不写库。写失败原样交出。
func TestClosingStopsBeforeWritingWhenThereIsNothingToClose(t *testing.T) {
	failure := errors.New("dependency down")
	answers := map[string]domain.AdmissionAnswer{"SYN-PASSED": domain.AdmissionNotGuarded, "SYN-STUCK": domain.AdmissionBlocked}
	command := application.CloseActionAdmissionCommand{
		TenantID: mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), Reason: "货已退回", ClosedBy: "SYN-ISSUER#SYN-OPERATOR-01",
	}
	for name, testCase := range map[string]struct {
		id, reason string
		readErr    error
		want       application.CloseActionAdmissionOutcome
	}{
		"已过门":  {"SYN-PASSED", "货已退回", nil, application.ActionAdmissionNothingToClose},
		"不在册":  {"SYN-UNKNOWN", "货已退回", nil, application.CloseActionAdmissionJudgementNotFound},
		"没写原因": {"SYN-STUCK", "  ", nil, application.CloseActionAdmissionNotAccepted},
		"原因过长": {"SYN-STUCK", strings.Repeat("长", domain.MaxActionAdmissionClosureReason+1), nil, application.CloseActionAdmissionNotAccepted},
		"带控制符": {"SYN-STUCK", "货已\x00退回", nil, application.CloseActionAdmissionNotAccepted},
		"没指名":  {" ", "货已退回", nil, application.CloseActionAdmissionNotAccepted},
		"读不动":  {"SYN-STUCK", "货已退回", failure, application.CloseActionAdmissionUnreadable},
	} {
		store := &closureStoreDouble{answers: answers, readErr: testCase.readErr}
		command.JudgementID, command.Reason = testCase.id, testCase.reason
		result, err := closeHandler(t, store).Handle(t.Context(), command)
		if err != nil || result.Outcome() != testCase.want || len(store.closures) != 0 {
			t.Errorf("%s = %s，err = %v，写了 %d 条", name, result.Outcome(), err, len(store.closures))
		}
		if _, recorded := result.Closure(); recorded {
			t.Errorf("%s 不该带了结", name)
		}
	}
	command.JudgementID, command.Reason = "SYN-STUCK", "货已退回"
	if _, err := closeHandler(t, &closureStoreDouble{answers: answers, saveErr: failure}).Handle(t.Context(), command); !errors.Is(err, failure) {
		t.Fatalf("写失败要原样交出：%v", err)
	}
	if _, err := application.NewCloseActionAdmissionHandler(nil, nil); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺依赖：%v", err)
	}
}
