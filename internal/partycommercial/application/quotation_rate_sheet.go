package application

import (
	"bytes"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/spreadsheet"
)

// customerRateSheet 在对客价格表前加封面。封面只有报价编号、客户、报价公司、有效期与条款；作废的头一行写明已作废，不写原因，原因是内部的话。
// voidedAt 为零是没有作废。zone 是日子按哪里的日历写：客户读的是报价公司当地的日子，写成协调世界时，止那一天会差一天。
// 价格表本身由计价投影交来，这里不改其中的金额格。
func customerRateSheet(send domain.QuotationSend, voidedAt time.Time, price []byte, zone *time.Location) ([]byte, string, error) {
	book, err := spreadsheet.Read(price, spreadsheet.Limits{
		MaxFileBytes: 10 << 20, MaxPartBytes: 64 << 20, MaxRowsPerSheet: 100000,
	})
	if err != nil {
		return nil, "", fmt.Errorf("party commercial: read disclosed rate sheet: %w", err)
	}
	sheets := make([]spreadsheet.WriteSheet, 0, 1+len(book.Sheets))
	sheets = append(sheets, quotationCover(send, voidedAt, zone))
	for _, sheet := range book.Sheets {
		converted, convErr := disclosedSheet(sheet)
		if convErr != nil {
			return nil, "", convErr
		}
		sheets = append(sheets, converted)
	}
	var buffer bytes.Buffer
	if err := spreadsheet.Write(&buffer, sheets); err != nil {
		return nil, "", fmt.Errorf("party commercial: write customer rate sheet: %w", err)
	}
	name := send.ID().String()
	if !voidedAt.IsZero() {
		name += "-VOIDED"
	}
	return buffer.Bytes(), rateSheetFileName(name), nil
}

func quotationCover(send domain.QuotationSend, voidedAt time.Time, zone *time.Location) spreadsheet.WriteSheet {
	terms := send.Terms().Text()
	if terms == "" {
		terms = "没有另加条款"
	}
	rows := [][]string{
		{"报价编号", send.ID().String()},
		{"客户", send.CounterpartyName().String()},
		{"报价公司", send.LegalEntityName().String()},
		{"有效期", quotationValidityText(send.Validity().StartsAt(), send.Validity().EndsAt(), zone)},
	}
	if route := send.Route().Text(); route != "" {
		rows = append(rows, []string{"线路", route})
	}
	rows = append(rows, []string{"附加条款", terms})
	if !voidedAt.IsZero() {
		rows = append([][]string{{"状态", "已作废（" + voidedAt.In(zone).Format("2006-01-02 15:04") + zoneNote(zone) + "），不作为报价依据"}}, rows...)
	}
	return spreadsheet.WriteSheet{
		Name: "封面",
		Columns: []spreadsheet.WriteColumn{
			{Header: "项目", Text: true, Width: 24},
			{Header: "内容", Text: true, Width: 48},
		},
		Rows: rows,
	}
}

// quotationValidityText 写从哪天到哪天。止在零点的写前一天：那个零点不含在内，照写会让人多算一天。
func quotationValidityText(from, until time.Time, zone *time.Location) string {
	from, until = from.In(zone), until.In(zone)
	start, end := from.Format("2006-01-02 15:04"), until.Format("2006-01-02 15:04")
	if atMidnight(from) {
		start = from.Format("2006-01-02")
	}
	if atMidnight(until) {
		end = until.AddDate(0, 0, -1).Format("2006-01-02") + "（含）"
	}
	return start + " 至 " + end + zoneNote(zone)
}

func atMidnight(at time.Time) bool {
	hour, minute, second := at.Clock()
	return hour == 0 && minute == 0 && second == 0 && at.Nanosecond() == 0
}

// zoneNote 只在没说按哪里的日历时才标出来：按当地日子写的，客户看着就是自己的日子。
func zoneNote(zone *time.Location) string {
	if zone == time.UTC {
		return "（协调世界时）"
	}
	return ""
}

func disclosedSheet(sheet spreadsheet.Sheet) (spreadsheet.WriteSheet, error) {
	if len(sheet.Rows) == 0 {
		return spreadsheet.WriteSheet{Name: sheet.Name}, nil
	}
	width := 0
	for _, row := range sheet.Rows {
		for _, cell := range row.Cells {
			if cell.Column+1 > width {
				width = cell.Column + 1
			}
		}
	}
	if sheet.Rows[0].Number != 1 {
		return spreadsheet.WriteSheet{}, fmt.Errorf("party commercial: rate sheet %s has no header row", sheet.Name)
	}
	headers := rowText(sheet.Rows[0], width)
	columns := make([]spreadsheet.WriteColumn, len(headers))
	for index, header := range headers {
		columns[index] = spreadsheet.WriteColumn{Header: header, Text: true}
	}
	rows := make([][]string, 0, len(sheet.Rows)-1)
	for _, row := range sheet.Rows[1:] {
		rows = append(rows, rowText(row, width))
	}
	return spreadsheet.WriteSheet{Name: sheet.Name, Columns: columns, Rows: rows}, nil
}

func rowText(row spreadsheet.Row, width int) []string {
	values := make([]string, width)
	for _, cell := range row.Cells {
		if cell.Column >= 0 && cell.Column < width {
			values[cell.Column] = cell.Text
		}
	}
	return values
}

func rateSheetFileName(id string) string {
	for _, character := range id {
		switch {
		case character >= 'A' && character <= 'Z', character >= 'a' && character <= 'z', character >= '0' && character <= '9':
		case character == '.' || character == '_' || character == '-':
		default:
			return "rate-sheet.xlsx"
		}
	}
	if id == "" {
		return "rate-sheet.xlsx"
	}
	return "rate-sheet-" + id + ".xlsx"
}
