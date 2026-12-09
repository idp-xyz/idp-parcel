package registrationjson

import (
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type fundsMappingDocument struct {
	TenantID   string    `json:"tenantId"`
	MappingRef string    `json:"mappingRef"`
	FactRef    string    `json:"factRef"`
	TargetKind string    `json:"targetKind"`
	TargetRef  string    `json:"targetRef"`
	Basis      string    `json:"basis"`
	MappedAt   time.Time `json:"mappedAt"`
}

// FundsMappingFromJSON 译装一次资金映射。目标种类是封闭集（domain.SettlementTargetKind），缺席与词表外都拒。
// 指向客户赔付或追偿认可时，那一条在不在本租户的册上是用例的门，这里不碰库。
func FundsMappingFromJSON(raw []byte) (application.MapFundsCommand, error) {
	none := application.MapFundsCommand{}
	var document fundsMappingDocument
	if err := decodeStrict(raw, &document); err != nil {
		return none, fmt.Errorf("资金映射登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return none, fmt.Errorf("tenantId：%w", err)
	}
	return fundsMappingFrom(document, tenant)
}

// FundsMappingFromJSONForTenant 是管理台运营决定口那一侧：租户取自登录的操作者，载荷里自报 tenantId 即拒。
func FundsMappingFromJSONForTenant(raw []byte, tenant domain.TenantID) (application.MapFundsCommand, error) {
	if err := refuseSelfReportedTenant(raw); err != nil {
		return application.MapFundsCommand{}, err
	}
	var document fundsMappingDocument
	if err := decodeStrict(raw, &document); err != nil {
		return application.MapFundsCommand{}, fmt.Errorf("资金映射登记输入不是本入口的形状：%w", err)
	}
	return fundsMappingFrom(document, tenant)
}

func fundsMappingFrom(document fundsMappingDocument, tenant domain.TenantID) (application.MapFundsCommand, error) {
	none := application.MapFundsCommand{}
	if _, err := domain.NewMappingReference(document.MappingRef); err != nil {
		return none, fmt.Errorf("mappingRef：%w", err)
	}
	if _, err := domain.NewFundsFactReference(document.FactRef); err != nil {
		return none, fmt.Errorf("factRef：%w", err)
	}
	kind, err := settlementTargetKindFrom(document.TargetKind)
	if err != nil {
		return none, err
	}
	if _, err := domain.NewSettlementTargetReference(document.TargetRef); err != nil {
		return none, fmt.Errorf("targetRef：%w", err)
	}
	if _, err := domain.NewMappingBasisReference(document.Basis); err != nil {
		return none, fmt.Errorf("basis：%w", err)
	}
	return application.MapFundsCommand{
		TenantID:   tenant,
		Mapping:    document.MappingRef,
		Fact:       document.FactRef,
		TargetKind: kind,
		Target:     document.TargetRef,
		Basis:      document.Basis,
		MappedAt:   document.MappedAt,
	}, nil
}

func settlementTargetKindFrom(raw string) (domain.SettlementTargetKind, error) {
	switch strings.TrimSpace(raw) {
	case "STATEMENT":
		return domain.TargetStatement, nil
	case "PAYABLE":
		return domain.TargetPayable, nil
	case "CREDIT_NOTE":
		return domain.TargetCreditNote, nil
	case "ACCOUNT":
		return domain.TargetAccount, nil
	case "CUSTOMER_COMPENSATION":
		return domain.TargetCustomerCompensation, nil
	case "RECOVERY_ACKNOWLEDGEMENT":
		return domain.TargetRecoveryAcknowledgement, nil
	case "COLLECTED_PRINCIPAL":
		return domain.TargetCollectedPrincipal, nil
	default:
		return domain.SettlementTargetKindInvalid, fmt.Errorf(
			"targetKind=%q 不在封闭集（STATEMENT / PAYABLE / CREDIT_NOTE / ACCOUNT / CUSTOMER_COMPENSATION / RECOVERY_ACKNOWLEDGEMENT / COLLECTED_PRINCIPAL），缺席同样拒", raw)
	}
}
