package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
)

// 本文件钉「面单逐件结果受理 → 渠道签发的号登成外部承运凭证」在生产装配上：真库、真派发器。面单交易经 parcel-shipment 的
// 仓储落库（渠道包裹件号关联随它同笔形成），那封判断意图信封由 parcel-shipment 自己的 Outbox 交接写出——消费方认的事件
// 类型与载荷形状因此对着真的写出方验，不是对着测试自己拼的信封。合成值只记 S。

const (
	issuedCredentialTenant  = "SYN-TENANT-LBL"
	issuedCredentialChannel = "SYN-PARTY-CHANNEL"
)

type issuedCredentialRig struct {
	db           *bentopg.DB
	transactions *pspostgres.LabelTransactions
	handoff      *pspostgres.OutboxLabelTransactionJudgmentHandoff
}

func newIssuedCredentialRig(t *testing.T, db *bentopg.DB, store *outbox.Store) issuedCredentialRig {
	t.Helper()
	transactions, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := pspostgres.NewOutboxLabelTransactionJudgmentHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatal(err)
	}
	return issuedCredentialRig{db: db, transactions: transactions, handoff: handoff}
}

func (rig issuedCredentialRig) reload(t *testing.T, transactionID string) psdomain.LabelTransaction {
	t.Helper()
	found, exists, err := rig.transactions.FindByID(t.Context(),
		mustPS(t, psdomain.NewTenantID, issuedCredentialTenant), mustPS(t, psdomain.NewLabelTransactionID, transactionID))
	if err != nil || !exists {
		t.Fatalf("读回 %s：exists = %v, err = %v", transactionID, exists, err)
	}
	return found
}

// saveAndRing 保存交易并照写侧（psapplication 面单交易编排的 judgmentBeat）的做法，在同一笔事务里按覆盖包裹逐件交出
// 判断意图。
func (rig issuedCredentialRig) saveAndRing(t *testing.T, transaction psdomain.LabelTransaction, beat psports.LabelTransactionBeat, occurredAt time.Time) {
	t.Helper()
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		saved, err := rig.transactions.Save(txCtx, transaction)
		if err != nil {
			return err
		}
		if saved.Outcome != psports.LabelTransactionSaved {
			t.Fatalf("保存结果 = %s", saved.Outcome)
		}
		if beat == psports.LabelTransactionBeatInvalid {
			return nil
		}
		for _, parcel := range transaction.CoveredParcels() {
			if err := rig.handoff.HandOffLabelTransactionJudgment(txCtx, psports.LabelTransactionJudgmentIntent{
				Tenant: transaction.Tenant(), TransactionID: transaction.ID(), Parcel: parcel,
				Revision: saved.Revision, Beat: beat, OccurredAt: occurredAt,
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

// settle 建立一笔面单交易并记下各件都受理的结果；issued 逐件给（包裹，渠道签发的号）。ring 为假时结果落库而不交出判断
// 意图。
func (rig issuedCredentialRig) settle(t *testing.T, transactionID string, observedAt time.Time, ring bool, issued ...[2]string) {
	t.Helper()
	var covered []psdomain.DeclaredParcelID
	var results []psdomain.LabelTransactionParcelResultSpec
	for _, pair := range issued {
		id := mustPS(t, psdomain.NewDeclaredParcelID, pair[0])
		covered = append(covered, id)
		results = append(results, psdomain.LabelTransactionParcelResultSpec{
			Parcel: id, Accepted: true, Identifier: mustPS(t, psdomain.NewChannelParcelIdentifier, pair[1]),
		})
	}
	established, err := psdomain.EstablishLabelTransaction(psdomain.EstablishLabelTransactionSpec{
		Tenant:                 mustPS(t, psdomain.NewTenantID, issuedCredentialTenant),
		ID:                     mustPS(t, psdomain.NewLabelTransactionID, transactionID),
		CoveredParcels:         covered,
		ChannelAccount:         mustPS(t, psdomain.NewChannelAccountReference, "SYN-CHANNEL-ACCOUNT"),
		AccountHolder:          mustPS(t, psdomain.NewChannelAccountHolderReference, "SYN-PARTY-HOLDER"),
		ServiceProvider:        mustPS(t, psdomain.NewChannelServiceProviderReference, issuedCredentialChannel),
		SettlementCounterparty: mustPS(t, psdomain.NewSettlementCounterpartyReference, "SYN-PARTY-SETTLEMENT"),
		Contract:               mustPS(t, psdomain.NewChannelContractReference, "SYN-CONTRACT"),
		Rate:                   mustPS(t, psdomain.NewChannelRateReference, "SYN-RATE"),
		ResponsibilityBasis:    mustPS(t, psdomain.NewResponsibilityBasisSnapshotReference, "SYN-BASIS"),
		EstablishedAt:          observedAt.Add(-2 * time.Minute),
	})
	if err != nil {
		t.Fatalf("建立面单交易：%v", err)
	}
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := rig.transactions.Insert(txCtx, established)
		return err
	})
	submitted, err := rig.reload(t, transactionID).SubmitToChannel(observedAt.Add(-time.Minute))
	if err != nil {
		t.Fatalf("提交渠道：%v", err)
	}
	rig.saveAndRing(t, submitted, psports.LabelTransactionBeatInvalid, observedAt)
	recorded, err := rig.reload(t, transactionID).RecordChannelResult(psdomain.RecordChannelResultSpec{
		Outcome: psdomain.LabelTransactionSucceeded, ParcelResults: results, ObservedAt: observedAt,
	})
	if err != nil {
		t.Fatalf("记录渠道结果：%v", err)
	}
	beat := psports.LabelTransactionBeatInvalid
	if ring {
		beat = psports.LabelTransactionResultRecorded
	}
	rig.saveAndRing(t, recorded, beat, observedAt)
}

// credentialStanding 读一个号在凭证登记册上的当前版（没有后继版本回指的那一版）：指着谁、谁分配的、此刻哪一格。
func credentialStanding(t *testing.T, db *bentopg.DB, credential string) (object, assigner, standing string) {
	t.Helper()
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	err = querier.QueryRow(t.Context(),
		`SELECT current.identified_ref, current.assigner_ref, current.standing
		   FROM transport_fulfillment.external_carrier_credential AS current
		  WHERE current.tenant_id = $1 AND current.credential_ref = $2 AND current.identified_kind = 'CARRIED_OBJECT'
		    AND NOT EXISTS (SELECT 1 FROM transport_fulfillment.external_carrier_credential AS later
		                     WHERE later.tenant_id = current.tenant_id AND later.credential_ref = current.credential_ref
		                       AND later.supersedes_version = current.version)`,
		issuedCredentialTenant, credential).Scan(&object, &assigner, &standing)
	if err != nil {
		t.Fatalf("凭证 %s 不在册：%v", credential, err)
	}
	return object, assigner, standing
}

// Covers: dox/contexts/transport-fulfillment.md「轨迹事实、单证、监管处置」——面单逐件结果一受理，渠道签发的号在下一拍就登成
// 指向那件包裹的外部承运凭证（分配方是渠道服务方），不用人逐份登；一件在渠道上作废，它那一份凭证落已作废，同一笔交易上的
// 另一件不动。消费方认的事件类型与 parcel-shipment 写出的同字面。
//
// 作废那一格用另一笔交易上的另两件来证，并且只交出作废那一拍：同一件包裹先后两拍排在一条分区上，本用例的包裹没有委托，
// parcel-shipment 自己的面单服务终局判断对头一拍停在未决，后一拍要等它重投耗尽才轮得到。凭证先适用、后随号作废的那条
// 先后由 TestACredentialFollowsItsNumberIntoRevocationOrSupersession 证。
func TestAnAcceptedLabelResultRegistersTheChannelNumberAsACarrierCredential(t *testing.T) {
	if string(tfinbox.LabelTransactionBeatEventType) != string(psinbox.LabelTransactionJudgmentDueEventType) {
		t.Fatalf("TF 消费者认 %q，PS 写出 %q", tfinbox.LabelTransactionBeatEventType, psinbox.LabelTransactionJudgmentDueEventType)
	}
	beat, db, store := wiredBeat(t)
	rig := newIssuedCredentialRig(t, db, store)
	observedAt := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)

	rig.settle(t, "SYN-LBL-1", observedAt, true,
		[2]string{"SYN-PARCEL-LBL-1", "9400100000000000000011"}, [2]string{"SYN-PARCEL-LBL-2", "9400100000000000000012"})

	rig.settle(t, "SYN-LBL-2", observedAt, false,
		[2]string{"SYN-PARCEL-LBL-3", "9400100000000000000013"}, [2]string{"SYN-PARCEL-LBL-4", "9400100000000000000014"})
	voidedAt := observedAt.Add(10 * time.Minute)
	voided, err := rig.reload(t, "SYN-LBL-2").AppendFollowUpAction(psdomain.FollowUpActionSpec{
		Kind:    psdomain.ChannelVoidAction,
		Parcels: []psdomain.DeclaredParcelID{mustPS(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-LBL-3")},
		Reason:  mustPS(t, psdomain.NewChannelResultReasonReference, "SYN-REASON"), OccurredAt: voidedAt,
	})
	if err != nil {
		t.Fatalf("渠道作废：%v", err)
	}
	rig.saveAndRing(t, voided, psports.LabelTransactionFollowUpAppended, voidedAt)

	// 包裹没有委托，parcel-shipment 那一路停在未决、那几封不定稿；各路的失败只记在信封上，不经这一拍的 error 交回，
	// 本路各记各的 inbox 账，不受它牵连。
	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("这一拍：%v", err)
	}

	for number, want := range map[string][2]string{
		"9400100000000000000011": {"SYN-PARCEL-LBL-1", "APPLICABLE"},
		"9400100000000000000012": {"SYN-PARCEL-LBL-2", "APPLICABLE"},
		"9400100000000000000013": {"SYN-PARCEL-LBL-3", "REVOKED"},
		"9400100000000000000014": {"SYN-PARCEL-LBL-4", "APPLICABLE"},
	} {
		if object, assigner, standing := credentialStanding(t, db, number); object != want[0] || assigner != issuedCredentialChannel || standing != want[1] {
			t.Fatalf("凭证 %s = %s / %s / %s，want %s / %s / %s", number, object, assigner, standing, want[0], issuedCredentialChannel, want[1])
		}
	}
	if versions := countRows(t, db, `SELECT count(*) FROM transport_fulfillment.external_carrier_credential WHERE tenant_id = $1`, issuedCredentialTenant); versions != 5 {
		t.Fatalf("登记册 %d 版，want 5（四份首版加一份作废）", versions)
	}
	if consumed := countRows(t, db, `SELECT count(*) FROM bento.inbox WHERE consumer = $1`, tfinbox.AdoptIssuedCredentialsConsumerName); consumed != 4 {
		t.Fatalf("本路的 inbox 记了 %d 笔，want 4（四件各一封）", consumed)
	}
}
