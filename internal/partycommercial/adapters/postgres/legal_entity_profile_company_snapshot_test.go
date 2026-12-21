package postgres

import (
	"encoding/json"
	"strings"
	"testing"
)

// 本文件证 LEP-6 的快照纪律（沿「最低可表达版本」）：带 hasCompanyDetails 点名的任一格就必须标 LEP-6、原样读回；
// 标旧形状却带它们、标 LEP-6 却不带它们、同一份内容的第二种写法都拒读。不带这些格的快照字节不变，由
// TestForeignNumbersAndChannelsRequireTheirShapeAndRoundTrip 与更早的几条证。

// iVBORw0KGgo= 是 PNG 文件头八个字节的 base64：过得了文件头那一道，又不必在测试里放一张图。
const lep6Snapshot = `{"tenant":"SYN-TENANT-01","legalEntity":"SYN-LE-01","revision":1,"basis":"SYN-BASIS","effectiveFrom":"2026-01-01T00:00:00Z",` +
	`"address":{"country":"CN","lines":["SYN 路 1 号"],"city":"SYN 市","subdivision":"广东省","postalCode":"518000"},` +
	`"taxRegistrationNumbers":[{"typeCode":"SYN-XA-AEO","number":"SYN-XA-AEO-0001","validUntil":"2027-03-31"}],"invoiceTitle":"SYN 抬头","contacts":[],` +
	`"officeAddress":{"country":"SG","lines":["SYN Road 1"],"postalCode":"018956"},` +
	`"bankAccounts":[{"holderName":"SYN 户名","bankName":"SYN 银行","accountNumber":"SYN-0001","currency":"USD","clearingCode":"000000000","intermediaryBankName":"SYN 代理行","intermediarySwiftCode":"SYNBUS33","defaultForCurrency":true}],` +
	`"companyFacts":{"legalForm":"有限责任公司","incorporationDate":"2019-07-01","registeredCapital":{"amount":"5000000","currency":"CNY"},"parentLegalEntityId":"SYN-LE-HQ"},` +
	`"logo":{"mediaType":"image/png","data":"iVBORw0KGgo="},"shape":"LEP-6"}`

// Covers: LEP-6 的各格原样读回、字节不变；领域值上各格都在。
func TestCompanyDetailsRoundTripUnderTheirShape(t *testing.T) {
	revision, err := legalEntityProfileFromSnapshot([]byte(lep6Snapshot))
	if err != nil {
		t.Fatal(err)
	}
	document := documentOfLegalEntityProfile(revision)
	if raw, _ := json.Marshal(document); string(raw) != lep6Snapshot || document.Shape != "LEP-6" {
		t.Fatalf("LEP-6 读回丢字段或形状不对：%s", raw)
	}
	content, supplement := revision.Content(), revision.Content().Supplement()
	if parts := content.Address().Parts(); parts.City != "SYN 市" || parts.Subdivision != "广东省" || parts.PostalCode != "518000" {
		t.Fatalf("注册地址三格 = %+v", parts)
	}
	if supplement.OfficeAddress.Parts().PostalCode != "018956" {
		t.Fatalf("办公地址邮编 = %+v", supplement.OfficeAddress.Parts())
	}
	if date, has := content.TaxNumbers()[0].ValidUntil(); !has || date != "2027-03-31" {
		t.Fatalf("有效期 = %q %v", date, has)
	}
	if account := supplement.BankAccounts[0]; !account.DefaultForCurrency || account.ClearingCode != "000000000" || account.IntermediarySwiftCode != "SYNBUS33" {
		t.Fatalf("收款账户 = %+v", account)
	}
	if facts := supplement.CompanyFacts; facts == nil || facts.ParentLegalEntityID != "SYN-LE-HQ" || facts.RegisteredCapital.Amount != "5000000" {
		t.Fatalf("公司概况 = %+v", facts)
	}
	if supplement.Logo == nil || supplement.Logo.MediaType != "image/png" {
		t.Fatalf("公司标志 = %+v", supplement.Logo)
	}
}

// Covers: 每一格单独出现都要求 LEP-6；标旧形状却带、标 LEP-6 却不带、第二种写法与坏值都拒读。
func TestCompanyDetailsRequireTheirShape(t *testing.T) {
	base := strings.Replace(lep3Snapshot, `"shape":"LEP-3"`, `"shape":"LEP-6"`, 1)
	with := func(from, to string) string {
		changed := strings.Replace(base, from, to, 1)
		if changed == base {
			t.Fatalf("用例自身写错：%q 不在基准快照里", from)
		}
		return changed
	}
	singles := map[string]string{
		"地址邮编":   with(`"lines":["SYN 地址"]}`, `"lines":["SYN 地址"],"postalCode":"518000"}`),
		"证照有效期":  with(`"taxRegistrationNumbers":[]`, `"taxRegistrationNumbers":[{"typeCode":"SYN-XA-AEO","number":"SYN-XA-AEO-0001","validUntil":"2027-03-31"}]`),
		"默认收款账户": with(`,"shape"`, `,"bankAccounts":[{"holderName":"SYN 户名","bankName":"SYN 银行","accountNumber":"SYN-0001","currency":"USD","defaultForCurrency":true}],"shape"`),
		"清算行号":   with(`,"shape"`, `,"bankAccounts":[{"holderName":"SYN 户名","bankName":"SYN 银行","accountNumber":"SYN-0001","currency":"USD","clearingCode":"000000000"}],"shape"`),
		"公司概况":   with(`,"shape"`, `,"companyFacts":{"legalForm":"有限责任公司"},"shape"`),
		"公司标志":   with(`,"shape"`, `,"logo":{"mediaType":"image/png","data":"iVBORw0KGgo="},"shape"`),
	}
	for name, valid := range singles {
		revision, err := legalEntityProfileFromSnapshot([]byte(valid))
		if err != nil {
			t.Errorf("%s：%v", name, err)
			continue
		}
		if raw, _ := json.Marshal(documentOfLegalEntityProfile(revision)); string(raw) != valid {
			t.Errorf("%s：读回字节变了：%s", name, raw)
		}
		for _, older := range []string{"LEP-3", "LEP-4", "LEP-5"} {
			if _, err := legalEntityProfileFromSnapshot([]byte(strings.Replace(valid, `"shape":"LEP-6"`, `"shape":"`+older+`"`, 1))); err == nil {
				t.Errorf("%s：标 %s 却带着 LEP-6 的格，该拒读", name, older)
			}
		}
	}
	for name, invalid := range map[string]string{
		"LEP-6 不带新格": base,
		"公司概况四格都空":   with(`,"shape"`, `,"companyFacts":{},"shape"`),
		"公司概况带首尾空白":  with(`,"shape"`, `,"companyFacts":{"legalForm":" 有限责任公司"},"shape"`),
		"成立日期不是日历日":  with(`,"shape"`, `,"companyFacts":{"incorporationDate":"2019-02-30"},"shape"`),
		"邮编带首尾空白":    with(`"lines":["SYN 地址"]}`, `"lines":["SYN 地址"],"postalCode":" 518000"}`),
		"有效期不是日历日":   with(`"taxRegistrationNumbers":[]`, `"taxRegistrationNumbers":[{"typeCode":"SYN-XA-AEO","number":"SYN-XA-AEO-0001","validUntil":"2027-13-01"}]`),
		"标志不是图":      with(`,"shape"`, `,"logo":{"mediaType":"image/png","data":"AAAA"},"shape"`),
		"标志是 SVG":    with(`,"shape"`, `,"logo":{"mediaType":"image/svg+xml","data":"PHN2Zy8+"},"shape"`),
	} {
		if _, err := legalEntityProfileFromSnapshot([]byte(invalid)); err == nil {
			t.Errorf("%s：该拒读却读回了", name)
		}
	}
}

// Covers: 新名称保留在资料修订中，缺席时仍能重建原版快照。
func TestCompanyNamesRoundTripUnderTheirShape(t *testing.T) {
	for _, names := range []string{`"commonName":"SYN Express",`, `"englishName":"SYN Logistics Ltd.",`, `"commonName":"合成","englishName":"SYN",`} {
		raw := strings.Replace(lep6Snapshot, `"companyFacts":{`, `"companyFacts":{`+names, 1)
		current := strings.Replace(raw, "LEP-6", "LEP-7", 1)
		revision, err := legalEntityProfileFromSnapshot([]byte(current))
		if err != nil {
			t.Fatal(err)
		}
		if got, err := json.Marshal(documentOfLegalEntityProfile(revision)); err != nil || string(got) != current {
			t.Fatalf("公司名称未原样读回：%s %v", got, err)
		}
		if _, err := legalEntityProfileFromSnapshot([]byte(raw)); err == nil {
			t.Fatal("旧形状不应接纳新字段")
		}
	}
	if _, err := legalEntityProfileFromSnapshot([]byte(strings.Replace(lep6Snapshot, "LEP-6", "LEP-7", 1))); err == nil {
		t.Fatal("无名称不应写入 LEP-7")
	}
}
