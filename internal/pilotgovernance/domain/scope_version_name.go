package domain

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

// ScopeVersionName 是范围版本给人读的叫法。范围版本在各本册上是一串不透明引用，逐字相等才算同一个；名称只挂在它旁边
// 让人认得出，任何治理判断都不读它——两个范围起了同一个名字也不合并，改了名字也不动任何一本册。
type ScopeVersionName struct {
	Scope   string
	Name    string
	Note    string
	NamedBy string
	NamedAt time.Time
}

const (
	// scopeNameLimit 是名称的长度上限：它要摆进下拉与表格的一格里。
	scopeNameLimit = 40
	// scopeNoteLimit 是说明的长度上限：一两句话说清这个范围包含什么。
	scopeNoteLimit = 200
	// scopeReferenceLimit 是范围引用的长度上限：它是这张表的主键，库上一行索引装不下几千字节的串。
	scopeReferenceLimit = 200
)

// ErrIncompleteScopeVersionName：范围引用、名称、起名人缺一件，或哪一格过长、带了库存不下的零字符。
var ErrIncompleteScopeVersionName = errors.New("pilot governance: scope version name is incomplete or too long")

// NewScopeVersionName 收一次起名。范围引用原样保留（它要与册上的串逐字相等），名称与说明去掉首尾空白。
func NewScopeVersionName(scope, name, note, namedBy string, namedAt time.Time) (ScopeVersionName, error) {
	name, note = strings.TrimSpace(name), strings.TrimSpace(note)
	if strings.TrimSpace(scope) == "" || name == "" || strings.TrimSpace(namedBy) == "" || namedAt.IsZero() ||
		utf8.RuneCountInString(name) > scopeNameLimit || utf8.RuneCountInString(note) > scopeNoteLimit ||
		utf8.RuneCountInString(scope) > scopeReferenceLimit || strings.ContainsRune(scope+name+note, 0) {
		return ScopeVersionName{}, ErrIncompleteScopeVersionName
	}
	return ScopeVersionName{Scope: scope, Name: name, Note: note, NamedBy: namedBy, NamedAt: namedAt.UTC()}, nil
}
