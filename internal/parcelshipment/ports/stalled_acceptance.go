package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// StalledAcceptanceQueuePages 是「受理没有跑起来」列表（GET /stalled-acceptance-queue）的声明，与两个委托队列同形：缺省提交时刻
// 正序，先停的先办。
var StalledAcceptanceQueuePages = cataloguepage.MustCatalogue(shipmentRequestQueueSpec("stalled-acceptance-queue"))

// StalledAcceptanceRecord 是一份停在`已提交`、受理却没有跑起来的委托：当前版本没有形成决定，任务上也没有记下在等谁（没有等待态，
// 或只停在内部续办）。WaitingSince 是当前版本任务建立的时刻。最近处理与重新受理请求各自缺席即没有：一份消费门回滚之后预算耗尽的
// 委托两样都没有，读面不替它编原因。
type StalledAcceptanceRecord struct {
	ShipmentRequestSummaryRecord
	WaitingSince                time.Time
	HasAttempt                  bool
	LastAttemptReason           string
	LastAttemptSettlementReason string
	LastAttemptedAt             time.Time
	RerunRequested              bool
	RerunRequestedAt            time.Time
	RerunRequestedBy            string
	RerunReason                 string
}

// StalledAcceptanceQueue 列作用域内当前版本任务建立早于 stalledBefore、仍没跑起来的委托。stalledBefore 由编排按产品常量算
// （application.AcceptanceStallGrace），读口只比较。
type StalledAcceptanceQueue interface {
	ListStalledAcceptances(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		stalledBefore time.Time,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[StalledAcceptanceRecord], error)
}

// AcceptanceRerunRequest 是运营对一份停住的委托下的「重新受理」：指名当前提交版本，带请求人与理由。
type AcceptanceRerunRequest struct {
	Tenant            domain.TenantID
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	RequestedBy       string
	Reason            string
}

// AcceptanceRerunRegister 记下重新受理请求。同一版本再请求一次只刷新请求人、理由与时刻：重跑的是同一条链，链自己认得已形成的
// 判断与决定，重复请求多不出第二个结果。写口无事务即拒。
type AcceptanceRerunRegister interface {
	RequestAcceptanceRerun(ctx context.Context, request AcceptanceRerunRequest) error
}

// StalledAcceptanceDue 是派发进程这一拍该再驱一次的那份委托，接受判断链的命令所需全在这里。RerunRequested 说它是不是因运营请求
// 而到期，RerunRequestedAt 是那份请求的时刻（拍子凭它认出同一份请求有没有被重按过）。
type StalledAcceptanceDue struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	DeclaredParcelIDs []domain.DeclaredParcelID
	RerunRequested    bool
	RerunRequestedAt  time.Time
}

// StalledAcceptanceRedriveQueue 跨租户取到期再驱的停住委托。运营请求过重新受理、请求之后这一版还没有新的处理尝试的立即到期；其余要
// 静默满 quiet（委托与处理尝试都没有落库动静）才到期，于是同一份每 quiet 至多自动再驱一次。
type StalledAcceptanceRedriveQueue interface {
	DueStalledAcceptances(
		ctx context.Context,
		stalledBefore time.Time,
		quiet time.Duration,
		limit int,
	) ([]StalledAcceptanceDue, error)
}
