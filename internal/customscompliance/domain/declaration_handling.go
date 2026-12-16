package domain

import (
	"errors"
	"strings"
	"time"
)

// 一个申报单元由谁报关。这是操作者陈述的事实，不从案件角色快照、申报通道或供应商协议里推：角色快照里写的是申报人，申报人
// 自己报与委托报关行报都写得成同一个人；推错一家，报关费就算到了别人头上。
//
// 委托的那一格只指协议，不钉版本：报关费按放行那一刻在用的那一版算（CustomsChargeOccurrence），协议换版之后的放行自然认
// 后继，不用回来逐票改指。

// ErrInvalidDeclarationHandling 说明一条报关承办陈述缺格或自相矛盾。
var ErrInvalidDeclarationHandling = errors.New("customs compliance: invalid declaration handling")

// DeclarationHandlingKind 封闭两值：本公司自己报，或委托一家供应商报。没写是没有陈述，不是第三个值。
type DeclarationHandlingKind uint8

const (
	DeclarationHandlingKindInvalid DeclarationHandlingKind = iota
	OwnDeclarationHandling
	EntrustedDeclarationHandling
)

func (kind DeclarationHandlingKind) String() string {
	switch kind {
	case OwnDeclarationHandling:
		return "OWN"
	case EntrustedDeclarationHandling:
		return "ENTRUSTED"
	default:
		return ""
	}
}

// DeclarationHandlingKindNamed 按原词反查；集外与空串答 (零值, false)。
func DeclarationHandlingKindNamed(name string) (DeclarationHandlingKind, bool) {
	for _, kind := range []DeclarationHandlingKind{OwnDeclarationHandling, EntrustedDeclarationHandling} {
		if kind.String() == name {
			return kind, true
		}
	}
	return DeclarationHandlingKindInvalid, false
}

// BrokerAgreementReference 指名一份供应商协议（对象标识，不含版本）。
type BrokerAgreementReference struct{ requiredValue }

func NewBrokerAgreementReference(value string) (BrokerAgreementReference, error) {
	required, err := newRequiredValue("broker agreement", value)
	return BrokerAgreementReference{required}, err
}

// DeclarationHandlingSpec 是一次陈述的来源。Reason 只在改写已有陈述时必给。
type DeclarationHandlingSpec struct {
	TenantID  TenantID
	Unit      DeclarationUnitID
	Kind      DeclarationHandlingKind
	Agreement BrokerAgreementReference
	Reason    string
	StatedBy  string
	StatedAt  time.Time
}

// DeclarationHandling 是一个申报单元上的一条陈述，按序号追加、不覆盖：改了谁报关，先前算过的报关费要说得出是凭哪一条算的。
type DeclarationHandling struct {
	tenant    TenantID
	unit      DeclarationUnitID
	sequence  int
	kind      DeclarationHandlingKind
	agreement BrokerAgreementReference
	reason    string
	statedBy  string
	statedAt  time.Time
}

// StateDeclarationHandling 立一个申报单元的第一条陈述。
func StateDeclarationHandling(spec DeclarationHandlingSpec) (DeclarationHandling, error) {
	return declarationHandlingFrom(1, spec)
}

// Restate 在当前陈述之后改写成另一条，原因必给。
func (handling DeclarationHandling) Restate(spec DeclarationHandlingSpec) (DeclarationHandling, error) {
	if spec.TenantID != handling.tenant || spec.Unit != handling.unit || strings.TrimSpace(spec.Reason) == "" {
		return DeclarationHandling{}, ErrInvalidDeclarationHandling
	}
	return declarationHandlingFrom(handling.sequence+1, spec)
}

// RebuildDeclarationHandling 从册上读回一条陈述，整门重验。
func RebuildDeclarationHandling(sequence int, spec DeclarationHandlingSpec) (DeclarationHandling, error) {
	if sequence > 1 && strings.TrimSpace(spec.Reason) == "" {
		return DeclarationHandling{}, ErrInvalidDeclarationHandling
	}
	return declarationHandlingFrom(sequence, spec)
}

func declarationHandlingFrom(sequence int, spec DeclarationHandlingSpec) (DeclarationHandling, error) {
	if sequence < 1 || !spec.TenantID.valid() || !spec.Unit.valid() || spec.Kind.String() == "" ||
		strings.TrimSpace(spec.StatedBy) == "" || spec.StatedAt.IsZero() ||
		spec.Agreement.valid() != (spec.Kind == EntrustedDeclarationHandling) ||
		strings.IndexByte(spec.Reason, 0) >= 0 {
		return DeclarationHandling{}, ErrInvalidDeclarationHandling
	}
	return DeclarationHandling{
		tenant: spec.TenantID, unit: spec.Unit, sequence: sequence, kind: spec.Kind, agreement: spec.Agreement,
		reason: strings.TrimSpace(spec.Reason), statedBy: spec.StatedBy, statedAt: spec.StatedAt.UTC(),
	}, nil
}

func (handling DeclarationHandling) TenantID() TenantID            { return handling.tenant }
func (handling DeclarationHandling) Unit() DeclarationUnitID       { return handling.unit }
func (handling DeclarationHandling) Sequence() int                 { return handling.sequence }
func (handling DeclarationHandling) Kind() DeclarationHandlingKind { return handling.kind }
func (handling DeclarationHandling) Reason() string                { return handling.reason }
func (handling DeclarationHandling) StatedBy() string              { return handling.statedBy }
func (handling DeclarationHandling) StatedAt() time.Time           { return handling.statedAt }

// Agreement 只在委托的那一格给出。
func (handling DeclarationHandling) Agreement() (BrokerAgreementReference, bool) {
	return handling.agreement, handling.kind == EntrustedDeclarationHandling
}

// SaysTheSameAs 判两条陈述说的是不是同一件事：谁报、凭哪份协议。谁说的、什么时候说的、为什么改不算。
func (handling DeclarationHandling) SaysTheSameAs(kind DeclarationHandlingKind, agreement BrokerAgreementReference) bool {
	return handling.kind == kind && handling.agreement == agreement
}
