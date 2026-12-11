package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

var (
	demoFBALineTransportSeeds = filepath.Join("..", "..", "scripts", "demo-seeds", "data", "transport-fba-line")
	demoFBALineNetworkSeeds   = filepath.Join("..", "..", "scripts", "demo-seeds", "data", "network-fba-line")
)

// fbaLineConnection 是一条连接的方向、时区与衔接缓冲：周期安排要对得上前三格，缓冲定计划段窗口有多长。
type fbaLineConnection struct {
	from, to, timezone string
	bufferMinutes      int
}

// fbaLineConnections 读 FBA 直飞线会走的两条连接：直飞连接与它的衔接缓冲取自 data/network-fba-line 的登记行，枢纽→末端
// 那一条取自演示网络参考配置。读的是文件本身，种子改了这里跟着读到。
func fbaLineConnections(t *testing.T) map[string]fbaLineConnection {
	t.Helper()
	connections := map[string]fbaLineConnection{}
	var catalog struct {
		Connections []struct {
			Code     string `json:"code"`
			From     string `json:"from_node"`
			To       string `json:"to_node"`
			Timezone string `json:"business_timezone"`
		} `json:"connections"`
		Calendars []struct {
			TargetKind string `json:"target_kind"`
			TargetCode string `json:"target_code"`
			Buffer     *int   `json:"buffer_minutes"`
		} `json:"service_calendars"`
	}
	readJSON(t, demoNetworkCatalog, &catalog)
	for _, connection := range catalog.Connections {
		connections[connection.Code] = fbaLineConnection{from: connection.From, to: connection.To, timezone: connection.Timezone}
	}
	for _, calendar := range catalog.Calendars {
		if entry, known := connections[calendar.TargetCode]; known && calendar.TargetKind == "CONNECTION" && calendar.Buffer != nil {
			entry.bufferMinutes = *calendar.Buffer
			connections[calendar.TargetCode] = entry
		}
	}
	files, err := filepath.Glob(filepath.Join(demoFBALineNetworkSeeds, "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("演示种子 data/network-fba-line 下没有登记行：%v", err)
	}
	sort.Strings(files)
	for _, file := range files {
		var row struct {
			Code       string `json:"code"`
			From       string `json:"from_node"`
			To         string `json:"to_node"`
			Timezone   string `json:"business_timezone"`
			TargetKind string `json:"target_kind"`
			TargetCode string `json:"target_code"`
			Buffer     *int   `json:"buffer_minutes"`
		}
		readJSON(t, file, &row)
		// 日历行的文件名里也带连接的短名，先认日历。
		switch name := filepath.Base(file); {
		case strings.Contains(name, "-calendar-"):
			if entry, known := connections[row.TargetCode]; known && row.TargetKind == "CONNECTION" && row.Buffer != nil {
				entry.bufferMinutes = *row.Buffer
				connections[row.TargetCode] = entry
			}
		case strings.Contains(name, "-conn-"):
			connections[row.Code] = fbaLineConnection{from: row.From, to: row.To, timezone: row.Timezone}
		}
	}
	return connections
}

func readJSON(t *testing.T, file string, target any) {
	t.Helper()
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatalf("读 %s：%v", file, err)
	}
	if err := json.Unmarshal(raw, target); err != nil {
		t.Fatalf("解 %s：%v", file, err)
	}
}

func scheduleTemplatesIn(t *testing.T, dir string) []templateInput {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "*-schedule-template-*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("%s 下没有周期安排登记输入：%v", dir, err)
	}
	sort.Strings(files)
	templates := make([]templateInput, 0, len(files))
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var input templateInput
		if err := decodeStrict(raw, &input); err != nil {
			t.Fatalf("%s：%v", file, err)
		}
		templates = append(templates, input)
	}
	return templates
}

// Covers: FBA 直飞线的周期安排对得上它走的连接，并且铺满整天——data/transport-fba-line 的每一份方向与时区同连接登记行
// 逐格相同；直飞线两段连接上，计划段窗口不论从一天里哪一分钟起，都有一班整班落在窗口里（出发不早于窗口起点、到达不晚于
// 起点加那条连接的衔接缓冲）。枢纽→末端那一段把 data/transport 里已有的穿梭一起算。改了班期、历时或缓冲而留出空档时这里
// 先红，不等走直飞线的包裹在演示时答无当前运输机会。
func TestTheFBALineScheduleTemplatesFollowTheirConnectionsAndCoverTheWholeDay(t *testing.T) {
	connections := fbaLineConnections(t)
	added := scheduleTemplatesIn(t, demoFBALineTransportSeeds)
	for _, template := range added {
		connection, known := connections[template.Connection]
		if !known || connection.from != template.FromNode || connection.to != template.ToNode || connection.timezone != template.TimeZone {
			t.Fatalf("%s 的方向 %s %s→%s（%s）对不上登记的连接 %+v", template.Template, template.Connection,
				template.FromNode, template.ToNode, template.TimeZone, connection)
		}
	}

	var line struct {
		Segments []string `json:"segments"`
	}
	readJSON(t, filepath.Join(demoFBALineNetworkSeeds, "03-line-cn-sg-fba-v1.json"), &line)
	if len(line.Segments) == 0 {
		t.Fatal("FBA 直飞线的登记行没有段链")
	}
	all := append(scheduleTemplatesIn(t, demoTransportSeeds), added...)
	for _, code := range line.Segments {
		connection := connections[code]
		if connection.bufferMinutes <= 0 {
			t.Fatalf("连接 %s 没读到衔接缓冲", code)
		}
		type run struct{ departs, slack int }
		var runs []run
		for _, template := range all {
			if template.Connection != code {
				continue
			}
			at, err := time.Parse("15:04", template.DepartureLocalTime)
			if err != nil || len(template.Weekdays) != 7 {
				t.Fatalf("%s：出发时刻 %q、运行日 %v，这条守卫只认每天都开的班", template.Template, template.DepartureLocalTime, template.Weekdays)
			}
			runs = append(runs, run{departs: at.Hour()*60 + at.Minute(), slack: connection.bufferMinutes - int(template.DurationMinutes)})
		}
		for start := range 24 * 60 {
			caught := false
			for _, candidate := range runs {
				if wait := (candidate.departs - start + 24*60) % (24 * 60); wait <= candidate.slack {
					caught = true
					break
				}
			}
			if !caught {
				t.Fatalf("连接 %s：窗口从当地 %02d:%02d 起时没有一班整班落在窗口里（缓冲 %d 分钟，%d 班）",
					code, start/60, start%60, connection.bufferMinutes, len(runs))
			}
		}
	}
}

// Covers: data/transport-fba-line 的周期安排照 seed.sh 原样登进真库：每份答已登记，重跑答已存在。
func TestTheFBALineScheduleTemplatesRegisterOnARealDatabase(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrar, err := buildRegistrar(db)
	if err != nil {
		t.Fatalf("装配登记口：%v", err)
	}
	files, err := filepath.Glob(filepath.Join(demoFBALineTransportSeeds, "*-schedule-template-*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("演示种子 data/transport-fba-line 下没有周期安排登记输入：%v", err)
	}
	sort.Strings(files)
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"TEMPLATE_REGISTERED", "EXISTING_TEMPLATE"} {
			if message, code := execute(t.Context(), commandScheduleTemplate, raw, registrar); code != exitRegistered || !strings.Contains(message, want) {
				t.Fatalf("%s 答 %q（%d），要 %s（%d）", file, message, code, want, exitRegistered)
			}
		}
	}
}
