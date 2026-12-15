package domain

import "go.idp.xyz/idp-parcel/internal/platform/versionlabel"

// 一张账单头一次来件的版本：1。
const firstBillClaimVersion = "1"

// NextBillClaimVersion 答一份账单主张下一版叫什么。版本号由系统排、不由人起：它说的就是这个账单号第几次来件，册上
// 数得出来，让人填只会填出同一张账单两个「1」（答版本冲突）或跳号。
//
// taken 是这份主张已接收的各版。还没有任何一版答 1；有了就照 versionlabel.Next 沿用已有的写法往下数——存量与对接方
// 送来的号是文本，不都是纯数字。
func NextBillClaimVersion(taken []string) string {
	if len(taken) == 0 {
		return firstBillClaimVersion
	}
	return versionlabel.Next(taken)
}
