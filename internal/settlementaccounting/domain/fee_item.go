package domain

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// ErrInvalidFeeItem 说明登进费用项目目录的编码或名称不成形。
var ErrInvalidFeeItem = errors.New("settlement accounting: invalid fee item")

// feeItemCodePattern 是目录收的编码文法：大写字母或数字开头，其后只有大写字母、数字、点、横线与下划线，至多 64 位。编码要交给
// 租户的财务系统对账，带空格、小写或中文的编码在两边各写各的就对不上；文法只管新登进目录的编码，册上已有的引用照字面比对。
var feeItemCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9._-]{0,63}$`)

// maxFeeItemNameRunes 是名称的字数上限。名称是给人看的一格，列表与单据上都要一行放得下。
const maxFeeItemNameRunes = 40

// FeeItemName 是费用项目的名称，租户自己起。只去掉首尾空白，不改写字面。
type FeeItemName struct{ requiredValue }

func NewFeeItemName(value string) (FeeItemName, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return FeeItemName{}, fmt.Errorf("%w: fee item name", ErrBlankValue)
	}
	if utf8.RuneCountInString(trimmed) > maxFeeItemNameRunes {
		return FeeItemName{}, fmt.Errorf("%w: name longer than %d characters", ErrInvalidFeeItem, maxFeeItemNameRunes)
	}
	return FeeItemName{requiredValue{value: trimmed}}, nil
}

// FeeItemRegistration 是费用项目目录的一次登记：编码与名称。编码登了就不变，改名是给同一个编码追加一版名称；各本参数册与
// 费用只认编码，改名不碰已落的任何一行。
type FeeItemRegistration struct {
	feeItem FeeItemReference
	name    FeeItemName
	seen    SeenRevision
}

func NewFeeItemRegistration(feeItem FeeItemReference, name FeeItemName) (FeeItemRegistration, error) {
	if !feeItem.valid() || !name.valid() {
		return FeeItemRegistration{}, fmt.Errorf("%w: fee item registration", ErrBlankValue)
	}
	if !feeItemCodePattern.MatchString(feeItem.String()) {
		return FeeItemRegistration{}, fmt.Errorf("%w: code must be capital letters, digits, dot, hyphen or underscore, at most 64", ErrInvalidFeeItem)
	}
	return FeeItemRegistration{feeItem: feeItem, name: name}, nil
}

func (registration FeeItemRegistration) FeeItem() FeeItemReference { return registration.feeItem }
func (registration FeeItemRegistration) Name() FeeItemName         { return registration.name }

// Seeing 带上登记的人照着哪一版。
func (registration FeeItemRegistration) Seeing(seen SeenRevision) FeeItemRegistration {
	registration.seen = seen
	return registration
}
func (registration FeeItemRegistration) Seen() SeenRevision { return registration.seen }
