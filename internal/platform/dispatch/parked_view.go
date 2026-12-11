package dispatch

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-bento-go/application"
)

// 停放表的查阅与「重新投递」半边：运维页面看的就是它。表是平台的，一行只认它的 scope（信封上的租户）：页面只给出示者
// 本租户的信封，请求重新投递也只落在本租户的行上。

// ParkedStatus 是一份停放投递此刻的处境。
type ParkedStatus string

const (
	// ParkedWaiting 是消费方未决、按退避自动重投中。
	ParkedWaiting ParkedStatus = "WAITING"
	// ParkedAbandoned 是不再自动重投、等人决定：硬失败、未决到了期限、认领次数到顶，或本表建立之前就放弃了的。
	ParkedAbandoned ParkedStatus = "ABANDONED"
	// ParkedDelivered 是重投送到了。
	ParkedDelivered ParkedStatus = "DELIVERED"
)

// ParkedEntry 是查阅里的一行。
type ParkedEntry struct {
	Source          string
	EventID         string
	EventType       string
	Subject         string
	Status          ParkedStatus
	ParkedAt        time.Time
	ParkedCode      string
	RedriveAttempts uint32
	HardFailures    uint32
	NextAttemptAt   time.Time
	LastAttemptedAt time.Time
	LastCode        string
	LastError       string
	DeliveredAt     time.Time
	// RedeliveryRequestedBy 等三格是最近一次「重新投递」的留痕；没人请求过时为空。
	RedeliveryRequestedBy string
	RedeliveryReason      string
	RedeliveryRequestedAt time.Time
	// AutomaticCause 与 AutomaticCauseAt 是派发自己最近一次动这一行的理由与时刻（装配缺口的自动了结）；没动过时为空。
	AutomaticCause   AutomaticCause
	AutomaticCauseAt time.Time
}

// ParkedQuery 是查阅的条件。Scope 是出示者信封上的租户：租户作用域的行，与这一户里 Customers 看得见的客户作用域的行（见
// CustomerVisibility.Sees）。Statuses 为空时取还没送到的两格（WAITING 与 ABANDONED）。
type ParkedQuery struct {
	Scope     string
	Customers CustomerVisibility
	Statuses  []ParkedStatus
	Limit     int
}

// ParkedPage 是一次查阅的答复：最多 Limit 行，Total 是满足条件的总数。
type ParkedPage struct {
	Entries []ParkedEntry
	Total   int
}

// RedeliveryRequest 是人在页面上请求重新投递一份停放投递。Scope 与 Customers 同 ParkedQuery：看不见的那一份答找不到。
type RedeliveryRequest struct {
	Scope       string
	Customers   CustomerVisibility
	Source      string
	EventID     string
	RequestedBy string
	Reason      string
	At          time.Time
}

// RedeliveryOutcome 是请求重新投递的结果。
type RedeliveryOutcome string

const (
	// RedeliveryScheduled 是已排上：下一拍就重投，期限与预算从此刻重新起算。对一份已在自动重投的再请求一次也答它，
	// 只把下一次提前到此刻、把留痕换成这一次的。
	RedeliveryScheduled RedeliveryOutcome = "REDELIVERY_SCHEDULED"
	// RedeliveryAlreadyDelivered 是这一份已经送到了，不再重投。
	RedeliveryAlreadyDelivered RedeliveryOutcome = "ALREADY_DELIVERED"
	// RedeliveryNotFound 是本租户没有这一份停放投递。
	RedeliveryNotFound RedeliveryOutcome = "DELIVERY_NOT_FOUND"
)

// ErrRedeliveryReasonRequired 表示请求重新投递没写原因：重投会让下游再处理一次，凭什么要留下来。
var ErrRedeliveryReasonRequired = errors.New("dispatch: redelivery needs a reason")

// TransactionalBook 让每一次「重新投递」各自成一笔事务：停放表的写口只在调用方的事务里写，运维口没有自己的事务，由它开。
// 查阅原样转过去。
func TransactionalBook(book ParkedDeliveryBook, transactor application.Transactor) (ParkedDeliveryBook, error) {
	if book == nil || transactor == nil {
		return nil, errors.New("dispatch: transactional book needs a book and a transactor")
	}
	return transactionalBook{book: book, transactor: transactor}, nil
}

type transactionalBook struct {
	book       ParkedDeliveryBook
	transactor application.Transactor
}

func (book transactionalBook) ListParked(ctx context.Context, query ParkedQuery) (ParkedPage, error) {
	return book.book.ListParked(ctx, query)
}

func (book transactionalBook) RequestRedelivery(ctx context.Context, request RedeliveryRequest) (RedeliveryOutcome, error) {
	var outcome RedeliveryOutcome
	err := book.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var requestErr error
		outcome, requestErr = book.book.RequestRedelivery(txCtx, request)
		return requestErr
	})
	return outcome, err
}

// ParkedDeliveryBook 是运维页面用的那一半。
type ParkedDeliveryBook interface {
	ListParked(ctx context.Context, query ParkedQuery) (ParkedPage, error)
	RequestRedelivery(ctx context.Context, request RedeliveryRequest) (RedeliveryOutcome, error)
}
