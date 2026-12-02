package parcelshipment_test

import (
	"context"
	"errors"
	"testing"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/parcelshipment"
	tfapplication "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

type channelNumbersDouble struct {
	numbers []psports.ChannelParcelNumber
	err     error
	asked   string
}

func (double *channelNumbersDouble) ListChannelParcelNumbers(_ context.Context, tenant psdomain.TenantID, parcel psdomain.DeclaredParcelID) ([]psports.ChannelParcelNumber, error) {
	double.asked = tenant.String() + "/" + parcel.String()
	return double.numbers, double.err
}

// Covers: 渠道包裹件号 → 外部方签发的号，逐格翻译——分配方成签发方、形成它的交易成来源事实、形成时刻成签发时刻；适用、
// 已作废、已被替代三格各落一格，后两格带落定时刻，被替代的带后继的号；载运对象引用原样当包裹身份去问；封闭集合之外的终态
// 与读口的错都不折成「没有号」。
func TestChannelParcelNumbersTranslateIntoIssuedCredentialsCellByCell(t *testing.T) {
	formed := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	changed := formed.Add(time.Hour)
	double := &channelNumbersDouble{numbers: []psports.ChannelParcelNumber{
		{Allocator: "SYN-PARTY-CHANNEL", Number: "9400-1", Basis: "LBL-1", FormedAt: formed},
		{Allocator: "SYN-PARTY-CHANNEL", Number: "9400-2", Basis: "LBL-1", FormedAt: formed, Change: psdomain.ExternalIdentifierVoided, ChangedAt: changed},
		{Allocator: "SYN-PARTY-CHANNEL", Number: "9400-3", Basis: "LBL-1", FormedAt: formed, Change: psdomain.ExternalIdentifierReplaced, ChangedAt: changed, SuccessorNumber: "9400-9"},
	}}
	source, err := parcelshipment.NewIssuedCredentialSource(double)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := tfdomain.NewTenantID("tenant-1")
	object, _ := tfdomain.NewCarriedObjectReference("PCL-1")

	issued, err := source.ListIssuedCredentials(context.Background(), tenant, object)
	if err != nil || len(issued) != 3 || double.asked != "tenant-1/PCL-1" {
		t.Fatalf("issued = %+v err = %v asked = %s", issued, err, double.asked)
	}
	if first := issued[0]; first.Credential != "9400-1" || first.Assigner != "SYN-PARTY-CHANNEL" || first.IssuedBy != "LBL-1" ||
		!first.IssuedAt.Equal(formed) || first.Standing != tfdomain.CredentialApplicable || !first.ChangedAt.IsZero() {
		t.Fatalf("适用的那一条 = %+v", first)
	}
	if voided := issued[1]; voided.Standing != tfdomain.CredentialRevoked || !voided.ChangedAt.Equal(changed) || voided.ReplacedBy != "" {
		t.Fatalf("已作废的那一条 = %+v", voided)
	}
	if replaced := issued[2]; replaced.Standing != tfdomain.CredentialSuperseded || !replaced.ChangedAt.Equal(changed) || replaced.ReplacedBy != "9400-9" {
		t.Fatalf("已被替代的那一条 = %+v", replaced)
	}

	double.numbers = []psports.ChannelParcelNumber{{Allocator: "SYN-PARTY-CHANNEL", Number: "9400-4", Basis: "LBL-1", FormedAt: formed, Change: 99}}
	if _, err := source.ListIssuedCredentials(context.Background(), tenant, object); !errors.Is(err, parcelshipment.ErrUntranslatableAnswer) {
		t.Fatalf("集合之外的终态：err = %v", err)
	}
	double.err = errors.New("synthetic: register unavailable")
	if _, err := source.ListIssuedCredentials(context.Background(), tenant, object); err == nil || errors.Is(err, parcelshipment.ErrUntranslatableAnswer) {
		t.Fatalf("读口的错没有原样上抛：%v", err)
	}
}

type adoptionDouble struct {
	commands []tfapplication.AdoptIssuedCarrierCredentialsCommand
	err      error
}

func (double *adoptionDouble) Adopt(_ context.Context, command tfapplication.AdoptIssuedCarrierCredentialsCommand) (tfapplication.AdoptIssuedCarrierCredentialsResult, error) {
	double.commands = append(double.commands, command)
	return tfapplication.AdoptIssuedCarrierCredentialsResult{}, double.err
}

// Covers: 面单交易的一拍只当门铃——租户与包裹原样交给对齐编排，编排的错原样交回（未决由路由条目处翻译）。
func TestALabelTransactionBeatAsksForTheParcelsCredentialsToBeAligned(t *testing.T) {
	double := &adoptionDouble{}
	adapter, err := parcelshipment.NewAdoptIssuedCredentialsOnLabelBeat(double)
	if err != nil {
		t.Fatal(err)
	}
	if err := adapter.HandleLabelTransactionBeat(context.Background(), tfinbox.LabelTransactionBeat{TenantID: "tenant-1", Parcel: "PCL-1"}); err != nil {
		t.Fatal(err)
	}
	if len(double.commands) != 1 || double.commands[0].TenantID.String() != "tenant-1" || double.commands[0].Object != "PCL-1" {
		t.Fatalf("交给编排的 = %+v", double.commands)
	}
	double.err = tfapplication.ErrIssuedCredentialAdoptionUndecided
	if err := adapter.HandleLabelTransactionBeat(context.Background(), tfinbox.LabelTransactionBeat{TenantID: "tenant-1", Parcel: "PCL-1"}); !errors.Is(err, tfapplication.ErrIssuedCredentialAdoptionUndecided) {
		t.Fatalf("编排的未决没有原样交回：%v", err)
	}
}
