package accessidentity

import "testing"

func TestWorkScopeNameRejectsBlankAndKeepsAName(t *testing.T) {
	name, err := NewWorkScopeName("  华东场外  ")
	if err != nil || name != "华东场外" {
		t.Fatalf("名称 = %q, %v", name, err)
	}
	if _, err := NewWorkScopeName("   "); err == nil {
		t.Fatal("空白名称被收下了")
	}
}
