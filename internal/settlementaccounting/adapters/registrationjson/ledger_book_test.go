package registrationjson_test

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/ledgerbookjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

const ledgerBookInput = `{
  "tenantId": "SYN-TENANT-01", "legalEntity": "SYN-LE-01",
  "bookCurrency": "CNY", "timezone": "Asia/Shanghai", "voucherWord": "记", "externalSystem": "SYN-U8",
  "kinds": [{"kind": "RECEIVABLE", "from": "2026-12"}],
  "postings": [{"role": "BANK", "currency": "USD", "fundsSource": "SYN-BANK", "account": "100201"}],
  "feeItemCosts": [{"feeItem": "SYN-FEE", "account": "640101"}],
  "rates": [{"currency": "USD", "series": "SYN-FX-USD-CNY"}],
  "layouts": [{"name": "SYN", "file": "CSV", "encoding": "GB18030", "separator": "COMMA", "dateFormat": "YYYY-MM-DD", "columns": [
    {"header": "日期", "field": "VOUCHER_DATE"}, {"header": "凭证号", "field": "VOUCHER_NUMBER"}, {"header": "摘要", "field": "SUMMARY"},
    {"header": "科目", "field": "ACCOUNT_CODE"}, {"header": "借方", "field": "DEBIT"}, {"header": "贷方", "field": "CREDIT"}]}]
}`

// 页面把读到的账套改几格再交回来：译进来再写出去要是同一份，多一个不认识的格不收，填错的格点得出名字。
func TestLedgerBookReadsBackAsWritten(t *testing.T) {
	tenant, book, err := registrationjson.LedgerBookFromJSON([]byte(ledgerBookInput))
	if err != nil {
		t.Fatalf("译账套设置：%v", err)
	}
	if tenant.String() != "SYN-TENANT-01" || book.LegalEntity().String() != "SYN-LE-01" {
		t.Fatalf("租户 %s 法人 %s 不对", tenant, book.LegalEntity())
	}
	written, err := json.Marshal(ledgerbookjson.From(book))
	if err != nil {
		t.Fatal(err)
	}
	var got, want map[string]any
	if err := errors.Join(json.Unmarshal(written, &got), json.Unmarshal([]byte(ledgerBookInput), &want)); err != nil {
		t.Fatal(err)
	}
	delete(want, "tenantId")
	delete(want, "legalEntity")
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("写回来是 %s", written)
	}

	_, seeing, err := registrationjson.LedgerBookFromJSON([]byte(strings.Replace(ledgerBookInput, `"bookCurrency"`, `"seenRevision": 2, "bookCurrency"`, 1)))
	if err != nil || !seeing.Seen().Allows(2) || seeing.Seen().Allows(3) || !book.Seen().Allows(3) {
		t.Fatalf("照着第 2 版 = %+v，没说的不核；err %v", seeing.Seen(), err)
	}
	if _, _, err := registrationjson.LedgerBookFromJSON([]byte(strings.Replace(ledgerBookInput, `"voucherWord"`, `"word"`, 1))); err == nil {
		t.Fatal("不认识的格也收了")
	}
	_, _, err = registrationjson.LedgerBookFromJSON([]byte(strings.Replace(ledgerBookInput, "Asia/Shanghai", "SYN/Nowhere", 1)))
	var field *domain.LedgerBookFieldError
	if !errors.As(err, &field) || field.Field() != "timezone" {
		t.Fatalf("时区填错该点名那一格，实得 %v", err)
	}
}
