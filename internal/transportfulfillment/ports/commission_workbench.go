package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// CommissionWorkbenchSegment 是一段实际履约在「段在哪份委托下履约」这件事上的现状：谁在运、运了哪几件、何时开始，
// 当前采用了哪份委托、按它形成了几项实际履约发生项、补形成卡在哪。
//
// 段在哪份委托下履约由运营逐段声明、不推导（transport-fulfillment 规则「委托、订舱、容量、装载」）；没采用的段运完也不形成
// 发生项，供应商成本便无从说起。这一行就是给运营看「哪段还没指定」用的，自身不判任何事。
type CommissionWorkbenchSegment struct {
	Segment       string
	ServiceAction string
	// Carrier 是把货送进这一段那次交接的接收方；段由别的事实形成、没有这样一次交接时为空。
	Carrier    string
	Objects    []string
	StartedAt  time.Time
	HasStarted bool
	Closed     bool
	// Commission 与 Generation 是当前那一代采用；没采用、或最近一代已解除时为空与 0。
	Commission  string
	Generation  int
	Occurrences int
	// Unformed 是实际履约未形成册上这一段最近一条还停在「不形成」的原因原词（NOT_CONFIGURED 等）；没有时为空。
	Unformed string
}

// CommissionWorkbenchCommission 是一份运输委托的要点：发给谁、凭哪一版协议、委托了哪几件、何时提交、开始与取消。
type CommissionWorkbenchCommission struct {
	Commission       string
	DocumentNumber   string
	Provider         string
	AgreementObject  string
	AgreementVersion string
	Members          []string
	SubmittedAt      time.Time
	StartedAt        time.Time
	HasStarted       bool
	Cancelled        bool
}

// CommissionWorkbenchRead 是管理台运输委托签的读面：最近的段与委托各一批，按开始或提交时间倒序。
type CommissionWorkbenchRead interface {
	ReadCommissionWorkbench(ctx context.Context, tenant domain.TenantID) ([]CommissionWorkbenchSegment, []CommissionWorkbenchCommission, error)
}
