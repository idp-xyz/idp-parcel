package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// PS 包裹取消判断已记录 → SA 放掉这件包裹在接受前占用里的份额（dox/contexts/settlement-accounting.md「接受前财务控制」）。
// 排在计费那一档：它动的是结算的账，不挡别的订阅者；仓配开关打开时同一封信封殿后再投给仓配。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		release, err := releaseShareOnCancellationConsumer(sources.db, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		return []routeLeg{
			{
				event: sainbox.ParcelCancellationRecordedEventType, position: positionBilling, consumer: release,
				sentinels: releaseShareOnCancellationUndecidedSentinels, label: "release occupation share on parcel cancellation",
			},
		}, nil
	})
}

// releaseShareOnCancellationUndecidedSentinels 是这一路的未决哨兵：取消册读不动，或两本占用账、转出册、余额重算停在依赖上。
// 这件包裹没有有效取消、没有占用，或份额已经离开过，都是答案，处理方照常入账，到不了这里。
var releaseShareOnCancellationUndecidedSentinels = []error{
	saparcelshipment.ErrReleaseShareUndecided,
}

// releaseShareOnCancellationConsumer 装取消信封 → 份额释放这一路。两本占用账、控制作用域锁、转出册与余额重算和费用确认
// 的占用收口（occupationConversion）是同一组册：同一作用域上转出与放掉依次判。
func releaseShareOnCancellationConsumer(db *bentopg.DB, inboxStore *inbox.Store, clock systemClock) (dispatch.Consumer, error) {
	book, err := sapostgres.NewPreAcceptanceConversions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance conversions for share release: %w", err)
	}
	freezes, err := sapostgres.NewFreezeLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: freeze ledgers for share release: %w", err)
	}
	exposures, err := sapostgres.NewCreditExposureLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit exposure ledgers for share release: %w", err)
	}
	scopeLocks, err := sapostgres.NewPreAcceptanceControlScopeLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: control scope locks for share release: %w", err)
	}
	postings, err := sapostgres.NewCustomerReceiptPostings(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer receipt postings for share release: %w", err)
	}
	raised, err := operationalPositionRaisedHandoff(db)
	if err != nil {
		return nil, err
	}
	handler, err := saapplication.NewReleaseOccupationShareOnCancellationHandler(saapplication.ReleaseOccupationShareDeps{
		Book: book, Freezes: freezes, Exposures: exposures, ScopeLock: scopeLocks,
		Balances: postings, Books: postings, Clock: clock, PositionRaised: raised,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: release occupation share: %w", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel cancellations for share release: %w", err)
	}
	processing, err := saparcelshipment.NewReleaseShareOnCancellationAdapter(cancellations, handler)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: release share on cancellation: %w", err)
	}
	consumer, err := sainbox.NewParcelCancellationRecordedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel cancellation recorded consumer: %w", err)
	}
	return consumer, nil
}
