package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

var customsChargeReleasedAt = time.Date(2026, 12, 9, 6, 0, 0, 0, time.UTC)

func customsChargeValue[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	built, err := construct(raw)
	if err != nil {
		t.Fatalf("构造 %q：%v", raw, err)
	}
	return built
}

func customsChargeSpec(t *testing.T, form domain.CustomsChargeForm, members ...string) domain.CustomsChargeSpec {
	t.Helper()
	spec := domain.CustomsChargeSpec{
		TenantID: customsChargeValue(t, domain.NewTenantID, "SYN-TENANT-01"), Unit: customsChargeValue(t, domain.NewDeclarationUnitID, "SYN-DU-1"),
		Release: "SYN-RELEASE-1", OccurredAt: customsChargeReleasedAt, Agreement: "SYN-BROKER-AGREEMENT/v1",
		Supplier: "SYN-PARTY-BROKER", LegalEntity: "SYN-LE-01", Form: form,
	}
	for _, member := range members {
		spec.Members = append(spec.Members, customsChargeValue(t, domain.NewDeclaredParcelReference, member))
	}
	return spec
}

// Covers: dox/contexts/customs-compliance.md「报关费」——按报关批次计一批一条、载着全部包裹；按件计一件一条；同一批同一组成员的引用
// 恒定，与成员给的次序、凭哪一版协议无关；缺格的形不成。
func TestACustomsChargeCountsPerDeclarationOrPerPiece(t *testing.T) {
	batch, err := domain.FormCustomsCharges(customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-2", "SYN-PARCEL-1"))
	if err != nil || len(batch) != 1 || len(batch[0].Members()) != 2 || batch[0].Members()[0].String() != "SYN-PARCEL-1" ||
		batch[0].Version() != domain.FirstCustomsChargeVersion() {
		t.Fatalf("按报关批次 = %+v %v", batch, err)
	}
	reordered := customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-1", "SYN-PARCEL-2")
	reordered.Agreement = "SYN-OTHER-AGREEMENT/v3"
	same, err := domain.FormCustomsCharges(reordered)
	if err != nil || same[0].Reference() != batch[0].Reference() {
		t.Fatalf("换了协议与成员次序，引用却变了：%v %v", same, err)
	}
	if same[0].SaysTheSameAs(batch[0]) {
		t.Fatal("换了协议却说的是同一笔")
	}

	pieces, err := domain.FormCustomsCharges(customsChargeSpec(t, domain.CustomsChargePerPiece, "SYN-PARCEL-1", "SYN-PARCEL-2"))
	if err != nil || len(pieces) != 2 || pieces[0].Reference() == pieces[1].Reference() || len(pieces[0].Members()) != 1 {
		t.Fatalf("按件 = %+v %v", pieces, err)
	}

	for name, reshape := range map[string]func(*domain.CustomsChargeSpec){
		"没有成员": func(spec *domain.CustomsChargeSpec) { spec.Members = nil },
		"成员重复": func(spec *domain.CustomsChargeSpec) { spec.Members = append(spec.Members, spec.Members[0]) },
		"没有放行": func(spec *domain.CustomsChargeSpec) { spec.Release = " " },
		"没有协议": func(spec *domain.CustomsChargeSpec) { spec.Agreement = "" },
		"没有时刻": func(spec *domain.CustomsChargeSpec) { spec.OccurredAt = time.Time{} },
		"没有计法": func(spec *domain.CustomsChargeSpec) { spec.Form = domain.CustomsChargeFormInvalid },
	} {
		spec := customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-1")
		reshape(&spec)
		if _, err := domain.FormCustomsCharges(spec); !errors.Is(err, domain.ErrInvalidCustomsCharge) {
			t.Errorf("%s：err = %v", name, err)
		}
	}
}

// Covers: 一条报关收费发生项的修订链——先失效、再凭新内容重新成立，版本逐一递增并回指；仍有效的一版上不直接换内容；已失效的不
// 再失效；从册上读回时引用与内容对不上、修订四格不齐都拒。
func TestACustomsChargeIsInvalidatedBeforeItIsReestablished(t *testing.T) {
	first, err := domain.FormCustomsCharges(customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-1"))
	if err != nil {
		t.Fatal(err)
	}
	changed := customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-1")
	changed.Agreement, changed.Supplier = "SYN-OTHER-AGREEMENT/v1", "SYN-PARTY-OTHER"
	next, err := domain.FormCustomsCharges(changed)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first[0].Reestablish(next[0], "换了报关行", customsChargeReleasedAt); !errors.Is(err, domain.ErrInvalidCustomsCharge) {
		t.Fatalf("仍有效的一版上直接换内容：%v", err)
	}
	invalidated, err := first[0].Invalidate("换了报关行", customsChargeReleasedAt)
	if err != nil || !invalidated.Invalidated() || invalidated.Version().String() != "V2" {
		t.Fatalf("失效 = %+v %v", invalidated, err)
	}
	if _, err := invalidated.Invalidate("再来一次", customsChargeReleasedAt); !errors.Is(err, domain.ErrCustomsChargeAlreadyInvalidated) {
		t.Fatalf("失效两次：%v", err)
	}
	again, err := invalidated.Reestablish(next[0], "换了报关行", customsChargeReleasedAt)
	if err != nil || again.Invalidated() || again.Version().String() != "V3" || again.Supplier() != "SYN-PARTY-OTHER" {
		t.Fatalf("重新成立 = %+v %v", again, err)
	}
	revision, revised := again.Revision()
	if !revised || revision.Corrects.String() != "V2" || revision.Basis != "换了报关行" {
		t.Fatalf("修订四格 = %+v", revision)
	}

	rebuilt, err := domain.RebuildCustomsCharge(again.Reference(), again.Version(), changed, revision)
	if err != nil || !rebuilt.SaysTheSameAs(again) {
		t.Fatalf("读回 = %+v %v", rebuilt, err)
	}
	stranger := customsChargeSpec(t, domain.CustomsChargePerDeclaration, "SYN-PARCEL-9")
	if _, err := domain.RebuildCustomsCharge(again.Reference(), again.Version(), stranger, revision); !errors.Is(err, domain.ErrInvalidCustomsCharge) {
		t.Fatalf("引用与内容对不上却读回了：%v", err)
	}
	if _, err := domain.RebuildCustomsCharge(again.Reference(), again.Version(), changed, domain.CustomsChargeRevision{}); !errors.Is(err, domain.ErrInvalidCustomsCharge) {
		t.Fatalf("修订版没有修订四格却读回了：%v", err)
	}
}

// Covers: 报关费认哪一份放行——只认全部放行；被生效更正取代的、还没发生的不算；有几份取最早的那一份。
func TestTheCustomsChargeCountsFromTheEarliestStandingFullRelease(t *testing.T) {
	scope := customsChargeValue(t, domain.NewDecisionScopeReference, "SYN-DU-1")
	authority := customsChargeValue(t, domain.NewRegulatoryAuthorityReference, "SYN-CUSTOMS")
	reading := func(source string, kind domain.ReleaseKind, condition string, at time.Time) domain.ReleaseReading {
		outcome, err := domain.ReceiveReleaseOutcome(kind, authority, scope, condition, at)
		if err != nil {
			t.Fatal(err)
		}
		return domain.ReleaseReading{Source: source, Release: outcome, OccurredAt: at}
	}
	at := customsChargeReleasedAt
	conditional := reading("SYN-R-CONDITIONAL", domain.ConditionalRelease, "SYN-CONDITION", at.Add(-3*time.Hour))
	superseded := reading("SYN-R-SUPERSEDED", domain.FullRelease, "", at.Add(-2*time.Hour))
	superseded.SupersededAt = at.Add(-time.Hour)
	late := reading("SYN-R-LATE", domain.FullRelease, "", at)
	early := reading("SYN-R-EARLY", domain.FullRelease, "", at.Add(-time.Hour))
	future := reading("SYN-R-FUTURE", domain.FullRelease, "", at.Add(24*time.Hour))

	if chosen, found := domain.FullReleaseAt([]domain.ReleaseReading{conditional, superseded, late, early, future}, at); !found || chosen.Source != "SYN-R-EARLY" {
		t.Fatalf("认的放行 = %q（found = %v）", chosen.Source, found)
	}
	if chosen, found := domain.FullReleaseAt([]domain.ReleaseReading{conditional, superseded, future}, at); found {
		t.Fatalf("没有全部放行却认了 %q", chosen.Source)
	}
}

// Covers: 由谁报关的陈述——委托必带协议、自己报必不带；改写要原因、序号递增；同一件事再说一遍认得出来；判断答复的词与册上一致。
func TestWhoHandlesADeclarationIsStatedAndRestatedWithAReason(t *testing.T) {
	agreement := customsChargeValue(t, domain.NewBrokerAgreementReference, "SYN-BROKER-AGREEMENT")
	spec := domain.DeclarationHandlingSpec{
		TenantID: customsChargeValue(t, domain.NewTenantID, "SYN-TENANT-01"), Unit: customsChargeValue(t, domain.NewDeclarationUnitID, "SYN-DU-1"),
		Kind: domain.EntrustedDeclarationHandling, Agreement: agreement, StatedBy: "OPERATOR/SYN-CLERK", StatedAt: customsChargeReleasedAt,
	}
	first, err := domain.StateDeclarationHandling(spec)
	if err != nil || first.Sequence() != 1 || !first.SaysTheSameAs(domain.EntrustedDeclarationHandling, agreement) {
		t.Fatalf("第一条 = %+v %v", first, err)
	}
	own := spec
	own.Kind, own.Agreement = domain.OwnDeclarationHandling, domain.BrokerAgreementReference{}
	if _, err := first.Restate(own); !errors.Is(err, domain.ErrInvalidDeclarationHandling) {
		t.Fatalf("没有原因的改写：%v", err)
	}
	own.Reason = "SYN 改由本公司报"
	second, err := first.Restate(own)
	if _, entrusted := second.Agreement(); err != nil || second.Sequence() != 2 || entrusted {
		t.Fatalf("改写 = %+v %v", second, err)
	}
	for name, reshape := range map[string]func(*domain.DeclarationHandlingSpec){
		"委托没带协议":  func(spec *domain.DeclarationHandlingSpec) { spec.Agreement = domain.BrokerAgreementReference{} },
		"自己报带着协议": func(spec *domain.DeclarationHandlingSpec) { spec.Kind = domain.OwnDeclarationHandling },
		"没有写的人":   func(spec *domain.DeclarationHandlingSpec) { spec.StatedBy = " " },
	} {
		bad := spec
		reshape(&bad)
		if _, err := domain.StateDeclarationHandling(bad); !errors.Is(err, domain.ErrInvalidDeclarationHandling) {
			t.Errorf("%s：err = %v", name, err)
		}
	}
	if standing, known := domain.CustomsChargeStandingNamed("CHARGE_FORMED"); !known || standing != domain.CustomsChargeFormed {
		t.Fatalf("按词反查 = %v %v", standing, known)
	}
	if _, known := domain.CustomsChargeStandingNamed("SOMETHING_ELSE"); known {
		t.Fatal("集合之外的词反查到了")
	}
}
