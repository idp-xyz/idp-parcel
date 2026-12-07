// cardbook 是上线验收的辅助工具，不随产品发布：把结构化工作簿（JSON，形状同 pricecardtemplate 测试夹具）
// 填进产品写出的空白模板，得到一份可以在「价格表 › 导入价卡」上传的 xlsx。
//
//	go run ./.scratch/tenant-uat/cardbook spec            印出模板规格（各表、列键、封闭取值）
//	go run ./.scratch/tenant-uat/cardbook fill in.json out.xlsx
//
// 列键以空白模板第 1 行为准：JSON 里出现模板没有的表或列，直接报错，不静默丢。
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/pricecardtemplate"
	"go.idp.xyz/idp-parcel/internal/platform/spreadsheet"
)

type workbookJSON struct {
	TemplateVersion string                       `json:"templateVersion"`
	Sheets          map[string][]map[string]any `json:"sheets"`
}

func main() {
	if len(os.Args) >= 2 && os.Args[1] == "spec" {
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(pricecardtemplate.Reader{}.PriceCardTemplateSpec()); err != nil {
			fail(err)
		}
		return
	}
	if len(os.Args) == 3 && os.Args[1] == "check" {
		check(os.Args[2])
		return
	}
	if len(os.Args) != 4 || os.Args[1] != "fill" {
		fail(fmt.Errorf("用法：cardbook spec | cardbook fill in.json out.xlsx | cardbook check book.xlsx"))
	}
	raw, err := os.ReadFile(os.Args[2])
	if err != nil {
		fail(err)
	}
	var book workbookJSON
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&book); err != nil {
		fail(err)
	}
	var blank bytes.Buffer
	if err := pricecardtemplate.WriteTemplate(&blank); err != nil {
		fail(err)
	}
	template, err := spreadsheet.Read(blank.Bytes(), spreadsheet.Limits{})
	if err != nil {
		fail(err)
	}
	seen := map[string]bool{}
	out := make([]spreadsheet.WriteSheet, 0, len(template.Sheets))
	for _, sheet := range template.Sheets {
		if len(sheet.Rows) == 0 {
			continue
		}
		headers := textsOf(sheet.Rows[0])
		written := spreadsheet.WriteSheet{Name: sheet.Name}
		for _, header := range headers {
			written.Columns = append(written.Columns, spreadsheet.WriteColumn{Header: header, Width: 24, Text: true})
		}
		rows, given := book.Sheets[sheet.Name]
		seen[sheet.Name] = given
		switch {
		case sheet.Name == "card":
			values := map[string]string{}
			for _, row := range rows {
				values[fmt.Sprint(row["field"])] = textOf(row["value"])
			}
			for _, templateRow := range sheet.Rows[1:] {
				field := textsOf(templateRow)[0]
				value, ok := values[field]
				if !ok && field == "templateVersion" {
					value = textsOf(templateRow)[1]
				}
				delete(values, field)
				written.Rows = append(written.Rows, []string{field, value})
			}
			for field := range values {
				fail(fmt.Errorf("card 表没有字段 %q", field))
			}
		case !given:
			if len(sheet.Rows) > 1 {
				for _, templateRow := range sheet.Rows[1:] {
					written.Rows = append(written.Rows, padded(textsOf(templateRow), len(headers)))
				}
			}
		default:
			index := map[string]int{}
			for at, header := range headers {
				index[header] = at
			}
			for number, row := range rows {
				line := make([]string, len(headers))
				for key, value := range row {
					at, ok := index[key]
					if !ok {
						fail(fmt.Errorf("%s 表第 %d 行：模板没有列 %q", sheet.Name, number+2, key))
					}
					line[at] = textOf(value)
				}
				written.Rows = append(written.Rows, line)
			}
		}
		out = append(out, written)
	}
	for name := range book.Sheets {
		if _, ok := seen[name]; !ok {
			fail(fmt.Errorf("模板没有表 %q", name))
		}
	}
	file, err := os.Create(os.Args[3])
	if err != nil {
		fail(err)
	}
	defer file.Close()
	if err := spreadsheet.Write(file, out); err != nil {
		fail(err)
	}
}

// check 用导入口同一个读口读一遍：只核模板这一层（结构、取值、方案构造门），不核授权、币种启用这些登记时才问的。
func check(path string) {
	raw, err := os.ReadFile(path)
	if err != nil {
		fail(err)
	}
	reading := pricecardtemplate.Reader{}.ReadPriceCardTemplate(raw)
	status := "问题 " + fmt.Sprint(len(reading.Problems)) + " 条"
	if reading.Content != nil {
		status = "已校验"
	}
	fmt.Printf("%s：%s@%s %s\n", path, reading.Plan.ID(), reading.Plan.Version(), status)
	for at, problem := range reading.Problems {
		if at == 12 {
			fmt.Printf("  ……另有 %d 条\n", len(reading.Problems)-at)
			break
		}
		fmt.Printf("  %s 第 %d 行 %s [%s] %s\n", problem.Sheet, problem.Row, problem.Column, problem.Code, problem.Message)
	}
}

func textsOf(row spreadsheet.Row) []string {
	width := 0
	for _, cell := range row.Cells {
		if cell.Column+1 > width {
			width = cell.Column + 1
		}
	}
	texts := make([]string, width)
	for _, cell := range row.Cells {
		texts[cell.Column] = cell.Text
	}
	return texts
}

func padded(texts []string, width int) []string {
	for len(texts) < width {
		texts = append(texts, "")
	}
	return texts
}

func textOf(value any) string {
	switch typed := value.(type) {
	case nil:
		return ""
	case string:
		return typed
	case json.Number:
		return typed.String()
	default:
		return fmt.Sprint(typed)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}
