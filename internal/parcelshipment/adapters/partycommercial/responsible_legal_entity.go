package partycommercial

import (
	"context"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// ResponsibleLegalEntitySource 按接受时固定的商业解析答这一票的责任法人，连同它钉着的参与方。读不出（闭包查无、不是唯一
// 已解析、法人不在册）答 ErrResponsibleLegalEntityUnresolved；没有「未配置」一格——解析在场，法人就该读得出。
type ResponsibleLegalEntitySource interface {
	ResponsibleEntityFor(
		ctx context.Context,
		tenant pcdomain.TenantID,
		resolution psdomain.CommercialResolutionID,
	) (pcdomain.ResponsibleLegalEntity, error)
}

// ClosureResponsibleEntity 从商业闭包册与法人册答。闭包按一个法人候选解析，唯一已解析时采用的合同、规则包与结算政策都是这个
// 法人的，所以法人取解析键上的那一格，不从哪个成员上另取。
//
// 法人册取最新修订：要的只是法人钉着哪个参与方，身份上这一格不随修订变。法人停用不在这里拦——它挡的是新的商业依据，这一票的
// 依据在接受时已经固定。
type ClosureResponsibleEntity struct {
	closures pcports.CommercialResolutionView
	entities pcports.LegalEntityRegistrationLookup
}

// NewClosureResponsibleEntity 两口都必装：缺了哪一个都答不出法人，静默放过等于不核。
func NewClosureResponsibleEntity(closures pcports.CommercialResolutionView, entities pcports.LegalEntityRegistrationLookup) (*ClosureResponsibleEntity, error) {
	if closures == nil || entities == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: commercial resolution view and legal entity lookup are required")
	}
	return &ClosureResponsibleEntity{closures: closures, entities: entities}, nil
}

var _ ResponsibleLegalEntitySource = (*ClosureResponsibleEntity)(nil)

func (source *ClosureResponsibleEntity) ResponsibleEntityFor(
	ctx context.Context,
	tenant pcdomain.TenantID,
	resolution psdomain.CommercialResolutionID,
) (pcdomain.ResponsibleLegalEntity, error) {
	none := pcdomain.ResponsibleLegalEntity{}
	resolutionID, err := pcdomain.NewResolutionID(resolution.String())
	if err != nil {
		return none, fmt.Errorf("%w: commercial resolution: %v", ErrUntranslatableQuery, err)
	}
	closure, found, err := source.closures.LoadResolution(ctx, tenant, resolutionID)
	if err != nil {
		return none, fmt.Errorf("load commercial closure: %w", err)
	}
	if !found {
		return none, fmt.Errorf("%w: closure %s was not found", ErrResponsibleLegalEntityUnresolved, resolutionID)
	}
	if closure.Outcome() != pcdomain.UniquelyResolved {
		return none, fmt.Errorf("%w: closure %s is %s, not uniquely resolved", ErrResponsibleLegalEntityUnresolved, resolutionID, closure.Outcome())
	}
	legalEntity := closure.ResolutionKey().LegalEntityCandidate
	registration, found, err := source.entities.LoadLatestLegalEntity(ctx, tenant, legalEntity)
	if err != nil {
		return none, fmt.Errorf("load legal entity: %w", err)
	}
	if !found {
		return none, fmt.Errorf("%w: legal entity %s is not registered", ErrResponsibleLegalEntityUnresolved, legalEntity)
	}
	return registration.Entity(), nil
}
