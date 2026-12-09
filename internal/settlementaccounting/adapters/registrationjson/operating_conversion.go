package registrationjson

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type operatingConversionDocument struct {
	TenantID          string `json:"tenantId"`
	FromCurrency      string `json:"fromCurrency"`
	ReportingCurrency string `json:"reportingCurrency"`
	SeriesID          string `json:"seriesId"`
}

// OperatingConversionFromJSON 译装经营核算换算册上的一行：本位币、外币与那条汇率参考序列。两种币都要是目录里的码。
func OperatingConversionFromJSON(raw []byte) (domain.TenantID, domain.OperatingConversion, error) {
	var document operatingConversionDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.OperatingConversion{}, fmt.Errorf("经营核算换算输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.OperatingConversion{}, fmt.Errorf("tenantId：%w", err)
	}
	for _, code := range []string{document.FromCurrency, document.ReportingCurrency} {
		if err := refdata.CheckCurrency(code); err != nil {
			return domain.TenantID{}, domain.OperatingConversion{}, err
		}
	}
	conversion, err := domain.NewOperatingConversion(document.FromCurrency, document.ReportingCurrency, document.SeriesID)
	if err != nil {
		return domain.TenantID{}, domain.OperatingConversion{}, fmt.Errorf("外币与本位币要是两种币，汇率序列要写：%w", err)
	}
	return tenant, conversion, nil
}
