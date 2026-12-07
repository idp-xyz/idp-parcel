package ports

import "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"

// HoldableOperatorGrants 答操作者主体可能持有的授予全集：批准门与复核门比得到的就是这几格。两条职责规则的登记据它拦住
// 一条谁也满足不了的规则——规则一租户一条、登了不能改，要求一格没人持得到的授予，价卡就再也批不了、参考取值就再也复核不了。
type HoldableOperatorGrants interface {
	HoldableOperatorGrants() []domain.OperatorGrant
}
