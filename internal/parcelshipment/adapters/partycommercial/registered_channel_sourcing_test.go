package partycommercial_test

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件证客户渠道约束、账号使用授权的选法与供应商协议的选法三问照渠道择优取数登记答，并接上真翻译器走一遍。

// stubSourcings 是取数登记册的替身：只认一个范围上的一条。
type stubSourcings struct {
	record psports.ChannelSelectionSourcingRecord
	found  bool
	err    error
}

func (stub stubSourcings) Register(context.Context, psdomain.ChannelSelectionSourcing, time.Time, string) (int64, error) {
	return 0, errors.New("not used")
}

func (stub stubSourcings) FindCurrent(_ context.Context, _ psdomain.TenantID, scope psdomain.CommercialScopeReference) (psports.ChannelSelectionSourcingRecord, bool, error) {
	if stub.err != nil {
		return psports.ChannelSelectionSourcingRecord{}, false, stub.err
	}
	if !stub.found || stub.record.Sourcing.Scope() != scope {
		return psports.ChannelSelectionSourcingRecord{}, false, nil
	}
	return stub.record, true, nil
}

func (stub stubSourcings) ListCurrent(context.Context, psdomain.TenantID) ([]psports.ChannelSelectionSourcingRecord, error) {
	return nil, errors.New("not used")
}

// stubAgreementVersions 按（对象/版本）交回版本壳，并记下被问过哪一版；随协议换版那一问按对象答 inForce 里登的那一格，
// 记成「对象@时点」。
type stubAgreementVersions struct {
	versions map[string]pcdomain.CommercialVersion
	inForce  map[string]pcports.SupplierAgreementInForceRead
	asked    *[]string
}

func (stub stubAgreementVersions) LoadSupplierAgreementInForce(_ context.Context, _ pcdomain.TenantID, agreement pcdomain.CommercialObjectID, at time.Time) (pcports.SupplierAgreementInForceRead, error) {
	*stub.asked = append(*stub.asked, agreement.String()+"@"+at.UTC().Format(time.RFC3339))
	return stub.inForce[agreement.String()], nil
}

func (stub stubAgreementVersions) LoadSupplierAgreementVersion(_ context.Context, _ pcdomain.TenantID, agreement pcdomain.CommercialObjectID, version pcdomain.CommercialVersionLabel) (pcports.SupplierAgreementVersionRead, error) {
	key := agreement.String() + "/" + version.String()
	*stub.asked = append(*stub.asked, key)
	shell, found := stub.versions[key]
	return pcports.SupplierAgreementVersionRead{Version: shell, HasVersion: found}, nil
}

func registeredSourcing(t testing.TB, reshape func(*psdomain.ChannelSelectionSourcingSpec)) stubSourcings {
	t.Helper()
	spec := psdomain.ChannelSelectionSourcingSpec{
		Tenant:       assemblyValue(t, psdomain.NewTenantID, assemblyTenant),
		Scope:        assemblyValue(t, psdomain.NewCommercialScopeReference, assemblyScope),
		Constraint:   psdomain.ChannelsUnconstrained,
		PricingScope: "SYN-PRICING-SCOPE-LABEL-BUY",
		Candidates: []psdomain.ChannelCandidateSourcing{{
			Candidate:     assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate),
			Authorization: basisAuthorization, Agreement: basisAgreement, AgreementVersion: "v1",
			BuyPlan: "buy-plan-1", BuyPlanVersion: "v1",
		}},
	}
	if reshape != nil {
		reshape(&spec)
	}
	sourcing, err := psdomain.NewChannelSelectionSourcing(spec)
	if err != nil {
		t.Fatalf("造取数登记：%v", err)
	}
	return stubSourcings{record: psports.ChannelSelectionSourcingRecord{Sourcing: sourcing, Revision: 1}, found: true}
}

func registeredSource(t testing.TB, sourcings stubSourcings, versions map[string]pcdomain.CommercialVersion) (*adapter.RegisteredChannelSourcing, *[]string) {
	t.Helper()
	return followingSource(t, sourcings, versions, nil)
}

func followingSource(t testing.TB, sourcings stubSourcings, versions map[string]pcdomain.CommercialVersion, inForce map[string]pcports.SupplierAgreementInForceRead) (*adapter.RegisteredChannelSourcing, *[]string) {
	t.Helper()
	asked := &[]string{}
	source, err := adapter.NewRegisteredChannelSourcing(sourcings, stubAgreementVersions{versions: versions, inForce: inForce, asked: asked})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	return source, asked
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——客户渠道约束照登记答：无约束、限定为点名的那几个渠道；
// 范围没登即未配置，不当成无约束。登记册读不动原样上抛。
func TestTheChannelConstraintIsAnsweredFromTheRegisteredSourcing(t *testing.T) {
	query := selectionBasisQuery(t)

	unconstrained, _ := registeredSource(t, registeredSourcing(t, nil), nil)
	if constraint, err := unconstrained.ChannelConstraintFor(context.Background(), query); err != nil || !reflect.DeepEqual(constraint, adapter.UnconstrainedChannels()) {
		t.Fatalf("无约束：%+v %v", constraint, err)
	}

	limited, _ := registeredSource(t, registeredSourcing(t, func(spec *psdomain.ChannelSelectionSourcingSpec) {
		spec.Constraint = psdomain.ChannelsConstrained
		spec.AllowedChannels = []psdomain.ChannelCandidateID{assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate)}
	}), nil)
	want, err := adapter.ConstrainedToChannels(assemblyValue(t, pcdomain.NewChannelProductReference, basisCandidate))
	if err != nil {
		t.Fatal(err)
	}
	if constraint, err := limited.ChannelConstraintFor(context.Background(), query); err != nil || !reflect.DeepEqual(constraint, want) {
		t.Fatalf("限定：%+v %v", constraint, err)
	}

	unregistered, _ := registeredSource(t, stubSourcings{}, nil)
	if constraint, err := unregistered.ChannelConstraintFor(context.Background(), query); err != nil || constraint.Declared() {
		t.Fatalf("范围没登：declared = %v %v", constraint.Declared(), err)
	}
	broken, _ := registeredSource(t, stubSourcings{err: errors.New("synthetic: register unavailable")}, nil)
	if _, err := broken.ChannelConstraintFor(context.Background(), query); err == nil {
		t.Fatal("登记册读不动没有上抛")
	}
	if _, err := adapter.NewRegisteredChannelSourcing(nil, nil); err == nil {
		t.Fatal("缺件的装配没被拒")
	}
}

// Covers: 账号使用授权与供应商协议的选法照登记答——候选登了的交回登记的授权标识、登记的那一版协议的版本壳；
// 范围没登、候选没登、登的那一版协议在商业登记里不存在，都答未配置。
func TestTheAuthorizationAndAgreementOfACandidateAreAnsweredFromTheRegisteredSourcing(t *testing.T) {
	query := selectionBasisQuery(t)
	candidate := assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate)
	other := assemblyValue(t, psdomain.NewChannelCandidateID, "SYN-CHANNEL-OTHER")
	shell := effectiveSupplierAgreement(t, year2026Interval(t)).Version()
	source, asked := registeredSource(t, registeredSourcing(t, nil), map[string]pcdomain.CommercialVersion{basisAgreement + "/v1": shell})

	selection, found, err := source.AuthorizationFor(context.Background(), query, candidate)
	if err != nil || !found || selection.Authorization.String() != basisAuthorization {
		t.Fatalf("授权：%+v found = %v %v", selection, found, err)
	}
	version, found, err := source.AgreementFor(context.Background(), query, candidate)
	if err != nil || !found || !version.SameVersionAs(shell) || len(*asked) != 1 || (*asked)[0] != basisAgreement+"/v1" {
		t.Fatalf("协议：found = %v %v，问过 %v", found, err, *asked)
	}

	if _, found, err := source.AuthorizationFor(context.Background(), query, other); err != nil || found {
		t.Fatalf("没登的候选的授权：found = %v %v", found, err)
	}
	if _, found, err := source.AgreementFor(context.Background(), query, other); err != nil || found || len(*asked) != 1 {
		t.Fatalf("没登的候选的协议：found = %v %v", found, err)
	}
	unregistered, _ := registeredSource(t, stubSourcings{}, nil)
	if _, found, err := unregistered.AuthorizationFor(context.Background(), query, candidate); err != nil || found {
		t.Fatalf("范围没登的授权：found = %v %v", found, err)
	}
	dangling, _ := registeredSource(t, registeredSourcing(t, nil), nil)
	if _, found, err := dangling.AgreementFor(context.Background(), query, candidate); err != nil || found {
		t.Fatalf("登记指着一版不存在的协议：found = %v %v", found, err)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——协议版本不登即随协议换版：择优那一刻问提供方在用的是哪一版，
// 不按版本点读；那一刻一版都不在用、或两版同时在用，各自具名停下（停因码随错误走到管理台），不挑新的那一版，也不答成
// 未配置——续办是发版或收尾，不是改取数。
func TestAnUnpinnedAgreementFollowsTheVersionInForceAtTheSelectionTime(t *testing.T) {
	query := selectionBasisQuery(t)
	candidate := assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate)
	following := registeredSourcing(t, func(spec *psdomain.ChannelSelectionSourcingSpec) { spec.Candidates[0].AgreementVersion = "" })
	shell := effectiveSupplierAgreement(t, year2026Interval(t)).Version()
	asking := basisAgreement + "@" + query.At.UTC().Format(time.RFC3339)

	source, asked := followingSource(t, following, nil, map[string]pcports.SupplierAgreementInForceRead{
		basisAgreement: {Outcome: pcports.SupplierAgreementVersionInForce, Read: pcports.SupplierAgreementVersionRead{Version: shell, HasVersion: true}},
	})
	version, found, err := source.AgreementFor(context.Background(), query, candidate)
	if err != nil || !found || !version.SameVersionAs(shell) || len(*asked) != 1 || (*asked)[0] != asking {
		t.Fatalf("随协议换版：found = %v %v，问过 %v", found, err, *asked)
	}

	for name, case_ := range map[string]struct {
		read   pcports.SupplierAgreementInForceRead
		want   error
		reason string
	}{
		"none in force": {pcports.SupplierAgreementInForceRead{Outcome: pcports.SupplierAgreementNoneInForce}, adapter.ErrSupplierAgreementNoVersionInForce, "AGREEMENT_NO_VERSION_IN_FORCE"},
		"two in force": {pcports.SupplierAgreementInForceRead{Outcome: pcports.SupplierAgreementInForceConflict,
			Candidates: []pcdomain.CommercialVersionLabel{assemblyValue(t, pcdomain.NewCommercialVersionLabel, "v1"), assemblyValue(t, pcdomain.NewCommercialVersionLabel, "v2")}},
			adapter.ErrSupplierAgreementVersionsOverlap, "AGREEMENT_VERSIONS_OVERLAP"},
	} {
		source, _ := followingSource(t, following, nil, map[string]pcports.SupplierAgreementInForceRead{basisAgreement: case_.read})
		_, found, err := source.AgreementFor(context.Background(), query, candidate)
		if found || !errors.Is(err, case_.want) || psports.ChannelBasisStopReasonOf(err) != case_.reason {
			t.Errorf("%s: found = %v err = %v reason = %q", name, found, err, psports.ChannelBasisStopReasonOf(err))
		}
	}
}

// Covers: 取数登记接上真翻译器——登记的授权与协议在册、盖住这次使用时，选中的候选译成建立面单交易要的依据；登记指着的
// 授权不是授给这一票的责任法人的，翻译照旧停下，不因为是登记指名的就放过。
func TestARegisteredSourcingTranslatesASelectedCandidateThroughTheRealTranslator(t *testing.T) {
	fixture := happySelectionFixture(t)
	shell := effectiveSupplierAgreement(t, year2026Interval(t)).Version()
	translate := func(sourcings stubSourcings) (psdomain.SelectedChannelBasis, error) {
		source, _ := registeredSource(t, sourcings, map[string]pcdomain.CommercialVersion{basisAgreement + "/v1": shell})
		deps := fixture.deps()
		deps.Accounts, deps.Agreements = source, source
		translator, err := adapter.NewChannelSelectionBasisTranslator(deps)
		if err != nil {
			t.Fatal(err)
		}
		return translator.TranslateSelectedCandidate(context.Background(), selectionBasisQuery(t), pricedSelection(t))
	}

	basis, err := translate(registeredSourcing(t, nil))
	if err != nil {
		t.Fatalf("照登记翻译：%v", err)
	}
	if basis.Candidate().String() != basisCandidate || basis.ChannelAccount().String() != basisAccount {
		t.Fatalf("译出的依据 = %+v", basis)
	}

	fixture.entities = stubEntities{entity: responsibleEntity(t, "legal-1", "party-other-entity")}
	if _, err := translate(registeredSourcing(t, nil)); !errors.Is(err, adapter.ErrChannelAccountUseGranteeMismatch) {
		t.Fatalf("登记指名的授权授给别的法人，翻译却没有停在被授权人对不上：%v", err)
	}
	fixture.entities = stubEntities{entity: responsibleEntity(t, "legal-1", basisOperator)}
	if _, err := translate(stubSourcings{}); !errors.Is(err, adapter.ErrChannelAccountUseNotConfigured) ||
		psports.ChannelBasisStopReasonOf(err) != "ACCOUNT_USE_NOT_CONFIGURED" {
		t.Fatalf("范围没登：%v", err)
	}

	// 锁定的那一版已收尾：点读交回已退役的壳，翻译停在协议不在有效期并带停因码，不拿收尾的壳去取正文报成读取错误。
	retiredShell, err := shell.Retire(assemblyValue(t, pcdomain.NewRetirementReference, "SYN-REISSUE-AGREEMENT"), time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	retired, _ := registeredSource(t, registeredSourcing(t, nil), map[string]pcdomain.CommercialVersion{basisAgreement + "/v1": retiredShell})
	deps := fixture.deps()
	deps.Accounts, deps.Agreements = retired, retired
	translator, err := adapter.NewChannelSelectionBasisTranslator(deps)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := translator.TranslateSelectedCandidate(context.Background(), selectionBasisQuery(t), pricedSelection(t)); !errors.Is(err, adapter.ErrSupplierAgreementNotEffective) ||
		psports.ChannelBasisStopReasonOf(err) != "AGREEMENT_NOT_EFFECTIVE" {
		t.Fatalf("锁定的那一版已收尾：%v", err)
	}

	// 随协议换版的登记经真翻译器译出的合同引用，就是那一刻在用的那一版。
	source, _ := followingSource(t, registeredSourcing(t, func(spec *psdomain.ChannelSelectionSourcingSpec) { spec.Candidates[0].AgreementVersion = "" }), nil,
		map[string]pcports.SupplierAgreementInForceRead{basisAgreement: {Outcome: pcports.SupplierAgreementVersionInForce, Read: pcports.SupplierAgreementVersionRead{Version: shell, HasVersion: true}}})
	deps = fixture.deps()
	deps.Accounts, deps.Agreements = source, source
	translator, err = adapter.NewChannelSelectionBasisTranslator(deps)
	if err != nil {
		t.Fatal(err)
	}
	followed, err := translator.TranslateSelectedCandidate(context.Background(), selectionBasisQuery(t), pricedSelection(t))
	if err != nil || followed.Contract().String() != shell.ObjectID().String()+"/"+shell.Version().String() {
		t.Fatalf("随协议换版经真翻译器：%+v %v", followed, err)
	}
}
