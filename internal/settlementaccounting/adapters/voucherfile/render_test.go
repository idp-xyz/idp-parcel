package voucherfile_test

import (
	"archive/zip"
	"bytes"
	"io"
	"strings"
	"testing"

	"golang.org/x/text/encoding/simplifiedchinese"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/voucherfile"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func bookWith(t *testing.T, layout domain.VoucherLayout) domain.LedgerBook {
	t.Helper()
	entity, err := domain.NewLegalEntityReference("SYN-LE-01")
	if err != nil {
		t.Fatal(err)
	}
	book, err := domain.NewLedgerBook(domain.LedgerBookSpec{
		LegalEntity: entity, Currency: "CNY", Timezone: "Asia/Shanghai", Word: "记",
		Kinds: []domain.VoucherCoverage{{Kind: domain.VoucherReceivable, From: "2026-12"}}, Layouts: []domain.VoucherLayout{layout},
	})
	if err != nil {
		t.Fatal(err)
	}
	return book
}

// render 用登过一遍账套的那份版式写：登记会补上工作表名、按文件种类清掉用不上的格。
func render(t *testing.T, layout domain.VoucherLayout, vouchers []domain.Voucher) (voucherfile.File, error) {
	t.Helper()
	book := bookWith(t, layout)
	registered, _ := book.Layout("")
	return voucherfile.Render(book, registered, vouchers)
}

func columns(fields ...domain.LayoutField) []domain.LayoutColumn {
	written := make([]domain.LayoutColumn, 0, len(fields))
	for _, field := range fields {
		written = append(written, domain.LayoutColumn{Header: "列" + string(field), Field: field, Constant: "定"})
	}
	return written
}

func syntheticVouchers() []domain.Voucher {
	return []domain.Voucher{
		{
			Number: 7, Kind: domain.VoucherReceivable, Date: "2026-12-05", Summary: "12月运费,SYN 客户", Party: "SYN-CUST", PartyName: "SYN 客户", PartyCode: "K001",
			PartySide: domain.PartyCustomer, Currency: "CNY", Rate: "1",
			Entries: []domain.VoucherEntry{
				{Debit: true, Account: "1122", AccountName: "应收账款", Party: "SYN-CUST", PartySide: domain.PartyCustomer, OriginalMinor: 1230, BookMinor: 1230},
				{Account: "600101", AccountName: "运费收入", OriginalMinor: 1230, BookMinor: 1230},
			},
		},
		{
			Number: 8, Kind: domain.VoucherPayable, Date: "2026-12-31", Summary: "冲应付", Party: "SYN-SUP", PartyName: "SYN 供应商", PartyCode: "G001",
			PartySide: domain.PartySupplier, Currency: "JPY", Rate: "0.0461",
			Entries: []domain.VoucherEntry{
				{Debit: true, Account: "640101", AccountName: "运费成本", OriginalMinor: -5, BookMinor: -23},
				{Account: "2202", AccountName: "应付账款", Party: "SYN-SUP", PartySide: domain.PartySupplier, OriginalMinor: -5, BookMinor: -23},
			},
		},
	}
}

// Covers: 每条分录一行——凭证上的格各落到自己那一列；金额按币种的位数写，红字带负号；外币列只在外币凭证上有数；客户与供应商各进各的
// 列，损益行不带往来；TXT 里的分隔符换成全角，编码照账套。
func TestATextFileWritesOneLinePerEntry(t *testing.T) {
	layout := domain.VoucherLayout{
		Name: "SYN", File: domain.LayoutText, Encoding: domain.LayoutGB18030, Separator: domain.LayoutComma, Preamble: "填制凭证,V800",
		DateFormat: "YYYY/M/D", Headerless: true, CurrencyWords: []domain.CurrencyWord{{Currency: "CNY", Word: "人民币"}},
		Columns: columns(domain.FieldVoucherDate, domain.FieldFiscalYear, domain.FieldFiscalPeriod, domain.FieldVoucherWord, domain.FieldVoucherNumber,
			domain.FieldEntryNumber, domain.FieldAttachments, domain.FieldSummary, domain.FieldAccountCode, domain.FieldAccountName, domain.FieldDebit,
			domain.FieldCredit, domain.FieldCurrency, domain.FieldRate, domain.FieldOriginalAmount, domain.FieldForeignAmount, domain.FieldForeignRate,
			domain.FieldCustomerCode, domain.FieldSupplierName, domain.FieldAuxiliaryItem, domain.FieldBlank, domain.FieldConstant),
	}
	file, err := render(t, layout, syntheticVouchers())
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(file.Body)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Join([]string{
		"填制凭证,V800",
		"2026/12/5,2026,12,记,7,1,0,12月运费，SYN 客户,1122,应收账款,12.30,0.00,人民币,1,12.30,0,0,K001,,客户---K001---SYN 客户,,定",
		"2026/12/5,2026,12,记,7,2,0,12月运费，SYN 客户,600101,运费收入,0.00,12.30,人民币,1,12.30,0,0,,,,,定",
		"2026/12/31,2026,12,记,8,1,0,冲应付,640101,运费成本,-0.23,0.00,JPY,0.0461,-5,-5,0.0461,,,,,定",
		"2026/12/31,2026,12,记,8,2,0,冲应付,2202,应付账款,0.00,-0.23,JPY,0.0461,-5,-5,0.0461,,SYN 供应商,供应商---G001---SYN 供应商,,定",
	}, "\r\n") + "\r\n"
	if string(decoded) != want || file.Extension != "txt" || file.MediaType != "text/plain; charset=gb18030" {
		t.Fatalf("%s %s\n%s\n要\n%s", file.Extension, file.MediaType, decoded, want)
	}
}

// Covers: CSV 带表头、按规范加引号；工作簿里金额是数值格、科目编码是文本格——写成数值，前导零就丢了。
func TestCSVAndWorkbookKeepCodesAsText(t *testing.T) {
	fields := columns(domain.FieldVoucherDate, domain.FieldVoucherNumber, domain.FieldSummary, domain.FieldAccountCode, domain.FieldDebit, domain.FieldCredit)
	csvFile, err := render(t, domain.VoucherLayout{
		Name: "SYN", File: domain.LayoutCSV, Encoding: domain.LayoutUTF8, DateFormat: "YYYY-MM-DD", Columns: fields,
	}, syntheticVouchers()[:1])
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(csvFile.Body), "\r\n")
	if len(lines) != 4 || lines[0] != "列VOUCHER_DATE,列VOUCHER_NUMBER,列SUMMARY,列ACCOUNT_CODE,列DEBIT,列CREDIT" ||
		lines[1] != `2026-12-05,7,"12月运费,SYN 客户",1122,12.30,0.00` {
		t.Fatalf("CSV = %q", lines)
	}

	workbook, err := render(t, domain.VoucherLayout{Name: "SYN", File: domain.LayoutWorkbook, DateFormat: "YYYYMMDD", Columns: fields}, syntheticVouchers()[:1])
	if err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(workbook.Body), int64(len(workbook.Body)))
	if err != nil {
		t.Fatal(err)
	}
	part, err := archive.Open("xl/worksheets/sheet1.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer part.Close()
	sheet, err := io.ReadAll(part)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(sheet), "<v>12.30</v>") || strings.Contains(string(sheet), "<v>1122</v>") || !strings.Contains(string(sheet), "20261205") {
		t.Fatalf("工作表 = %s", sheet)
	}
}
