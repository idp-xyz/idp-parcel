package parcelshipment

import (
	"context"
	"errors"
	"fmt"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// ErrClaimStartUntranslatable 表示索赔的租户或目标译不进提供方的构造门，或编排问了一个封闭集之外的起算事件。它是编程错误，不是「还没有」。
var ErrClaimStartUntranslatable = errors.New("visibility exception parcelshipment adapter: untranslatable claim start query")

// AcceptedAtSource 是向 parcel-shipment 取委托接受时间的窄口，签名照它的 ports.AcceptedAtView；真实装配交它的委托仓储。
type AcceptedAtSource interface {
	LoadAcceptedAt(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (time.Time, bool, error)
}

// ParcelFactSource 是本上下文事实库按包裹取回的那一口（veports.AcceptedFactStore 的读半边）。
type ParcelFactSource interface {
	FindByParcel(
		ctx context.Context,
		tenant vedomain.TenantID,
		parcel vedomain.TrackedParcelReference,
	) ([]veports.FactRecord, error)
}

// ClaimStartFacts 实现 veports.ClaimStartFactView。签收与我方收到从本上下文已接受的事实里取；接单没有对应的事实——委托接受不投影成
// 追踪事实——所以问 parcel-shipment。
//
// 目标范围引用原样作包裹身份用，不猜它是不是包裹：它若是一段服务范围而不是一件包裹，两边都查不到，答「没有」，由编排停在未决。
// 与 partycommercial 那只适配器取商业解析回指是同一处置。
type ClaimStartFacts struct {
	facts       ParcelFactSource
	acceptances AcceptedAtSource
}

func NewClaimStartFacts(facts ParcelFactSource, acceptances AcceptedAtSource) (*ClaimStartFacts, error) {
	if facts == nil {
		return nil, fmt.Errorf("visibility exception parcelshipment adapter: claim start facts need the accepted fact store")
	}
	if acceptances == nil {
		return nil, fmt.Errorf("visibility exception parcelshipment adapter: claim start facts need the accepted-at source")
	}
	return &ClaimStartFacts{facts: facts, acceptances: acceptances}, nil
}

var _ veports.ClaimStartFactView = (*ClaimStartFacts)(nil)

func (source *ClaimStartFacts) ClaimStartedAt(
	ctx context.Context,
	tenant vedomain.TenantID,
	target vedomain.RequestScopeReference,
	event vedomain.ClaimStartEvent,
) (time.Time, bool, error) {
	switch event {
	case vedomain.ClaimStartsWhenOrderAccepted:
		psTenant, err := psdomain.NewTenantID(tenant.String())
		if err != nil {
			return time.Time{}, false, fmt.Errorf("%w: tenant: %v", ErrClaimStartUntranslatable, err)
		}
		parcel, err := psdomain.NewDeclaredParcelID(target.String())
		if err != nil {
			return time.Time{}, false, fmt.Errorf("%w: claim target: %v", ErrClaimStartUntranslatable, err)
		}
		acceptedAt, accepted, err := source.acceptances.LoadAcceptedAt(ctx, psTenant, parcel)
		if err != nil {
			return time.Time{}, false, fmt.Errorf("claim started at: %w", err)
		}
		return acceptedAt, accepted, nil
	case vedomain.ClaimStartsWhenDelivered, vedomain.ClaimStartsWhenReceived:
		parcel, err := vedomain.NewTrackedParcelReference(target.String())
		if err != nil {
			return time.Time{}, false, fmt.Errorf("%w: claim target: %v", ErrClaimStartUntranslatable, err)
		}
		records, err := source.facts.FindByParcel(ctx, tenant, parcel)
		if err != nil {
			return time.Time{}, false, fmt.Errorf("claim started at: %w", err)
		}
		facts := make([]vedomain.AcceptedSourceFact, 0, len(records))
		for _, record := range records {
			facts = append(facts, record.Fact)
		}
		startedAt, found := vedomain.ClaimStartFromFacts(event, facts)
		return startedAt, found, nil
	default:
		return time.Time{}, false, fmt.Errorf("%w: claim start event %d", ErrClaimStartUntranslatable, event)
	}
}
