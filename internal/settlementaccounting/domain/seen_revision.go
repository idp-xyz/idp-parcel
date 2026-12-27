package domain

import "fmt"

// SeenRevision 是登记的人照着哪一版来登的：零版即他看到册上还没有。两个人同时改同一行时，后来的那个照着的已经不是最新一版，
// 不能悄悄盖掉前一个刚登的。没说的不核——批量导入照册上最新一版往后追加。
type SeenRevision struct {
	revision int
	stated   bool
}

func NewSeenRevision(revision int) (SeenRevision, error) {
	if revision < 0 {
		return SeenRevision{}, fmt.Errorf("%w: seen revision %d", ErrInvalidLedgerAccount, revision)
	}
	return SeenRevision{revision: revision, stated: true}, nil
}

// Allows 答照着这一版来登，此刻最新是 latest 版时还作不作数。
func (seen SeenRevision) Allows(latest int) bool { return !seen.stated || seen.revision == latest }

// Changes 答他照着的是册上已有的一版：这一次是改，不是头一回登。
func (seen SeenRevision) Changes() bool { return seen.stated && seen.revision > 0 }

// Unregistered 答他看到的是册上还没有。
func (seen SeenRevision) Unregistered() bool { return seen.stated && seen.revision == 0 }
