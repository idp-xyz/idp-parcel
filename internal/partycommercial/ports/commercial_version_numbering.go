package ports

import "go.idp.xyz/idp-parcel/internal/partycommercial/domain"

// CommercialVersionLabels 是一个商业对象上的版本号占用情况，给排下一版用（domain.NextCommercialVersionLabel）。
//
// Taken 是已经占住的号：已发布的各版，加上已批准、内容已固定的载体。Pending 是待批准载体的号——它们还能按同一版本
// 重新录入替换，不算占住；单列出来是为了让读口说得出「下一版已有一份待批准的录入」。两格都不分页：排号要看全，
// 只看一页会把已有的号再排一次。
type CommercialVersionLabels struct {
	Taken   []domain.CommercialVersionLabel
	Pending []domain.CommercialVersionLabel
}
