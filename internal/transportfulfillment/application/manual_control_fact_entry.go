package application

import (
	"errors"
	"strings"
)

// ErrManualEntryLedgerNotWired 说明一条人工登记到了没接留痕册的装配。宁可整笔不落，也不留一条看不出是人录的控制事实。
var ErrManualEntryLedgerNotWired = errors.New("transport fulfillment: a manual entry arrived but no manual control fact ledger is wired")

// manualEntryOf 报这条命令是不是人工登记，以及录入人与所凭原件是否成对。两格同在才是人工登记，同缺是设备报来的；只给一格
// 是坏命令——缺录入人就说不出是谁替承运方认下了这件事，缺原件就没有东西可核。
func manualEntryOf(enteredBy, original string) (manual bool, paired bool) {
	hasEntrant, hasOriginal := strings.TrimSpace(enteredBy) != "", strings.TrimSpace(original) != ""
	return hasEntrant || hasOriginal, hasEntrant == hasOriginal
}
