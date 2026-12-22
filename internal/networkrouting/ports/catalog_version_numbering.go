package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
)

// NumberedFamily 是按版本号推进的七本册：网络定义六族加停运与恢复。版本号由系统排（domain.NextCatalogVersion），
// 管理台的登记表单不摆可填的版本一格，照「下一版叫什么」的答案送。
type NumberedFamily uint8

const (
	NumberedFamilyInvalid NumberedFamily = iota
	NumberedNode
	NumberedConnection
	NumberedLine
	NumberedServiceArea
	NumberedServiceCalendar
	NumberedAvailabilityAdjustment
	NumberedRouteStrategy
)

// VersionNumberingSubject 是「下一版叫什么」问的那个对象。服务日历的身份是适用对象（类别加编码），其余各族是编码。
type VersionNumberingSubject struct {
	Family     NumberedFamily
	Code       string
	TargetKind CatalogTargetKind
}

// CatalogVersionNumberRead 答一个对象在册上已占住的各版号，升序；对象还没登过答空切片。它不选版、不看生效区间：
// 号一经登记就占住，截止了的旧版也占着。
type CatalogVersionNumberRead interface {
	TakenCatalogVersions(ctx context.Context, tenant domain.TenantID, subject VersionNumberingSubject) ([]int32, error)
}
