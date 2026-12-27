package domain

import (
	"errors"
	"fmt"
)

// ErrCatalogueTargetMissing 表示登记指向的结算账户还不在账户册上。本册不代为建账户。
var ErrCatalogueTargetMissing = errors.New("settlement accounting: catalogue target is not registered")

// ErrAuditorNotOperator 表示审核授权要登的审核人不是一位操作者（`<发行方>#<主体标识>`）。
var ErrAuditorNotOperator = errors.New("settlement accounting: auditor is not an operator")

// ErrInvalidEscalationApprover 表示要登的升级审批人不是一位操作者，或就是审核人自己：自己批自己，上限就形同没有。
var ErrInvalidEscalationApprover = errors.New("settlement accounting: escalation approver must be another operator")

// SupplierAuditAuthority 是一组供应商/责任法人此刻由谁审：审核人审上限以内的各行；超过越权升级上限的行由升级审批人批，没登就
// 谁都通过不了。早先登的审核人可能不是操作者，读回来照原样交，由审核判。
type SupplierAuditAuthority struct {
	auditor  AuditorReference
	approver AuditorReference
}

// NewSupplierAuditAuthority 照册上那一行重建；approver 是零值即没登。
func NewSupplierAuditAuthority(auditor, approver AuditorReference) (SupplierAuditAuthority, error) {
	if !auditor.valid() {
		return SupplierAuditAuthority{}, fmt.Errorf("%w: supplier audit authority", ErrBlankValue)
	}
	if approver.valid() && (!approver.IsOperator() || approver.String() == auditor.String()) {
		return SupplierAuditAuthority{}, fmt.Errorf("%w: %s", ErrInvalidEscalationApprover, approver)
	}
	return SupplierAuditAuthority{auditor: auditor, approver: approver}, nil
}

func (authority SupplierAuditAuthority) Auditor() AuditorReference { return authority.auditor }

// EscalationApprover 答超过升级上限的行由谁批；没登是 false。
func (authority SupplierAuditAuthority) EscalationApprover() (AuditorReference, bool) {
	return authority.approver, authority.approver.valid()
}

// SupplierAuditAuthorityRegistration 是一组供应商/责任法人的审核授权。册上没有这一组，审核停在未决。审核人是一位操作者：
// 审核时比的是点下提交的那个人，登一个角色名或工号就没有人比得上。
type SupplierAuditAuthorityRegistration struct {
	supplier    SupplierPartyReference
	legalEntity LegalEntityReference
	authority   SupplierAuditAuthority
	seen        SeenRevision
}

// NewSupplierAuditAuthorityRegistration 的 approver 是零值即不登升级审批人。
func NewSupplierAuditAuthorityRegistration(
	supplier SupplierPartyReference,
	legalEntity LegalEntityReference,
	auditor AuditorReference,
	approver AuditorReference,
) (SupplierAuditAuthorityRegistration, error) {
	if !supplier.valid() || !legalEntity.valid() || !auditor.valid() {
		return SupplierAuditAuthorityRegistration{}, fmt.Errorf("%w: supplier audit authority", ErrBlankValue)
	}
	if !auditor.IsOperator() {
		return SupplierAuditAuthorityRegistration{}, fmt.Errorf("%w: %s", ErrAuditorNotOperator, auditor)
	}
	authority, err := NewSupplierAuditAuthority(auditor, approver)
	if err != nil {
		return SupplierAuditAuthorityRegistration{}, err
	}
	return SupplierAuditAuthorityRegistration{supplier: supplier, legalEntity: legalEntity, authority: authority}, nil
}

// Seeing 记下登记的人照着哪一版来登。
func (registration SupplierAuditAuthorityRegistration) Seeing(seen SeenRevision) SupplierAuditAuthorityRegistration {
	registration.seen = seen
	return registration
}

func (registration SupplierAuditAuthorityRegistration) Seen() SeenRevision { return registration.seen }

func (registration SupplierAuditAuthorityRegistration) Supplier() SupplierPartyReference {
	return registration.supplier
}
func (registration SupplierAuditAuthorityRegistration) LegalEntity() LegalEntityReference {
	return registration.legalEntity
}
func (registration SupplierAuditAuthorityRegistration) Authority() SupplierAuditAuthority {
	return registration.authority
}

// SupplierPayableAccountRegistration 是「供应商/责任法人/币种 → 已有结算账户」的一问。
// 账户五格在结算账户登记册上，这里只保存查问与账户标识。
type SupplierPayableAccountRegistration struct {
	supplier    SupplierPartyReference
	legalEntity LegalEntityReference
	currency    CurrencyCode
	account     SettlementAccountID
}

func NewSupplierPayableAccountRegistration(
	supplier SupplierPartyReference,
	legalEntity LegalEntityReference,
	currency CurrencyCode,
	account SettlementAccountID,
) (SupplierPayableAccountRegistration, error) {
	if !supplier.valid() || !legalEntity.valid() || !currency.valid() || !account.valid() {
		return SupplierPayableAccountRegistration{}, fmt.Errorf("%w: supplier payable account", ErrBlankValue)
	}
	return SupplierPayableAccountRegistration{
		supplier: supplier, legalEntity: legalEntity, currency: currency, account: account,
	}, nil
}

func (registration SupplierPayableAccountRegistration) Supplier() SupplierPartyReference {
	return registration.supplier
}
func (registration SupplierPayableAccountRegistration) LegalEntity() LegalEntityReference {
	return registration.legalEntity
}
func (registration SupplierPayableAccountRegistration) Currency() CurrencyCode {
	return registration.currency
}
func (registration SupplierPayableAccountRegistration) Account() SettlementAccountID {
	return registration.account
}

func (registration SupplierPayableAccountRegistration) SameRegistration(other SupplierPayableAccountRegistration) bool {
	return registration.supplier.String() == other.supplier.String() &&
		registration.legalEntity.String() == other.legalEntity.String() &&
		registration.currency.String() == other.currency.String() &&
		registration.account.String() == other.account.String()
}

// ChargeConfirmationFactRegistration 是确认一笔费用之前要读到的七项。确认结果写在费用行上，不写回这一行。
type ChargeConfirmationFactRegistration struct {
	charge CustomerChargeID
	facts  ConfirmedChargeFacts
}

func NewChargeConfirmationFactRegistration(
	charge CustomerChargeID,
	facts ConfirmedChargeFacts,
) (ChargeConfirmationFactRegistration, error) {
	if !charge.valid() || !facts.complete() {
		return ChargeConfirmationFactRegistration{}, fmt.Errorf("%w: charge confirmation facts", ErrBlankValue)
	}
	return ChargeConfirmationFactRegistration{charge: charge, facts: facts}, nil
}

func (registration ChargeConfirmationFactRegistration) Charge() CustomerChargeID {
	return registration.charge
}
func (registration ChargeConfirmationFactRegistration) Facts() ConfirmedChargeFacts {
	return registration.facts
}

func (registration ChargeConfirmationFactRegistration) SameRegistration(other ChargeConfirmationFactRegistration) bool {
	return registration.charge.String() == other.charge.String() && sameConfirmedFacts(registration.facts, other.facts)
}

func sameConfirmedFacts(left, right ConfirmedChargeFacts) bool {
	return left.ResponsibleEntity.String() == right.ResponsibleEntity.String() &&
		left.Counterparty.String() == right.Counterparty.String() &&
		left.Direction == right.Direction &&
		left.SettlementAccount.String() == right.SettlementAccount.String() &&
		left.ContractBasis.String() == right.ContractBasis.String() &&
		left.PrimaryChargingScope.String() == right.PrimaryChargingScope.String() &&
		left.SourceFact.String() == right.SourceFact.String()
}
