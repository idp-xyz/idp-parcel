// Package versionlabel 排「下一版叫什么」。版本号由系统排、不由人起（2026-12-15 定）：同一类对象这家写 v2、那家写
// V2.0、再一家写 2026版，目录、引用与对账上就认不成一回事。排法不属哪一个上下文——商业对象与价卡各有各的版本册，
// 号要按同一个法子往下数，所以放在各上下文的领域都能依赖的这一处；哪些号算占住由各上下文自己读、自己判。
package versionlabel

import "strconv"

// 新对象头一版的写法：v1。
const firstPrefix = "v"

// Next 答下一版叫什么。taken 是这个对象上已经占住的号。
//
// 规则只有一条：沿用这个对象已有的写法往下数。把每个号拆成「前缀 + 末尾的数」，取成员最多的那一种前缀
// （并列取数大的，再并列取前缀字典序小的，为的是同样的输入永远答同样的号），答它的最大数加一；末尾的数带前导零的
// 照原宽度补。没有哪个号以数结尾，或对象还没有任何一版，就从 v 起，数从已有的版数往下接。答出来的一定是空号：
// 它比同一写法里已有的数都大，而从 v 起的那一支只在没有任何「v + 数」时才走。
//
// 号在各册里是文本，各口照旧收文本：迁移进来的历史版本带着原来的号，这里只管以后怎么往下排。
func Next(taken []string) string {
	type family struct {
		members int
		highest uint64
		width   int
	}
	families := map[string]*family{}
	for _, label := range taken {
		prefix, number, width, ok := splitTrailingNumber(label)
		if !ok {
			continue
		}
		current := families[prefix]
		if current == nil {
			current = &family{}
			families[prefix] = current
		}
		current.members++
		if number >= current.highest {
			current.highest, current.width = number, width
		}
	}

	// 没有带数的写法可沿用时，从已有的版数往下数：三版都叫别的名字，下一版是 v4，不回头叫 v1。
	prefix, last, width := firstPrefix, uint64(len(taken)), 0
	var chosen *family
	for candidate, current := range families {
		if chosen == nil ||
			current.members > chosen.members ||
			(current.members == chosen.members && current.highest > chosen.highest) ||
			(current.members == chosen.members && current.highest == chosen.highest && candidate < prefix) {
			chosen, prefix = current, candidate
		}
	}
	if chosen != nil {
		last, width = chosen.highest, chosen.width
	}

	digits := strconv.FormatUint(last+1, 10)
	for len(digits) < width {
		digits = "0" + digits
	}
	return prefix + digits
}

// splitTrailingNumber 把号拆成前缀与末尾的数。数只认 ASCII 数字、至多十八位——再长的不是版次，当作没有数。
// width 只在数带前导零时非零，是它原来的位数。
func splitTrailingNumber(text string) (prefix string, number uint64, width int, ok bool) {
	start := len(text)
	for start > 0 && text[start-1] >= '0' && text[start-1] <= '9' {
		start--
	}
	digits := text[start:]
	if digits == "" || len(digits) > 18 {
		return "", 0, 0, false
	}
	number, err := strconv.ParseUint(digits, 10, 64)
	if err != nil {
		return "", 0, 0, false
	}
	if len(digits) > 1 && digits[0] == '0' {
		width = len(digits)
	}
	return text[:start], number, width, true
}
