package postgres_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

func (fixture channelFixture) channelNumbersOf(t *testing.T, tenant, parcel string) []ports.ChannelParcelNumber {
	t.Helper()
	numbers, err := fixture.identifiers.ListChannelParcelNumbers(t.Context(),
		mustBuild(t, domain.NewTenantID, tenant), mustBuild(t, domain.NewDeclaredParcelID, parcel))
	if err != nil {
		t.Fatalf("按包裹读渠道包裹件号 %s：%v", parcel, err)
	}
	return numbers
}

// channelNumberCells 把答复压成「号/分配方/依据/终态/后继」一格一条，给整份比对用。
func channelNumberCells(numbers []ports.ChannelParcelNumber) []string {
	cells := make([]string, 0, len(numbers))
	for _, number := range numbers {
		cells = append(cells, fmt.Sprintf("%s/%s/%s/%s/%s", number.Number, number.Allocator, number.Basis, number.Change, number.SuccessorNumber))
	}
	return cells
}

// Covers: 按（租户，包裹）读渠道包裹件号——受理的那一件交回一条适用的关联，带签发它的渠道服务方、形成它的交易与结果观察
// 时刻；没受理的那一件交空；逐件作废之后那一条带已作废与作废时刻，仍在答复里；换单之后原交易那一条带已被替代与后继的号，
// 新交易那一条适用，两条按形成先后排；别的租户、别的包裹读不到。
func TestChannelParcelNumbersAreListedPerParcelWithTheirStanding(t *testing.T) {
	fixture := newChannelFixture(t)
	observed := labelEstablishedAt.Add(2 * time.Minute)
	fixture.recordChannel(t, establishedLabelTransactionFixture(t, "tenant-a", "label-txn-1", "parcel-1", "parcel-2", "parcel-3"), observed,
		acceptedChannelResult(t, "parcel-1", "CH-0001"), acceptedChannelResult(t, "parcel-2", "CH-0002"),
		domain.LabelTransactionParcelResultSpec{
			Parcel: mustBuild(t, domain.NewDeclaredParcelID, "parcel-3"),
			Reason: mustBuild(t, domain.NewChannelResultReasonReference, "ADDRESS_UNSUPPORTED"),
		})

	first := fixture.channelNumbersOf(t, "tenant-a", "parcel-1")
	if got := channelNumberCells(first); !slices.Equal(got, []string{"CH-0001/party-channel-1/label-txn-1//"}) {
		t.Fatalf("parcel-1 = %v", got)
	}
	if !first[0].FormedAt.Equal(observed) || !first[0].ChangedAt.IsZero() {
		t.Fatalf("形成时刻 = %s、落定时刻 = %s，want 结果观察时刻、零值", first[0].FormedAt, first[0].ChangedAt)
	}
	if got := fixture.channelNumbersOf(t, "tenant-a", "parcel-3"); len(got) != 0 {
		t.Fatalf("没受理的那一件读到 %v", channelNumberCells(got))
	}
	if got := fixture.channelNumbersOf(t, "tenant-b", "parcel-1"); len(got) != 0 {
		t.Fatalf("别的租户读到 %v", channelNumberCells(got))
	}

	voidedAt := observed.Add(2 * time.Minute)
	fixture.appendFollowUp(t, "label-txn-1", domain.ChannelVoidAction, voidedAt, "parcel-1")
	voided := fixture.channelNumbersOf(t, "tenant-a", "parcel-1")
	if got := channelNumberCells(voided); !slices.Equal(got, []string{"CH-0001/party-channel-1/label-txn-1/VOIDED/"}) || !voided[0].ChangedAt.Equal(voidedAt) {
		t.Fatalf("作废之后 parcel-1 = %v（落定 %s）", got, voided[0].ChangedAt)
	}

	replacedAt := observed.Add(time.Hour)
	fixture.recordChannel(t, fixture.replacementOf(t, "label-txn-1", "label-txn-2", "", replacedAt.Add(-time.Minute), "parcel-2"), replacedAt,
		acceptedChannelResult(t, "parcel-2", "CH-0009"))
	replaced := fixture.channelNumbersOf(t, "tenant-a", "parcel-2")
	if got := channelNumberCells(replaced); !slices.Equal(got, []string{
		"CH-0002/party-channel-1/label-txn-1/REPLACED/CH-0009",
		"CH-0009/party-channel-1/label-txn-2//",
	}) {
		t.Fatalf("换单之后 parcel-2 = %v", got)
	}
	if !replaced[0].ChangedAt.Equal(replacedAt) {
		t.Fatalf("被替代的落定时刻 = %s，want 新交易的结果观察时刻", replaced[0].ChangedAt)
	}
}
