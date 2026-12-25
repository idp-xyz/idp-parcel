package registrationjson

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type feeItemDocument struct {
	TenantID     string `json:"tenantId"`
	FeeItem      string `json:"feeItem"`
	Name         string `json:"name"`
	SeenRevision *int   `json:"seenRevision,omitempty"`
}

// FeeItemFromJSON 译装费用项目目录的一次登记：编码与名称。同一个编码换了名称再登，是给它追加一版名称。seenRevision 是照着哪一版登的，
// 见 domain.SeenRevision。
func FeeItemFromJSON(raw []byte) (domain.TenantID, domain.FeeItemRegistration, error) {
	var document feeItemDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, fmt.Errorf("费用项目登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, fmt.Errorf("tenantId：%w", err)
	}
	feeItem, err := domain.NewFeeItemReference(document.FeeItem)
	if err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, fmt.Errorf("feeItem：%w", err)
	}
	name, err := domain.NewFeeItemName(document.Name)
	if err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, fmt.Errorf("name：%w", err)
	}
	registration, err := domain.NewFeeItemRegistration(feeItem, name)
	if err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, fmt.Errorf("feeItem：%w", err)
	}
	seen, err := seenRevision(document.SeenRevision)
	if err != nil {
		return domain.TenantID{}, domain.FeeItemRegistration{}, err
	}
	return tenant, registration.Seeing(seen), nil
}
