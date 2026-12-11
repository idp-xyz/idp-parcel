package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// TestRunRejectsUsageErrors 证进程口的用法边界：缺命令、未知命令、缺输入文件、
// 缺 DSN 各自以用法错误退出，不碰数据库。
func TestRunRejectsUsageErrors(t *testing.T) {
	ctx := context.Background()
	noEnv := func(string) string { return "" }

	if code := run(ctx, nil, noEnv, io.Discard, io.Discard); code != exitUsage {
		t.Fatalf("缺命令退出码 = %d", code)
	}
	if code := run(ctx, []string{"take-over"}, noEnv, io.Discard, io.Discard); code != exitUsage {
		t.Fatalf("集合外命令退出码 = %d（take-over 不是 takeover）", code)
	}
	if code := run(ctx, []string{commandSuspend}, noEnv, io.Discard, io.Discard); code != exitUsage {
		t.Fatalf("缺 -input 退出码 = %d", code)
	}

	input := filepath.Join(t.TempDir(), "suspend.json")
	if err := os.WriteFile(input, suspendInput(), 0o600); err != nil {
		t.Fatalf("写输入文件：%v", err)
	}
	if code := run(ctx, []string{commandSuspend, "-input", input}, noEnv, io.Discard, io.Discard); code != exitUsage {
		t.Fatalf("缺 DSN 退出码 = %d（登记口不猜连接串）", code)
	}
}

func suspendInput() []byte {
	return []byte(`{
		"suspensionId": "SYN-SUSPENSION-1",
		"triggerSource": "PILOT-RULE/series-gap",
		"basis": "fuel series stale",
		"evidence": "evidence-pack/incident-1",
		"scope": "pilot-scope/pricing@v1",
		"executedBy": "declared-duty-officer",
		"occurredAt": "2026-08-24T01:00:00Z",
		"effectiveAt": "2026-08-24T01:05:00Z",
		"inTransitNote": "in-transit evaluations keep their locked versions"
	}`)
}
