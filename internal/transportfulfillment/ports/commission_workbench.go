package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// CommissionWorkbenchSegment 是一段实际履约在「段在哪份委托下履约」这件事上的现状：谁在运、运了哪几件、何时开始，
// 当前采用了哪份委托、按它形成了几项实际履约发生项、补形成卡在哪。
//
// 段在哪份委托下履约由运营逐段声明、不推导（transport-fulfillment 规则「委托、订舱、容量、装载」）；没采用的段运完也不形成
// 发生项，供应商成本便无从说起。这一行就是给运营看「哪段还没指定」用的，自身不判任何事。声明了本公司自营的段不等委托，不在这一签上。
type CommissionWorkbenchSegment struct {
	Segment       string
	ServiceAction string
	// Carrier 是把货送进这一段那次交接的接收方；段由别的事实形成、没有这样一次交接时为空。
	Carrier    string
	Objects    []string
	StartedAt  time.Time
	HasStarted bool
	Closed     bool
	// InControl 是此刻还有货在这一段的控制里。
	InControl bool
	// Commission 与 Generation 是当前那一代采用；没采用、或最近一代已解除时为空与 0。
	Commission  string
	Generation  int
	Occurrences int
	// Heads 是这一段上各项实际履约发生项的链头。失效点名链头那一版，失效之后的再登照链头记下的行程与成员交，所以两样都带上。
	Heads []CommissionWorkbenchOccurrence
	// Unformed 是实际履约未形成册上这一段最近一条还停在「不形成」的原因原词（NOT_CONFIGURED 等）；没有时为空。
	Unformed string
}

// CommissionWorkbenchOccurrence 是一项实际履约发生项此刻的链头：哪一版、凭哪一版协议、行程与成员，以及链头是不是运营决定的失效。
type CommissionWorkbenchOccurrence struct {
	Occurrence  string
	Version     string
	Agreement   string
	Journey     string
	Objects     []string
	Invalidated bool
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
	// Revision、RevisedVersion 与 RevisedFrom 是最近一次委托协议换版：第几次、换到哪一版、自哪一业务时刻起；没换过版时为零值。
	// AgreementVersion 仍是提交时那一版，换版只增不改。
	Revision       int
	RevisedVersion string
	RevisedFrom    time.Time
}

// CommissionWorkbenchLook 是这一次看哪些；都空着就是最近的一批。点名了段的只交那一段，不列委托；点名了委托的交那一份与采用它的段。
// Keyword 在委托的标识、单据号、服务方、协议、货与采用过它的段上做字面包含，Objects 是按货点名，两样给了任一样合上就算。
type CommissionWorkbenchLook struct {
	Segment    string
	Commission string
	Keyword    string
	Objects    []string
}

// CommissionWorkbench 是运输委托签一次读出的全部：列出的段与委托，连同册上各有几条。列出的是一批不是全部，总数让页面
// 说得出「还有多少没列出」；AwaitingTotal 数的是册上全部还没指定委托的段，不只是列出的那几段。两个段数都不算声明了本公司自营的段。
// CommissionTotal 数的是合上这一次条件的委托。列出的委托，采用它的段都在 Segments 里：说「还没有段用它」要靠得住。
type CommissionWorkbench struct {
	Segments        []CommissionWorkbenchSegment
	Commissions     []CommissionWorkbenchCommission
	SegmentTotal    int
	AwaitingTotal   int
	CommissionTotal int
}

// CommissionWorkbenchRead 是管理台运输委托签的读面：段与委托各一批。还没指定委托的段排在前面，其余按记下的时刻倒序；
// 委托按提交时间倒序。
type CommissionWorkbenchRead interface {
	ReadCommissionWorkbench(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, look CommissionWorkbenchLook) (CommissionWorkbench, error)
}
