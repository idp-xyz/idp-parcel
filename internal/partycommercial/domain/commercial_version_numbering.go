package domain

import "go.idp.xyz/idp-parcel/internal/platform/versionlabel"

// NextCommercialVersionLabel 答一个商业对象下一版叫什么。版本号由系统排、不由人起；排法是各上下文共用的
// versionlabel.Next，这里只定本上下文哪些号算占住。
//
// taken 是这个对象上已经占住的号：已发布的各版，加上已批准、内容已固定的载体。待批准的载体不算占住——
// 它还能按同一版本重新录入替换，下一版排到它头上就是接着改它。
//
// 标签在登记册里是文本，接口照旧收文本：迁移进来的历史版本带着原来的号，这里只管以后怎么往下排。
func NextCommercialVersionLabel(taken []CommercialVersionLabel) (CommercialVersionLabel, error) {
	texts := make([]string, 0, len(taken))
	for _, label := range taken {
		texts = append(texts, label.String())
	}
	return NewCommercialVersionLabel(versionlabel.Next(texts))
}
