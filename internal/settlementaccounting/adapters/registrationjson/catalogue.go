package registrationjson

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type supplierAuditAuthorityDocument struct {
	TenantID      string `json:"tenantId"`
	SupplierID    string `json:"supplierId"`
	LegalEntityID string `json:"legalEntityId"`
	AuditorID     string `json:"auditorId"`
	// EscalationApproverID 不写即不登升级审批人；册上原来登着的，这一次不写就是撤掉。
	EscalationApproverID string `json:"escalationApproverId,omitempty"`
	SeenRevision         *int   `json:"seenRevision,omitempty"`
}

type supplierPayableAccountDocument struct {
	TenantID      string `json:"tenantId"`
	SupplierID    string `json:"supplierId"`
	LegalEntityID string `json:"legalEntityId"`
	Currency      string `json:"currency"`
	AccountID     string `json:"accountId"`
}

type chargeConfirmationFactDocument struct {
	TenantID             string `json:"tenantId"`
	ChargeID             string `json:"chargeId"`
	ResponsibleEntity    string `json:"responsibleEntity"`
	CounterpartyID       string `json:"counterpartyId"`
	Direction            string `json:"direction"`
	SettlementAccountID  string `json:"settlementAccountId"`
	ContractBasis        string `json:"contractBasis"`
	PrimaryChargingScope string `json:"primaryChargingScope"`
	SourceFactRef        string `json:"sourceFactRef"`
}

// SupplierAuditAuthorityFromJSON 译装一条审核授权。册上没有这一组时读口答未配置，这里不填默认授权人。seenRevision 是照着哪一版
// 登的，见 domain.SeenRevision。
func SupplierAuditAuthorityFromJSON(raw []byte) (domain.TenantID, domain.SupplierAuditAuthorityRegistration, error) {
	var document supplierAuditAuthorityDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.SupplierAuditAuthorityRegistration{}, fmt.Errorf("审核授权登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.SupplierAuditAuthorityRegistration{}, fmt.Errorf("tenantId：%w", err)
	}
	registration, err := domain.NewSupplierAuditAuthorityRegistration(
		catalogueRef(domain.NewSupplierPartyReference, document.SupplierID),
		catalogueRef(domain.NewLegalEntityReference, document.LegalEntityID),
		catalogueRef(domain.NewAuditorReference, document.AuditorID),
		catalogueRef(domain.NewAuditorReference, document.EscalationApproverID),
	)
	if err != nil {
		return domain.TenantID{}, domain.SupplierAuditAuthorityRegistration{}, err
	}
	seen, err := seenRevision(document.SeenRevision)
	if err != nil {
		return domain.TenantID{}, domain.SupplierAuditAuthorityRegistration{}, err
	}
	return tenant, registration.Seeing(seen), nil
}

// SupplierPayableAccountFromJSON 译装一条供应商应付账户查问。账户标识必须是已登记的结算账户，本函数不建账户。
func SupplierPayableAccountFromJSON(raw []byte) (domain.TenantID, domain.SupplierPayableAccountRegistration, error) {
	var document supplierPayableAccountDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.SupplierPayableAccountRegistration{}, fmt.Errorf("供应商应付账户登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.SupplierPayableAccountRegistration{}, fmt.Errorf("tenantId：%w", err)
	}
	if err := requireCatalogueCurrency(document.Currency); err != nil {
		return domain.TenantID{}, domain.SupplierPayableAccountRegistration{}, err
	}
	registration, err := domain.NewSupplierPayableAccountRegistration(
		catalogueRef(domain.NewSupplierPartyReference, document.SupplierID),
		catalogueRef(domain.NewLegalEntityReference, document.LegalEntityID),
		catalogueRef(domain.NewCurrencyCode, document.Currency),
		catalogueRef(domain.NewSettlementAccountID, document.AccountID),
	)
	if err != nil {
		return domain.TenantID{}, domain.SupplierPayableAccountRegistration{}, err
	}
	return tenant, registration, nil
}

// ChargeConfirmationFactsFromJSON 译装确认前要读到的七项。确认结果仍写在费用行上。
func ChargeConfirmationFactsFromJSON(raw []byte) (domain.TenantID, domain.ChargeConfirmationFactRegistration, error) {
	var document chargeConfirmationFactDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.ChargeConfirmationFactRegistration{}, fmt.Errorf("确认事实登记输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.ChargeConfirmationFactRegistration{}, fmt.Errorf("tenantId：%w", err)
	}
	direction, err := domain.ChargeDirectionFromName(document.Direction)
	if err != nil {
		return domain.TenantID{}, domain.ChargeConfirmationFactRegistration{}, fmt.Errorf("direction：%w", err)
	}
	facts := domain.ConfirmedChargeFacts{
		ResponsibleEntity:    catalogueRef(domain.NewLegalEntityReference, document.ResponsibleEntity),
		Counterparty:         catalogueRef(domain.NewSettlementCounterpartyReference, document.CounterpartyID),
		Direction:            direction,
		SettlementAccount:    catalogueRef(domain.NewSettlementAccountID, document.SettlementAccountID),
		ContractBasis:        catalogueRef(domain.NewContractBasisReference, document.ContractBasis),
		PrimaryChargingScope: catalogueRef(domain.NewChargingScopeReference, document.PrimaryChargingScope),
		SourceFact:           catalogueRef(domain.NewSourceFactReference, document.SourceFactRef),
	}
	registration, err := domain.NewChargeConfirmationFactRegistration(
		catalogueRef(domain.NewCustomerChargeID, document.ChargeID), facts)
	if err != nil {
		return domain.TenantID{}, domain.ChargeConfirmationFactRegistration{}, err
	}
	return tenant, registration, nil
}

// requireCatalogueCurrency 是账户、上限这类新登记入口的币种门：币种码必须在产品内置的币种目录里（ADR-0345 决定五）。
// 单立一个前置判断而不是换掉 catalogueRef 的解析函数：catalogueRef 吞掉解析错误、把零值交给领域构造门去拒，换了
// 解析函数，登记方读到的只是一句泛泛的“立不住”，看不出是币种目录不认。
func requireCatalogueCurrency(value string) error {
	if err := refdata.CheckCurrency(value); err != nil {
		return fmt.Errorf("currency：%w", err)
	}
	return nil
}

func catalogueRef[T any](parse func(string) (T, error), value string) T {
	parsed, _ := parse(value)
	return parsed
}
