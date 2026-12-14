package postgres

import (
	"encoding/json"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 加校验位这一格之前落册的类型修订，读回再写出的规范化字节一字不变——内容摘要是重放判据，字节变了，
// 升级构建后重放同一笔修订会被误答内容冲突。
func TestRegistrationNumberTypeSnapshotWithoutCheckDigitKeepsCanonicalBytes(t *testing.T) {
	const legacy = `{"tenant":"SYN-TENANT-01","country":"XA","typeCode":"SYN-LIFETIME","revision":1,"typeName":"合成类型","layer":"IDENTITY","formatPattern":"SYN-[0-9]{6}","basis":"SYN-BASIS","effectiveFrom":"2026-01-01T00:00:00Z"}`
	registration, err := registrationNumberTypeFromSnapshot([]byte(legacy))
	if err != nil {
		t.Fatal(err)
	}
	if registration.CheckDigit() != domain.RegistrationNumberCheckDigitNone {
		t.Fatalf("旧快照读出了校验位算法 %s", registration.CheckDigit())
	}
	raw, err := json.Marshal(documentOfRegistrationNumberType(registration))
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != legacy {
		t.Fatalf("旧规范化字节改变：\n%s\n%s", legacy, raw)
	}
}

// Covers: 点了名的校验位算法随快照往返；快照里写着封闭集外的算法即读不回，不当成「不核对」放过去。
func TestRegistrationNumberTypeSnapshotCarriesCheckDigit(t *testing.T) {
	const checked = `{"tenant":"SYN-TENANT-01","country":"XA","typeCode":"SYN-LIFETIME","revision":2,"typeName":"合成类型","layer":"IDENTITY","formatPattern":"[0-9]{13}","checkDigit":"JP_CORPORATE_NUMBER","basis":"SYN-BASIS","effectiveFrom":"2026-01-01T00:00:00Z"}`
	registration, err := registrationNumberTypeFromSnapshot([]byte(checked))
	if err != nil {
		t.Fatal(err)
	}
	if registration.CheckDigit() != domain.RegistrationNumberCheckDigitJPCorporateNumber {
		t.Fatalf("读回的校验位算法 = %s", registration.CheckDigit())
	}
	raw, err := json.Marshal(documentOfRegistrationNumberType(registration))
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != checked {
		t.Fatalf("往返走样：\n%s\n%s", checked, raw)
	}
	const unknown = `{"tenant":"SYN-TENANT-01","country":"XA","typeCode":"SYN-LIFETIME","revision":2,"typeName":"合成类型","layer":"IDENTITY","formatPattern":"[0-9]{13}","checkDigit":"MOD11","basis":"SYN-BASIS","effectiveFrom":"2026-01-01T00:00:00Z"}`
	if _, err := registrationNumberTypeFromSnapshot([]byte(unknown)); err == nil {
		t.Fatal("封闭集外的校验位算法被读回了")
	}
}
