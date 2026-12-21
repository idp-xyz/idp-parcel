package parcelpricing_test

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	saparcelpricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」的「汇率更正不改已出的毛利」，在真实库上：
// 直接成本经营结果每次重派生都按组成项自己的时刻重问在用汇率，而在用版本是那一刻之前复核通过的最新一版，所以之后
// 才通过的更正版答不到那一刻上——重派生拿回的仍是原来的版本与汇率，快照不换。更正通过之后发生的金额才用更正版。
func TestARateCorrectionApprovedLaterDoesNotReachAnEarlierMoment(t *testing.T) {
	ctx := t.Context()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		t.Fatal(err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		t.Fatal(err)
	}
	rates, err := saparcelpricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		t.Fatal(err)
	}

	var (
		firstReview  = time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
		businessAt   = time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
		correctionAt = time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC)
		laterAt      = time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	)
	first := fxRegistration(t, "v1", "5.30", ppdomain.VersionReference{}, "")
	correction := fxRegistration(t, "v2", "5.35", first.Reference(), "SYN-CORRECTION/fx-transcription")
	register := func(registration ppdomain.ReferenceSeriesRegistration, reviewedAt time.Time) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			if _, err := versions.Register(txCtx, registration); err != nil {
				return err
			}
			review := fxReview(t, registration, reviewedAt)
			_, err := reviews.Record(txCtx, review)
			return err
		}); err != nil {
			t.Fatalf("登记并复核 %s：%v", registration.Reference().Version(), err)
		}
	}
	tenant, err := sadomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	rateAt := func(at time.Time) (string, string) {
		t.Helper()
		rate, found, err := rates.RateAt(ctx, tenant, "SYN-FX-SGD-CNY", at)
		if err != nil || !found {
			t.Fatalf("问 %s 的在用汇率：found=%v err=%v", at, found, err)
		}
		return rate.SeriesVersion, rate.Rate
	}

	register(first, firstReview)
	if version, rate := rateAt(businessAt); version != "v1" || rate != "5.3" {
		t.Fatalf("更正之前 %s 的在用汇率 = %s %s", businessAt, version, rate)
	}
	register(correction, correctionAt)
	if version, rate := rateAt(businessAt); version != "v1" || rate != "5.3" {
		t.Fatalf("更正之后重问 %s 换成了 %s %s：已出的毛利会被改写", businessAt, version, rate)
	}
	if version, _ := rateAt(laterAt); version != "v2" {
		t.Fatalf("更正通过之后发生的金额应用更正版，实得 %s", version)
	}

	// 记账汇率问的是「此刻在用的版本里，业务那天的取值」：更正通过之后出的凭证用更正版，头一次复核之前的日子也答得上。
	beforeAnyReview := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	if _, found, err := rates.RateAt(ctx, tenant, "SYN-FX-SGD-CNY", beforeAnyReview); err != nil || found {
		t.Fatalf("复核之前那一刻不该有在用版本：found=%v err=%v", found, err)
	}
	rate, found, err := rates.RateOn(ctx, tenant, "SYN-FX-SGD-CNY", laterAt, beforeAnyReview)
	if err != nil || !found || rate.SeriesVersion != "v2" || rate.Rate != "5.35" {
		t.Fatalf("此刻在用版本里 %s 的取值 = %+v found=%v err=%v", beforeAnyReview, rate, found, err)
	}
}

func fxRegistration(t *testing.T, version, rate string, prior ppdomain.VersionReference, correctionBasis string) ppdomain.ReferenceSeriesRegistration {
	t.Helper()
	reference, err := ppdomain.NewVersionReference(ppdomain.ArtifactReferenceSeries, "SYN-FX-SGD-CNY", version, "sha256:syn-fx-sgd-cny-"+version)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := ppdomain.NewVersionReference(ppdomain.ArtifactCommercialPolicy, "SYN-FX-POLICY", "v1", "sha256:syn-fx-policy")
	if err != nil {
		t.Fatal(err)
	}
	value, err := ppdomain.ParseDecimal(rate)
	if err != nil {
		t.Fatal(err)
	}
	period, err := ppdomain.NewSeriesPeriodValue(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{}, value, "SYN-EVIDENCE/fx")
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := ppdomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	registration, err := ppdomain.NewReferenceSeriesRegistration(ppdomain.ReferenceSeriesRegistrationSpec{
		Tenant: tenant, Kind: ppdomain.ReferenceSeriesExchangeRate, Reference: reference,
		SourceIdentifier: "SYN-TREASURY", Registrant: "SYN-OPS", QuoteBasis: policy,
		Periods: []ppdomain.SeriesPeriodValue{period}, PriorVersion: prior, CorrectionBasis: correctionBasis,
	})
	if err != nil {
		t.Fatalf("构造汇率序列 %s：%v", version, err)
	}
	return registration
}

func fxReview(t *testing.T, registration ppdomain.ReferenceSeriesRegistration, at time.Time) ppdomain.SeriesReview {
	t.Helper()
	tenant, err := ppdomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	rule, err := ppdomain.NewReferenceReviewDutyRule(tenant, true, ppdomain.OperatorGrant{})
	if err != nil {
		t.Fatal(err)
	}
	reviewer, err := ppdomain.NewOperatorSubject("SYN-REVIEWER", nil)
	if err != nil {
		t.Fatal(err)
	}
	review, err := ppdomain.NewSeriesReview(registration, reviewer, rule, at, ppdomain.SeriesReviewApproved, "SYN-REVIEW/fx")
	if err != nil {
		t.Fatalf("构造复核：%v", err)
	}
	return review
}
