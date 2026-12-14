package postgres_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证业务参与方读口的服务类型：行上读的是参与方资料册此刻生效的那一版，按它筛、给它分面。
// 资料册由 BusinessPartyProfiles 写、目录读面读同一张表的快照，快照里那个键两边各写了一遍，这里是把它们钉在一起的测试。
//
//	SYN-SVC-A  第一版登了报关清关与全程服务（写入时次序相反）
//	SYN-SVC-B  第一版登了空运干线，第二版生效时点未到、改成海运干线——此刻仍是空运
//	SYN-SVC-C  第一版登了末端派送，第二版已生效、一项都不带——此刻没有
//	SYN-SVC-D  没登过资料
func seedPartyServiceCategories(t *testing.T) func(raw string) cataloguepage.Result[ports.BusinessPartyRow] {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrations, err := adapter.NewPartyIdentityRegistrations(db)
	if err != nil {
		t.Fatal(err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	profiles, err := adapter.NewBusinessPartyProfiles(db)
	if err != nil {
		t.Fatal(err)
	}
	transactor := db.Transactor()
	ctx := t.Context()
	tenant := pcTenant(t, identityPageTenant)

	for _, id := range []string{"A", "B", "C", "D"} {
		registration := synPartyFixture(t, "SYN-SVC-"+id, "SYN 服务单位 "+id, identityEffectiveFrom)
		mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveBusinessParty(txCtx, registration)
		})
	}
	profile := func(party string, revision int, effectiveFrom time.Time, categories ...domain.PartyServiceCategory) {
		content, err := domain.NewBusinessPartyProfileContent(domain.BusinessPartyProfileParts{ServiceCategories: categories})
		if err != nil {
			t.Fatalf("profile content of %s: %v", party, err)
		}
		built, err := domain.NewBusinessPartyProfileRevision(tenant, pcValue(t, domain.NewPartyID, party), revision,
			pcValue(t, domain.NewBusinessPartyProfileBasisReference, "SYN-PROFILE-BASIS"), effectiveFrom, content)
		if err != nil {
			t.Fatalf("profile revision of %s: %v", party, err)
		}
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			outcome, err := profiles.SaveBusinessPartyProfile(txCtx, built)
			if err == nil && outcome != ports.BusinessPartyProfileSaved {
				t.Fatalf("save profile %s#%d = %v", party, revision, outcome)
			}
			return err
		})
	}
	past := identityEffectiveFrom
	profile("SYN-SVC-A", 1, past, domain.CustomsBrokerageService, domain.EndToEndService)
	profile("SYN-SVC-B", 1, past, domain.AirLinehaulService)
	profile("SYN-SVC-B", 2, time.Now().UTC().Add(72*time.Hour), domain.OceanLinehaulService)
	profile("SYN-SVC-C", 1, past, domain.LastMileService)
	profile("SYN-SVC-C", 2, past.Add(24*time.Hour))

	return func(raw string) cataloguepage.Result[ports.BusinessPartyRow] {
		t.Helper()
		page, err := catalogue.ListBusinessParties(ctx, tenant, 50, rawPageQuery(t, ports.BusinessPartyPages, raw))
		if err != nil {
			t.Fatalf("list %q: %v", raw, err)
		}
		return page
	}
}

// Covers: 行上的服务类型取此刻生效的那一版资料、照词表次序；未到生效时点的修订不算，已生效的空修订把它撤下，没登过资料
// 的是空数组而不是 nil。
func TestBusinessPartyRowsCarryTheEffectiveServiceCategories(t *testing.T) {
	list := seedPartyServiceCategories(t)
	got := map[string][]string{}
	for _, row := range list("sort=partyId").Rows {
		got[row.PartyID] = row.ServiceCategories
	}
	want := map[string][]string{
		"SYN-SVC-A": {"END_TO_END", "CUSTOMS_BROKERAGE"},
		"SYN-SVC-B": {"AIR_LINEHAUL"},
		"SYN-SVC-C": {},
		"SYN-SVC-D": {},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("服务类型 = %v, want %v", got, want)
	}
}

// Covers: 按服务类型筛是多值维——维内为或，与别的维为与；一家都没登的单位不匹配任何值。分面照词表列出每个值，一家登了
// 两项就在两格各记一次，各格的数与逐格去筛得到的总数对上。
func TestBusinessPartyCatalogueFiltersAndCountsByServiceCategory(t *testing.T) {
	list := seedPartyServiceCategories(t)
	ids := func(raw string) []string {
		found := []string{}
		for _, row := range list(raw).Rows {
			found = append(found, row.PartyID)
		}
		return found
	}
	for raw, want := range map[string][]string{
		"sort=partyId&serviceCategories=CUSTOMS_BROKERAGE":                                {"SYN-SVC-A"},
		"sort=partyId&serviceCategories=END_TO_END&serviceCategories=AIR_LINEHAUL":        {"SYN-SVC-A", "SYN-SVC-B"},
		"sort=partyId&serviceCategories=OCEAN_LINEHAUL":                                   {},
		"sort=partyId&serviceCategories=LAST_MILE":                                        {},
		"sort=partyId&serviceCategories=AIR_LINEHAUL&categories=NO_ROLE&status=EFFECTIVE": {"SYN-SVC-B"},
		"sort=partyId&serviceCategories=AIR_LINEHAUL&categories=CUSTOMER":                 {},
	} {
		if got := ids(raw); !reflect.DeepEqual(got, want) {
			t.Errorf("%s = %v, want %v", raw, got, want)
		}
	}

	facets := facetOf(t, list("").Facets, "serviceCategories")
	if len(facets) != len(domain.PartyServiceCategoryWords()) {
		t.Fatalf("serviceCategories 分面 = %v, want 词表上的每个值都在", facets)
	}
	for value, count := range facets {
		if total := list("serviceCategories=" + value).Total; total != count {
			t.Errorf("serviceCategories=%s 的分面是 %d，逐格去筛得 %d", value, count, total)
		}
	}
	for value, want := range map[string]int64{"END_TO_END": 1, "CUSTOMS_BROKERAGE": 1, "AIR_LINEHAUL": 1, "LAST_MILE": 0, "OTHER": 0} {
		if facets[value] != want {
			t.Errorf("serviceCategories=%s 的分面 = %d, want %d", value, facets[value], want)
		}
	}
}
