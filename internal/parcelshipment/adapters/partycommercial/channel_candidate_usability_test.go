package partycommercial_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件证「哪几个候选此刻本就不能用」：只认不在用这一类事实，登记配错的不在这里悄悄放过去——那一类仍由译依据停下点名。

func TestACandidateThatIsNotInForceIsNamedBeforeTheComparison(t *testing.T) {
	t.Parallel()

	ended := func(t testing.TB) pcdomain.EffectiveInterval {
		return intervalOf(t, time.Date(2025, 6, 1, 0, 0, 0, 0, time.UTC), time.Date(2025, 12, 31, 0, 0, 0, 0, time.UTC))
	}
	const usable = psdomain.ChannelCostUnavailabilityInvalid
	cases := map[string]struct {
		mutate func(testing.TB, *selectionFixture)
		want   psdomain.ChannelCostUnavailability
	}{
		"三样都在用": {mutate: func(testing.TB, *selectionFixture) {}, want: usable},
		"渠道已停用": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				fixture.channels.products[basisCandidate] = registeredChannelProduct(t, basisCandidate, basisSupplier, ended(t))
			},
			want: psdomain.ChannelNotOffered,
		},
		"授权已撤销": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				registration := publishedAuthorization(t, basisCandidate, basisOperator, assemblyScope, year2026Interval(t))
				revoked, err := registration.Authorization().Revoke(
					assemblyValue(t, pcdomain.NewChannelAccountRevocationBasisReference, "holder-notice-1"), time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC))
				if err != nil {
					t.Fatal(err)
				}
				fixture.registry.registrations[registration.ID().String()] = registrationOf(t, revoked)
			},
			want: psdomain.ChannelAccountUseNotInForce,
		},
		"授权已到期": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				registration := publishedAuthorization(t, basisCandidate, basisOperator, assemblyScope, ended(t))
				fixture.registry.registrations[registration.ID().String()] = registration
			},
			want: psdomain.ChannelAccountUseNotInForce,
		},
		"协议一版在用的都没有": {
			mutate: func(_ testing.TB, fixture *selectionFixture) {
				fixture.agreements = stubAgreementSource{err: fmt.Errorf("%w: agreement-1", adapter.ErrSupplierAgreementNoVersionInForce)}
			},
			want: psdomain.ChannelAgreementNotInForce,
		},
		"锁定的那一版协议已收尾": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				retired, err := fixture.agreements.version.Retire(assemblyValue(t, pcdomain.NewRetirementReference, "SYN-REISSUE-AGREEMENT"), time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
				if err != nil {
					t.Fatal(err)
				}
				fixture.agreements.version = retired
			},
			want: psdomain.ChannelAgreementNotInForce,
		},
		"协议已到期": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				fixture.contents.agreements[basisAgreement+"/v1"] = effectiveSupplierAgreement(t, ended(t))
			},
			want: psdomain.ChannelAgreementNotInForce,
		},

		// 以下都是登记配错或没登，悄悄换一个渠道会把错藏起来。
		"没登取数": {
			mutate: func(_ testing.TB, fixture *selectionFixture) {
				fixture.accounts, fixture.agreements = stubAccountUseSource{}, stubAgreementSource{}
			},
			want: usable,
		},
		"渠道不在册": {mutate: func(_ testing.TB, fixture *selectionFixture) { fixture.channels.products = nil }, want: usable},
		"授权不在册": {mutate: func(_ testing.TB, fixture *selectionFixture) { fixture.registry.registrations = nil }, want: usable},
		"授权盖的是另一个渠道": {
			mutate: func(t testing.TB, fixture *selectionFixture) {
				registration := publishedAuthorization(t, "channel-b", basisOperator, assemblyScope, ended(t))
				fixture.registry.registrations[registration.ID().String()] = registration
			},
			want: usable,
		},
		"协议两版同时在用": {
			mutate: func(_ testing.TB, fixture *selectionFixture) {
				fixture.agreements = stubAgreementSource{err: fmt.Errorf("%w: agreement-1", adapter.ErrSupplierAgreementVersionsOverlap)}
			},
			want: usable,
		},
		"协议正文不在册": {mutate: func(_ testing.TB, fixture *selectionFixture) { fixture.contents.agreements = nil }, want: usable},
	}
	for name, item := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := happySelectionFixture(t)
			item.mutate(t, &fixture)
			candidate := assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate)
			unusable, err := fixture.translator().UnusableChannelCandidates(context.Background(), selectionBasisQuery(t), []psdomain.ChannelCandidateID{candidate})
			if err != nil {
				t.Fatalf("问能不能用：%v", err)
			}
			if grade := unusable[candidate]; grade != item.want {
				t.Fatalf("因由 = %q，want %q", grade, item.want)
			}
		})
	}
}

func TestUsabilityRaisesAReadFailureRatherThanGuessing(t *testing.T) {
	t.Parallel()

	fixture := happySelectionFixture(t)
	unreadable := errors.New("登记册读不动")
	fixture.agreements = stubAgreementSource{err: unreadable}
	candidate := assemblyValue(t, psdomain.NewChannelCandidateID, basisCandidate)
	if _, err := fixture.translator().UnusableChannelCandidates(context.Background(), selectionBasisQuery(t), []psdomain.ChannelCandidateID{candidate}); !errors.Is(err, unreadable) {
		t.Fatalf("err = %v，want 原样上抛", err)
	}
}
