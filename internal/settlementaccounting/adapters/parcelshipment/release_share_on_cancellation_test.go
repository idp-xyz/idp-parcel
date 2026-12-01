package parcelshipment_test

import (
	"context"
	"errors"
	"testing"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 钉取消信封 → 放掉占用份额这一路的适配器：信封对每一份取消判断都发，只有回读到有效取消才放。

type effectiveCancellationsDouble struct {
	cancellation psdomain.ParcelCancellation
	found        bool
	err          error
}

func (double effectiveCancellationsDouble) FindCancellation(
	context.Context, psdomain.TenantID, psdomain.DeclaredParcelID,
) (psdomain.ParcelCancellation, bool, error) {
	return double.cancellation, double.found, double.err
}

type shareReleaserDouble struct {
	parcels []string
	bases   []string
	err     error
}

func (double *shareReleaserDouble) Handle(
	_ context.Context, _ sadomain.TenantID, parcel string, basis string,
) (saapplication.ReleaseOccupationShareResult, error) {
	double.parcels = append(double.parcels, parcel)
	double.bases = append(double.bases, basis)
	return saapplication.ReleaseOccupationShareResult{}, double.err
}

func effectiveCancellation(t *testing.T) psdomain.ParcelCancellation {
	t.Helper()
	id, err := psdomain.NewParcelCancellationID("SYN-CANCEL-1")
	if err != nil {
		t.Fatalf("取消标识：%v", err)
	}
	parcel, err := psdomain.NewDeclaredParcelID("SYN-PARCEL-1")
	if err != nil {
		t.Fatalf("包裹：%v", err)
	}
	requester, err := psdomain.NewCancellationRequesterReference("SYN-REQUESTER-1")
	if err != nil {
		t.Fatalf("请求方：%v", err)
	}
	authority, err := psdomain.NewCancellationAuthorityReference("SYN-AUTHORITY-1")
	if err != nil {
		t.Fatalf("授权：%v", err)
	}
	reason, err := psdomain.NewCancellationReasonReference("SYN-REASON-1")
	if err != nil {
		t.Fatalf("原因：%v", err)
	}
	cancellation, err := psdomain.DecideParcelCancellation(psdomain.ParcelCancellationSpec{
		ID: id, Parcel: parcel, Requester: requester, Authority: authority, Reason: reason,
		RequestedAt: time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC),
	}, psdomain.CurrentIntakeFact{})
	if err != nil {
		t.Fatalf("取消决定：%v", err)
	}
	return cancellation
}

var recordedCancellation = sainbox.RecordedParcelCancellation{
	TenantID: "SYN-TENANT-01", RequestKey: "SYN-KEY-1", Parcel: "SYN-PARCEL-1",
}

// Covers: 取消成立的那一件放掉它的份额，凭据写的是 PS 的取消决定标识。
func TestAnEffectiveCancellationReleasesTheParcelsOccupationShare(t *testing.T) {
	releaser := &shareReleaserDouble{}
	handler, err := adapter.NewReleaseShareOnCancellationAdapter(
		effectiveCancellationsDouble{cancellation: effectiveCancellation(t), found: true}, releaser)
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	if err := handler.HandleRecordedParcelCancellation(t.Context(), recordedCancellation); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(releaser.parcels) != 1 || releaser.parcels[0] != "SYN-PARCEL-1" {
		t.Fatalf("放掉份额的包裹 = %v", releaser.parcels)
	}
	if releaser.bases[0] != "PARCEL_CANCELLATION/SYN-CANCEL-1" {
		t.Fatalf("凭据 = %q", releaser.bases[0])
	}
}

// Covers: 信封对转待处置与被拒的判断也发——回读不到有效取消的那一件还在走，它的份额留着等计费转出。
func TestACancellationThatDidNotTakeEffectReleasesNothing(t *testing.T) {
	releaser := &shareReleaserDouble{}
	handler, err := adapter.NewReleaseShareOnCancellationAdapter(effectiveCancellationsDouble{}, releaser)
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	if err := handler.HandleRecordedParcelCancellation(t.Context(), recordedCancellation); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(releaser.parcels) != 0 {
		t.Fatalf("没有有效取消却放了份额：%v", releaser.parcels)
	}
}

// Covers: 取消册读不动、份额释放停在依赖上，都是未决——带哨兵回去等重投，不当成答案入账。
func TestAnUnreadableCancellationOrAStalledReleaseIsUndecided(t *testing.T) {
	stalled := errors.New("stalled")
	for name, build := range map[string]func() (adapter.EffectiveCancellationSource, *shareReleaserDouble){
		"取消册读不动": func() (adapter.EffectiveCancellationSource, *shareReleaserDouble) {
			return effectiveCancellationsDouble{err: stalled}, &shareReleaserDouble{}
		},
		"份额释放停住": func() (adapter.EffectiveCancellationSource, *shareReleaserDouble) {
			return effectiveCancellationsDouble{cancellation: effectiveCancellation(t), found: true}, &shareReleaserDouble{err: stalled}
		},
	} {
		source, releaser := build()
		handler, err := adapter.NewReleaseShareOnCancellationAdapter(source, releaser)
		if err != nil {
			t.Fatalf("%s 构造：%v", name, err)
		}
		err = handler.HandleRecordedParcelCancellation(t.Context(), recordedCancellation)
		if !errors.Is(err, adapter.ErrReleaseShareUndecided) {
			t.Fatalf("%s err = %v，want ErrReleaseShareUndecided", name, err)
		}
	}
}

// Covers: 信封上的键译不成本上下文的词是坏信封，不是未决。
func TestACancellationEnvelopeWithAnUntranslatableKeyIsNotRetried(t *testing.T) {
	handler, err := adapter.NewReleaseShareOnCancellationAdapter(effectiveCancellationsDouble{}, &shareReleaserDouble{})
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	err = handler.HandleRecordedParcelCancellation(t.Context(), sainbox.RecordedParcelCancellation{
		TenantID: " ", RequestKey: "SYN-KEY-1", Parcel: "SYN-PARCEL-1",
	})
	if !errors.Is(err, adapter.ErrUntranslatableAnswer) || errors.Is(err, adapter.ErrReleaseShareUndecided) {
		t.Fatalf("err = %v，want ErrUntranslatableAnswer", err)
	}
}
