package parcelshipment_test

import (
	"context"
	"errors"
	"testing"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 钉 SA 读 PS 终局作确认依据的两只适配器（ADR-0336 决定二）：终局信封那一头按四维回读、只认已终局的有效交付，交给
// 「记依据并按时点确认」的是包裹与内置依据种类、引用与 SELL 来源事实同形；费用形成那一头按包裹读当前终局，同一判据。

type chargeConfirmerDouble struct {
	parcels []string
	bases   []sadomain.FinalOutcomeBasis
	without []string
	err     error
}

func (double *chargeConfirmerDouble) OnParcelWithoutFinal(_ context.Context, _ sadomain.TenantID, parcel sadomain.ParcelReference) error {
	double.without = append(double.without, parcel.String())
	return double.err
}

// FindCurrentFinal 交回已终局的那一份：这些用例里每件包裹至多一份。
func (double *finalOutcomesDouble) FindCurrentFinal(
	_ context.Context, _ psdomain.TenantID, parcel psdomain.DeclaredParcelID,
) (psports.FinalOutcomeRecord, bool, error) {
	for key, record := range double.records {
		if key.Parcel == parcel && record.Finalized {
			return record, true, nil
		}
	}
	return psports.FinalOutcomeRecord{}, false, nil
}

func (double *chargeConfirmerDouble) OnParcel(
	_ context.Context,
	_ sadomain.TenantID,
	parcel sadomain.ParcelReference,
	basis sadomain.FinalOutcomeBasis,
) (saapplication.ConfirmOnBasisResult, error) {
	double.parcels = append(double.parcels, parcel.String())
	double.bases = append(double.bases, basis)
	return saapplication.ConfirmOnBasisResult{}, double.err
}

// Covers: AT-SA-218（ADR-0336 决定二）——已终局的有效交付交给确认那一口：包裹照信封，种类是内置的 EFFECTIVE_DELIVERY_FINALIZED，引用
// 是带前缀的终局采用键；没签收的终局照样交，种类是它自己；不采用的与面单服务的入账、不问确认。
func TestAFinalizedEffectiveDeliveryIsHandedToConfirmation(t *testing.T) {
	key := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	confirmer := &chargeConfirmerDouble{}
	handler, err := adapter.NewConfirmOnFinalOutcomeAdapter(
		&finalOutcomesDouble{records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{key: finalizedRecord(t, key)}},
		confirmer)
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(key)); err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(confirmer.parcels) != 1 || confirmer.parcels[0] != "SYN-PARCEL-1" {
		t.Fatalf("交给确认的包裹 = %v", confirmer.parcels)
	}
	basis := confirmer.bases[0]
	if basis.Kind.String() != "EFFECTIVE_DELIVERY_FINALIZED" ||
		basis.Reference.String() != "final-outcome/SYN-PARCEL-1/EFFECTIVE_DELIVERY/SYN-OUTCOME-V1" {
		t.Fatalf("依据 = %s / %s", basis.Kind, basis.Reference)
	}

	label := finalKey(t, psdomain.LabelServiceOutcome)
	refused := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	for name, records := range map[string]map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{
		"面单服务": {label: finalizedRecord(t, label)},
		"不采用":  {refused: {Key: refused, RefusalBasis: must(t, psdomain.NewCheckReason, "FINAL_RULE_NOT_SATISFIED/SYN"), AdoptedAt: adoptionRecordedAt}},
	} {
		quiet := &chargeConfirmerDouble{}
		handler, err := adapter.NewConfirmOnFinalOutcomeAdapter(&finalOutcomesDouble{records: records}, quiet)
		if err != nil {
			t.Fatal(err)
		}
		for key := range records {
			if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(key)); err != nil {
				t.Fatalf("%s 应入账：%v", name, err)
			}
		}
		if len(quiet.parcels) != 0 {
			t.Fatalf("%s 问了确认", name)
		}
	}
}

// Covers: 没签收就到了终局的也交给确认，种类是它自己；签收撤销那一封照此刻的终局办——没有了就收回，另有一份就按那一份。
func TestAnUndeliveredFinalAndARevocationFollowTheCurrentFinal(t *testing.T) {
	delivered := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	lost := finalKey(t, psdomain.ParcelLostOutcome)
	confirmer := &chargeConfirmerDouble{}
	source := &finalOutcomesDouble{records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{lost: finalizedRecord(t, lost)}}
	handler, err := adapter.NewConfirmOnFinalOutcomeAdapter(source, confirmer)
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(lost)); err != nil {
		t.Fatal(err)
	}
	if err := handler.HandleRevokedFinalOutcome(t.Context(), formedFinalOf(delivered)); err != nil {
		t.Fatal(err)
	}
	if len(confirmer.bases) != 2 || confirmer.bases[0].Kind.String() != "PARCEL_LOST" || confirmer.bases[1] != confirmer.bases[0] {
		t.Fatalf("交给确认的依据 = %v", confirmer.bases)
	}
	source.records = nil
	if err := handler.HandleRevokedFinalOutcome(t.Context(), formedFinalOf(delivered)); err != nil || len(confirmer.without) != 1 {
		t.Fatalf("没有终局 = %v err = %v，要收回一次", confirmer.without, err)
	}
}

type operatingNotifierDouble struct{ parcels []string }

func (double *operatingNotifierDouble) AfterParcel(_ context.Context, _ sadomain.TenantID, parcel sadomain.ParcelReference) error {
	double.parcels = append(double.parcels, parcel.String())
	return nil
}

// 任何种类的终局落定都重算这件包裹的直接成本毛利：网络服务包裹终局之前不出，确认又未必随终局发生。不采用的终局不算。
func TestAnyFinalizedOutcomeRederivesTheParcelMargin(t *testing.T) {
	delivered := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	returned := finalKey(t, psdomain.ReturnCompletedOutcome)
	refused := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	for name, tc := range map[string]struct {
		records map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord
		want    int
	}{
		"有效交付": {records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{delivered: finalizedRecord(t, delivered)}, want: 1},
		"退运完成": {records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{returned: finalizedRecord(t, returned)}, want: 1},
		"不采用": {records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{
			refused: {Key: refused, RefusalBasis: must(t, psdomain.NewCheckReason, "FINAL_RULE_NOT_SATISFIED/SYN"), AdoptedAt: adoptionRecordedAt},
		}, want: 0},
	} {
		notifier := &operatingNotifierDouble{}
		handler, err := adapter.NewConfirmOnFinalOutcomeAdapter(&finalOutcomesDouble{records: tc.records}, &chargeConfirmerDouble{})
		if err != nil {
			t.Fatal(err)
		}
		handler.WithDirectOperating(notifier)
		for key := range tc.records {
			if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(key)); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		if len(notifier.parcels) != tc.want {
			t.Fatalf("%s 重算了 %v，want %d 次", name, notifier.parcels, tc.want)
		}
	}
}

// Covers: AT-SA-218（ADR-0336 决定二）——终局读不回是可见性滞后（续办哨兵）；确认那一口交回的错误原样上抛。
func TestConfirmationOnFinalOutcomeSortsLagFromBreakage(t *testing.T) {
	key := finalKey(t, psdomain.EffectiveDeliveryOutcome)
	handler, err := adapter.NewConfirmOnFinalOutcomeAdapter(&finalOutcomesDouble{}, &chargeConfirmerDouble{})
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(key)); !errors.Is(err, adapter.ErrFinalOutcomeNotVisible) {
		t.Fatalf("读不回 err = %v", err)
	}
	broken := errors.New("synthetic confirm failure")
	handler, err = adapter.NewConfirmOnFinalOutcomeAdapter(
		&finalOutcomesDouble{records: map[psports.FinalAdoptionKey]psports.FinalOutcomeRecord{key: finalizedRecord(t, key)}},
		&chargeConfirmerDouble{err: broken})
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.HandleFormedFinalOutcome(t.Context(), formedFinalOf(key)); !errors.Is(err, broken) {
		t.Fatalf("确认出错 err = %v", err)
	}
}

type currentFinalsDouble struct {
	record psports.FinalOutcomeRecord
	found  bool
	err    error
}

func (double currentFinalsDouble) FindCurrentFinal(
	context.Context, psdomain.TenantID, psdomain.DeclaredParcelID,
) (psports.FinalOutcomeRecord, bool, error) {
	return double.record, double.found, double.err
}

// Covers: AT-SA-219（ADR-0336 决定二）——费用形成那一头按包裹读当前终局：交回同形的依据引用，没有终局与面单服务答没有。
func TestTheParcelFinalViewAnswersTheCurrentFinal(t *testing.T) {
	tenant := must(t, sadomain.NewTenantID, "SYN-TENANT-1")
	parcel := must(t, sadomain.NewParcelReference, "SYN-PARCEL-1")
	key := finalKey(t, psdomain.EffectiveDeliveryOutcome)

	view, err := adapter.NewParcelFinalAdapter(currentFinalsDouble{record: finalizedRecord(t, key), found: true})
	if err != nil {
		t.Fatal(err)
	}
	basis, found, err := view.FindParcelFinal(t.Context(), tenant, parcel)
	if err != nil || !found || basis.Reference.String() != "final-outcome/SYN-PARCEL-1/EFFECTIVE_DELIVERY/SYN-OUTCOME-V1" {
		t.Fatalf("有效交付 = %s %v err %v", basis.Reference, found, err)
	}

	returnedKey := finalKey(t, psdomain.LabelServiceOutcome)
	for name, source := range map[string]currentFinalsDouble{
		"没有终局": {},
		"面单服务": {record: finalizedRecord(t, returnedKey), found: true},
	} {
		view, err := adapter.NewParcelFinalAdapter(source)
		if err != nil {
			t.Fatal(err)
		}
		if _, found, err := view.FindParcelFinal(t.Context(), tenant, parcel); err != nil || found {
			t.Fatalf("%s = %v err %v，want 没有", name, found, err)
		}
	}

	broken := errors.New("synthetic final store down")
	view, err = adapter.NewParcelFinalAdapter(currentFinalsDouble{err: broken})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := view.FindParcelFinal(t.Context(), tenant, parcel); !errors.Is(err, broken) {
		t.Fatalf("读口故障 err = %v", err)
	}
}
