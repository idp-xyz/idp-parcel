package postgres_test

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证「还要出面单的委托」与面单行上新加的几格。夹具是 tenant-1、customer-1 名下一份已接受的委托 request-1，
// 成员是 parcel-1 与 parcel-2。测试输入是合成数据，只记 `S`。

type unlabelledRig struct {
	pool         *pgxpool.Pool
	transactor   bentoapp.Transactor
	requests     *adapter.ShipmentRequests
	views        *adapter.ShipmentRequestViews
	transactions *adapter.LabelTransactions
	labels       *adapter.LabelTransactionViews
	manifests    *adapter.LabelManifests
	decisions    *adapter.ChannelSelectionDecisions
	registers    *adapter.ContinuedAttemptRegisters
}

func newUnlabelledRig(t *testing.T) unlabelledRig {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	rig := unlabelledRig{pool: pool, transactor: db.Transactor()}
	if rig.requests, err = adapter.NewShipmentRequests(db); err != nil {
		t.Fatal(err)
	}
	if rig.views, err = adapter.NewShipmentRequestViews(db); err != nil {
		t.Fatal(err)
	}
	if rig.transactions, err = adapter.NewLabelTransactions(db); err != nil {
		t.Fatal(err)
	}
	if rig.labels, err = adapter.NewLabelTransactionViews(db); err != nil {
		t.Fatal(err)
	}
	if rig.manifests, err = adapter.NewLabelManifests(db); err != nil {
		t.Fatal(err)
	}
	if rig.decisions, err = adapter.NewChannelSelectionDecisions(db); err != nil {
		t.Fatal(err)
	}
	if rig.registers, err = adapter.NewContinuedAttemptRegisters(db); err != nil {
		t.Fatal(err)
	}
	acceptedWithElementsChain(t, rig.requests, rig.transactor, "req-key-1", "request-1")
	return rig
}

func (rig unlabelledRig) exec(t *testing.T, statement string, args ...any) {
	t.Helper()
	if _, err := rig.pool.Exec(t.Context(), statement, args...); err != nil {
		t.Fatalf("备数：%v", err)
	}
}

func (rig unlabelledRig) save(t *testing.T, transaction domain.LabelTransaction) domain.LabelTransaction {
	t.Helper()
	mustWithinTransaction(t, rig.transactor, t.Context(), func(ctx context.Context) error {
		_, err := rig.transactions.Save(ctx, transaction)
		return err
	})
	saved, found, err := rig.transactions.FindByID(t.Context(), transaction.Tenant(), transaction.ID())
	if err != nil || !found {
		t.Fatalf("读回面单交易：found=%v err=%v", found, err)
	}
	return saved
}

// issued 落一笔已成功的交易，各件各给一个面单号 <交易>-<包裹>。
func (rig unlabelledRig) issued(t *testing.T, id string, at time.Time, parcels ...string) domain.LabelTransaction {
	t.Helper()
	submitted, err := establishedLabelTransactionFixtureAt(t, "tenant-1", id, at, parcels...).SubmitToChannel(at.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	results := make([]domain.LabelTransactionParcelResultSpec, 0, len(parcels))
	for _, parcel := range parcels {
		results = append(results, domain.LabelTransactionParcelResultSpec{
			Parcel: mustBuild(t, domain.NewDeclaredParcelID, parcel), Accepted: true,
			Identifier: mustBuild(t, domain.NewChannelParcelIdentifier, id+"-"+parcel),
		})
	}
	answered, err := submitted.RecordChannelResult(domain.RecordChannelResultSpec{
		Outcome: domain.LabelTransactionSucceeded, ParcelResults: results, ObservedAt: at.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	mustInsertLabelTransaction(t, rig.transactor, t.Context(), rig.transactions, answered)
	return answered
}

func (rig unlabelledRig) followUp(t *testing.T, id string, kind domain.FollowUpActionKind, at time.Time, parcels ...string) {
	t.Helper()
	transaction, found, err := rig.transactions.FindByID(t.Context(), psTenant(t, "tenant-1"), mustBuild(t, domain.NewLabelTransactionID, id))
	if err != nil || !found {
		t.Fatalf("读面单交易：found=%v err=%v", found, err)
	}
	spec := domain.FollowUpActionSpec{Kind: kind, Reason: mustBuild(t, domain.NewChannelResultReasonReference, "SYN-REASON"), OccurredAt: at}
	for _, parcel := range parcels {
		spec.Parcels = append(spec.Parcels, mustBuild(t, domain.NewDeclaredParcelID, parcel))
	}
	appended, err := transaction.AppendFollowUpAction(spec)
	if err != nil {
		t.Fatalf("追加后续动作：%v", err)
	}
	rig.save(t, appended)
}

// open 把一页写成 委托[包裹 上一笔交易:结果 上一次择优:结论,…]。
func (rig unlabelledRig) open(t *testing.T, scope domain.ShipmentReadScope, values url.Values) string {
	t.Helper()
	page, err := rig.views.ListUnlabelledShipments(t.Context(), scope, 10, pageQuery(t, ports.UnlabelledShipmentPages, values))
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != int64(len(page.Rows)) {
		t.Fatalf("总数 %d，本页 %d 行", page.Total, len(page.Rows))
	}
	shipments := make([]string, 0, len(page.Rows))
	for _, record := range page.Rows {
		parcels := make([]string, 0, len(record.Parcels))
		for _, parcel := range record.Parcels {
			text := parcel.Parcel.String()
			if last := parcel.LastTransaction; last != nil {
				text += " " + last.TransactionID.String() + ":" + last.State.String()
				for _, kind := range last.FollowUpKinds {
					text += "+" + kind.String()
				}
			}
			if last := parcel.LastSelection; last != nil {
				text += " " + last.DecisionID.String() + ":" + last.Conclusion.String()
			}
			if !parcel.StopRequestedAt.IsZero() {
				text += " 客户要停"
			}
			parcels = append(parcels, text)
		}
		shipments = append(shipments, record.ShipmentRequestID.String()+"["+strings.Join(parcels, ",")+"]")
	}
	return strings.Join(shipments, ";")
}

// Covers: 一件算不算「还要出」随它手上的面单、去向与终局走——已建立、已提交、说不清的都算在办；渠道没收、作废了、换掉了的又回到
// 要出；收寄后处置定成退运的不出、改成继续的又出；受控关闭的不出、重开了又出；取消的不出，有终局的不出，一件都不剩的票不列。
func TestAnUnlabelledShipmentFollowsItsParcelsLabelsAndWhereabouts(t *testing.T) {
	rig := newUnlabelledRig(t)
	ctx := t.Context()
	whole := wholeTenantScope(psTenant(t, "tenant-1"))
	expect := func(when, want string) {
		t.Helper()
		if got := rig.open(t, whole, url.Values{}); got != want {
			t.Fatalf("%s：\n got %s\nwant %s", when, got, want)
		}
	}
	expect("刚受理", "request-1[parcel-1,parcel-2]")

	established := establishedLabelTransactionFixtureAt(t, "tenant-1", "label-1", labelEstablishedAt, "parcel-1")
	mustInsertLabelTransaction(t, rig.transactor, ctx, rig.transactions, established)
	expect("建立了还没提交", "request-1[parcel-2]")
	current, _, err := rig.transactions.FindByID(ctx, established.Tenant(), established.ID())
	if err != nil {
		t.Fatal(err)
	}
	submitted, err := current.SubmitToChannel(labelEstablishedAt.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	submitted = rig.save(t, submitted)
	expect("已提交渠道", "request-1[parcel-2]")
	uncertain, err := submitted.MarkResultUncertain()
	if err != nil {
		t.Fatal(err)
	}
	uncertain = rig.save(t, uncertain)
	expect("说不清收没收", "request-1[parcel-2]")
	failed, err := uncertain.RecordChannelResult(domain.RecordChannelResultSpec{
		Outcome: domain.LabelTransactionFailed,
		ParcelResults: []domain.LabelTransactionParcelResultSpec{{
			Parcel: mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"), Reason: mustBuild(t, domain.NewChannelResultReasonReference, "SYN-ADDRESS"),
		}},
		ObservedAt: labelEstablishedAt.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	rig.save(t, failed)
	expect("渠道没收", "request-1[parcel-1 label-1:FAILED,parcel-2]")

	rig.issued(t, "label-2", labelEstablishedAt.Add(time.Hour), "parcel-1", "parcel-2")
	expect("两件都有面单", "")
	rig.followUp(t, "label-2", domain.ChannelRefundAction, labelEstablishedAt.Add(63*time.Minute), "parcel-1")
	expect("只退了款，面单还在", "")
	rig.followUp(t, "label-2", domain.ChannelVoidAction, labelEstablishedAt.Add(64*time.Minute), "parcel-1")
	expect("作废一件", "request-1[parcel-1 label-2:SUCCEEDED+CHANNEL_REFUND+CHANNEL_VOID]")
	rig.followUp(t, "label-2", domain.ChannelReplacementAction, labelEstablishedAt.Add(65*time.Minute))
	expect("整笔换单", "request-1[parcel-1 label-2:SUCCEEDED+CHANNEL_REFUND+CHANNEL_VOID+REPLACEMENT,parcel-2 label-2:SUCCEEDED+REPLACEMENT]")

	dispose := func(version int, direction string) {
		t.Helper()
		var supersedes any
		if version > 1 {
			supersedes = version - 1
		}
		rig.exec(t, `INSERT INTO parcel_shipment.post_intake_disposition_decision
		      (tenant_id, parcel_id, version, supersedes_version, direction, source, responsibility_start, decided_by, decision_basis, decided_at)
		      VALUES ('tenant-1', 'parcel-1', $1, $2, $3, 'OPERATOR_INITIATED', 'INTAKEV-1', 'SYN-DECIDER', 'SYN-BASIS', $4)`,
			version, supersedes, direction, labelEstablishedAt.Add(time.Duration(version)*time.Hour))
	}
	only2 := "request-1[parcel-2 label-2:SUCCEEDED+REPLACEMENT]"
	for version, direction := range []string{"RETURN", "INTERCEPT", "TERMINATE_SERVICE"} {
		dispose(version+1, direction)
		expect("处置定成 "+direction, only2)
	}
	dispose(4, "CONTINUE")
	both := "request-1[parcel-1 label-2:SUCCEEDED+CHANNEL_REFUND+CHANNEL_VOID+REPLACEMENT,parcel-2 label-2:SUCCEEDED+REPLACEMENT]"
	expect("处置改成继续", both)

	closed, err := openRegisterFixture(t, "tenant-1", "parcel-1").Append(closureDecisionFixture(t, "decision-1", continuedAttemptDecidedAt), false)
	if err != nil {
		t.Fatal(err)
	}
	mustInsertRegister(t, rig.transactor, ctx, rig.registers, closed)
	expect("继续尝试受控关闭", only2)
	stored, _, err := rig.registers.FindByParcel(ctx, closed.Tenant(), closed.Parcel())
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := stored.Append(reopeningDecisionFixture(t, "decision-2", "decision-1", continuedAttemptDecidedAt.Add(time.Hour)), false)
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		_, err := rig.registers.Save(txCtx, reopened)
		return err
	})
	expect("重开", both)

	rig.exec(t, `INSERT INTO parcel_shipment.parcel_cancellation
	      (tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref, requested_at, decided_at)
	      VALUES ('tenant-1', 'cancel-1', 'parcel-1', 'digest-c', 'PARCEL_CANCELLED', 'CAN-1', 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON', now(), now())`)
	expect("取消一件", only2)
	rig.exec(t, `INSERT INTO parcel_shipment.final_outcome
	      (tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current,
	       final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, refusal_basis, adopted_at)
	      VALUES ('tenant-1', 'parcel-2', 'EFFECTIVE_DELIVERY', 'ORV-1', 'digest-1', true, true,
	              'FIN-0001', 'SYN-FINAL-DELIVERY', 'rule-v1', 'decision-1', 'evidence-1', now(), NULL, now())`)
	expect("一件都不剩", "")
}

// Covers: 还没接受的委托不列；按客户账户与服务产品收窄，没报产品的用「*」要；q 认委托号与来源请求键；看不见这个客户的人与别的租户
// 得不到；行上带目的地、受理时刻、最近一次择优与客户要停的时刻。
func TestUnlabelledShipmentsAreNarrowedAndCarryWhatStoppedThem(t *testing.T) {
	rig := newUnlabelledRig(t)
	ctx := t.Context()
	mustInsert(t, rig.transactor, ctx, rig.requests,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "req-key-2", "request-2", submittedAtFixture.Add(time.Hour)))
	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	for index, id := range []string{"tie-old", "tie-new"} {
		mustAppendDecision(t, rig.transactor, ctx, rig.decisions, decisionFixtureFor(t, id, "tenant-1", subject, "parcel-1",
			selectionDecidedAt.Add(time.Duration(index)*time.Hour),
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", "10.00", "")))
	}
	rig.exec(t, `INSERT INTO parcel_shipment.parcel_cancellation
	      (tenant_id, request_key, parcel_id, content_digest, kind, requester_ref, authority_ref, reason_ref, requested_at,
	       crossed_intake_version, decided_at)
	      VALUES ('tenant-1', 'stop-1', 'parcel-2', 'digest-c', 'DISPOSITION_PENDING', 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON', now(),
	              'INTAKEV-1', now())`)

	whole := wholeTenantScope(psTenant(t, "tenant-1"))
	listed := "request-1[parcel-1 tie-new:TIED,parcel-2 客户要停]"
	page, err := rig.views.ListUnlabelledShipments(ctx, whole, 10, firstPage(t, ports.UnlabelledShipmentPages))
	if err != nil || len(page.Rows) != 1 {
		t.Fatalf("取一页：%d 行（%v）", len(page.Rows), err)
	}
	row := page.Rows[0]
	if row.DestinationPostalCode != "SYN-100115" || row.DestinationCountry != "SYN-CC" || row.AcceptedAt.IsZero() || row.DeclaredParcelCount != 2 {
		t.Fatalf("行上的几格：%+v", row)
	}
	product := row.ServiceProduct
	if product == "" {
		product = ports.UndeclaredServiceProduct
	}
	for name, probe := range map[string]struct {
		scope  domain.ShipmentReadScope
		values url.Values
		want   string
	}{
		"全部":       {whole, url.Values{}, listed},
		"这个客户":     {whole, url.Values{"customerAccountId": {"customer-1"}}, listed},
		"别的客户账户":   {whole, url.Values{"customerAccountId": {"customer-2"}}, ""},
		"这个产品":     {whole, url.Values{"serviceProduct": {"SYN-OTHER", product}}, listed},
		"别的产品":     {whole, url.Values{"serviceProduct": {"SYN-OTHER"}}, ""},
		"按委托号搜":    {whole, url.Values{"q": {"REQUEST-1"}}, listed},
		"搜不到":      {whole, url.Values{"q": {"SYN-NOWHERE"}}, ""},
		"看得见这个客户":  {seeingCustomers(t, "tenant-1", "customer-1"), url.Values{"q": {"request-1"}}, listed},
		"只看得见别的客户": {seeingCustomers(t, "tenant-1", "customer-2"), url.Values{}, ""},
		"一个都没授":    {seeingCustomers(t, "tenant-1"), url.Values{}, ""},
		"别的租户":     {wholeTenantScope(psTenant(t, "tenant-2")), url.Values{}, ""},
	} {
		if got := rig.open(t, probe.scope, probe.values); got != probe.want {
			t.Errorf("%s：\n got %s\nwant %s", name, got, probe.want)
		}
	}

	rig.exec(t, `UPDATE parcel_shipment.shipment_request SET snapshot = snapshot #- '{currentVersion,requestedProduct}'`)
	if got := rig.open(t, whole, url.Values{"serviceProduct": {ports.UndeclaredServiceProduct}}); got != listed {
		t.Errorf("没报产品的：%s", got)
	}
}

// Covers: 面单行说得出这一件在哪一票、谁家的，也说得出它列在哪张交接清单上、还能不能列；q 认委托号；manifestable 与逐行那一格同一
// 口径——清单被拒绝的重新能列，作废的、已有终局的不能；channelAccount 按渠道账号收窄。
func TestALabelRowNamesItsShipmentAndItsManifest(t *testing.T) {
	rig := newUnlabelledRig(t)
	ctx := t.Context()
	rig.issued(t, "label-own", labelEstablishedAt, "parcel-1", "parcel-2")
	rig.issued(t, "label-nobody", labelEstablishedAt.Add(time.Hour), "parcel-of-nobody")
	whole := wholeTenantScope(psTenant(t, "tenant-1"))
	rows := func(values url.Values) string {
		t.Helper()
		page, err := rig.labels.ListLabelTransactions(ctx, whole, 10, pageQuery(t, ports.LabelTransactionPages, values))
		if err != nil {
			t.Fatal(err)
		}
		parts := []string{}
		for _, record := range page.Rows {
			for _, parcel := range record.Parcels {
				text := parcel.Parcel.String() + "@"
				if parcel.HasShipment {
					text += parcel.Shipment.ShipmentRequestID.String() + "/" + parcel.Shipment.CustomerAccountID.String()
				}
				if parcel.Manifest != "" {
					text += " 在 " + parcel.Manifest
				}
				if parcel.Manifestable {
					text += " 能列"
				}
				parts = append(parts, text)
			}
		}
		return strings.Join(parts, ",")
	}
	expect := func(when string, values url.Values, want string) {
		t.Helper()
		if got := rows(values); got != want {
			t.Fatalf("%s：\n got %s\nwant %s", when, got, want)
		}
	}
	free := url.Values{"manifestable": {"true"}}
	expect("都没列过", url.Values{}, "parcel-of-nobody@ 能列,parcel-1@request-1/customer-1 能列,parcel-2@request-1/customer-1 能列")
	expect("按委托号搜", url.Values{"q": {"request-1"}}, "parcel-1@request-1/customer-1 能列,parcel-2@request-1/customer-1 能列")
	expect("这个账号", url.Values{"channelAccount": {"channel-account-1"}, "q": {"label-nobody"}}, "parcel-of-nobody@ 能列")
	expect("别的账号", url.Values{"channelAccount": {"channel-account-2"}}, "")

	manifest := establishedManifest(t, "tenant-1", "manifest-1", labelEstablishedAt.Add(2*time.Hour),
		manifestEntry(t, "label-own", "parcel-1", "label-own-parcel-1"), manifestEntry(t, "label-own", "parcel-2", "label-own-parcel-2"))
	mustInsertManifest(t, rig.manifests, rig.transactor, manifest)
	expect("列上了", url.Values{"q": {"request-1"}}, "parcel-1@request-1/customer-1 在 manifest-1,parcel-2@request-1/customer-1 在 manifest-1")
	expect("还能列的", free, "parcel-of-nobody@ 能列")

	submitted, err := manifest.SubmitToChannel(labelEstablishedAt.Add(121 * time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if !mustSaveManifest(t, rig.manifests, rig.transactor, submitted, domain.LabelManifestEstablished) {
		t.Fatal("发往渠道那一步没存上")
	}
	rejected, err := submitted.Reject("SYN-REJECTED", "SYN-OPERATOR", "SYN-RECEIPT", labelEstablishedAt.Add(122*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if !mustSaveManifest(t, rig.manifests, rig.transactor, rejected, domain.LabelManifestSubmittedToChannel) {
		t.Fatal("拒绝那一步没存上")
	}
	expect("清单被拒绝了又能列", url.Values{"q": {"request-1"}}, "parcel-1@request-1/customer-1 能列,parcel-2@request-1/customer-1 能列")

	rig.followUp(t, "label-own", domain.ChannelVoidAction, labelEstablishedAt.Add(3*time.Hour), "parcel-1")
	rig.exec(t, `INSERT INTO parcel_shipment.final_outcome
	      (tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current,
	       final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, refusal_basis, adopted_at)
	      VALUES ('tenant-1', 'parcel-2', 'EFFECTIVE_DELIVERY', 'ORV-1', 'digest-1', true, true,
	              'FIN-0001', 'SYN-FINAL-DELIVERY', 'rule-v1', 'decision-1', 'evidence-1', now(), NULL, now())`)
	expect("作废的与已签收的都不能列", url.Values{"q": {"request-1"}}, "parcel-1@request-1/customer-1,parcel-2@request-1/customer-1")
	expect("一件都不能列的交易不在还能列里", free, "parcel-of-nobody@ 能列")
}

// Covers: 按包裹列它比过的各次择优——不论结论、最近的在前、按 limit 截断；看不见这个客户的人与没比过的同答空。
func TestChannelSelectionsOfAParcelAreListedNewestFirst(t *testing.T) {
	rig := newUnlabelledRig(t)
	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	for index, decision := range []struct {
		id, parcel, other string
	}{{"csd-tied", "parcel-1", "10.00"}, {"csd-selected", "parcel-1", "12.00"}, {"csd-other", "parcel-2", "12.00"}} {
		mustAppendDecision(t, rig.transactor, t.Context(), rig.decisions, decisionFixtureFor(t, decision.id, "tenant-1", subject, decision.parcel,
			selectionDecidedAt.Add(time.Duration(index)*time.Hour),
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", decision.other, "")))
	}
	whole := wholeTenantScope(psTenant(t, "tenant-1"))
	for name, probe := range map[string]struct {
		scope  domain.ShipmentReadScope
		parcel string
		limit  int
		want   string
	}{
		"最近的在前":  {whole, "parcel-1", 10, "csd-selected,csd-tied"},
		"按条数截断":  {whole, "parcel-1", 1, "csd-selected"},
		"没比过的":   {whole, "parcel-9", 10, ""},
		"看得见的客户": {seeingCustomers(t, "tenant-1", "customer-1"), "parcel-1", 10, "csd-selected,csd-tied"},
		"看不见的客户": {seeingCustomers(t, "tenant-1", "customer-2"), "parcel-1", 10, ""},
	} {
		found, err := rig.decisions.ListChannelSelectionDecisionsOfParcel(t.Context(), probe.scope, mustBuild(t, domain.NewDeclaredParcelID, probe.parcel), probe.limit)
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		if got := strings.Join(ids(found), ","); got != probe.want {
			t.Errorf("%s：%s，应为 %s", name, got, probe.want)
		}
	}
	if _, err := rig.decisions.ListChannelSelectionDecisionsOfParcel(t.Context(), whole, mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"), 0); err == nil {
		t.Fatal("limit 非正没有报错")
	}
}

// Covers: 客户改过收件地址以后，要出面单那一行的去处跟着采用的那一版走——与买面单用的是同一处；清空了的答空，不退回接单时的旧地址。
func TestAnUnlabelledShipmentGoesWhereTheAdoptedAddressSays(t *testing.T) {
	rig := newUnlabelledRig(t)
	acceptedWithElementsChain(t, rig.requests, rig.transactor, "req-key-moved", "request-moved",
		storedContentLink{"dp-v1", "", domain.SupplementIntent, "SYN-200095"})
	page, err := rig.views.ListUnlabelledShipments(t.Context(), wholeTenantScope(psTenant(t, "tenant-1")), 10,
		pageQuery(t, ports.UnlabelledShipmentPages, url.Values{"sort": {"shipmentRequestId"}}))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, row := range page.Rows {
		got[row.ShipmentRequestID.String()] = row.DestinationPostalCode
	}
	if got["request-1"] != "SYN-100115" || got["request-moved"] != "SYN-200095" {
		t.Fatalf("去处：%v", got)
	}
}

// Covers: 一笔面单跨两个客户时，只看得见其中一个的人拿另一家的包裹号、面单号、单据号、委托号、客户单号来搜，与搜不到同答；自己那
// 几件的照样搜得到。manifestable 也只按看得见的件判。看得见两家的都搜得到。
func TestSearchingLabelsDoesNotTellOneCustomersNumbersToAnother(t *testing.T) {
	rig := newUnlabelledRig(t)
	rig.exec(t, `INSERT INTO parcel_shipment.shipment_request
	      (tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
	       saved_at, current_submission_version_id, declared_parcel_ids, task_waiting_on, document_number, document_number_absence)
	      SELECT tenant_id, 'customer-2', source, 'KEY-B', 'request-b', revision, state, snapshot, submitted_at,
	             saved_at, current_submission_version_id, ARRAY['parcel-b'], task_waiting_on, 'DOC-B-777', NULL
	        FROM parcel_shipment.shipment_request WHERE shipment_request_id = 'request-1'`)
	rig.issued(t, "label-shared", labelEstablishedAt, "parcel-1", "parcel-b")
	rig.followUp(t, "label-shared", domain.ChannelVoidAction, labelEstablishedAt.Add(time.Hour), "parcel-1")

	parcels := func(scope domain.ShipmentReadScope, values url.Values) string {
		t.Helper()
		page, err := rig.labels.ListLabelTransactions(t.Context(), scope, 10, pageQuery(t, ports.LabelTransactionPages, values))
		if err != nil {
			t.Fatal(err)
		}
		var seen []string
		for _, record := range page.Rows {
			for _, parcel := range record.Parcels {
				seen = append(seen, parcel.Parcel.String())
			}
		}
		if (page.Total == 0) != (len(seen) == 0) {
			t.Fatalf("总数 %d，看得见的件 %v", page.Total, seen)
		}
		return strings.Join(seen, ",")
	}
	mine, both := seeingCustomers(t, "tenant-1", "customer-1"), seeingCustomers(t, "tenant-1", "customer-1", "customer-2")
	for _, theirs := range []string{"parcel-b", "label-shared-parcel-b", "DOC-B-777", "request-b", "KEY-B"} {
		if got := parcels(mine, url.Values{"q": {theirs}}); got != "" {
			t.Errorf("拿别家的 %s 搜到了 %s", theirs, got)
		}
		if got := parcels(both, url.Values{"q": {theirs}}); got != "parcel-1,parcel-b" {
			t.Errorf("两家都看得见，拿 %s 搜到 %q", theirs, got)
		}
	}
	for _, own := range []string{"parcel-1", "label-shared-parcel-1", "request-1", "label-shared"} {
		if got := parcels(mine, url.Values{"q": {own}}); got != "parcel-1" {
			t.Errorf("拿自己的 %s 搜到 %q", own, got)
		}
	}
	if got := parcels(mine, url.Values{"manifestable": {"true"}}); got != "" {
		t.Errorf("自己那件已作废，还答能列：%s", got)
	}
	if got := parcels(both, url.Values{"manifestable": {"true"}}); got != "parcel-1,parcel-b" {
		t.Errorf("两家都看得见时：%q", got)
	}
}
