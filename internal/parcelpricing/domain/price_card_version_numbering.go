package domain

import "go.idp.xyz/idp-parcel/internal/platform/versionlabel"

// NextPriceCardVersion 答一个定价方案下一版叫什么。版本号由系统排、不由人起；排法是各上下文共用的
// versionlabel.Next，这里只定价卡上哪些号算占住。
//
// taken 是这个方案上已经占住的号：版本册上登记过的各版，加上草稿册里 HoldsVersion 为真的那些。
func NextPriceCardVersion(taken []string) string {
	return versionlabel.Next(taken)
}

// HoldsVersion 答这一格的草稿占不占住它的版本号。`草稿`与`已校验`还能按同一版重新录入替换（ResubmissionOf 判成
// 修订），不算占住——下一版排到它头上就是接着改它。`已批准`起内容已固定，`已撤下`的号不再使用，都占住。
func (status PriceCardDraftStatus) HoldsVersion() bool {
	return status != PriceCardDraftStatusDraft && status != PriceCardDraftStatusValidated
}
