package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 了结一份没过门的判断，对象离开卡关清单而件数随之少一；被它取代的旧判断不因此冒出来；同一刻另一件没过门的请求照样列着；之后有
// 不过门的新判断，对象回到清单。判断册那一行交出谁、何时、为什么，别的行没有。他租户的同名判断不受影响。
func TestAClosedJudgementLeavesTheStuckListUntilANewOneFails(t *testing.T) {
	views, fixture := newOperationsRecordViews(t)
	tenant := "SYN-TENANT-01"
	at := func(hours int) time.Time { return viewBaseAt.Add(time.Duration(hours) * time.Hour) }
	// PCL-A 同一请求先阻断、后重判未配置：当前答复是 J-A2。
	seedIntentJudgement(t, fixture, tenant, "J-A1", "PCL-A", "HANDOVER", at(1), "BLOCKED")
	seedIntentJudgement(t, fixture, tenant, "J-A2", "PCL-A", "HANDOVER", at(1), "NOT_CONFIGURED")
	rejudge(t, fixture, tenant, "J-A2", at(2))
	// PCL-B 同一刻交出与出发都没过门。
	seedIntentJudgement(t, fixture, tenant, "J-B1", "PCL-B", "HANDOVER", at(3), "BLOCKED")
	seedIntentJudgement(t, fixture, tenant, "J-B2", "PCL-B", "DEPARTURE", at(3), "UNDECIDED")
	seedIntentJudgement(t, fixture, "SYN-TENANT-02", "J-A2", "PCL-A", "HANDOVER", at(1), "NOT_CONFIGURED")

	store, err := adapter.NewActionAdmissionClosures(fixture.db)
	if err != nil {
		t.Fatalf("构造了结册：%v", err)
	}
	closure, err := domain.NewActionAdmissionClosure("货已送达，当时没建清关单", "SYN-ISSUER#SYN-OPERATOR-01", at(4))
	if err != nil {
		t.Fatal(err)
	}
	closeOne := func(id string) (saved bool) {
		t.Helper()
		if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) (saveErr error) {
			saved, saveErr = store.SaveActionAdmissionClosure(ctx, recordTenant(t, tenant), id, closure)
			return saveErr
		}); err != nil {
			t.Fatalf("了结 %s：%v", id, err)
		}
		return saved
	}
	stuck := func(who string) (rows []string) {
		t.Helper()
		listed, err := views.ListUnadmittedObjects(t.Context(), recordTenant(t, who), customerscope.All(), 10, firstPage(t, ports.UnadmittedObjectPages))
		if err != nil {
			t.Fatalf("列卡关：%v", err)
		}
		for _, row := range listed.Rows {
			rows = append(rows, row.Object+"/"+row.Judgement)
		}
		if listed.Count != len(rows) {
			t.Fatalf("件数 %d 与清单 %v 对不上", listed.Count, rows)
		}
		return rows
	}
	expect := func(when string, got []string, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s：%v，要 %v", when, got, want)
		}
		for index := range want {
			if got[index] != want[index] {
				t.Fatalf("%s：%v，要 %v", when, got, want)
			}
		}
	}

	expect("了结之前", stuck(tenant), "PCL-A/J-A2", "PCL-B/J-B1")
	if !closeOne("J-A2") || closeOne("J-A2") {
		t.Fatal("第一次了结要写下，第二次要说已有人了结过")
	}
	expect("了结 PCL-A 之后，被取代的 J-A1 不冒出来", stuck(tenant), "PCL-B/J-B1")
	closeOne("J-B1")
	expect("PCL-B 同一刻还有出发没过门", stuck(tenant), "PCL-B/J-B2")
	expect("他租户的不受影响", stuck("SYN-TENANT-02"), "PCL-A/J-A2")
	seedIntentJudgement(t, fixture, tenant, "J-A3", "PCL-A", "HANDOVER", at(1), "BLOCKED")
	rejudge(t, fixture, tenant, "J-A3", at(5))
	expect("同一件又有没过门的新判断，回到清单", stuck(tenant), "PCL-A/J-A3", "PCL-B/J-B2")

	read, found, err := store.FindActionAdmissionClosure(t.Context(), recordTenant(t, tenant), "J-A2")
	if err != nil || !found || read != closure {
		t.Fatalf("读回了结 = %+v / %v / %v", read, found, err)
	}
	if _, found, err := store.FindActionAdmissionClosure(t.Context(), recordTenant(t, "SYN-TENANT-02"), "J-A2"); err != nil || found {
		t.Fatalf("他租户读得到这条了结：%v / %v", found, err)
	}
	listed, err := views.ListActionAdmissionJudgements(t.Context(), recordTenant(t, tenant), customerscope.All(), 10, firstPage(t, ports.AdmissionJudgementPages))
	if err != nil || len(listed.Rows) != 5 {
		t.Fatalf("判断册 = %d 行，err = %v", len(listed.Rows), err)
	}
	for _, row := range listed.Rows {
		closed := row.Judgement == "J-A2" || row.Judgement == "J-B1"
		if (row.Closure != nil) != closed || (closed && *row.Closure != closure) {
			t.Fatalf("判断册 %s 的了结 = %+v", row.Judgement, row.Closure)
		}
	}
}

// 答复按册上那一份读；不在册与他租户的都答没有。无事务不写；库上拦空原因与指不到判断的了结。
func TestTheClosureStoreReadsTheAnswerAndGuardsItsWrites(t *testing.T) {
	_, fixture := newOperationsRecordViews(t)
	seedJudgement(t, fixture, "SYN-TENANT-01", "J-1", "PCL-1", viewBaseAt, "BLOCKED")
	store, err := adapter.NewActionAdmissionClosures(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	answer, found, err := store.FindActionAdmissionAnswer(t.Context(), recordTenant(t, "SYN-TENANT-01"), "J-1")
	if err != nil || !found || answer != domain.AdmissionBlocked {
		t.Fatalf("答复 = %s / %v / %v", answer, found, err)
	}
	for name, ask := range map[string]struct{ tenant, id string }{"不在册": {"SYN-TENANT-01", "J-2"}, "他租户的": {"SYN-TENANT-02", "J-1"}} {
		if _, found, err := store.FindActionAdmissionAnswer(t.Context(), recordTenant(t, ask.tenant), ask.id); err != nil || found {
			t.Fatalf("%s：%v / %v", name, found, err)
		}
	}
	if _, err := store.SaveActionAdmissionClosure(t.Context(), domain.TenantID{}, "J-1", domain.ActionAdmissionClosure{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务了结应返回 ErrTransactionRequired，实得：%v", err)
	}
	insert := `INSERT INTO customs_compliance.action_admission_closure (tenant_id, judgement_id, reason, closed_by, closed_at)
		VALUES ('SYN-TENANT-01', $1, $2, 'SYN-OPERATOR', now())`
	fixture.rejects(t, "空原因", insert, "J-1", " ")
	fixture.rejects(t, "指不到判断", insert, "J-2", "货已退回")
}
