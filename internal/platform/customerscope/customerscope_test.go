package customerscope_test

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// Covers: 没授是什么都看不见，全部要显式授；点名的只看见点名的。
func TestTheZeroVisibilitySeesNobody(t *testing.T) {
	var none customerscope.Visibility
	if none.All() || none.Sees("ACC-1") || none.Accounts() == nil {
		t.Fatalf("零值看见了什么：%+v", none)
	}
	named := customerscope.New(false, []string{"ACC-1"})
	if !named.Sees("ACC-1") || named.Sees("ACC-2") || named.Sees("") {
		t.Fatal("点名的客户账户判错了")
	}
	if !customerscope.New(true, nil).Sees("") {
		t.Fatal("看得见全部客户的看不见说不出是哪家的")
	}
}

// Covers: 收窄接在固定条件外面，客户账户排在既有参数之后；看得见全部客户的条件与参数原样。
func TestCutBindsTheAccountsAfterTheExistingArguments(t *testing.T) {
	base, args := customerscope.All().Cut("tenant_id = $1 OR kind = $2", []any{"T", "K"}, customerscope.Account("account"))
	if base != "tenant_id = $1 OR kind = $2" || len(args) != 2 {
		t.Fatalf("看得见全部客户的被收窄了：%s %v", base, args)
	}
	base, args = customerscope.New(false, nil).Cut("tenant_id = $1 OR kind = $2", []any{"T", "K"}, customerscope.Object("object_ref"))
	if !strings.HasPrefix(base, "(tenant_id = $1 OR kind = $2) AND ") || strings.Contains(base, "{customers}") || !strings.Contains(base, "$3") {
		t.Fatalf("条件拼错了：%s", base)
	}
	if len(args) != 3 || args[2].([]string) == nil {
		t.Fatalf("参数 = %#v", args)
	}
}
