package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// SeriesPublicationScheduleSaveOutcome 是公布周期登一版的答复。
type SeriesPublicationScheduleSaveOutcome string

const (
	// SeriesPublicationScheduleRegistered：第一次登，或换了周期、宽限或时区，追加了一版。
	SeriesPublicationScheduleRegistered SeriesPublicationScheduleSaveOutcome = "REGISTERED"
	// SeriesPublicationScheduleReplayed：最新一版就是这一份，什么都没写。
	SeriesPublicationScheduleReplayed SeriesPublicationScheduleSaveOutcome = "ALREADY_REGISTERED"
	// SeriesPublicationScheduleSeriesUnknown：这条序列（标识 + 种类）一版都没登过，什么都没写。
	SeriesPublicationScheduleSeriesUnknown SeriesPublicationScheduleSaveOutcome = "SERIES_NOT_REGISTERED"
)

// SeriesPublicationScheduleRegistration 是给一条序列登一版公布周期所需的全部输入。
type SeriesPublicationScheduleRegistration struct {
	Tenant       domain.TenantID
	SeriesID     string
	Kind         domain.ReferenceSeriesKind
	Schedule     domain.SeriesPublicationSchedule
	RegisteredBy string
	RegisteredAt time.Time
}

// SeriesPublicationScheduleRegister 往公布周期册登一版。写入在没有环境事务时拒绝。
type SeriesPublicationScheduleRegister interface {
	SaveSeriesPublicationSchedule(ctx context.Context, registration SeriesPublicationScheduleRegistration) (SeriesPublicationScheduleSaveOutcome, error)
}
