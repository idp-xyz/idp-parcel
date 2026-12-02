package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件钉外部承运轨迹的拉取节拍在生产装配上：真库、真派发器、随产品发布的 USPS 适配器，对端是回环上一只照 USPS APIs v3
// 公开形状写的合成替身（证据只记 S）。凭据值经运行环境里端点指名的那个变量给。

const (
	trackingPullTenant     = "SYN-TENANT-TRK"
	trackingPullCredential = "9400100000000000000001"
	trackingPullVariable   = "IDP_PARCEL_TRACKING_SYN_TENANT_TRK__USPS"
)

// syntheticTrackingPeer 是合成对端：令牌口与轨迹口，记下轨迹口被问了几次。
type syntheticTrackingPeer struct {
	trackingCalls atomic.Int32
	body          atomic.Value
}

func newSyntheticTrackingPeer(t *testing.T) (*syntheticTrackingPeer, string) {
	t.Helper()
	peer := &syntheticTrackingPeer{}
	peer.body.Store(`{"trackingNumber":"9400100000000000000001","trackingEvents":[
	 {"eventType":"Arrived at Post Office","eventCode":"07","GMTTimestamp":"2026-12-01T12:10:00Z","eventZIP":"73301"},
	 {"eventType":"Shipping Label Created, USPS Awaiting Item","eventCode":"GX","GMTTimestamp":"2026-11-29T15:00:00Z","eventZIP":"90745"}]}`)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"access_token":"SYN-TOKEN","expires_in":3600}`))
	})
	mux.HandleFunc("GET /tracking/v3/tracking/{number}", func(w http.ResponseWriter, r *http.Request) {
		peer.trackingCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" || r.PathValue("number") != trackingPullCredential {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(peer.body.Load().(string)))
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return peer, server.URL
}

// seedTrackingPull 登一份外部承运凭证（一小时前起适用，指向一件包裹）与一个 USPS 轨迹源端点。
func seedTrackingPull(t *testing.T, db *bentopg.DB, address string) {
	t.Helper()
	tenant := mustTF(t, tfdomain.NewTenantID, trackingPullTenant)
	identifies, err := tfdomain.NewIdentifiedObject(tfdomain.IdentifiesCarriedObject, "SYN-PARCEL-TRK-1")
	if err != nil {
		t.Fatal(err)
	}
	from := time.Now().UTC().Add(-time.Hour)
	applicability, err := tfdomain.NewCredentialApplicability(from, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	spec := tfdomain.ExternalCarrierCredentialSpec{
		TenantID:   tenant,
		Credential: mustTF(t, tfdomain.NewExternalCarrierCredentialReference, trackingPullCredential),
		Version:    mustTF(t, tfdomain.NewExternalCarrierCredentialVersion, "SYN-ECV-000000000001"),
		Assigner:   mustTF(t, tfdomain.NewCredentialAssignerReference, "SYN-PARTY-USPS"),
		Identifies: identifies, Applicability: applicability,
	}
	credential, err := tfdomain.RegisterExternalCarrierCredential(spec)
	if err != nil {
		t.Fatal(err)
	}
	credentials, err := tfpostgres.NewExternalCarrierCredentials(db, systemClock{})
	if err != nil {
		t.Fatal(err)
	}
	endpoint, err := tfdomain.NewTrackingSourceEndpoint(tfdomain.TrackingSourceEndpointSpec{
		Tenant: tenant, Source: mustTF(t, tfdomain.NewTrackingSourceReference, "SYN-USPS"),
		Kind: mustTF(t, tfdomain.NewTrackingSourceKind, "USPS"), Endpoint: address, CredentialVar: trackingPullVariable,
		Timeout: 5 * time.Second, Assigner: spec.Assigner,
		PullInterval: 30 * time.Minute, PullWindow: 14 * 24 * time.Hour, MaxSubjectsPerBeat: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	pulls, err := tfpostgres.NewTrackingPulls(db)
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		if _, err := credentials.Save(txCtx, tfports.ExternalCarrierCredentialRecord{
			Key:        tfports.ExternalCarrierCredentialKey{TenantID: tenant, Credential: spec.Credential, Version: spec.Version},
			Credential: credential, RecordedAt: from,
		}); err != nil {
			return err
		}
		_, err := pulls.Register(txCtx, endpoint, from)
		return err
	})
}

// wiredTrackingPull 交回生产装配里的两拍：派发那一拍，与进程另起循环跑的拉取那一拍。
func wiredTrackingPull(t *testing.T) (dispatching, pulling Beat, db *bentopg.DB) {
	t.Helper()
	beat, db, _ := wiredBeat(t)
	beside, has := beat.(besideDispatch)
	if !has {
		t.Fatal("生产装配交回的那一拍没有带旁拍")
	}
	pulling, found := beside.SideBeats()["tracking pull"]
	if !found {
		t.Fatal("旁拍里没有轨迹拉取")
	}
	return beat, pulling, db
}

// Covers: dox/contexts/transport-fulfillment.md「轨迹事实、单证、监管处置」——拉取节拍。登了凭证与轨迹源端点之后，派发那一拍
// 不碰对端（拉取在自己的循环里，对端不答时不拖住事件派发）；拉取一拍就把对端交回的每条事件认领成事实（凭证解析到那件
// 包裹，没登有效时间规则，停在待判断），并记一笔问过；拉取间隔之内的下一拍不再问对端；满了间隔再问，对端把旧事件连同
// 一条新事件一起交回，只有新的那条多成一条事实。
func TestTheTrackingPullBeatAdoptsEachCarrierEventOnce(t *testing.T) {
	peer, address := newSyntheticTrackingPeer(t)
	t.Setenv(trackingPullVariable, "SYN-CLIENT:SYN-SECRET")
	dispatching, beat, db := wiredTrackingPull(t)
	seedTrackingPull(t, db, address)
	const facts = `SELECT count(*) FROM transport_fulfillment.external_carrier_tracking_fact WHERE tenant_id = $1 AND object_ref = 'SYN-PARCEL-TRK-1'`

	if _, err := dispatching.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("派发那一拍：%v", err)
	}
	if peer.trackingCalls.Load() != 0 {
		t.Fatalf("派发那一拍问了对端 %d 次：拉取不该挂在它上面", peer.trackingCalls.Load())
	}
	adopted, err := beat.DispatchOnce(t.Context())
	if err != nil || adopted != 2 {
		t.Fatalf("拉取那一拍新成 %d 条事实：%v，want 2", adopted, err)
	}
	if n := countRows(t, db, facts, trackingPullTenant); n != 2 || peer.trackingCalls.Load() != 1 {
		t.Fatalf("一拍之后 %d 条事实、对端被问 %d 次，want 2 / 1", n, peer.trackingCalls.Load())
	}
	if n := countRows(t, db, `SELECT count(*) FROM transport_fulfillment.tracking_pull
		 WHERE tenant_id = $1 AND source_ref = 'SYN-USPS' AND credential_ref = $2 AND disposition = 'ACCEPTED' AND materials = 2`,
		trackingPullTenant, trackingPullCredential); n != 1 {
		t.Fatalf("拉取册上没有这一笔问过（%d 行）", n)
	}

	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("间隔之内的下一拍：%v", err)
	}
	if peer.trackingCalls.Load() != 1 {
		t.Fatalf("拉取间隔之内又问了对端：%d 次", peer.trackingCalls.Load())
	}

	// 把上一次问过的时刻拨回一小时，等于过了一个拉取间隔；对端此时多了一条妥投。
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, `UPDATE transport_fulfillment.tracking_pull SET pulled_at = pulled_at - interval '1 hour' WHERE tenant_id = $1`, trackingPullTenant)
		return err
	})
	peer.body.Store(`{"trackingNumber":"9400100000000000000001","trackingEvents":[
	 {"eventType":"Delivered, In/At Mailbox","eventCode":"01","GMTTimestamp":"2026-12-01T20:05:00Z","eventZIP":"73301"},
	 {"eventType":"Arrived at Post Office","eventCode":"07","GMTTimestamp":"2026-12-01T12:10:00Z","eventZIP":"73301"},
	 {"eventType":"Shipping Label Created, USPS Awaiting Item","eventCode":"GX","GMTTimestamp":"2026-11-29T15:00:00Z","eventZIP":"90745"}]}`)
	if adopted, err := beat.DispatchOnce(t.Context()); err != nil || adopted != 1 {
		t.Fatalf("满了间隔的那一拍新成 %d 条事实：%v，want 1", adopted, err)
	}
	if n := countRows(t, db, facts, trackingPullTenant); n != 3 || peer.trackingCalls.Load() != 2 {
		t.Fatalf("再拉之后 %d 条事实、对端被问 %d 次，want 3 / 2", n, peer.trackingCalls.Load())
	}
	if n := countRows(t, db, `SELECT count(*) FROM transport_fulfillment.unadopted_tracking_material WHERE tenant_id = $1`, trackingPullTenant); n != 0 {
		t.Fatalf("凭证认得出却留了 %d 条未认领", n)
	}
}

// Covers: 凭据变量在运行环境里没有值——这一拍对那个源什么也不发、不记问过，错误里点名它没准备好；派发那一拍不受它
// 牵连。配上凭据之后下一拍照常拉。
func TestTheTrackingPullBeatReportsASourceWithoutItsCredentialAndSendsNothing(t *testing.T) {
	peer, address := newSyntheticTrackingPeer(t)
	t.Setenv(trackingPullVariable, "")
	dispatching, beat, db := wiredTrackingPull(t)
	seedTrackingPull(t, db, address)

	if _, err := dispatching.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("派发那一拍被没配齐的轨迹源牵连：%v", err)
	}

	if _, err := beat.DispatchOnce(t.Context()); !errors.Is(err, tfapp.ErrTrackingSourceNotReady) {
		t.Fatalf("没配凭据的那一拍 = %v，want ErrTrackingSourceNotReady", err)
	}
	if peer.trackingCalls.Load() != 0 {
		t.Fatalf("没配凭据却问了对端 %d 次", peer.trackingCalls.Load())
	}
	if n := countRows(t, db, `SELECT count(*) FROM transport_fulfillment.tracking_pull WHERE tenant_id = $1`, trackingPullTenant); n != 0 {
		t.Fatalf("什么也没发却记了 %d 笔问过", n)
	}

	t.Setenv(trackingPullVariable, "SYN-CLIENT:SYN-SECRET")
	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("配上凭据之后那一拍：%v", err)
	}
	if peer.trackingCalls.Load() != 1 {
		t.Fatalf("配上凭据之后对端被问 %d 次，want 1", peer.trackingCalls.Load())
	}
}
