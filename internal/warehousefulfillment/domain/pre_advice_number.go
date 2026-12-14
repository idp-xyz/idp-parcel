package domain

import "go.idp.xyz/idp-parcel/internal/platform/docnumber"

// InboundPreAdviceDocumentNumberType 是入库预报的单据号类型声明。日期时区来路是开立方：
// 交仓已登记的业务时区，没登记就留空，由编号组件改用租户的单据编号时区。受理时仓与货主都在手里，所以号里可以带
// 仓或货主、流水可以按它们分开数；出库请求与退货预报同此。
var InboundPreAdviceDocumentNumberType = docnumber.TypeDeclaration{
	Code:            "INBOUND_PRE_ADVICE",
	DefaultTemplate: "IB-{yyyy}{mm}{dd}-{seq:5}",
	DateTimeZone:    docnumber.DateTimeZoneFromIssuer,
	Context:         []docnumber.ContextToken{docnumber.ContextSite, docnumber.ContextOwner},
}

// OutboundRequestDocumentNumberType 是出库请求的单据号类型声明。日期时区来路与入库预报相同：交仓已登记的业务时区。
var OutboundRequestDocumentNumberType = docnumber.TypeDeclaration{
	Code:            "OUTBOUND_REQUEST",
	DefaultTemplate: "OB-{yyyy}{mm}{dd}-{seq:5}",
	DateTimeZone:    docnumber.DateTimeZoneFromIssuer,
	Context:         []docnumber.ContextToken{docnumber.ContextSite, docnumber.ContextOwner},
}

// ReturnPreAdviceDocumentNumberType 是退货预报的单据号类型声明。日期时区来路与入库预报相同。
var ReturnPreAdviceDocumentNumberType = docnumber.TypeDeclaration{
	Code:            "RETURN_PRE_ADVICE",
	DefaultTemplate: "RT-{yyyy}{mm}{dd}-{seq:5}",
	DateTimeZone:    docnumber.DateTimeZoneFromIssuer,
	Context:         []docnumber.ContextToken{docnumber.ContextSite, docnumber.ContextOwner},
}

// DocumentNumberTypes 交回本上下文声明的全部单据编号类型，由组合根汇总进规则册。
func DocumentNumberTypes() []docnumber.TypeDeclaration {
	return []docnumber.TypeDeclaration{
		InboundPreAdviceDocumentNumberType, OutboundRequestDocumentNumberType, ReturnPreAdviceDocumentNumberType,
	}
}
