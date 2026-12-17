package postgres_test

import (
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 照交接单、签收单录货时，单据上抄来的号可能是包裹号、运单号、客户给的包裹号、承运商面单上的号或平台箱标：一次问一组，各认各的。
// 没接受的运单、作废了的号、别的租户与作用域外的账户都认不到。行直接写成适配器落下的形状，全部合成。
func TestParcelNumbersFindTheParcelWhateverKindOfNumberTheyAre(t *testing.T) {
	pool := pgtest.Pool(t)
	views, _, _ := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	exec := func(sql string, arguments ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, arguments...); err != nil {
			t.Fatalf("写夹具：%v", err)
		}
	}
	request := func(tenant, account, id, number string, state domain.ShipmentRequestState, parcels ...string) {
		t.Helper()
		exec(`INSERT INTO parcel_shipment.shipment_request
				(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
				 current_submission_version_id, declared_parcel_ids, task_waiting_on, document_number)
			VALUES ($1, $2, 'SYN-SOURCE', 'SYN-KEY/' || $3, $3, 1, $4, '{}', $5, 'SYN-VERSION/' || $3, $6, 0, $7)`,
			tenant, account, id, uint8(state), at, parcels, number)
	}
	relation := func(tenant, kind, allocator, number, parcel string) {
		t.Helper()
		exec(`INSERT INTO parcel_shipment.external_identifier_relation
				(tenant_id, identifier_kind, allocator, identifier_number, object_kind, object_ref, scope, basis, formed_at)
			VALUES ($1, $2, $3, $4, 'PARCEL', $5, $3, 'SYN-BASIS', $6)`, tenant, kind, allocator, number, parcel, at)
	}
	request("tenant-1", "customer-1", "SHR-1", "P1", domain.ShipmentRequestAccepted, "DPCL-1A", "DPCL-1B")
	request("tenant-1", "customer-2", "SHR-2", "P2", domain.ShipmentRequestAccepted, "DPCL-2A")
	request("tenant-1", "customer-1", "SHR-3", "P3", domain.ShipmentRequestSubmitted, "DPCL-3A")
	request("tenant-2", "customer-1", "SHR-9", "P1", domain.ShipmentRequestAccepted, "DPCL-9A")
	relation("tenant-1", "CUSTOMER_PARCEL_NUMBER", "customer-1", "CUST-1", "DPCL-1A")
	relation("tenant-1", "CUSTOMER_PARCEL_NUMBER", "customer-2", "CUST-1", "DPCL-2A")
	relation("tenant-1", "CHANNEL_PARCEL_NUMBER", "SYN-CARRIER", "1Z-LIVE", "DPCL-1B")
	relation("tenant-1", "CHANNEL_PARCEL_NUMBER", "SYN-CARRIER", "1Z-VOID", "DPCL-1B")
	relation("tenant-1", "PLATFORM_BOX_LABEL", "SYN-PLATFORM", "FBA-1", "DPCL-2A")
	exec(`INSERT INTO parcel_shipment.external_identifier_relation_change
			(tenant_id, identifier_kind, allocator, identifier_number, object_ref, basis, change_kind, cause, changed_at)
		VALUES ('tenant-1', 'CHANNEL_PARCEL_NUMBER', 'SYN-CARRIER', '1Z-VOID', 'DPCL-1B', 'SYN-BASIS', 'VOIDED', 'SYN-VOID', $1)`, at)

	asked := []string{"DPCL-1A", "P1", "SHR-2", "P3", "DPCL-3A", "CUST-1", "1Z-LIVE", "1Z-VOID", "FBA-1", "DPCL-9A", "SYN-TYPO"}
	lookUp := func(scope domain.ShipmentReadScope) []string {
		t.Helper()
		matches, err := views.LookUpParcelNumbers(ctx, scope, asked)
		if err != nil {
			t.Fatal(err)
		}
		found := make([]string, 0, len(matches))
		for _, match := range matches {
			found = append(found, match.Number+" "+string(match.Kind)+" "+match.Parcel.String()+" "+match.ShipmentRequestID.String()+" "+match.DocumentNumber)
		}
		slices.Sort(found)
		return found
	}
	wholeTenant, err := domain.NewOperatorTenantScope(mustBuild(t, domain.NewQueryScopeReference, "SYN-SCOPE"), mustBuild(t, domain.NewTenantID, "tenant-1"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"1Z-LIVE CHANNEL_PARCEL_NUMBER DPCL-1B SHR-1 P1",
		"CUST-1 CUSTOMER_PARCEL_NUMBER DPCL-1A SHR-1 P1",
		"CUST-1 CUSTOMER_PARCEL_NUMBER DPCL-2A SHR-2 P2",
		"DPCL-1A PARCEL_ID DPCL-1A SHR-1 P1",
		"FBA-1 PLATFORM_BOX_LABEL DPCL-2A SHR-2 P2",
		"P1 DOCUMENT_NUMBER DPCL-1A SHR-1 P1",
		"P1 DOCUMENT_NUMBER DPCL-1B SHR-1 P1",
		"SHR-2 SHIPMENT_REQUEST_ID DPCL-2A SHR-2 P2",
	}
	if got := lookUp(wholeTenant); !slices.Equal(got, want) {
		t.Fatalf("全租户认到的 =\n%q\nwant\n%q", got, want)
	}
	narrow := lookUp(viewScope(t, "tenant-1", "customer-2"))
	if !slices.Equal(narrow, []string{
		"CUST-1 CUSTOMER_PARCEL_NUMBER DPCL-2A SHR-2 P2", "FBA-1 PLATFORM_BOX_LABEL DPCL-2A SHR-2 P2", "SHR-2 SHIPMENT_REQUEST_ID DPCL-2A SHR-2 P2",
	}) {
		t.Fatalf("只看得见一个账户时认到的 = %q", narrow)
	}
	if none, err := views.LookUpParcelNumbers(ctx, wholeTenant, nil); err != nil || len(none) != 0 {
		t.Fatalf("空组 = %+v %v", none, err)
	}
}
