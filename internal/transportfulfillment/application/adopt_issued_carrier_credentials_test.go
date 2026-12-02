package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件证「外部方签发的号 → 外部承运凭证」的对齐。登记那两步用真的登记编排接内存登记册（register_external_carrier_credential_test.go
// 的 credentialRegistryDouble），这里只替掉来源：它交回什么，凭证就该对齐成什么。

var issuedAt = time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)

type issuedSourceDouble struct {
	issued []ports.IssuedCarrierCredential
	err    error
	asked  []string
}

func (double *issuedSourceDouble) ListIssuedCredentials(_ context.Context, tenant domain.TenantID, object domain.CarriedObjectReference) ([]ports.IssuedCarrierCredential, error) {
	double.asked = append(double.asked, tenant.String()+"/"+object.String())
	return double.issued, double.err
}

type issuedFixture struct {
	source   *issuedSourceDouble
	registry *credentialRegistryDouble
	handler  *application.AdoptIssuedCarrierCredentialsHandler
}

func newIssuedFixture(t *testing.T) *issuedFixture {
	t.Helper()
	fixture := &issuedFixture{source: &issuedSourceDouble{}, registry: &credentialRegistryDouble{}}
	registrar := application.NewRegisterExternalCarrierCredentialHandler(application.RegisterExternalCarrierCredentialDeps{
		Credentials: fixture.registry, Clock: credentialClock{at: issuedAt.Add(24 * time.Hour)},
	})
	handler, err := application.NewAdoptIssuedCarrierCredentialsHandler(application.AdoptIssuedCarrierCredentialsDeps{
		Issued: fixture.source, Registrar: registrar,
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler = handler
	return fixture
}

func (fixture *issuedFixture) adopt(t *testing.T, object string) (application.AdoptIssuedCarrierCredentialsResult, error) {
	t.Helper()
	return fixture.handler.Adopt(context.Background(), application.AdoptIssuedCarrierCredentialsCommand{
		TenantID: mustRefValue(t, domain.NewTenantID, "tenant-1"), Object: object,
	})
}

// current 交回登记册上这个号此刻的当前版。
func (fixture *issuedFixture) current(t *testing.T, credential string) (domain.ExternalCarrierCredential, bool) {
	t.Helper()
	record, found, err := fixture.registry.FindCurrent(context.Background(),
		mustRefValue(t, domain.NewTenantID, "tenant-1"), mustRefValue(t, domain.NewExternalCarrierCredentialReference, credential))
	if err != nil {
		t.Fatal(err)
	}
	return record.Credential, found
}

func applicableIssue(credential, issuedBy string) ports.IssuedCarrierCredential {
	return ports.IssuedCarrierCredential{
		Credential: credential, Assigner: "SYN-PARTY-CHANNEL", IssuedBy: issuedBy, IssuedAt: issuedAt, Standing: domain.CredentialApplicable,
	}
}

// Covers: 号还适用——登成一份指向那件载运对象的外部承运凭证：分配方是签发方，适用起点是签发时刻，版本取自来源事实；
// 同一件事再来一遍不多一版；没有号的对象什么也不登。
func TestAnIssuedNumberBecomesACredentialForItsObjectOnce(t *testing.T) {
	fixture := newIssuedFixture(t)
	if result, err := fixture.adopt(t, "PCL-0"); err != nil || result != (application.AdoptIssuedCarrierCredentialsResult{}) {
		t.Fatalf("没有号的对象：%+v %v", result, err)
	}

	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-1", "LBL-1")}
	result, err := fixture.adopt(t, "PCL-1")
	if err != nil || result.Registered != 1 || result.Ended != 0 {
		t.Fatalf("首次：%+v %v", result, err)
	}
	if fixture.source.asked[len(fixture.source.asked)-1] != "tenant-1/PCL-1" {
		t.Fatalf("向来源问的是 %v", fixture.source.asked)
	}
	credential, found := fixture.current(t, "9400-1")
	object, carried := credential.Identifies().CarriedObject()
	if !found || !credential.Applicable() || !carried || object.String() != "PCL-1" || credential.Assigner().String() != "SYN-PARTY-CHANNEL" ||
		credential.Version().String() != "ISSUED/LBL-1" || !credential.Applicability().From().Equal(issuedAt) {
		t.Fatalf("凭证 = %+v found = %v", credential, found)
	}

	again, err := fixture.adopt(t, "PCL-1")
	if err != nil || again.Registered != 0 || again.Unchanged != 1 || len(fixture.registry.records) != 1 {
		t.Fatalf("再来一遍：%+v %v，登记册 %d 版", again, err, len(fixture.registry.records))
	}
}

// Covers: 号不再适用——被作废的，凭证落已作废，终点是作废时刻；被另一个号接替的，凭证落已替代并指着接替者，接替者
// 自己登成一份适用的凭证；落过终态之后再来一遍什么也不改。
func TestACredentialFollowsItsNumberIntoRevocationOrSupersession(t *testing.T) {
	fixture := newIssuedFixture(t)
	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-1", "LBL-1")}
	if _, err := fixture.adopt(t, "PCL-1"); err != nil {
		t.Fatal(err)
	}

	voidedAt := issuedAt.Add(2 * time.Hour)
	fixture.source.issued = []ports.IssuedCarrierCredential{{
		Credential: "9400-1", Assigner: "SYN-PARTY-CHANNEL", IssuedBy: "LBL-1", IssuedAt: issuedAt,
		Standing: domain.CredentialRevoked, ChangedAt: voidedAt,
	}}
	result, err := fixture.adopt(t, "PCL-1")
	if err != nil || result.Ended != 1 || result.Registered != 0 {
		t.Fatalf("作废：%+v %v", result, err)
	}
	revoked, _ := fixture.current(t, "9400-1")
	changedAt, _ := revoked.ChangedAt()
	if revoked.Standing() != domain.CredentialRevoked || !changedAt.Equal(voidedAt) || revoked.Version().String() != "ISSUED/LBL-1/REVOKED" {
		t.Fatalf("作废后的当前版 = %s / %s / %s", revoked.Standing(), changedAt, revoked.Version())
	}
	if again, err := fixture.adopt(t, "PCL-1"); err != nil || again.Unchanged != 1 || again.Ended != 0 || len(fixture.registry.records) != 2 {
		t.Fatalf("落过终态再来：%+v %v，登记册 %d 版", again, err, len(fixture.registry.records))
	}

	// 另一件：没登过就已经被接替——先登上，再落已替代；接替它的号同一遍登成适用。
	replacedAt := issuedAt.Add(3 * time.Hour)
	successor := applicableIssue("9400-9", "LBL-3")
	successor.IssuedAt = replacedAt
	fixture.source.issued = []ports.IssuedCarrierCredential{
		{Credential: "9400-2", Assigner: "SYN-PARTY-CHANNEL", IssuedBy: "LBL-2", IssuedAt: issuedAt,
			Standing: domain.CredentialSuperseded, ChangedAt: replacedAt, ReplacedBy: "9400-9"},
		successor,
	}
	result, err = fixture.adopt(t, "PCL-2")
	if err != nil || result.Registered != 2 || result.Ended != 1 {
		t.Fatalf("换单：%+v %v", result, err)
	}
	superseded, _ := fixture.current(t, "9400-2")
	replacement, has := superseded.ReplacedBy()
	if superseded.Standing() != domain.CredentialSuperseded || !has || replacement.String() != "9400-9" {
		t.Fatalf("被接替的那一份 = %s → %s", superseded.Standing(), replacement)
	}
	if next, found := fixture.current(t, "9400-9"); !found || !next.Applicable() {
		t.Fatalf("接替者没登成适用的凭证：found = %v", found)
	}
}

// Covers: 号在签发的同一刻被作废（来源放行这种时刻），或人先登的凭证起点晚于来源的作废时刻——终态照样落下去，终点取
// 起点之后登记册分得清的最近一刻；凭证不会因为区间收不成而一直停在适用。再来一遍落在已有版本上。
func TestARevocationAtOrBeforeTheCredentialStartStillEndsTheCredential(t *testing.T) {
	fixture := newIssuedFixture(t)
	fixture.source.issued = []ports.IssuedCarrierCredential{{
		Credential: "9400-1", Assigner: "SYN-PARTY-CHANNEL", IssuedBy: "LBL-1", IssuedAt: issuedAt,
		Standing: domain.CredentialRevoked, ChangedAt: issuedAt,
	}}
	result, err := fixture.adopt(t, "PCL-1")
	if err != nil || result.Registered != 1 || result.Ended != 1 || result.Skipped != 0 {
		t.Fatalf("同一刻签发又作废：%+v %v", result, err)
	}
	revoked, _ := fixture.current(t, "9400-1")
	until, closed := revoked.Applicability().Until()
	if revoked.Standing() != domain.CredentialRevoked || !closed || !until.Equal(issuedAt.Add(time.Microsecond)) {
		t.Fatalf("当前版 = %s，终点 %s（closed = %v）", revoked.Standing(), until, closed)
	}
	if again, err := fixture.adopt(t, "PCL-1"); err != nil || again.Unchanged != 1 || len(fixture.registry.records) != 2 {
		t.Fatalf("再来一遍：%+v %v，登记册 %d 版", again, err, len(fixture.registry.records))
	}

	manual := application.NewRegisterExternalCarrierCredentialHandler(application.RegisterExternalCarrierCredentialDeps{
		Credentials: fixture.registry, Clock: credentialClock{at: issuedAt},
	})
	lateStart := issuedAt.Add(6 * time.Hour)
	if registered, err := manual.Register(context.Background(), application.RegisterExternalCarrierCredentialCommand{
		TenantID: mustRefValue(t, domain.NewTenantID, "tenant-1"), Credential: "9400-2", Version: "SYN-ECV-1",
		Assigner: "SYN-PARTY-OTHER", IdentifiedKind: "CARRIED_OBJECT", IdentifiedRef: "PCL-2", EffectiveFrom: lateStart,
	}); err != nil || registered.Outcome() != application.CredentialRegistered {
		t.Fatalf("人工登记：%s %v", registered.Outcome(), err)
	}
	fixture.source.issued = []ports.IssuedCarrierCredential{{
		Credential: "9400-2", Assigner: "SYN-PARTY-CHANNEL", IssuedBy: "LBL-2", IssuedAt: issuedAt,
		Standing: domain.CredentialRevoked, ChangedAt: issuedAt.Add(time.Hour),
	}}
	if result, err = fixture.adopt(t, "PCL-2"); err != nil || result.Ended != 1 {
		t.Fatalf("人登的起点晚于作废时刻：%+v %v", result, err)
	}
	if credential, _ := fixture.current(t, "9400-2"); credential.Standing() != domain.CredentialRevoked {
		t.Fatalf("人登的那一份 = %s，want 已作废", credential.Standing())
	}
}

// Covers: 沿用原号重签——来源那一侧同一个号有两条，头一条被同字面的号接替、后一条适用：凭证没有换，仍是适用的那一份，
// 不落已替代；后一条随后被作废，凭证才落已作废。
func TestAReissuedNumberKeepsOneCredentialUntilItsLastIssueEnds(t *testing.T) {
	fixture := newIssuedFixture(t)
	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-1", "LBL-1")}
	if _, err := fixture.adopt(t, "PCL-1"); err != nil {
		t.Fatal(err)
	}

	reissuedAt := issuedAt.Add(time.Hour)
	first := ports.IssuedCarrierCredential{Credential: "9400-1", Assigner: "SYN-PARTY-CHANNEL", IssuedBy: "LBL-1", IssuedAt: issuedAt,
		Standing: domain.CredentialSuperseded, ChangedAt: reissuedAt, ReplacedBy: "9400-1"}
	second := applicableIssue("9400-1", "LBL-2")
	second.IssuedAt = reissuedAt
	fixture.source.issued = []ports.IssuedCarrierCredential{first, second}
	result, err := fixture.adopt(t, "PCL-1")
	if err != nil || result.Unchanged != 1 || result.Ended != 0 || result.Registered != 0 {
		t.Fatalf("沿用原号重签：%+v %v", result, err)
	}
	if credential, _ := fixture.current(t, "9400-1"); !credential.Applicable() || len(fixture.registry.records) != 1 {
		t.Fatalf("凭证被动了：%s，登记册 %d 版", credential.Standing(), len(fixture.registry.records))
	}

	second.Standing, second.ChangedAt = domain.CredentialRevoked, reissuedAt.Add(time.Hour)
	fixture.source.issued = []ports.IssuedCarrierCredential{first, second}
	if result, err = fixture.adopt(t, "PCL-1"); err != nil || result.Ended != 1 {
		t.Fatalf("后一条作废：%+v %v", result, err)
	}
	if credential, _ := fixture.current(t, "9400-1"); credential.Standing() != domain.CredentialRevoked {
		t.Fatalf("后一条作废之后凭证 = %s", credential.Standing())
	}
}

// Covers: 登记册上已经有这个号——人先登过、指着同一件对象的，就是该有的样子，不多一版，号被作废时照样落在人登的那一版
// 之上；指着另一个对象的不顶替，报出具名的错；来源或登记册读不动是未决，过后重来。
func TestAnAlreadyRegisteredNumberIsKeptOrReportedNeverReplaced(t *testing.T) {
	fixture := newIssuedFixture(t)
	manual := application.NewRegisterExternalCarrierCredentialHandler(application.RegisterExternalCarrierCredentialDeps{
		Credentials: fixture.registry, Clock: credentialClock{at: issuedAt},
	})
	byHand := func(credential, object string) {
		t.Helper()
		registered, err := manual.Register(context.Background(), application.RegisterExternalCarrierCredentialCommand{
			TenantID: mustRefValue(t, domain.NewTenantID, "tenant-1"), Credential: credential, Version: "SYN-ECV-1",
			Assigner: "SYN-PARTY-OTHER", IdentifiedKind: "CARRIED_OBJECT", IdentifiedRef: object, EffectiveFrom: issuedAt.Add(-time.Hour),
		})
		if err != nil || registered.Outcome() != application.CredentialRegistered {
			t.Fatalf("人工登记：%s %v", registered.Outcome(), err)
		}
	}

	byHand("9400-1", "PCL-1")
	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-1", "LBL-1")}
	result, err := fixture.adopt(t, "PCL-1")
	if err != nil || result.Unchanged != 1 || len(fixture.registry.records) != 1 {
		t.Fatalf("人先登过同一件：%+v %v，登记册 %d 版", result, err, len(fixture.registry.records))
	}
	fixture.source.issued[0].Standing, fixture.source.issued[0].ChangedAt = domain.CredentialRevoked, issuedAt.Add(time.Hour)
	if result, err = fixture.adopt(t, "PCL-1"); err != nil || result.Ended != 1 {
		t.Fatalf("人登的那一份随号作废：%+v %v", result, err)
	}
	if credential, _ := fixture.current(t, "9400-1"); credential.Standing() != domain.CredentialRevoked || credential.Assigner().String() != "SYN-PARTY-OTHER" {
		t.Fatalf("终态没落在人登的那一版之上：%s / %s", credential.Standing(), credential.Assigner())
	}

	byHand("9400-7", "PCL-OTHER")
	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-7", "LBL-7")}
	if _, err = fixture.adopt(t, "PCL-7"); !errors.Is(err, application.ErrIssuedCredentialIdentifiesAnotherObject) {
		t.Fatalf("号已指着另一个对象：err = %v", err)
	}
	if credential, _ := fixture.current(t, "9400-7"); credential.Identifies().Reference() != "PCL-OTHER" {
		t.Fatalf("人登的那一份被顶替了：%s", credential.Identifies().Reference())
	}

	fixture.source.err = errors.New("synthetic: source unavailable")
	if _, err = fixture.adopt(t, "PCL-1"); !errors.Is(err, application.ErrIssuedCredentialAdoptionUndecided) {
		t.Fatalf("来源读不动：err = %v", err)
	}
	fixture.source.err = nil
	fixture.source.issued = []ports.IssuedCarrierCredential{applicableIssue("9400-8", "LBL-8")}
	fixture.registry.failFind = errors.New("synthetic: registry unavailable")
	if _, err = fixture.adopt(t, "PCL-8"); !errors.Is(err, application.ErrIssuedCredentialAdoptionUndecided) {
		t.Fatalf("登记册读不动：err = %v", err)
	}
}
