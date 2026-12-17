package partycommercial_test

import (
	"context"
	"errors"
	"testing"
	"time"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件钉赔付条款取自哪一版规则、哪一行：闭包由商业领域对着真登记册解出来，正文与层次读口是替身——它们自己的契约由提供方的
// 包证，这里证的是结算怎么用它们交回的正文。

type compensationResolutions struct {
	reference string
	absent    bool
}

func (double compensationResolutions) LoadParcelCommercialResolution(
	context.Context, sadomain.TenantID, sadomain.ParcelReference,
) (sadomain.CommercialResolutionReference, bool, error) {
	if double.absent {
		return sadomain.CommercialResolutionReference{}, false, nil
	}
	reference, err := sadomain.NewCommercialResolutionReference(double.reference)
	return reference, true, err
}

type compensationClosures struct{ closure pcdomain.CommercialClosure }

func (double compensationClosures) LoadResolution(
	context.Context, pcdomain.TenantID, pcdomain.ResolutionID,
) (pcdomain.CommercialClosure, bool, error) {
	return double.closure, true, nil
}

type compensationContents struct {
	rule  pcdomain.CustomerServiceRuleVersion
	found bool
}

func (double compensationContents) LoadCustomerServiceRule(
	context.Context, pcdomain.TenantID, pcdomain.CommercialVersion,
) (pcdomain.CustomerServiceRuleVersion, bool, error) {
	return double.rule, double.found, nil
}

type compensationLayers struct {
	layers pcports.CustomerServiceRuleLayers
}

func (double compensationLayers) LoadCustomerServiceRuleLayers(
	context.Context, pcdomain.TenantID, pcdomain.CommercialClosure,
) (pcports.CustomerServiceRuleLayers, error) {
	return double.layers, nil
}

// compensationVersion 造一版已生效的商业对象；contract 非空时规则指名那份客户合同，归合同层。
func compensationVersion(t *testing.T, kind pcdomain.CommercialObjectKind, objectID, contract string) pcdomain.CommercialVersion {
	t.Helper()
	interval, err := pcdomain.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	spec := pcdomain.CommercialVersionSpec{
		TenantID: pcValue(t, pcdomain.NewTenantID, "tenant-1"), Kind: kind,
		ObjectID: pcValue(t, pcdomain.NewCommercialObjectID, objectID), Version: pcValue(t, pcdomain.NewCommercialVersionLabel, "v1"),
		Scope: pcValue(t, pcdomain.NewCommercialScopeReference, "scope-a"), ContentDigest: pcValue(t, pcdomain.NewCommercialContentDigest, "sha256:"+objectID),
		Effective: interval,
	}
	if contract != "" {
		spec.References = map[pcdomain.CommercialObjectKind]pcdomain.CommercialObjectID{
			pcdomain.CustomerContractObject: pcValue(t, pcdomain.NewCommercialObjectID, contract),
		}
	}
	draft, err := pcdomain.NewCommercialDraft(spec)
	if err != nil {
		t.Fatal(err)
	}
	approvedAt := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	basis, err := pcdomain.NewApprovalBasis(pcValue(t, pcdomain.NewApprovalReference, "approval-"+objectID),
		pcValue(t, pcdomain.NewCommercialSourceReference, "source-"+objectID), approvedAt)
	if err != nil {
		t.Fatal(err)
	}
	published, err := draft.Publish(basis, pcdomain.ApprovalRoleConfirmed, approvedAt,
		func(pcdomain.CommercialObjectKind, pcdomain.CommercialObjectID) pcdomain.NamedReferenceStanding {
			return pcdomain.NamedReferencePublished
		})
	if err != nil {
		t.Fatal(err)
	}
	live, err := published.TakeEffect(approvedAt)
	if err != nil {
		t.Fatal(err)
	}
	return live
}

func compensationRow(t *testing.T, kind string, terms pcdomain.ClaimCompensationTerms) pcdomain.ClaimCompensationRule {
	t.Helper()
	row, err := pcdomain.NewClaimCompensationRule(terms)
	if err != nil {
		t.Fatal(err)
	}
	if kind != "" {
		if row, err = row.ForClaimKind(pcValue(t, pcdomain.NewClaimKindReference, kind)); err != nil {
			t.Fatal(err)
		}
	}
	return row
}

// shareOf 是一行只有比例的条款，用例靠比例认出取的是哪一行。
func shareOf(basisPoints int64) pcdomain.ClaimCompensationTerms {
	return pcdomain.ClaimCompensationTerms{Basis: pcdomain.CompensateProvenValue, RatioBasisPoints: basisPoints}
}

func compensationBody(
	t *testing.T, version pcdomain.CommercialVersion, applicability pcdomain.CustomerServiceRuleApplicability, rows ...pcdomain.ClaimCompensationRule,
) pcdomain.CustomerServiceRuleVersion {
	t.Helper()
	// 正文至少要有一行；期限这一行让「没写赔付」的规则也成立。
	deadline, err := pcdomain.NewClaimDeadlineRule(pcdomain.FirstClaimDeadline, pcValue(t, pcdomain.NewDeadlineStartEventReference, "SYN-EVENT"), 30,
		pcValue(t, pcdomain.NewBusinessCalendarReference, "SYN-CALENDAR"))
	if err != nil {
		t.Fatal(err)
	}
	body, err := pcdomain.NewCustomerServiceRuleVersion(version, applicability, pcValue(t, pcdomain.NewPartyID, "operator-1"),
		pcValue(t, pcdomain.NewCommercialScopeReference, "scope-a"), []pcdomain.ClaimDeadlineRule{deadline}, nil, rows...)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// compensationClosure 让闭包采用一份客户合同与给定的规则版本；rule 为空就是没采用客户服务规则。
func compensationClosure(t *testing.T, rule *pcdomain.CommercialVersion) pcdomain.CommercialClosure {
	t.Helper()
	registry := pcdomain.NewCommercialRegistry()
	register(t, registry, compensationVersion(t, pcdomain.CustomerContractObject, "contract-1", ""))
	bases := []pcdomain.CommercialObjectKind{pcdomain.CustomerContractObject}
	if rule != nil {
		register(t, registry, *rule)
		bases = append(bases, pcdomain.CustomerServiceRuleObject)
	}
	anchor, err := pcdomain.NewSelectionAnchor(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC), pcValue(t, pcdomain.NewAnchorPolicyVersion, "anchor-policy-v1"))
	if err != nil {
		t.Fatal(err)
	}
	closure := pcdomain.ResolveCommercialClosure(registry, pcdomain.ClosureResolutionKey{
		TenantID: pcValue(t, pcdomain.NewTenantID, "tenant-1"), CustomerAccountID: pcValue(t, pcdomain.NewCustomerAccountID, "customer-1"),
		LegalEntityCandidate: pcValue(t, pcdomain.NewLegalEntityReference, "legal-1"), Scope: pcValue(t, pcdomain.NewCommercialScopeReference, "scope-a"),
		Purpose: pcdomain.AcceptanceControlPurpose, Anchor: anchor, RequiredBases: bases,
	}, nil)
	if closure.Outcome() != pcdomain.UniquelyResolved {
		t.Fatalf("闭包 = %v / %v", closure.Outcome(), closure.Reason())
	}
	return closure
}

func compensationTermsOf(
	t *testing.T, closure pcdomain.CommercialClosure, contents compensationContents, layers pcports.CustomerServiceRuleLayers, kind string,
) (sadomain.CompensationTerms, bool, error) {
	t.Helper()
	view, err := adapter.NewClaimCompensationTerms(adapter.ClaimCompensationTermsDeps{
		Resolutions: compensationResolutions{reference: closure.ResolutionID().String()}, Closures: compensationClosures{closure},
		Contents: contents, Layers: compensationLayers{layers},
	})
	if err != nil {
		t.Fatal(err)
	}
	return view.CompensationTermsFor(t.Context(), saTenant(t, "tenant-1"), saValue(t, sadomain.NewParcelReference, "parcel-1"), kind)
}

func productApplicability(t *testing.T) pcdomain.CustomerServiceRuleApplicability {
	t.Helper()
	return pcdomain.CustomerServiceRuleAppliesToServiceProduct(pcValue(t, pcdomain.NewCommercialObjectID, "product-1"))
}

func contractApplicability(t *testing.T, contract string) pcdomain.CustomerServiceRuleApplicability {
	t.Helper()
	return pcdomain.CustomerServiceRuleAppliesToCustomerContract(pcValue(t, pcdomain.NewCommercialObjectID, contract))
}

func TestTheCompensationTermsComeWholeFromTheRuleFixedAtAcceptance(t *testing.T) {
	version := compensationVersion(t, pcdomain.CustomerServiceRuleObject, "csr-1", "")
	body := compensationBody(t, version, productApplicability(t),
		compensationRow(t, "LOSS", pcdomain.ClaimCompensationTerms{
			Basis: pcdomain.CompensateDeclaredValue, RatioBasisPoints: 8000, Currency: pcValue(t, pcdomain.NewCurrencyCode, "CNY"),
			DeductibleMinor: 1000, ParcelCapMinor: 50000, KilogramCapMinor: 10000, FreightRefundBasisPoints: 10000,
		}),
		compensationRow(t, "", shareOf(5000)))
	closure := compensationClosure(t, &version)
	contents := compensationContents{rule: body, found: true}

	terms, found, err := compensationTermsOf(t, closure, contents, pcports.CustomerServiceRuleLayers{}, "LOSS")
	if want := (sadomain.CompensationTerms{RuleVersion: "tenant-1/csr-1/v1", Basis: sadomain.CompensateDeclaredValue, RatioBasisPoints: 8000, Currency: "CNY",
		DeductibleMinor: 1000, ParcelCapMinor: 50000, KilogramCapMinor: 10000, FreightRefundBasisPoints: 10000}); err != nil || !found || terms != want {
		t.Fatalf("点名这一种的 = %+v found=%v err=%v", terms, found, err)
	}
	if terms, found, err = compensationTermsOf(t, closure, contents, pcports.CustomerServiceRuleLayers{}, "DAMAGE"); err != nil || !found || terms.RatioBasisPoints != 5000 {
		t.Fatalf("没点名的该落到管全部的那一行：%+v found=%v err=%v", terms, found, err)
	}
}

func TestAContractRowReplacesTheProductRowWhole(t *testing.T) {
	version := compensationVersion(t, pcdomain.CustomerServiceRuleObject, "csr-contract", "contract-1")
	base := compensationVersion(t, pcdomain.CustomerServiceRuleObject, "csr-base", "")
	closure := compensationClosure(t, &version)
	product := compensationBody(t, base, productApplicability(t),
		compensationRow(t, "LOSS", pcdomain.ClaimCompensationTerms{Basis: pcdomain.CompensateProvenValue, RatioBasisPoints: 7000, FreightRefundBasisPoints: 10000}),
		compensationRow(t, "DAMAGE", shareOf(6000)))
	layers := func(rows ...pcdomain.ClaimCompensationRule) pcports.CustomerServiceRuleLayers {
		return pcports.CustomerServiceRuleLayers{
			ContractTier: compensationBody(t, version, contractApplicability(t, "contract-1"), rows...), HasContractTier: true,
			ProductBase: product, HasProductBase: true, ProductBaseOutcome: pcdomain.UniquelyResolved,
		}
	}
	for _, probe := range []struct {
		name string
		kind string
		rows []pcdomain.ClaimCompensationRule
		want sadomain.CompensationTerms
	}{
		{"合同点了名，整行照合同，没写的退运费不去底座找", "LOSS", []pcdomain.ClaimCompensationRule{compensationRow(t, "LOSS", shareOf(9000))},
			sadomain.CompensationTerms{RuleVersion: "tenant-1/csr-contract/v1", Basis: sadomain.CompensateProvenValue, RatioBasisPoints: 9000}},
		{"合同只写了管全部的，底座点名的在前", "DAMAGE", []pcdomain.ClaimCompensationRule{compensationRow(t, "", shareOf(9000))},
			sadomain.CompensationTerms{RuleVersion: "tenant-1/csr-base/v1", Basis: sadomain.CompensateProvenValue, RatioBasisPoints: 6000}},
		{"合同一行没写，整行照底座", "LOSS", nil,
			sadomain.CompensationTerms{RuleVersion: "tenant-1/csr-base/v1", Basis: sadomain.CompensateProvenValue, RatioBasisPoints: 7000, FreightRefundBasisPoints: 10000}},
	} {
		if terms, found, err := compensationTermsOf(t, closure, compensationContents{}, layers(probe.rows...), probe.kind); err != nil || !found || terms != probe.want {
			t.Errorf("%s = %+v found=%v err=%v", probe.name, terms, found, err)
		}
	}
}

func TestMissingCompensationTermsAreAnsweredAsMissing(t *testing.T) {
	contractTier := compensationVersion(t, pcdomain.CustomerServiceRuleObject, "csr-contract", "contract-1")
	productTier := compensationVersion(t, pcdomain.CustomerServiceRuleObject, "csr-1", "")
	base := compensationBody(t, productTier, productApplicability(t), compensationRow(t, "", shareOf(7000)))
	for name, probe := range map[string]struct {
		rule     *pcdomain.CommercialVersion
		contents compensationContents
		layers   pcports.CustomerServiceRuleLayers
	}{
		"没采用客户服务规则":  {},
		"采用的那一版没登正文": {rule: &productTier},
		"规则里没写赔付":    {rule: &productTier, contents: compensationContents{rule: compensationBody(t, productTier, productApplicability(t)), found: true}},
		"合同版没登正文，不拿底座顶": {rule: &contractTier, layers: pcports.CustomerServiceRuleLayers{
			ProductBase: base, HasProductBase: true, ProductBaseOutcome: pcdomain.UniquelyResolved}},
	} {
		if terms, found, err := compensationTermsOf(t, compensationClosure(t, probe.rule), probe.contents, probe.layers, "LOSS"); err != nil || found {
			t.Errorf("%s = %+v found=%v err=%v", name, terms, found, err)
		}
	}
	tied := compensationContents{rule: compensationBody(t, productTier, contractApplicability(t, "contract-other"), compensationRow(t, "", shareOf(7000))), found: true}
	if _, _, err := compensationTermsOf(t, compensationClosure(t, &productTier), tied, pcports.CustomerServiceRuleLayers{}, "LOSS"); !errors.Is(err, adapter.ErrUntranslatableAnswer) {
		t.Fatalf("规则挂的是别的合同，err = %v", err)
	}
	if _, err := adapter.NewClaimCompensationTerms(adapter.ClaimCompensationTermsDeps{}); err == nil {
		t.Fatal("缺协作方也装得起来")
	}
}
