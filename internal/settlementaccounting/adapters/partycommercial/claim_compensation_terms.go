package partycommercial

import (
	"context"
	"fmt"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ClaimCompensationTermsDeps 收拢协作方，一个都不许缺。
type ClaimCompensationTermsDeps struct {
	Resolutions saports.ParcelCommercialResolutionView
	Closures    pcports.CommercialResolutionView
	Contents    pcports.CustomerServiceRuleContentView
	Layers      pcports.CustomerServiceRuleLayerView
}

// ClaimCompensationTerms 实现 saports.CompensationTermsView：取接受委托时固定的那一版客户服务规则里管这种索赔的赔付条款。
// 固定哪一版、合同版怎样继承产品版底座，与索赔资格那一侧读期限和材料走的是同一条路（索赔上下文的 ClaimServiceRules）；拼行
// 也按同一个先后：先找点名这种索赔的，合同版在前、底座在后；都没有点名，才取管全部类型的那一行。
//
// 赔付条款一整行是一个约定，不逐格拼：合同版写了这一行，免赔额、上限、退运费就都照它，没写的格就是没有，不去底座找。
type ClaimCompensationTerms struct {
	deps ClaimCompensationTermsDeps
}

func NewClaimCompensationTerms(deps ClaimCompensationTermsDeps) (*ClaimCompensationTerms, error) {
	if deps.Resolutions == nil || deps.Closures == nil || deps.Contents == nil || deps.Layers == nil {
		return nil, fmt.Errorf("settlement accounting partycommercial adapter: claim compensation terms dependency is nil")
	}
	return &ClaimCompensationTerms{deps: deps}, nil
}

var _ saports.CompensationTermsView = (*ClaimCompensationTerms)(nil)

func (view *ClaimCompensationTerms) CompensationTermsFor(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
	claimKind string,
) (sadomain.CompensationTerms, bool, error) {
	none := sadomain.CompensationTerms{}
	kind, err := pcdomain.NewClaimKindReference(claimKind)
	if err != nil {
		return none, false, fmt.Errorf("%w: claim kind: %v", ErrUntranslatableAnswer, err)
	}
	versions, err := view.ruleVersions(ctx, tenant, parcel)
	if err != nil {
		return none, false, err
	}
	for _, version := range versions {
		if row, named := version.ClaimCompensationNaming(kind); named {
			terms, err := compensationTermsFrom(versionLabel(version.Version()), row)
			return terms, err == nil, err
		}
	}
	for _, version := range versions {
		if row, general := version.ClaimCompensationForAll(); general {
			terms, err := compensationTermsFrom(versionLabel(version.Version()), row)
			return terms, err == nil, err
		}
	}
	return none, false, nil
}

// ruleVersions 交回适用的规则正文，先合同版后产品底座；没采用客户服务规则、或采用的那一版正文没登，都是空。
func (view *ClaimCompensationTerms) ruleVersions(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) ([]pcdomain.CustomerServiceRuleVersion, error) {
	reference, resolved, err := view.deps.Resolutions.LoadParcelCommercialResolution(ctx, tenant, parcel)
	if err != nil || !resolved {
		return nil, err
	}
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	resolution, err := pcdomain.NewResolutionID(reference.String())
	if err != nil {
		return nil, fmt.Errorf("%w: commercial resolution reference: %v", ErrUntranslatableAnswer, err)
	}
	closure, found, err := view.deps.Closures.LoadResolution(ctx, commercialTenant, resolution)
	if err != nil {
		return nil, fmt.Errorf("load commercial closure: %w", err)
	}
	if !found || closure.Outcome() != pcdomain.UniquelyResolved {
		return nil, fmt.Errorf("%w: commercial closure %q is not a held unique resolution", ErrUntranslatableAnswer, resolution)
	}
	adopted, ok := closure.AdoptedFor(pcdomain.CustomerServiceRuleObject)
	if !ok {
		return nil, nil
	}
	contract, ok := closure.AdoptedFor(pcdomain.CustomerContractObject)
	if !ok {
		return nil, fmt.Errorf("%w: commercial closure %q adopted no customer contract", ErrUntranslatableAnswer, resolution)
	}

	version := adopted.Version()
	var versions []pcdomain.CustomerServiceRuleVersion
	if _, contractTier := version.ReferenceTo(pcdomain.CustomerContractObject); contractTier {
		layers, err := view.deps.Layers.LoadCustomerServiceRuleLayers(ctx, commercialTenant, closure)
		if err != nil {
			return nil, fmt.Errorf("load customer service rule layers: %w", err)
		}
		// 合同版正文没登，不拿产品底座顶：合同里可能收紧的条款没登上来，拿标准条款代答会把漏登变成多赔。
		if !layers.HasContractTier {
			return nil, nil
		}
		versions = append(versions, layers.ContractTier)
		switch layers.ProductBaseOutcome {
		case pcdomain.UniquelyResolved:
			if layers.HasProductBase {
				versions = append(versions, layers.ProductBase)
			}
		case pcdomain.NoApplicableBasis:
		default:
			return nil, fmt.Errorf("%w: the product base of %q answered %q",
				ErrUntranslatableAnswer, version.ObjectID(), layers.ProductBaseOutcome)
		}
	} else {
		rule, loaded, err := view.deps.Contents.LoadCustomerServiceRule(ctx, commercialTenant, version)
		if err != nil {
			return nil, fmt.Errorf("load customer service rule: %w", err)
		}
		if !loaded {
			return nil, nil
		}
		versions = append(versions, rule)
	}
	for _, rule := range versions {
		if tied, named := rule.Applicability().CustomerContract(); named && tied != contract.Version().ObjectID() {
			return nil, fmt.Errorf("%w: customer service rule %q is tied to contract %q, the closure adopted %q",
				ErrUntranslatableAnswer, rule.Version().ObjectID(), tied, contract.Version().ObjectID())
		}
	}
	return versions, nil
}

func versionLabel(version pcdomain.CommercialVersion) string {
	return version.Tenant().String() + "/" + version.ObjectID().String() + "/" + version.Version().String()
}

// compensationTermsFrom 译一行赔付条款。客户服务规则与供应商协议用同一种写法，来源只差 label 指名的是哪一版。
func compensationTermsFrom(
	label string,
	rule pcdomain.ClaimCompensationRule,
) (sadomain.CompensationTerms, error) {
	row := rule.Terms()
	basis, named := sadomain.CompensationBasisNamed(row.Basis.String())
	if !named {
		return sadomain.CompensationTerms{}, fmt.Errorf("%w: compensation basis %q", ErrUntranslatableAnswer, row.Basis)
	}
	return sadomain.CompensationTerms{
		RuleVersion:              label,
		Basis:                    basis,
		RatioBasisPoints:         row.RatioBasisPoints,
		Currency:                 row.Currency.String(),
		DeductibleMinor:          row.DeductibleMinor,
		ParcelCapMinor:           row.ParcelCapMinor,
		KilogramCapMinor:         row.KilogramCapMinor,
		FreightRefundBasisPoints: row.FreightRefundBasisPoints,
	}, nil
}
