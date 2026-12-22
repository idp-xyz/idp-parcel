package mastercode_test

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber/docnumberpg"
	mc "go.idp.xyz/idp-parcel/internal/platform/docnumber/mastercode"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

const tenant = "SYN-CODES"
const actor = "OPERATOR/SYN-OPERATOR"

func setup(t *testing.T) (*mc.Book, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	seq, err := docnumberpg.NewSequences(db)
	if err != nil {
		t.Fatal(err)
	}
	book, err := mc.New(db, seq)
	if err != nil {
		t.Fatal(err)
	}
	return book, pool
}

func TestConcurrentAndReplay(t *testing.T) {
	book, _ := setup(t)
	b := book.Service()
	const n = 32
	got := make([]string, n)
	var wg sync.WaitGroup
	for i := range got {
		wg.Go(func() {
			req := mc.Request{Kind: "LEGAL_ENTITY", RequestID: fmt.Sprintf("SYN-command-%d", i)}
			first, err := b.Assign(t.Context(), tenant, actor, req)
			if err != nil || first.Outcome != "ASSIGNED" {
				t.Errorf("%+v %v", first, err)
				return
			}
			replay, err := b.Assign(t.Context(), tenant, actor, req)
			if err != nil || replay != first {
				t.Errorf("%+v %+v %v", first, replay, err)
			}
			got[i] = first.Code
		})
	}
	wg.Wait()
	seen := map[string]bool{}
	for _, v := range got {
		seen[v] = true
	}
	for i := 1; i <= n; i++ {
		if !seen[fmt.Sprintf("LE-%04d", i)] {
			t.Fatalf("missing %d in %v", i, got)
		}
	}
	req := mc.Request{Kind: "WAREHOUSE", RequestID: "SYN-command-0"}
	if r, err := b.Assign(t.Context(), tenant, actor, req); err != nil || r.Outcome != "REQUEST_CONFLICT" {
		t.Fatalf("%+v %v", r, err)
	}
	if r, err := b.Assign(t.Context(), "SYN-OTHER", actor, req); err != nil || r.Code != "WH-0001" {
		t.Fatalf("%+v %v", r, err)
	}
}

// Covers: 登在册上的每一类都取得到号，取到的就是预告的那个。类别名长短不一，格式校验收不下的那一类要到取号时才露出来。
func TestEveryMasterKindAssignsItsPreviewedCode(t *testing.T) {
	book, _ := setup(t)
	rules, err := book.Read(t.Context(), tenant)
	if err != nil || len(rules) == 0 {
		t.Fatalf("%d 类 %v", len(rules), err)
	}
	for _, rule := range rules {
		req := mc.Request{Kind: rule.Kind, Revision: rule.Revision, RequestID: "SYN-every-" + rule.Kind}
		if got, err := book.Service().Assign(t.Context(), tenant, actor, req); err != nil || got.Outcome != "ASSIGNED" || got.Code != rule.Next {
			t.Errorf("%s = %+v %v, want %s", rule.Kind, got, err, rule.Next)
		}
	}
}

func TestMasterRulesAndExistingCodes(t *testing.T) {
	book, pool := setup(t)
	b := book.Service()
	ctx := t.Context()
	party := func(code string, revision int) error {
		_, err := pool.Exec(ctx, `INSERT INTO party_commercial.business_party_registration
   (tenant_id,party_id,revision,party_name,basis_ref,effective_from,content_digest,snapshot,registered_by)
   VALUES ($1,$2,$3,'SYN','SYN',now(),'SYN','{}','SYN-OPERATOR')`, tenant, code, revision)
		return err
	}
	for _, code := range []string{"LE-0002", "LE-0001", "CUS-00042", "SUP-00016", "BP-000070"} {
		if err := party(code, 1); err != nil {
			t.Fatal(err)
		}
	}
	c := mc.Change{Kind: "LEGAL_ENTITY", Format: mc.Format{Prefix: "LE", Start: 1, Width: 4, AllowManual: true}, Reason: "SYN"}
	preview := func(outcome, code string) {
		t.Helper()
		v, err := b.Preview(ctx, tenant, c)
		if err != nil || v.Outcome != outcome || v.Code != code {
			t.Fatalf("%+v %v", v, err)
		}
	}
	preview("UNCHANGED", "LE-0003")
	c.Prefix = "SUP"
	preview("PREFIX_CONFLICT", "")
	c.Prefix = "SYN"
	c.Start = 90
	preview("PREVIEW", "SYN-0090")
	preview("PREVIEW", "SYN-0090")
	register := func() {
		t.Helper()
		v, err := b.Register(ctx, tenant, actor, c)
		if err != nil || v.Outcome != "REGISTERED" {
			t.Fatalf("%+v %v", v, err)
		}
		c.Revision++
	}
	register()
	c.Revision = 0
	preview("STALE_RULE", "")
	c.Revision = 1
	assign := func(kind string, rev int, code string) {
		t.Helper()
		v, err := b.Assign(ctx, tenant, actor, mc.Request{Kind: kind, Revision: rev, RequestID: "SYN-TEST-" + code})
		if err != nil || v.Code != code {
			t.Fatalf("want %s, got %+v %v", code, v, err)
		}
	}
	assign("LEGAL_ENTITY", 1, "SYN-0090")
	c.Prefix = "LE"
	c.Start = 1
	c.Width = 6
	register()
	assign("LEGAL_ENTITY", 2, "LE-000003")
	c.Prefix = "SYN"
	register()
	assign("LEGAL_ENTITY", 3, "SYN-000091")
	c = mc.Change{Kind: "BUSINESS_PARTY", Format: mc.Format{Prefix: "BP", Width: 6, Start: 1, AllowManual: false}, Reason: "SYN"}
	register()
	if err := party("MANUAL", 1); err == nil {
		t.Fatal("manual creation passed automatic-only rule")
	}
	if err := party("SUP-00016", 2); err != nil {
		t.Fatalf("correction blocked: %v", err)
	}
	assign("SUPPLIER_AGREEMENT", 0, "SA-000001")
	assign("COMMERCIAL_SCOPE", 0, "SC-000001")
	assign("CUSTOMER_CONTRACT", 0, "CC-000001")
	assign("SETTLEMENT_POLICY", 0, "ST-000001")
	assign("CUSTOMER", 0, "CUS-000043")
	assign("SUPPLIER", 0, "SUP-000017")
	assign("BUSINESS_PARTY", 1, "BP-000071")
	for _, code := range []string{"CUS-000043", "SUP-000017", "BP-000071", "LE-000003"} {
		if err := party(code, 1); err != nil {
			t.Fatal(err)
		}
	}
	rules, err := b.Read(ctx, tenant)
	if err != nil || len(rules) != 25 {
		t.Fatalf("%+v %v", rules, err)
	}
	for _, r := range rules {
		if r.Kind == "LEGAL_ENTITY" && (len(r.History) != 3 || r.History[0].By != actor || r.Next != "SYN-000092" || r.Pending != 3) {
			t.Fatalf("%+v", r)
		}
		if r.Space == "BUSINESS_PARTY" && (r.AllowManual || r.Pending != 0 || r.Count < 2) {
			t.Fatalf("%+v", r)
		}
	}
	c.Prefix = "bad-"
	if _, err = b.Register(ctx, tenant, actor, c); !errors.Is(err, mc.ErrInvalid) {
		t.Fatal(err)
	}
}

func TestMasterCodeWritesRequireTransaction(t *testing.T) {
	b, _ := setup(t)
	if _, err := b.Assign(t.Context(), tenant, actor, mc.Request{Kind: "SUPPLIER", RequestID: "SYN-request"}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatal(err)
	}
	if _, err := b.Register(t.Context(), tenant, actor, mc.Change{Kind: "SUPPLIER", Reason: "SYN", Format: mc.Format{Prefix: "SYN", Width: 3, Start: 1}}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatal(err)
	}
}

func TestMasterCodeStaleRuleRollbackAndIsolation(t *testing.T) {
	book, pool := setup(t)
	s := book.Service()
	ctx := t.Context()
	changes := mc.Change{Kind: "BUSINESS_PARTY", Reason: "SYN", Format: mc.Format{Prefix: "NEW", Start: 999, Width: 2, AllowManual: true}}
	if v, err := s.Register(ctx, tenant, actor, changes); err != nil || v.Outcome != "REGISTERED" {
		t.Fatalf("%+v %v", v, err)
	}
	req := mc.Request{Kind: "BUSINESS_PARTY", RequestID: "retry-test"}
	if v, err := s.Assign(ctx, tenant, actor, req); err != nil || v.Outcome != "STALE_RULE" {
		t.Fatalf("%+v %v", v, err)
	}
	req.Revision = 1
	v, err := s.Assign(ctx, tenant, actor, req)
	if err != nil || v.Code != "NEW-999" {
		t.Fatalf("%+v %v", v, err)
	}
	insert := `INSERT INTO party_commercial.business_party_registration
  (tenant_id,party_id,revision,party_name,basis_ref,effective_from,content_digest,snapshot,registered_by)
  VALUES ($1,$2,1,'SYN','SYN',now(),'SYN','{}',$3)`
	if _, err = pool.Exec(ctx, insert, tenant, v.Code, "SYN-OTHER"); err == nil {
		t.Fatal("another operator took a reserved code")
	}
	if _, err = pool.Exec(ctx, insert, tenant, v.Code, "SYN-OPERATOR"); err != nil {
		t.Fatal(err)
	}
	// 停用版本不会释放旧号，也不会再计一份。
	if _, err = pool.Exec(ctx, `INSERT INTO party_commercial.business_party_registration
  (tenant_id,party_id,revision,party_name,basis_ref,effective_from,content_digest,snapshot,deactivated_at,deactivation_basis)
  VALUES ($1,$2,2,'SYN','SYN',now(),'SYN','{}',now()+interval '1 day','SYN')`, tenant, v.Code); err != nil {
		t.Fatal(err)
	}
	c := changes
	c.Revision = 1
	if v, err := s.Preview(ctx, tenant, c); err != nil || v.Code != "NEW-1000" {
		t.Fatalf("%+v %v", v, err)
	}
	if _, err = pool.Exec(ctx, insert, tenant, "NEW-999999999999", "SYN-OPERATOR"); err != nil {
		t.Fatal(err)
	}
	if v, err := s.Preview(ctx, tenant, c); err != nil || v.Outcome != "EXHAUSTED" {
		t.Fatalf("%+v %v", v, err)
	}
	if v, err := s.Assign(ctx, tenant, actor, req); err != nil || v.Code != "NEW-999" {
		t.Fatalf("retry %+v %v", v, err)
	}
}

func TestDraftsAndOtherRegistrantsCannotLoseTheirCodes(t *testing.T) {
	b, pool := setup(t)
	ctx := t.Context()
	assign := func(kind, key string) string {
		t.Helper()
		r, err := b.Service().Assign(ctx, tenant, actor, mc.Request{Kind: kind, RequestID: key})
		if err != nil || r.Outcome != "ASSIGNED" {
			t.Fatalf("%+v %v", r, err)
		}
		return r.Code
	}
	wh := assign("WAREHOUSE", "SYN-warehouse")
	warehouse := `INSERT INTO warehouse_fulfillment.warehouse_revision
 (tenant_id,warehouse_code,revision,warehouse_name,kind,country_code,address_text,deactivated,registrant,registered_at)
 VALUES($1,$2,1,'SYN','SELF_OPERATED','CN','SYN',false,$3,now())`
	if _, err := pool.Exec(ctx, warehouse, tenant, wh, "SYN-OTHER"); err == nil {
		t.Fatal("other operator registered a reserved warehouse")
	}
	if _, err := pool.Exec(ctx, warehouse, tenant, wh, "SYN-OPERATOR"); err != nil {
		t.Fatal(err)
	}
	draft := `INSERT INTO party_commercial.publication_draft
 (tenant_id,object_kind,object_id,version_label,scope_ref,effective_starts_at,content_canonicalization,content_digest,content_document,submitter_ref,submitted_at,status)
 VALUES ($1,1,$2,'1','SYN',now(),'SYN','SYN:abc','{}',$3,now(),1)`
	if _, err := pool.Exec(ctx, draft, tenant, "PRD-000001", "SYN-WRITER"); err != nil {
		t.Fatal(err)
	}
	product := assign("SERVICE_PRODUCT", "SYN-product")
	if product != "PRD-000002" {
		t.Fatalf("draft reused: %s", product)
	}
	if _, err := pool.Exec(ctx, draft, tenant, product, "SYN-OTHER"); err == nil {
		t.Fatal("other operator submitted reserved product")
	}
	if _, err := pool.Exec(ctx, draft, tenant, product, "SYN-OPERATOR"); err != nil {
		t.Fatal(err)
	}
	rules, err := b.Read(ctx, tenant)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range rules {
		if r.Kind == "SERVICE_PRODUCT" && (r.Count != 0 || r.Pending != 2 || r.Next != "PRD-000003") {
			t.Fatalf("draft usage: %+v", r)
		}
	}
}
