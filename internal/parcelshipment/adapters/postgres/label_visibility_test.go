package postgres_test

import (
	"strings"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证面单这一族按客户可见范围按件收窄（ADR-0385）。夹具只有一份委托：request-1 在 tenant-1、
// customer-1 名下，成员是 parcel-1；parcel-of-nobody 不在任何委托里——只看得见一部分客户的人看不见它。

type labelVisibilityRig struct {
	transactor   bentoapp.Transactor
	transactions *adapter.LabelTransactions
	views        *adapter.LabelTransactionViews
	manifests    *adapter.LabelManifests
	decisions    *adapter.ChannelSelectionDecisions
}

func newLabelVisibilityRig(t *testing.T) labelVisibilityRig {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	rig := labelVisibilityRig{transactor: db.Transactor()}
	requests, err := adapter.NewShipmentRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	acceptedWithElementsChain(t, requests, db.Transactor(), "req-key-1", "request-1")
	if rig.transactions, err = adapter.NewLabelTransactions(db); err != nil {
		t.Fatal(err)
	}
	if rig.views, err = adapter.NewLabelTransactionViews(db); err != nil {
		t.Fatal(err)
	}
	if rig.manifests, err = adapter.NewLabelManifests(db); err != nil {
		t.Fatal(err)
	}
	if rig.decisions, err = adapter.NewChannelSelectionDecisions(db); err != nil {
		t.Fatal(err)
	}
	return rig
}

// insertLabel 落一笔已提交渠道的交易，带上给的几份载荷记录。
func (rig labelVisibilityRig) insertLabel(t *testing.T, id string, at time.Time, parcels []string, documents ...domain.RecordLabelDocumentSpec) {
	t.Helper()
	transaction, err := establishedLabelTransactionFixtureAt(t, "tenant-1", id, at, parcels...).SubmitToChannel(at.Add(time.Minute))
	if err != nil {
		t.Fatalf("提交渠道：%v", err)
	}
	for _, document := range documents {
		if transaction, err = transaction.AppendLabelDocument(document); err != nil {
			t.Fatalf("追加载荷记录：%v", err)
		}
	}
	mustInsertLabelTransaction(t, rig.transactor, t.Context(), rig.transactions, transaction)
}

func ownersText(owners []ports.LabelParcelOwner) string {
	parts := make([]string, 0, len(owners))
	for _, owner := range owners {
		account := "-"
		if owner.Owned {
			account = owner.Account.String()
		}
		parts = append(parts, owner.Parcel.String()+"="+account)
	}
	return strings.Join(parts, ",")
}

// Covers: 面单交易按件看客户可见范围——一笔交易里有看得见的件才列出来，列出来的只有看得见的那些件，总数数的也是这些交易；
// 载荷记录只留盖着的件全看得见的。交易覆盖的各件落在哪个客户账户上按件答，没有所属委托的件如实答没有；面单文件盖着的件
// 全看得见才给，摘要没有任何记录指着时不给。显式的全部照旧整册。测试输入是合成数据，只记 `S`。
func TestLabelTransactionsAreNarrowedPerParcelByCustomerVisibility(t *testing.T) {
	rig := newLabelVisibilityRig(t)
	observedAt := labelEstablishedAt.Add(2 * time.Minute)
	rig.insertLabel(t, "label-own", labelEstablishedAt, []string{"parcel-1"},
		labelDocumentSpec(t, domain.LabelDocumentPerParcel, "digest-own", observedAt, "parcel-1"))
	rig.insertLabel(t, "label-mixed", labelEstablishedAt.Add(time.Hour), []string{"parcel-1", "parcel-of-nobody"},
		labelDocumentSpec(t, domain.LabelDocumentPerBatch, "digest-batch", observedAt.Add(time.Hour), "parcel-1", "parcel-of-nobody"),
		labelDocumentSpec(t, domain.LabelDocumentPerParcel, "digest-mine", observedAt.Add(time.Hour), "parcel-1"))
	rig.insertLabel(t, "label-theirs", labelEstablishedAt.Add(2*time.Hour), []string{"parcel-of-nobody"})

	for name, probe := range map[string]struct {
		scope domain.ShipmentReadScope
		want  string
	}{
		"全部":     {wholeTenantScope(psTenant(t, "tenant-1")), "label-theirs[parcel-of-nobody|];label-mixed[parcel-1,parcel-of-nobody|digest-batch,digest-mine];label-own[parcel-1|digest-own]"},
		"点名这个客户": {seeingCustomers(t, "tenant-1", "customer-1"), "label-mixed[parcel-1|digest-mine];label-own[parcel-1|digest-own]"},
		"点名别的客户": {seeingCustomers(t, "tenant-1", "customer-2"), ""},
		"一个都没授":  {seeingCustomers(t, "tenant-1"), ""},
	} {
		page, err := rig.views.ListLabelTransactions(t.Context(), probe.scope, 10, firstPage(t, ports.LabelTransactionPages))
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		listed := make([]string, 0, len(page.Rows))
		for _, record := range page.Rows {
			parcels := make([]string, 0, len(record.Parcels))
			for _, parcel := range record.Parcels {
				parcels = append(parcels, parcel.Parcel.String())
			}
			digests := make([]string, 0, len(record.Documents))
			for _, document := range record.Documents {
				digests = append(digests, document.Digest)
			}
			listed = append(listed, record.TransactionID.String()+"["+strings.Join(parcels, ",")+"|"+strings.Join(digests, ",")+"]")
		}
		wantTotal := int64(0)
		if probe.want != "" {
			wantTotal = int64(strings.Count(probe.want, ";") + 1)
		}
		if got := strings.Join(listed, ";"); got != probe.want || page.Total != wantTotal {
			t.Errorf("%s：\n got %s（总数 %d）\nwant %s（总数 %d）", name, got, page.Total, probe.want, wantTotal)
		}
	}

	tenant := psTenant(t, "tenant-1")
	owners, err := rig.views.FindLabelTransactionParcelOwners(t.Context(), tenant, mustBuild(t, domain.NewLabelTransactionID, "label-mixed"))
	if err != nil || ownersText(owners) != "parcel-1=customer-1,parcel-of-nobody=-" {
		t.Fatalf("交易各件的客户账户 = %q（%v）", ownersText(owners), err)
	}
	if absent, err := rig.views.FindLabelTransactionParcelOwners(t.Context(), tenant, mustBuild(t, domain.NewLabelTransactionID, "label-absent")); err != nil || len(absent) != 0 {
		t.Fatalf("不在的交易 = %q（%v），want 空", ownersText(absent), err)
	}
	if foreign, err := rig.views.FindLabelTransactionParcelOwners(t.Context(), psTenant(t, "tenant-2"), mustBuild(t, domain.NewLabelTransactionID, "label-mixed")); err != nil || len(foreign) != 0 {
		t.Fatalf("别的租户问同一笔交易 = %q（%v），want 空", ownersText(foreign), err)
	}
	named, err := rig.views.FindParcelOwners(t.Context(), tenant, []domain.DeclaredParcelID{
		mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"), mustBuild(t, domain.NewDeclaredParcelID, "parcel-of-nobody"),
	})
	if err != nil || ownersText(named) != "parcel-1=customer-1,parcel-of-nobody=-" {
		t.Fatalf("点名各件的客户账户 = %q（%v）", ownersText(named), err)
	}

	for name, probe := range map[string]struct {
		scope  domain.ShipmentReadScope
		digest string
		want   bool
	}{
		"自己那件的文件":      {seeingCustomers(t, "tenant-1", "customer-1"), "digest-own", true},
		"混合交易里只盖自己那件的": {seeingCustomers(t, "tenant-1", "customer-1"), "digest-mine", true},
		"盖着看不见的件的批文件":  {seeingCustomers(t, "tenant-1", "customer-1"), "digest-batch", false},
		"没有记录指着的摘要":    {seeingCustomers(t, "tenant-1", "customer-1"), "digest-unknown", false},
		"别的客户看这份":      {seeingCustomers(t, "tenant-1", "customer-2"), "digest-own", false},
		"一个都没授":        {seeingCustomers(t, "tenant-1"), "digest-own", false},
		"全部":           {wholeTenantScope(tenant), "digest-batch", true},
	} {
		visible, err := rig.views.LabelDocumentVisible(t.Context(), probe.scope, mustBuild(t, domain.NewLabelDocumentDigest, probe.digest))
		if err != nil || visible != probe.want {
			t.Errorf("%s：给不给 = %v（%v），want %v", name, visible, err, probe.want)
		}
	}
}

// Covers: 渠道交接清单按件看客户可见范围——清单上有看得见的件才列出来，只带看得见的行；还有看不见的件时标成没看全，
// 定局带回的清单文件盖着整张、不给没看全的人。清单各件落在哪个客户账户上按件答。测试输入是合成数据，只记 `S`。
func TestLabelManifestsAreNarrowedPerParcelByCustomerVisibility(t *testing.T) {
	rig := newLabelVisibilityRig(t)
	settle := func(id, body string, establishedAt time.Time, entries ...domain.LabelManifestEntry) domain.LabelDocumentDigest {
		t.Helper()
		manifest := establishedManifest(t, "tenant-1", id, establishedAt, entries...)
		mustInsertManifest(t, rig.manifests, rig.transactor, manifest)
		submitted, err := manifest.SubmitToChannel(establishedAt.Add(time.Minute))
		if err != nil {
			t.Fatal(err)
		}
		if !mustSaveManifest(t, rig.manifests, rig.transactor, submitted, domain.LabelManifestEstablished) {
			t.Fatal("发往渠道那一步没存上")
		}
		digest, err := domain.DigestLabelDocumentBody([]byte(body))
		if err != nil {
			t.Fatal(err)
		}
		accepted, err := submitted.Accept(domain.LabelManifestSettlement{
			Reference: mustBuild(t, domain.NewLabelManifestChannelReference, "SYN-"+id), DocumentDigest: digest,
			DocumentFormat: mustBuild(t, domain.NewLabelDocumentFormat, "PDF"), EnteredBy: "SYN-OPERATOR", Original: "SYN-RECEIPT-" + id,
			SettledAt: establishedAt.Add(2 * time.Minute),
		})
		if err != nil {
			t.Fatal(err)
		}
		if !mustSaveManifest(t, rig.manifests, rig.transactor, accepted, domain.LabelManifestSubmittedToChannel) {
			t.Fatal("受理那一步没存上")
		}
		return digest
	}
	ownDigest := settle("manifest-own", "%PDF-OWN", labelEstablishedAt, manifestEntry(t, "label-a", "parcel-1", "CH-0001"))
	mixedDigest := settle("manifest-mixed", "%PDF-MIXED", labelEstablishedAt.Add(time.Hour),
		manifestEntry(t, "label-b", "parcel-1", "CH-0002"), manifestEntry(t, "label-c", "parcel-of-nobody", "CH-0003"))
	settle("manifest-theirs", "%PDF-THEIRS", labelEstablishedAt.Add(2*time.Hour), manifestEntry(t, "label-d", "parcel-of-nobody", "CH-0004"))

	for name, probe := range map[string]struct {
		scope domain.ShipmentReadScope
		want  string
	}{
		"全部":     {wholeTenantScope(psTenant(t, "tenant-1")), "manifest-theirs[parcel-of-nobody];manifest-mixed[parcel-1,parcel-of-nobody];manifest-own[parcel-1]"},
		"点名这个客户": {seeingCustomers(t, "tenant-1", "customer-1"), "manifest-mixed[parcel-1]没看全;manifest-own[parcel-1]"},
		"点名别的客户": {seeingCustomers(t, "tenant-1", "customer-2"), ""},
		"一个都没授":  {seeingCustomers(t, "tenant-1"), ""},
	} {
		listings, err := rig.manifests.List(t.Context(), probe.scope, 10)
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		listed := make([]string, 0, len(listings))
		for _, listing := range listings {
			parcels := make([]string, 0, len(listing.Visible))
			for _, entry := range listing.Visible {
				parcels = append(parcels, entry.Parcel().String())
			}
			text := listing.Manifest.ID().String() + "[" + strings.Join(parcels, ",") + "]"
			if listing.Partial {
				text += "没看全"
			}
			listed = append(listed, text)
		}
		if got := strings.Join(listed, ";"); got != probe.want {
			t.Errorf("%s：\n got %s\nwant %s", name, got, probe.want)
		}
	}

	owners, err := rig.views.FindLabelManifestParcelOwners(t.Context(), psTenant(t, "tenant-1"), mustBuild(t, domain.NewLabelManifestID, "manifest-mixed"))
	if err != nil || ownersText(owners) != "parcel-1=customer-1,parcel-of-nobody=-" {
		t.Fatalf("清单各件的客户账户 = %q（%v）", ownersText(owners), err)
	}
	if absent, err := rig.views.FindLabelManifestParcelOwners(t.Context(), psTenant(t, "tenant-1"), mustBuild(t, domain.NewLabelManifestID, "manifest-absent")); err != nil || len(absent) != 0 {
		t.Fatalf("不在的清单 = %q（%v），want 空", ownersText(absent), err)
	}
	mine := seeingCustomers(t, "tenant-1", "customer-1")
	if visible, err := rig.views.LabelDocumentVisible(t.Context(), mine, ownDigest); err != nil || !visible {
		t.Fatalf("整张都看得见的清单文件：给不给 = %v（%v），want 给", visible, err)
	}
	if visible, err := rig.views.LabelDocumentVisible(t.Context(), mine, mixedDigest); err != nil || visible {
		t.Fatalf("没看全的清单文件：给不给 = %v（%v），want 不给", visible, err)
	}
}

// Covers: 渠道择优决定按客户可见范围读——决定记下了比的那件包裹，按那件包裹所属委托的客户账户认：并列清单只列看得见的，
// 按标识取别的客户的、没记包裹的都答没有；显式的全部照旧整册。测试输入是合成数据，只记 `S`。
func TestChannelSelectionDecisionsAreReadOnlyForParcelsOfVisibleCustomers(t *testing.T) {
	rig := newLabelVisibilityRig(t)
	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	for index, decision := range []struct{ id, parcel string }{
		{"tie-mine", "parcel-1"}, {"tie-nobody", "parcel-of-nobody"}, {"tie-unrecorded", ""},
	} {
		mustAppendDecision(t, rig.transactor, t.Context(), rig.decisions, decisionFixtureFor(t, decision.id, "tenant-1", subject, decision.parcel,
			selectionDecidedAt.Add(time.Duration(index)*time.Hour),
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", "10.00", "")))
	}
	for name, probe := range map[string]struct {
		scope domain.ShipmentReadScope
		want  string
	}{
		"全部":     {wholeTenantScope(psTenant(t, "tenant-1")), "tie-unrecorded,tie-nobody,tie-mine"},
		"点名这个客户": {seeingCustomers(t, "tenant-1", "customer-1"), "tie-mine"},
		"点名别的客户": {seeingCustomers(t, "tenant-1", "customer-2"), ""},
		"一个都没授":  {seeingCustomers(t, "tenant-1"), ""},
	} {
		page, err := rig.decisions.ListTiedChannelSelectionDecisions(t.Context(), probe.scope, ports.EveryTiedChannelSelection(), 10, firstPage(t, ports.TiedChannelSelectionPages))
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		listed := make([]string, 0, len(page.Rows))
		for _, decision := range page.Rows {
			listed = append(listed, decision.ID().String())
		}
		wantTotal := int64(0)
		if probe.want != "" {
			wantTotal = int64(strings.Count(probe.want, ",") + 1)
		}
		if got := strings.Join(listed, ","); got != probe.want || page.Total != wantTotal {
			t.Errorf("%s：列出 %s（总数 %d），want %s（总数 %d）", name, got, page.Total, probe.want, wantTotal)
		}
	}
	mine := seeingCustomers(t, "tenant-1", "customer-1")
	for id, want := range map[string]bool{"tie-mine": true, "tie-nobody": false, "tie-unrecorded": false, "tie-absent": false} {
		_, found, err := rig.decisions.FindChannelSelectionDecision(t.Context(), mine, mustBuild(t, domain.NewChannelSelectionDecisionID, id))
		if err != nil || found != want {
			t.Errorf("只看得见 customer-1 的人取 %s：found = %v（%v），want %v", id, found, err, want)
		}
	}
	if _, found, err := rig.decisions.FindChannelSelectionDecision(t.Context(), wholeTenantScope(psTenant(t, "tenant-1")),
		mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-unrecorded")); err != nil || !found {
		t.Fatalf("看得见全部的人取没记包裹的决定：found = %v（%v），want 取得到", found, err)
	}
}
