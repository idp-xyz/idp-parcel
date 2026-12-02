package domain

import "strings"

// 本文件是运单代录的领域词（dox/decisions.md「运单代录」）：运营凭「运单代录」这一种运营决定，照客户的指令原件替客户
// 提交运单、补充运单、撤回运单、取消包裹。代录的命令走与客户渠道同一套编排，差的只是谁在提交、凭什么算数——所以这里只立
// 两样：请求方引用上「这是运营代录的」那个写法，与留痕要分的几种命令。

// onBehalfRequesterPrefix 标出「请求方是代客户办理的运营操作者」。后面跟认证出的操作者（「发行方#sub」）。
const onBehalfRequesterPrefix = "OPERATOR_ON_BEHALF:"

// OnBehalfCommandKind 是代录的几种命令，留痕按它分。补充排在最后：这个次序是 OnBehalfCommandKindNamed 认词的遍历次序，
// 不进库，库里存的是原词。
type OnBehalfCommandKind uint8

const (
	OnBehalfCommandKindInvalid OnBehalfCommandKind = iota
	OnBehalfSubmission
	OnBehalfWithdrawal
	OnBehalfParcelCancellation
	OnBehalfSupplement
)

func (kind OnBehalfCommandKind) String() string {
	switch kind {
	case OnBehalfSubmission:
		return "SUBMISSION"
	case OnBehalfWithdrawal:
		return "WITHDRAWAL"
	case OnBehalfParcelCancellation:
		return "PARCEL_CANCELLATION"
	case OnBehalfSupplement:
		return "SUPPLEMENT"
	default:
		return ""
	}
}

// OnBehalfCommandKindNamed 把留痕册上的命令种类原词认回来；认不出交回零值与假。
func OnBehalfCommandKindNamed(name string) (OnBehalfCommandKind, bool) {
	for kind := OnBehalfSubmission; kind.String() != ""; kind++ {
		if kind.String() == name {
			return kind, true
		}
	}
	return OnBehalfCommandKindInvalid, false
}

// NewOnBehalfWithdrawalRequester 造代录撤回的请求方引用：撤回是客户要撤，递进来的是代他办理的操作者。
func NewOnBehalfWithdrawalRequester(operator string) (WithdrawalRequesterReference, error) {
	return NewWithdrawalRequesterReference(onBehalfRequesterOf(operator))
}

// RecordedOnBehalf 问这个撤回请求方是不是运营代录的那一种写法。代录的授权器据此只放行代录，别的写法一律不认。
func (requester WithdrawalRequesterReference) RecordedOnBehalf() bool {
	return isOnBehalfRequester(requester.String())
}

// NewOnBehalfCancellationRequester 造代录取消的请求方引用，写法同撤回。
func NewOnBehalfCancellationRequester(operator string) (CancellationRequesterReference, error) {
	return NewCancellationRequesterReference(onBehalfRequesterOf(operator))
}

// RecordedOnBehalf 问这个取消请求方是不是运营代录的那一种写法。
func (requester CancellationRequesterReference) RecordedOnBehalf() bool {
	return isOnBehalfRequester(requester.String())
}

// onBehalfRequesterOf 拼请求方引用。操作者为空时交回空串，由引用的构造门拒掉——不造一个只有前缀的请求方。
func onBehalfRequesterOf(operator string) string {
	if strings.TrimSpace(operator) == "" {
		return ""
	}
	return onBehalfRequesterPrefix + operator
}

func isOnBehalfRequester(value string) bool {
	return strings.HasPrefix(value, onBehalfRequesterPrefix) && strings.TrimSpace(strings.TrimPrefix(value, onBehalfRequesterPrefix)) != ""
}
