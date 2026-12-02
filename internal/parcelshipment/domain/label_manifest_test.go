package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

var manifestEstablishedAt = time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC)

func manifestSpec(t *testing.T) domain.EstablishLabelManifestSpec {
	t.Helper()
	entry := func(transaction, parcel, identifier string) domain.LabelManifestEntry {
		transactionID, _ := domain.NewLabelTransactionID(transaction)
		parcelID, _ := domain.NewDeclaredParcelID(parcel)
		number, _ := domain.NewChannelParcelIdentifier(identifier)
		built, err := domain.NewLabelManifestEntry(transactionID, parcelID, number)
		if err != nil {
			t.Fatal(err)
		}
		return built
	}
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	id, _ := domain.NewLabelManifestID("SYN-MF-1")
	account, _ := domain.NewChannelAccountReference("SYN-CHANNEL-ACCOUNT")
	provider, _ := domain.NewChannelServiceProviderReference("SYN-PARTY-CHANNEL")
	return domain.EstablishLabelManifestSpec{
		Tenant: tenant, ID: id, ChannelAccount: account, ServiceProvider: provider,
		Entries:      []domain.LabelManifestEntry{entry("SYN-LBL-1", "SYN-PCL-1", "9400-1"), entry("SYN-LBL-1", "SYN-PCL-2", "9400-2")},
		HandoverDate: "2026-12-03", EntryPostalCode: " 90745 ",
		Origin:        domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"},
		EstablishedAt: manifestEstablishedAt,
	}
}

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」——清单建立的形状门：至少一张面单；同一张面单、同一个面单号
// 不列两次；交接日期是成形的日历日；交接地点邮编与发件地址的街道、城市、邮编必给，州省可空；没有一格有默认。
func TestALabelManifestIsEstablishedOnlyWithItsWholeContent(t *testing.T) {
	manifest, err := domain.EstablishLabelManifest(manifestSpec(t))
	if err != nil {
		t.Fatalf("成立的清单被拒：%v", err)
	}
	if manifest.State() != domain.LabelManifestEstablished || len(manifest.Entries()) != 2 || manifest.EntryPostalCode() != "90745" {
		t.Fatalf("清单 = %+v", manifest)
	}
	withoutRegion := manifestSpec(t)
	withoutRegion.Origin.Region = ""
	if _, err := domain.EstablishLabelManifest(withoutRegion); err != nil {
		t.Fatalf("州省空着的清单被拒：%v", err)
	}

	for name, reshape := range map[string]func(*domain.EstablishLabelManifestSpec){
		"no entries":       func(spec *domain.EstablishLabelManifestSpec) { spec.Entries = nil },
		"same label twice": func(spec *domain.EstablishLabelManifestSpec) { spec.Entries = append(spec.Entries, spec.Entries[0]) },
		"same number twice": func(spec *domain.EstablishLabelManifestSpec) {
			spec.Entries[1] = sameNumberOnAnotherParcel(t, spec.Entries[0])
		},
		"date with slashes":   func(spec *domain.EstablishLabelManifestSpec) { spec.HandoverDate = "12/03/2026" },
		"impossible date":     func(spec *domain.EstablishLabelManifestSpec) { spec.HandoverDate = "2026-02-30" },
		"date with a time":    func(spec *domain.EstablishLabelManifestSpec) { spec.HandoverDate = "2026-12-03T10:00:00Z" },
		"no handover date":    func(spec *domain.EstablishLabelManifestSpec) { spec.HandoverDate = "" },
		"no entry postcode":   func(spec *domain.EstablishLabelManifestSpec) { spec.EntryPostalCode = "  " },
		"no origin street":    func(spec *domain.EstablishLabelManifestSpec) { spec.Origin.Street = "" },
		"no origin city":      func(spec *domain.EstablishLabelManifestSpec) { spec.Origin.City = "" },
		"no origin postcode":  func(spec *domain.EstablishLabelManifestSpec) { spec.Origin.PostalCode = "" },
		"no channel account":  func(spec *domain.EstablishLabelManifestSpec) { spec.ChannelAccount = domain.ChannelAccountReference{} },
		"no established time": func(spec *domain.EstablishLabelManifestSpec) { spec.EstablishedAt = time.Time{} },
	} {
		spec := manifestSpec(t)
		reshape(&spec)
		if _, err := domain.EstablishLabelManifest(spec); !errors.Is(err, domain.ErrInvalidLabelManifest) {
			t.Errorf("%s: err = %v, want ErrInvalidLabelManifest", name, err)
		}
	}
}

func sameNumberOnAnotherParcel(t *testing.T, entry domain.LabelManifestEntry) domain.LabelManifestEntry {
	t.Helper()
	parcel, _ := domain.NewDeclaredParcelID("SYN-PCL-9")
	built, err := domain.NewLabelManifestEntry(entry.Transaction(), parcel, entry.Identifier())
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 清单的状态门——只有`已建立`能发往渠道，发过的不再发；只有`已发往渠道`能标结果不确定；受理与拒绝收`已建立`
// （人在渠道门户办完直接录入）、`已发往渠道`与`结果不确定`，定局之后一步都不收；受理必带清单号，文件的摘要与格式同来
// 同缺；拒绝必带原因。
func TestALabelManifestSettlesOnceAndIsSubmittedOnce(t *testing.T) {
	established, err := domain.EstablishLabelManifest(manifestSpec(t))
	if err != nil {
		t.Fatal(err)
	}
	reference, _ := domain.NewLabelManifestChannelReference("SYN-MANIFEST-1")
	digest, _ := domain.DigestLabelDocumentBody([]byte("%PDF-SYN"))
	format, _ := domain.NewLabelDocumentFormat("PDF")
	accept := domain.LabelManifestSettlement{Reference: reference, DocumentDigest: digest, DocumentFormat: format, SettledAt: manifestEstablishedAt.Add(time.Hour)}

	if _, err := established.MarkResultUncertain(); !errors.Is(err, domain.ErrLabelManifestStepNotAdmitted) {
		t.Fatalf("没发往渠道就标不确定：%v", err)
	}
	if direct, err := established.Accept(accept); err != nil || direct.State() != domain.LabelManifestAccepted {
		t.Fatalf("已建立的清单直接录入受理：%s %v", direct.State(), err)
	}
	submitted, err := established.SubmitToChannel(manifestEstablishedAt.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := submitted.SubmitToChannel(manifestEstablishedAt.Add(2 * time.Minute)); !errors.Is(err, domain.ErrLabelManifestStepNotAdmitted) {
		t.Fatalf("发过的清单再发：%v", err)
	}
	uncertain, err := submitted.MarkResultUncertain()
	if err != nil || uncertain.State() != domain.LabelManifestResultUncertain {
		t.Fatalf("标不确定：%s %v", uncertain.State(), err)
	}

	for name, settlement := range map[string]domain.LabelManifestSettlement{
		"no reference":          {SettledAt: accept.SettledAt},
		"no observed time":      {Reference: reference},
		"digest without format": {Reference: reference, DocumentDigest: digest, SettledAt: accept.SettledAt},
	} {
		if _, err := uncertain.Accept(settlement); !errors.Is(err, domain.ErrInvalidLabelManifest) {
			t.Errorf("%s: err = %v, want ErrInvalidLabelManifest", name, err)
		}
	}
	if _, err := uncertain.Reject("  ", "", "", accept.SettledAt); !errors.Is(err, domain.ErrInvalidLabelManifest) {
		t.Fatalf("拒绝不带原因：%v", err)
	}

	accepted, err := uncertain.Accept(accept)
	if err != nil {
		t.Fatal(err)
	}
	settlement, settled := accepted.Settlement()
	if !settled || settlement.Reference != reference || settlement.DocumentDigest != digest || settlement.Reason != "" {
		t.Fatalf("定局 = %+v", settlement)
	}
	rejected, err := submitted.Reject("SYN-DATE-NOT-ACCEPTED", "", "", accept.SettledAt)
	if err != nil || rejected.State() != domain.LabelManifestRejected {
		t.Fatalf("拒绝：%s %v", rejected.State(), err)
	}
	for name, settledManifest := range map[string]domain.LabelManifest{"accepted": accepted, "rejected": rejected} {
		if _, err := settledManifest.Accept(accept); !errors.Is(err, domain.ErrLabelManifestStepNotAdmitted) {
			t.Errorf("%s 之后再受理：%v", name, err)
		}
		if _, err := settledManifest.Reject("SYN-REASON", "", "", accept.SettledAt); !errors.Is(err, domain.ErrLabelManifestStepNotAdmitted) {
			t.Errorf("%s 之后再拒绝：%v", name, err)
		}
		if _, err := settledManifest.SubmitToChannel(accept.SettledAt); !errors.Is(err, domain.ErrLabelManifestStepNotAdmitted) {
			t.Errorf("%s 之后再发往渠道：%v", name, err)
		}
	}
}
