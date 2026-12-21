package domain

import (
	"strings"
	"time"
	"unicode"
)

// 作废指名一条已经发出、客户还没答复的报价，只增不改，记下就不恢复。发出那一行原样留着：报过价这件事不抹掉，
// 只是这一条不再等答复，也不能再被接受。它与拒绝分开：拒绝是客户的决定，要带证据；作废是我方收回，要写原因。

// ErrInvalidQuotationVoid 是一条作废的身份立不住：缺发出、缺租户、缺作废人或时刻。原因立不住走 ErrQuotationNotAccepted。
var ErrInvalidQuotationVoid = errQuotation("invalid void")

// QuotationVoidReason 是作废原因。去首尾空白后必须非空，不含控制字符。
type QuotationVoidReason struct {
	text string
}

func NewQuotationVoidReason(text string) (QuotationVoidReason, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || strings.IndexFunc(trimmed, unicode.IsControl) >= 0 {
		return QuotationVoidReason{}, ErrQuotationNotAccepted
	}
	return QuotationVoidReason{text: trimmed}, nil
}

func (reason QuotationVoidReason) Text() string { return reason.text }

// QuotationVoidSpec 是立一条作废要的全部事实。作废人与时刻由调用方交服务端已经取定的值。
type QuotationVoidSpec struct {
	QuotationID QuotationID
	Tenant      TenantID
	Reason      string
	VoidedBy    OperatorSubjectReference
	VoidedAt    time.Time
}

// QuotationVoid 是一条已经登记的作废。值类型，没有改写方法。
type QuotationVoid struct {
	quotationID QuotationID
	tenant      TenantID
	reason      QuotationVoidReason
	voidedBy    OperatorSubjectReference
	voidedAt    time.Time
}

func NewQuotationVoid(spec QuotationVoidSpec) (QuotationVoid, error) {
	reason, err := NewQuotationVoidReason(spec.Reason)
	if err != nil {
		return QuotationVoid{}, err
	}
	void := QuotationVoid{
		quotationID: spec.QuotationID, tenant: spec.Tenant, reason: reason,
		voidedBy: spec.VoidedBy, voidedAt: quotationClock(spec.VoidedAt),
	}
	if !void.valid() {
		return QuotationVoid{}, ErrInvalidQuotationVoid
	}
	return void, nil
}

func (void QuotationVoid) valid() bool {
	return void.quotationID.valid() && void.tenant.valid() && void.reason.text != "" && void.voidedBy.valid() &&
		void.voidedBy.String() == strings.TrimSpace(void.voidedBy.String()) && !void.voidedAt.IsZero()
}

func (void QuotationVoid) QuotationID() QuotationID           { return void.quotationID }
func (void QuotationVoid) Tenant() TenantID                   { return void.tenant }
func (void QuotationVoid) Reason() QuotationVoidReason        { return void.reason }
func (void QuotationVoid) VoidedBy() OperatorSubjectReference { return void.voidedBy }
func (void QuotationVoid) VoidedAt() time.Time                { return void.voidedAt }

// SameFact 认的是哪一条与什么原因。作废人与时刻是这一次登记的痕迹，再交来不相同也不另算一条。
func (void QuotationVoid) SameFact(other QuotationVoid) bool {
	return void.quotationID == other.quotationID && void.tenant == other.tenant && void.reason == other.reason
}
