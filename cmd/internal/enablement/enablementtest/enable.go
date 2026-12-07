// Package enablementtest 给各进程的真库用例铺启用范围。
//
// 启用范围管住新登记之后，用生产装配登记服务区域、结算账户、价卡这些东西的用例，都得先让租户启用用到的国家 / 地区与币种。
// 铺法只有一种——经参与方与商业自己的登记用例落册，不直写表——所以放在一处，各进程的测试包共用。
package enablementtest

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// enabledFrom 早于各用例里的此刻：门按登记那一刻判，启用得已经生效。
var enabledFrom = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

type clock struct{}

func (clock) Now() time.Time { return time.Now().UTC() }

// Enable 给租户启用几个国家 / 地区与币种（修订 1，enabledFrom 起）。已经启用过的重放答已在册，同一租户多调几次不碍事。
func Enable(t testing.TB, db *bentopg.DB, tenantID string, countries, currencies []string) {
	t.Helper()
	registry, err := pcpostgres.NewReferenceEnablements(db)
	if err != nil {
		t.Fatalf("构造启用范围登记册：%v", err)
	}
	handler := pcapplication.NewRegisterReferenceEnablementHandler(registry, clock{})
	tenant, err := pcdomain.NewTenantID(tenantID)
	if err != nil {
		t.Fatalf("租户 %q：%v", tenantID, err)
	}
	registrant, err := pcdomain.NewOperatorSubjectReference("SYN-TEST/enablementtest")
	if err != nil {
		t.Fatalf("登记责任方：%v", err)
	}
	for kind, codes := range map[pcdomain.ReferenceKind][]string{
		pcdomain.ReferenceKindCountry: countries, pcdomain.ReferenceKindCurrency: currencies,
	} {
		for _, raw := range codes {
			code, err := pcdomain.NewReferenceCode(raw)
			if err != nil {
				t.Fatalf("%s %q：%v", kind, raw, err)
			}
			var result pcapplication.ReferenceEnablementResult
			err = db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
				var handleErr error
				result, handleErr = handler.Register(ctx, pcapplication.RegisterReferenceEnablementCommand{
					Tenant: tenant, Kind: kind, Code: code, Revision: 1,
					Status: pcdomain.ReferenceEnablementEnabled, EffectiveFrom: enabledFrom, Registrant: registrant,
				})
				return handleErr
			})
			if err != nil || (result.Outcome() != pcapplication.ReferenceEnablementRegistered &&
				result.Outcome() != pcapplication.ReferenceEnablementAlreadyRegistered) {
				t.Fatalf("启用 %s %s：outcome = %s（原因 %v），err = %v", kind, raw, result.Outcome(), result.Cause(), err)
			}
		}
	}
}
