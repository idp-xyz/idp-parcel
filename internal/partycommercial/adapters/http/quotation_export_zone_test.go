package commercialhttp

import (
	"testing"
	"time"
)

// 认不得的时区不拒绝下载，按协调世界时写并由封面标出来；「Local」会读成部署机器的时区，同样不认。
func TestExportZoneFallsBackToUTC(t *testing.T) {
	for _, name := range []string{"", "Local", "SYN/Nowhere", "../etc"} {
		if got := exportZone(name); got != time.UTC {
			t.Errorf("%q 认成了 %s", name, got)
		}
	}
	if got := exportZone("Asia/Shanghai"); got.String() != "Asia/Shanghai" {
		t.Errorf("Asia/Shanghai 认成了 %s", got)
	}
}
