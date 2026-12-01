package sainbox

import (
	"errors"
	"testing"
)

// Covers: 取消信封只带键；三维缺一即毒丸——键不全回读不到是哪一件，重投也不会变好。
func TestTheCancellationEnvelopeDecodesItsKeyAndRefusesAnIncompleteOne(t *testing.T) {
	recorded, err := decodeRecordedParcelCancellation(
		[]byte(`{"tenantId":"SYN-TENANT-01","requestKey":"SYN-KEY-1","parcel":"SYN-PARCEL-1"}`))
	if err != nil {
		t.Fatalf("译码：%v", err)
	}
	if recorded.TenantID != "SYN-TENANT-01" || recorded.RequestKey != "SYN-KEY-1" || recorded.Parcel != "SYN-PARCEL-1" {
		t.Fatalf("译出 = %+v", recorded)
	}
	for name, payload := range map[string]string{
		"不是 JSON": `{`,
		"缺租户":     `{"requestKey":"SYN-KEY-1","parcel":"SYN-PARCEL-1"}`,
		"缺请求键":    `{"tenantId":"SYN-TENANT-01","parcel":"SYN-PARCEL-1"}`,
		"缺包裹":     `{"tenantId":"SYN-TENANT-01","requestKey":"SYN-KEY-1"}`,
	} {
		if _, err := decodeRecordedParcelCancellation([]byte(payload)); !errors.Is(err, ErrPoisonEnvelope) {
			t.Fatalf("%s err = %v，want ErrPoisonEnvelope", name, err)
		}
	}
}
