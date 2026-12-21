// Package voucherfile 把一批凭证照账套的导出版式写成文件，给财务系统导入。
package voucherfile

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
	"go.idp.xyz/idp-parcel/internal/platform/spreadsheet"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// File 是写好的文件。Extension 不带点。
type File struct {
	Extension string
	MediaType string
	Body      []byte
}

// numericFields 在工作簿里写成数值格。
var numericFields = map[domain.LayoutField]bool{
	domain.FieldFiscalYear: true, domain.FieldFiscalPeriod: true, domain.FieldVoucherNumber: true, domain.FieldEntryNumber: true,
	domain.FieldAttachments: true, domain.FieldDebit: true, domain.FieldCredit: true, domain.FieldRate: true,
	domain.FieldOriginalAmount: true, domain.FieldOriginalDebit: true, domain.FieldOriginalCredit: true,
	domain.FieldForeignAmount: true, domain.FieldForeignRate: true,
}

// Render 照 layout 写，每条分录一行，同一张凭证的行挨着。
func Render(book domain.LedgerBook, layout domain.VoucherLayout, vouchers []domain.Voucher) (File, error) {
	rows := make([][]string, 0, len(vouchers)*3)
	for _, voucher := range vouchers {
		date, err := time.Parse(time.DateOnly, voucher.Date)
		if err != nil {
			return File{}, fmt.Errorf("render voucher %d: %w", voucher.Number, err)
		}
		for index, entry := range voucher.Entries {
			row := make([]string, len(layout.Columns))
			for position, column := range layout.Columns {
				if row[position], err = cell(book, layout, column, voucher, date, index, entry); err != nil {
					return File{}, fmt.Errorf("render voucher %d: %w", voucher.Number, err)
				}
			}
			rows = append(rows, row)
		}
	}
	if layout.File == domain.LayoutWorkbook {
		return workbook(layout, rows)
	}
	return text(layout, rows)
}

func cell(book domain.LedgerBook, layout domain.VoucherLayout, column domain.LayoutColumn, voucher domain.Voucher, date time.Time, index int, entry domain.VoucherEntry) (string, error) {
	foreign := voucher.Currency != book.Currency()
	side := func(debit bool, minor int64, currency string) (string, error) {
		if entry.Debit != debit {
			minor = 0
		}
		return decimal(minor, currency)
	}
	switch column.Field {
	case domain.FieldBlank:
		return "", nil
	case domain.FieldConstant:
		return column.Constant, nil
	case domain.FieldVoucherDate:
		return date.Format(layout.DatePattern()), nil
	case domain.FieldFiscalYear:
		return strconv.Itoa(date.Year()), nil
	case domain.FieldFiscalPeriod:
		return strconv.Itoa(int(date.Month())), nil
	case domain.FieldVoucherWord:
		return book.Spec().Word, nil
	case domain.FieldVoucherNumber:
		return strconv.Itoa(voucher.Number), nil
	case domain.FieldEntryNumber:
		if layout.EntryFromZero {
			return strconv.Itoa(index), nil
		}
		return strconv.Itoa(index + 1), nil
	case domain.FieldAttachments:
		return "0", nil
	case domain.FieldSummary:
		return voucher.Summary, nil
	case domain.FieldAccountCode:
		return entry.Account, nil
	case domain.FieldAccountName:
		return entry.AccountName, nil
	case domain.FieldDebit:
		return side(true, entry.BookMinor, book.Currency())
	case domain.FieldCredit:
		return side(false, entry.BookMinor, book.Currency())
	case domain.FieldCurrency:
		return layout.CurrencyWord(voucher.Currency), nil
	case domain.FieldRate:
		return voucher.Rate, nil
	case domain.FieldOriginalAmount:
		return decimal(entry.OriginalMinor, voucher.Currency)
	case domain.FieldOriginalDebit:
		return side(true, entry.OriginalMinor, voucher.Currency)
	case domain.FieldOriginalCredit:
		return side(false, entry.OriginalMinor, voucher.Currency)
	case domain.FieldForeignAmount:
		if !foreign {
			return "0", nil
		}
		return decimal(entry.OriginalMinor, voucher.Currency)
	case domain.FieldForeignRate:
		if !foreign {
			return "0", nil
		}
		return voucher.Rate, nil
	}
	if entry.Party == "" {
		return "", nil
	}
	customer := entry.PartySide == domain.PartyCustomer
	switch column.Field {
	case domain.FieldCounterpartyCode:
		return voucher.PartyCode, nil
	case domain.FieldCounterpartyName:
		return voucher.PartyName, nil
	case domain.FieldCustomerCode:
		return onlyIf(customer, voucher.PartyCode), nil
	case domain.FieldCustomerName:
		return onlyIf(customer, voucher.PartyName), nil
	case domain.FieldSupplierCode:
		return onlyIf(!customer, voucher.PartyCode), nil
	case domain.FieldSupplierName:
		return onlyIf(!customer, voucher.PartyName), nil
	case domain.FieldAuxiliaryItem:
		word := "供应商"
		if customer {
			word = "客户"
		}
		return word + "---" + voucher.PartyCode + "---" + voucher.PartyName, nil
	}
	return "", fmt.Errorf("unknown layout field %q", column.Field)
}

func onlyIf(condition bool, value string) string {
	if condition {
		return value
	}
	return ""
}

// decimal 把最小单位的整数写成主单位的十进制数，位数照币种，不经浮点。
func decimal(minor int64, currency string) (string, error) {
	info, known := refdata.Currency(currency)
	if !known {
		return "", fmt.Errorf("currency %q is not in the catalogue", currency)
	}
	scale := int(info.MinorUnitScale)
	digits := strconv.FormatInt(minor, 10)
	sign := ""
	if minor < 0 {
		sign, digits = "-", digits[1:]
	}
	if scale == 0 {
		return sign + digits, nil
	}
	for len(digits) <= scale {
		digits = "0" + digits
	}
	return sign + digits[:len(digits)-scale] + "." + digits[len(digits)-scale:], nil
}

func workbook(layout domain.VoucherLayout, rows [][]string) (File, error) {
	columns := make([]spreadsheet.WriteColumn, len(layout.Columns))
	for index, column := range layout.Columns {
		columns[index] = spreadsheet.WriteColumn{Header: column.Header, Number: numericFields[column.Field], Text: !numericFields[column.Field]}
	}
	var buffer bytes.Buffer
	if err := spreadsheet.Write(&buffer, []spreadsheet.WriteSheet{{Name: layout.Sheet, Columns: columns, Rows: rows}}); err != nil {
		return File{}, fmt.Errorf("render workbook: %w", err)
	}
	return File{Extension: "xlsx", MediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Body: buffer.Bytes()}, nil
}

func text(layout domain.VoucherLayout, rows [][]string) (File, error) {
	var buffer bytes.Buffer
	if layout.Preamble != "" {
		buffer.WriteString(layout.Preamble + "\r\n")
	}
	if !layout.Headerless {
		header := make([]string, len(layout.Columns))
		for index, column := range layout.Columns {
			header[index] = column.Header
		}
		rows = append([][]string{header}, rows...)
	}
	file := File{Extension: "csv", MediaType: "text/csv"}
	if layout.File == domain.LayoutCSV {
		writer := csv.NewWriter(&buffer)
		writer.UseCRLF = true
		if err := writer.WriteAll(rows); err != nil {
			return File{}, fmt.Errorf("render csv: %w", err)
		}
	} else {
		// 这类接口按分隔符直接切，不认引号；格里的分隔符与换行换成全角逗号和空格，不然一行会多出一列。
		file = File{Extension: "txt", MediaType: "text/plain"}
		separator, clean := ",", strings.NewReplacer(",", "，", "\r", " ", "\n", " ")
		if layout.Separator == domain.LayoutTab {
			separator, clean = "\t", strings.NewReplacer("\t", " ", "\r", " ", "\n", " ")
		}
		for _, row := range rows {
			for index, value := range row {
				if index > 0 {
					buffer.WriteString(separator)
				}
				buffer.WriteString(clean.Replace(value))
			}
			buffer.WriteString("\r\n")
		}
	}
	file.Body = buffer.Bytes()
	if layout.Encoding == domain.LayoutGB18030 {
		encoded, err := simplifiedchinese.GB18030.NewEncoder().Bytes(file.Body)
		if err != nil {
			return File{}, fmt.Errorf("render text: %w", err)
		}
		file.Body, file.MediaType = encoded, file.MediaType+"; charset=gb18030"
		return file, nil
	}
	file.MediaType += "; charset=utf-8"
	return file, nil
}
