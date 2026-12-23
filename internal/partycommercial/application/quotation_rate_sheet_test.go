package application

import (
	"testing"
	"time"
)

// 客户按封面上的日子答复：止在当地零点的写前一天，带钟点的照写；没说按哪里的日历就标出来。
func TestQuotationValidityIsWrittenInTheAskedCalendar(t *testing.T) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	from, until := time.Date(2026, 11, 22, 16, 0, 0, 0, time.UTC), time.Date(2026, 11, 30, 16, 0, 0, 0, time.UTC)
	for _, item := range []struct {
		name  string
		until time.Time
		zone  *time.Location
		want  string
	}{
		{"当地整天", until, shanghai, "2026-11-23 至 2026-11-30（含）"},
		{"止在当地钟点", until.Add(90 * time.Minute), shanghai, "2026-11-23 至 2026-12-01 01:30"},
		{"没说哪里的日历", until, time.UTC, "2026-11-22 16:00 至 2026-11-30 16:00（协调世界时）"},
	} {
		if got := quotationValidityText(from, item.until, item.zone); got != item.want {
			t.Errorf("%s：%s，应当是 %s", item.name, got, item.want)
		}
	}
}
