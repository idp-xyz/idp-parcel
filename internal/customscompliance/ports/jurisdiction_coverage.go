package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// JurisdictionCoverageRegistry 是辖区覆盖册的写口。写入代数同其余登记册（不 UPSERT）：同键已在册只答`已登记`，
// 内容比对归编排。registeredBy 是登这一版的操作者（发行方#sub），受控命令登的留空。
type JurisdictionCoverageRegistry interface {
	RegisterJurisdictionCoverage(
		ctx context.Context,
		tenant domain.TenantID,
		coverage domain.JurisdictionCoverage,
		registeredBy string,
	) (CaseConfigurationSaveOutcome, error)
}

// JurisdictionCoverageVersions 按键读回一版覆盖，给登记编排分重放与内容冲突。
type JurisdictionCoverageVersions interface {
	LoadJurisdictionCoverage(
		ctx context.Context,
		tenant domain.TenantID,
		jurisdiction domain.RegulatoryJurisdictionReference,
		appliesFrom time.Time,
	) (domain.JurisdictionCoverage, bool, error)
}

// JurisdictionCoverageInForce 答租户各辖区在某一刻生效的那一版覆盖，键是辖区引用的原文。没登覆盖的辖区不在答案里——
// 那是未决，调用方不得读成「哪国都不覆盖」。
type JurisdictionCoverageInForce interface {
	JurisdictionCoveragesInForce(
		ctx context.Context,
		tenant domain.TenantID,
		at time.Time,
	) (map[string]domain.JurisdictionCoverage, error)
}

// JurisdictionCoverageEntry 是辖区覆盖册上列的一行：一版覆盖，加上登记事实与它此刻是不是生效的那一版。
type JurisdictionCoverageEntry struct {
	Coverage     domain.JurisdictionCoverage
	RegisteredBy string
	RegisteredAt time.Time
	InForce      bool
}

// JurisdictionCoverageCatalogue 上列租户的辖区覆盖各版，按辖区升序、同一辖区起点晚的在前，至多 limit 行；
// at 用来标出各辖区此刻生效的那一版。limit 必须为正。
type JurisdictionCoverageCatalogue interface {
	ListJurisdictionCoverages(
		ctx context.Context,
		tenant domain.TenantID,
		at time.Time,
		limit int,
	) ([]JurisdictionCoverageEntry, error)
}
