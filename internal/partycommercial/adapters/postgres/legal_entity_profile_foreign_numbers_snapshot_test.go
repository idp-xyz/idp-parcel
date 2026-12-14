package postgres

import (
	"encoding/json"
	"strings"
	"testing"
)

// 本文件证 LEP-5 的快照纪律（沿「最低可表达版本」）：不点名发号国家 / 地区、不带公司联系方式的快照字节与形状一字不变；
// 带任一格就必须是 LEP-5，标旧形状却带它们、标 LEP-5 却不带它们都拒读；LEP-5 原样读回。

// Covers: 监管登记号点名了发号国家 / 地区、或带了公司联系方式的快照须标 LEP-5，原样读回；没点名的号照旧不落国家那一格。
func TestForeignNumbersAndChannelsRequireTheirShapeAndRoundTrip(t *testing.T) {
	plain := strings.Replace(lep3Snapshot, `"taxRegistrationNumbers":[]`, `"taxRegistrationNumbers":[{"typeCode":"SYN-XA-TAX","number":"SYN-XA-TAX-0001"}]`, 1)
	revision, err := legalEntityProfileFromSnapshot([]byte(plain))
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(documentOfLegalEntityProfile(revision)); string(raw) != plain {
		t.Fatalf("没点名发号国家的快照字节变了：%s", raw)
	}
	if _, named := revision.Content().TaxNumbers()[0].IssuingCountry(); named {
		t.Fatal("没点名的号读回成了点名")
	}

	withCountry := strings.Replace(
		strings.Replace(plain, `"number":"SYN-XA-TAX-0001"}`, `"number":"SYN-XA-TAX-0001"},{"countryCode":"DE","typeCode":"SYN-XB-EORI","number":"SYN-XB-EORI-0001"}`, 1),
		`"shape":"LEP-3"`, `"shape":"LEP-5"`, 1)
	withChannels := strings.Replace(lep3Snapshot, `,"shape":"LEP-3"}`, `,"channels":{"phone":"+86 000 0000 0000","website":"example.invalid"},"shape":"LEP-5"}`, 1)
	for name, valid := range map[string]string{"点名发号国家": withCountry, "公司联系方式": withChannels} {
		revision, err := legalEntityProfileFromSnapshot([]byte(valid))
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		document := documentOfLegalEntityProfile(revision)
		if raw, _ := json.Marshal(document); string(raw) != valid || document.Shape != "LEP-5" {
			t.Fatalf("%s：LEP-5 读回丢字段或形状不对：%s", name, raw)
		}
	}
	revision, err = legalEntityProfileFromSnapshot([]byte(withCountry))
	if err != nil {
		t.Fatal(err)
	}
	numbers := revision.Content().TaxNumbers()
	if country, named := numbers[1].IssuingCountry(); len(numbers) != 2 || !named || country.String() != "DE" {
		t.Fatalf("点名的发号国家没读回：%+v", numbers)
	}

	for name, invalid := range map[string]string{
		"旧形状带发号国家":   strings.Replace(withCountry, `"shape":"LEP-5"`, `"shape":"LEP-3"`, 1),
		"旧形状带联系方式":   strings.Replace(withChannels, `"shape":"LEP-5"`, `"shape":"LEP-4"`, 1),
		"LEP-5 不带新格": strings.Replace(lep3Snapshot, "LEP-3", "LEP-5", 1),
		"联系方式三格都空":   strings.Replace(lep3Snapshot, `,"shape":"LEP-3"}`, `,"channels":{},"shape":"LEP-5"}`, 1),
		"联系方式带首尾空白":  strings.Replace(withChannels, `"+86 000 0000 0000"`, `" +86 000 0000 0000"`, 1),
		"邮箱不像邮箱":     strings.Replace(withChannels, `"phone":"+86 000 0000 0000"`, `"email":"syn.example.invalid"`, 1),
		"发号国家不是两位代码": strings.Replace(withCountry, `"countryCode":"DE"`, `"countryCode":"Germany"`, 1),
	} {
		if _, err := legalEntityProfileFromSnapshot([]byte(invalid)); err == nil {
			t.Errorf("%s：该拒读却读回了", name)
		}
	}
}
