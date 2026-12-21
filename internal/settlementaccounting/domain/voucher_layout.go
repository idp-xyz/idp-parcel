package domain

import (
	"fmt"
	"slices"
	"strings"
)

// 导出版式由租户照自己财务系统的凭证导入模板定：用友与金蝶各产品、各版本的模板列不一样，写死一种，换个版本就导不进去。产品只列得出
// 凭证上有哪些格，哪一列放哪一格、表头怎么写由租户对；页面上带几套常见的参考版式当起点。

// LayoutFile 是导出文件的样子。
type LayoutFile string

const (
	LayoutWorkbook LayoutFile = "XLSX"
	LayoutCSV      LayoutFile = "CSV"
	LayoutText     LayoutFile = "TXT"
)

// LayoutEncoding 是文本文件的编码。工作簿不看这一格。
type LayoutEncoding string

const (
	LayoutUTF8    LayoutEncoding = "UTF-8"
	LayoutGB18030 LayoutEncoding = "GB18030"
)

// LayoutSeparator 是 TXT 里两格之间的分隔。CSV 一律逗号。
type LayoutSeparator string

const (
	LayoutComma LayoutSeparator = "COMMA"
	LayoutTab   LayoutSeparator = "TAB"
)

// LayoutField 是一列放凭证上的哪一格。
type LayoutField string

const (
	FieldBlank            LayoutField = "BLANK"
	FieldConstant         LayoutField = "CONSTANT"
	FieldVoucherDate      LayoutField = "VOUCHER_DATE"
	FieldFiscalYear       LayoutField = "FISCAL_YEAR"
	FieldFiscalPeriod     LayoutField = "FISCAL_PERIOD"
	FieldVoucherWord      LayoutField = "VOUCHER_WORD"
	FieldVoucherNumber    LayoutField = "VOUCHER_NUMBER"
	FieldEntryNumber      LayoutField = "ENTRY_NUMBER"
	FieldAttachments      LayoutField = "ATTACHMENTS"
	FieldSummary          LayoutField = "SUMMARY"
	FieldAccountCode      LayoutField = "ACCOUNT_CODE"
	FieldAccountName      LayoutField = "ACCOUNT_NAME"
	FieldDebit            LayoutField = "DEBIT"
	FieldCredit           LayoutField = "CREDIT"
	FieldCurrency         LayoutField = "CURRENCY"
	FieldRate             LayoutField = "RATE"
	FieldOriginalAmount   LayoutField = "ORIGINAL_AMOUNT"
	FieldOriginalDebit    LayoutField = "ORIGINAL_DEBIT"
	FieldOriginalCredit   LayoutField = "ORIGINAL_CREDIT"
	FieldForeignAmount    LayoutField = "FOREIGN_AMOUNT"
	FieldForeignRate      LayoutField = "FOREIGN_RATE"
	FieldCounterpartyCode LayoutField = "COUNTERPARTY_CODE"
	FieldCounterpartyName LayoutField = "COUNTERPARTY_NAME"
	FieldCustomerCode     LayoutField = "CUSTOMER_CODE"
	FieldCustomerName     LayoutField = "CUSTOMER_NAME"
	FieldSupplierCode     LayoutField = "SUPPLIER_CODE"
	FieldSupplierName     LayoutField = "SUPPLIER_NAME"
	// FieldAuxiliaryItem 把往来写成「客户---编码---名称」一格，金蝶类软件的「核算项目」列用这种写法。
	FieldAuxiliaryItem LayoutField = "AUXILIARY_ITEM"
)

var layoutFields = []LayoutField{
	FieldBlank, FieldConstant, FieldVoucherDate, FieldFiscalYear, FieldFiscalPeriod, FieldVoucherWord, FieldVoucherNumber, FieldEntryNumber,
	FieldAttachments, FieldSummary, FieldAccountCode, FieldAccountName, FieldDebit, FieldCredit, FieldCurrency, FieldRate, FieldOriginalAmount,
	FieldOriginalDebit, FieldOriginalCredit, FieldForeignAmount, FieldForeignRate, FieldCounterpartyCode, FieldCounterpartyName,
	FieldCustomerCode, FieldCustomerName, FieldSupplierCode, FieldSupplierName, FieldAuxiliaryItem,
}

// LayoutColumn 是导出文件的一列。Constant 只在放固定内容时写。
type LayoutColumn struct {
	Header   string      `json:"header"`
	Field    LayoutField `json:"field"`
	Constant string      `json:"constant,omitempty"`
}

// CurrencyWord 是一种币在财务系统里的写法：人民币有的系统写 RMB，有的写「人民币」。没列的照三位代码写。
type CurrencyWord struct {
	Currency string `json:"currency"`
	Word     string `json:"word"`
}

// VoucherLayout 是一套导出版式。
type VoucherLayout struct {
	// Name 只给人认，如「用友 U8 总账工具」。
	Name     string         `json:"name"`
	File     LayoutFile     `json:"file"`
	Encoding LayoutEncoding `json:"encoding,omitempty"`
	// Separator 只给 TXT。
	Separator LayoutSeparator `json:"separator,omitempty"`
	// Sheet 是工作簿里那张表的名字。
	Sheet string `json:"sheet,omitempty"`
	// Preamble 是表头之前原样写的一行，有的系统认这一行才肯读。只有文本文件有。
	Preamble string `json:"preamble,omitempty"`
	// Headerless 为真就不写表头那一行。只有文本文件能这样。
	Headerless bool `json:"headerless,omitempty"`
	// DateFormat 是日期的写法：YYYY-MM-DD、YYYY/M/D 或 YYYYMMDD。
	DateFormat string `json:"dateFormat"`
	// EntryFromZero 为真，分录号从 0 起，否则从 1 起。
	EntryFromZero bool           `json:"entryFromZero,omitempty"`
	CurrencyWords []CurrencyWord `json:"currencyWords,omitempty"`
	Columns       []LayoutColumn `json:"columns"`
}

var layoutDateFormats = map[string]string{"YYYY-MM-DD": "2006-01-02", "YYYY/M/D": "2006/1/2", "YYYYMMDD": "20060102"}

const (
	maxLayoutColumns   = 100
	maxLayoutNameRunes = 40
	// maxLedgerBookLayouts 是一个账套能登几套导出版式。
	maxLedgerBookLayouts = 10
)

func newVoucherLayout(layout VoucherLayout) (VoucherLayout, error) {
	fail := func(why string) (VoucherLayout, error) {
		return VoucherLayout{}, &LedgerBookFieldError{field: "layouts", why: "导出版式「" + layout.Name + "」：" + why}
	}
	layout.Name = strings.TrimSpace(layout.Name)
	if layout.Name == "" || len([]rune(layout.Name)) > maxLayoutNameRunes {
		return VoucherLayout{}, &LedgerBookFieldError{field: "layouts", why: "给每套导出版式起个名字，最多 40 个字"}
	}
	switch layout.File {
	case LayoutWorkbook:
		if layout.Preamble != "" || layout.Headerless {
			return fail("工作簿第一行就是表头，不能另写首行、也不能不写表头")
		}
		layout.Encoding, layout.Separator = "", ""
		layout.Sheet = strings.TrimSpace(layout.Sheet)
		if layout.Sheet == "" {
			layout.Sheet = "凭证"
		}
		if len([]rune(layout.Sheet)) > 31 || strings.ContainsAny(layout.Sheet, `[]:*?/\`) {
			return fail("表名最多 31 个字，不能带 [ ] : * ? / \\")
		}
	case LayoutCSV, LayoutText:
		if layout.Encoding != LayoutUTF8 && layout.Encoding != LayoutGB18030 {
			return fail("文本文件要选编码")
		}
		if layout.File == LayoutCSV {
			layout.Separator = LayoutComma
		} else if layout.Separator != LayoutComma && layout.Separator != LayoutTab {
			return fail("TXT 要选逗号或制表符分隔")
		}
		layout.Sheet = ""
	default:
		return fail("文件种类只有 XLSX、CSV 与 TXT")
	}
	if strings.ContainsAny(layout.Preamble, "\r\n") {
		return fail("首行内容只能是一行")
	}
	if _, known := layoutDateFormats[layout.DateFormat]; !known {
		return fail("日期写法只有 YYYY-MM-DD、YYYY/M/D 与 YYYYMMDD")
	}
	if len(layout.Columns) == 0 || len(layout.Columns) > maxLayoutColumns {
		return fail("列数要在 1 到 100 之间")
	}
	columns := make([]LayoutColumn, 0, len(layout.Columns))
	fields := map[LayoutField]bool{}
	for index, column := range layout.Columns {
		column.Header = strings.TrimSpace(column.Header)
		if !slices.Contains(layoutFields, column.Field) {
			return fail(fmt.Sprintf("第 %d 列没对上凭证的哪一格", index+1))
		}
		if column.Header == "" && !layout.Headerless {
			return fail(fmt.Sprintf("第 %d 列没写表头", index+1))
		}
		if column.Field != FieldConstant {
			column.Constant = ""
		}
		fields[column.Field] = true
		columns = append(columns, column)
	}
	layout.Columns = columns
	// 少了这几格的文件，哪个财务系统都拼不回一张凭证。
	for _, needed := range []struct {
		field LayoutField
		word  string
	}{
		{FieldVoucherDate, "凭证日期"}, {FieldVoucherNumber, "凭证号"}, {FieldSummary, "摘要"}, {FieldAccountCode, "科目编码"},
		{FieldDebit, "借方金额"}, {FieldCredit, "贷方金额"},
	} {
		if !fields[needed.field] {
			return fail("缺「" + needed.word + "」这一列")
		}
	}
	words := make([]CurrencyWord, 0, len(layout.CurrencyWords))
	seen := map[string]bool{}
	for _, word := range layout.CurrencyWords {
		word.Currency, word.Word = strings.TrimSpace(word.Currency), strings.TrimSpace(word.Word)
		if !currencyCodePattern.MatchString(word.Currency) || word.Word == "" || seen[word.Currency] {
			return fail("币种写法每行一种币、一个写法，币种不重复")
		}
		seen[word.Currency] = true
		words = append(words, word)
	}
	layout.CurrencyWords = words
	return layout, nil
}

// DatePattern 是这套版式的日期写法对应的 Go 排版。
func (layout VoucherLayout) DatePattern() string { return layoutDateFormats[layout.DateFormat] }

// CurrencyWord 是一种币在这套版式里的写法。
func (layout VoucherLayout) CurrencyWord(currency string) string {
	for _, word := range layout.CurrencyWords {
		if word.Currency == currency {
			return word.Word
		}
	}
	return currency
}
