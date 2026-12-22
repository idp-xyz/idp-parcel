package domain

// CustomerVisibility 是一位操作者看得见哪些客户账户（接入身份「数据可见范围」的客户账户一类）。零值是什么都看不见：没授不是全部，
// 全部要显式授。
type CustomerVisibility struct {
	all      bool
	accounts []string
}

// NewCustomerVisibility 收认证信封上的客户可见范围：all 为真是显式的全部客户；为假时 accounts 是点名的客户账户，空即什么都看不见。
func NewCustomerVisibility(all bool, accounts []string) CustomerVisibility {
	if all {
		return CustomerVisibility{all: true}
	}
	return CustomerVisibility{accounts: append([]string(nil), accounts...)}
}

func (visibility CustomerVisibility) All() bool { return visibility.all }

// Accounts 交回点名的客户账户，从不为 nil：它原样进库上的 `= ANY(...)`，NULL 会让整条条件答不出真假。
func (visibility CustomerVisibility) Accounts() []string {
	return append([]string{}, visibility.accounts...)
}

func (visibility CustomerVisibility) Sees(account string) bool {
	if visibility.all {
		return true
	}
	for _, visible := range visibility.accounts {
		if visible == account {
			return true
		}
	}
	return false
}
