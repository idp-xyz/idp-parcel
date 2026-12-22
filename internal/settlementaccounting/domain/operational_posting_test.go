package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func TestPostedAndUnsettledSubtractsWriteoffFromBothSides(t *testing.T) {
	posted, unsettled, err := domain.CustomerDirectionNets{Posted: 10_000, Writeoff: 4_000, Confirmed: 7_000}.PostedAndUnsettled()
	if err != nil {
		t.Fatalf("求余额：%v", err)
	}
	if posted != 6_000 || unsettled != 3_000 {
		t.Fatalf("入账 = %d，未结 = %d，want 6000 / 3000", posted, unsettled)
	}
}

func TestPostedAndUnsettledKeepsANegativePostedNet(t *testing.T) {
	posted, unsettled, err := domain.CustomerDirectionNets{Posted: -500, Writeoff: 0, Confirmed: 0}.PostedAndUnsettled()
	if err != nil {
		t.Fatalf("退回大于收款：%v", err)
	}
	if posted != -500 || unsettled != 0 {
		t.Fatalf("入账 = %d，未结 = %d，want -500 / 0", posted, unsettled)
	}
}

func TestPostedAndUnsettledRefusesANegativeUnsettled(t *testing.T) {
	posted, unsettled, err := domain.CustomerDirectionNets{Posted: 100, Writeoff: 50, Confirmed: 0}.PostedAndUnsettled()
	if !errors.Is(err, domain.ErrNegativeConfirmedUnsettled) {
		t.Fatalf("err = %v，want 已确认未结为负", err)
	}
	if posted != 0 || unsettled != 0 {
		t.Fatalf("失败时仍交出数：入账 = %d，未结 = %d", posted, unsettled)
	}
}

// Covers: 已付清的费用按终局冲减，差额成为客户可用的钱；超出冲减净额的那一段仍是账不平；后来新确认的费用先由它抵。
func TestAFinalOutcomeCreditOnAPaidChargeBecomesBalance(t *testing.T) {
	for _, probe := range []struct {
		nets              domain.CustomerDirectionNets
		posted, unsettled int64
		unbalanced        bool
	}{
		{nets: domain.CustomerDirectionNets{Posted: 100, Writeoff: 100, FinalOutcomeCredited: 100}, posted: 100},
		{nets: domain.CustomerDirectionNets{Posted: 100, Writeoff: 100, Confirmed: 50, FinalOutcomeCredited: 100}, posted: 50},
		{nets: domain.CustomerDirectionNets{Confirmed: 40, FinalOutcomeCredited: 60}, unsettled: 40},
		{nets: domain.CustomerDirectionNets{Posted: 101, Writeoff: 101, FinalOutcomeCredited: 100}, unbalanced: true},
	} {
		posted, unsettled, err := probe.nets.PostedAndUnsettled()
		if errors.Is(err, domain.ErrNegativeConfirmedUnsettled) != probe.unbalanced || posted != probe.posted || unsettled != probe.unsettled {
			t.Errorf("%+v = %d/%d err=%v", probe.nets, posted, unsettled, err)
		}
	}
}
