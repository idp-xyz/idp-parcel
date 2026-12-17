package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tftracking "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/trackingsource/usps"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 外部承运轨迹的拉取节拍：对登记了轨迹源端点的租户各问一遍此刻该问的凭证。拉回的素材进的是手工录入口后面的同一只认领
// 编排，认领出的事实经 Outbox 交给 visibility-exception——派发那一拍把它投出去。
//
// 一拍里出的错（哪个源没配齐、哪份凭证没问成）合进这一拍的错误，进程循环照记、下一拍再来；别的源照问。

// trackingPullBeat 是拉取自己的一拍，交回这一拍新成了几条事实。
type trackingPullBeat struct {
	pull *tfapp.PullTrackingHandler
}

func (beat trackingPullBeat) DispatchOnce(ctx context.Context) (int, error) {
	summary, err := beat.pull.PullDue(ctx)
	return summary.Adopted, err
}

// dispatchBesideSlowBeats 是 wireDispatcher 交回的那一只：它的 DispatchOnce 只是派发那一拍，拉取、直接成本毛利的分批
// 重算与自动关段经 SideBeats 交给进程各起一只循环跑。拉取要等对端答复，对端不答时一拍要等满超时；重算一拍要派生一批包裹；刚开自动
// 关段的租户一拍要关一批段。挂在派发那一拍后面，所有上下文、所有租户的事件派发都得陪它们等。
type dispatchBesideSlowBeats struct {
	Beat
	trackingPull       Beat
	operatingRederive  Beat
	segmentAutoClosure Beat
}

var _ besideDispatch = dispatchBesideSlowBeats{}

func (beats dispatchBesideSlowBeats) SideBeats() map[string]Beat {
	return map[string]Beat{
		"tracking pull":             beats.trackingPull,
		"direct operating rederive": beats.operatingRederive,
		"segment auto closure":      beats.segmentAutoClosure,
	}
}

// trackingSources 是随产品发布的轨迹源适配器表：轨迹源端点上的 kind 对到哪只适配器。登了一个表里没有的 kind，那个源
// 每一拍都报没准备好、什么也不发。
type trackingSources map[string]tfports.TrackingSource

var _ tfapp.TrackingSourceResolver = trackingSources{}

func (sources trackingSources) SourceFor(kind tfdomain.TrackingSourceKind) (tfports.TrackingSource, bool) {
	source, found := sources[kind.String()]
	return source, found
}

// productTrackingSources 列出随产品发布的适配器。适配器自己不带地址与凭据：两样逐次取自轨迹源端点，凭据值取自运行环境
// 里端点指名的那个变量。
func productTrackingSources() trackingSources {
	return trackingSources{tftracking.Kind: tftracking.New(nil, nil, nil)}
}

// transactionalTrackingPullAdopter 把一条素材的认领包进一笔事务：事实版本与交给 visibility-exception 的意图同生同灭。
// 未决、或意图没交出去，整笔回滚并原样交回编排那一份答复——源下一次还会把这一条再交回来。
type transactionalTrackingPullAdopter struct {
	transactor bentoapp.Transactor
	inner      *tfapp.AdoptTrackingMaterialHandler
}

var errTrackingPullAdoptionRolledBack = errors.New("parcel-dispatch: tracking adoption rolled back")

func (adopter transactionalTrackingPullAdopter) Adopt(ctx context.Context, material tfports.TrackingMaterial) (tfapp.AdoptTrackingMaterialResult, error) {
	var result tfapp.AdoptTrackingMaterialResult
	err := adopter.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		adopted, err := adopter.inner.Adopt(txCtx, material)
		if err != nil {
			return err
		}
		result = adopted
		if adopted.Outcome() == tfapp.TrackingAdoptionUndecided || adopted.HandoffReference() != "" {
			return errTrackingPullAdoptionRolledBack
		}
		return nil
	})
	if err != nil && !errors.Is(err, errTrackingPullAdoptionRolledBack) {
		return tfapp.AdoptTrackingMaterialResult{}, err
	}
	if result.HandoffReference() != "" {
		// 编排答的是「已认领、意图没交出去」，而这一笔已经整笔回滚：事实并没有落。不把一个不存在的事实算成认领了。
		return tfapp.AdoptTrackingMaterialResult{}, fmt.Errorf("%w: its handoff was not sent", errTrackingPullAdoptionRolledBack)
	}
	return result, nil
}

// transactionalTrackingPullLedger 给拉取册的写口套事务壳：记一笔问过各自一笔。读口不套。
type transactionalTrackingPullLedger struct {
	tfports.TrackingPullLedger
	transactor bentoapp.Transactor
}

func (ledger transactionalTrackingPullLedger) RecordPull(ctx context.Context, record tfports.TrackingPullRecord) error {
	return ledger.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return ledger.TrackingPullLedger.RecordPull(txCtx, record)
	})
}

// pullTrackingOnBeat 装拉取节拍。认领编排的依赖照 parcel-api 的 buildManualTrackingAdopter 那一段接，册与信封交接同一套；
// 只少人工录入留痕那一本——源来的素材不带录入人。sources 由调用方给：生产装配交 productTrackingSources()。
func pullTrackingOnBeat(db *bentopg.DB, outboxStore *outbox.Store, clock systemClock, sources tfapp.TrackingSourceResolver) (*tfapp.PullTrackingHandler, error) {
	facts, err := tfpostgres.NewExternalTrackingFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking facts: %w", err)
	}
	identities, err := tfpostgres.NewResultVersions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking identities: %w", err)
	}
	credentials, err := tfpostgres.NewExternalCarrierCredentials(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking credentials: %w", err)
	}
	rules, err := tfpostgres.NewEffectiveTimeRuleCatalogue(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking effective time rules: %w", err)
	}
	downstream, err := tfpostgres.NewOutboxExternalTrackingFactHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking handoff: %w", err)
	}
	pulls, err := tfpostgres.NewTrackingPulls(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking pulls: %w", err)
	}
	adopt := tfapp.NewAdoptTrackingMaterialHandler(tfapp.AdoptTrackingMaterialDeps{
		Facts: facts, Identities: identities, Credentials: credentials, Rules: rules, Ledger: facts,
		Downstream: downstream, Clock: clock,
	})
	handler, err := tfapp.NewPullTrackingHandler(tfapp.PullTrackingDeps{
		Endpoints: pulls,
		Pulls:     transactionalTrackingPullLedger{TrackingPullLedger: pulls, transactor: db.Transactor()},
		Sources:   sources,
		Adopter:   transactionalTrackingPullAdopter{transactor: db.Transactor(), inner: adopt},
		Clock:     clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: tracking pull: %w", err)
	}
	return handler, nil
}
