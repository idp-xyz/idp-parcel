package domain

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
)

// 本文件是「渠道择优取数登记」：一个商业范围下，面单渠道择优要用的那几样租户取值。
//
// 择优要用的东西里有几样算不出来，只能由租户说：这个范围的客户对渠道有没有约束；各候选的成本在哪个采购计价范围里
// 比；每个候选走哪条账号使用授权、按哪一版供应商协议、用哪一版采购价卡出价；被授权人（运营企业自己）在商业登记里是哪
// 个参与方。同一个渠道产品挂两个账号是常态，「用哪一条」不是从登记册里唯一匹配得出来的事实，是一个决定，所以立一册
// 让租户指名。
//
// 这里只记引用：授权、协议与价卡的内容仍在各自的登记册上，用的时候按引用取回并核它此刻有效、对得上，登记过期的在那一步
// 停下。没登的范围、没登的候选都答未配置，不代拟。
//
// 协议与价卡的版本两格可以不登：不登即随协议换版、随价卡调价，择优那一刻认在用的那一版；登了即锁定那一版，那一版收尾后
// 就用不上。协议与价卡换版是常态，钉死版本的登记会在每次换版收尾后让择优停下，等人回来改，所以默认随换版、锁定要人显式登，
// 同供应商协议约定价卡的两种写法。

// ErrInvalidChannelSelectionSourcing 说一份取数登记的内容立不起来。
var ErrInvalidChannelSelectionSourcing = errors.New("parcel shipment: invalid channel selection sourcing")

// ChannelConstraintKind 是客户渠道约束的两种说法。没登记不在这里：那是登记册上没有这一行。
type ChannelConstraintKind string

const (
	// ChannelsUnconstrained：客户明确没有渠道约束，映射提供的渠道都可参选。
	ChannelsUnconstrained ChannelConstraintKind = "UNCONSTRAINED"
	// ChannelsConstrained：客户只许走点名的那几个渠道。
	ChannelsConstrained ChannelConstraintKind = "CONSTRAINED"
)

func (kind ChannelConstraintKind) String() string { return string(kind) }

// ChannelConstraintKindFromName 认约束种类的词。
func ChannelConstraintKindFromName(name string) (ChannelConstraintKind, error) {
	switch kind := ChannelConstraintKind(strings.TrimSpace(name)); kind {
	case ChannelsUnconstrained, ChannelsConstrained:
		return kind, nil
	default:
		return "", fmt.Errorf("%w: constraint %q is not UNCONSTRAINED or CONSTRAINED", ErrInvalidChannelSelectionSourcing, name)
	}
}

// ChannelCandidateSourcing 是一个候选的指名，都是别的登记册上的引用：账号使用授权的登记标识；供应商协议的对象与
// 版本；采购价卡的方案标识与版本。两格版本空即随换版，不空即锁定那一版。
type ChannelCandidateSourcing struct {
	Candidate        ChannelCandidateID
	Authorization    string
	Agreement        string
	AgreementVersion string
	BuyPlan          string
	BuyPlanVersion   string
}

// ChannelSelectionSourcingSpec 是一份取数登记的内容。
type ChannelSelectionSourcingSpec struct {
	Tenant TenantID
	Scope  CommercialScopeReference
	// Constraint 与 AllowedChannels 是客户渠道约束：限定时至少点名一个渠道，无约束时不得点名。
	Constraint      ChannelConstraintKind
	AllowedChannels []ChannelCandidateID
	// PricingScope 是各候选的采购价卡所在的计价范围。一次择优用同一份计价输入去评各候选的卡，输入只带一个计价范围，
	// 所以要参选的卡都得登在这个范围下。
	//
	// 登记上没有被授权人：账号该授给谁由这一票受理时解析出的责任法人定，在翻译时从闭包读，不由租户另登一份——另登
	// 的那份能与合同不一致，一个范围下两个法人各签的线路也就只能择优一条。
	PricingScope string
	Candidates   []ChannelCandidateSourcing
}

// ChannelSelectionSourcing 是一份立得住的取数登记。
type ChannelSelectionSourcing struct {
	spec ChannelSelectionSourcingSpec
}

// NewChannelSelectionSourcing 是登记与读回共用的形状门。
func NewChannelSelectionSourcing(spec ChannelSelectionSourcingSpec) (ChannelSelectionSourcing, error) {
	none := ChannelSelectionSourcing{}
	if !spec.Tenant.valid() || !spec.Scope.valid() {
		return none, fmt.Errorf("%w: tenant and scope are required", ErrInvalidChannelSelectionSourcing)
	}
	switch spec.Constraint {
	case ChannelsUnconstrained:
		if len(spec.AllowedChannels) != 0 {
			return none, fmt.Errorf("%w: an unconstrained scope names no allowed channel", ErrInvalidChannelSelectionSourcing)
		}
	case ChannelsConstrained:
		if len(spec.AllowedChannels) == 0 {
			return none, fmt.Errorf("%w: a constrained scope names at least one allowed channel", ErrInvalidChannelSelectionSourcing)
		}
	default:
		return none, fmt.Errorf("%w: constraint is required", ErrInvalidChannelSelectionSourcing)
	}
	allowed := make(map[ChannelCandidateID]struct{}, len(spec.AllowedChannels))
	for _, channel := range spec.AllowedChannels {
		if !channel.valid() {
			return none, fmt.Errorf("%w: an allowed channel is blank", ErrInvalidChannelSelectionSourcing)
		}
		if _, twice := allowed[channel]; twice {
			return none, fmt.Errorf("%w: allowed channel %s is named twice", ErrInvalidChannelSelectionSourcing, channel)
		}
		allowed[channel] = struct{}{}
	}
	if !sourcingReference(spec.PricingScope) {
		return none, fmt.Errorf("%w: pricingScope is required", ErrInvalidChannelSelectionSourcing)
	}
	seen := make(map[ChannelCandidateID]struct{}, len(spec.Candidates))
	for _, candidate := range spec.Candidates {
		if !candidate.Candidate.valid() {
			return none, fmt.Errorf("%w: a candidate is blank", ErrInvalidChannelSelectionSourcing)
		}
		if _, twice := seen[candidate.Candidate]; twice {
			return none, fmt.Errorf("%w: candidate %s is named twice", ErrInvalidChannelSelectionSourcing, candidate.Candidate)
		}
		seen[candidate.Candidate] = struct{}{}
		for field, text := range map[string]string{
			"authorization": candidate.Authorization, "agreement": candidate.Agreement, "buyPlan": candidate.BuyPlan,
		} {
			if !sourcingReference(text) {
				return none, fmt.Errorf("%w: candidate %s: %s is required", ErrInvalidChannelSelectionSourcing, candidate.Candidate, field)
			}
		}
		for field, text := range map[string]string{
			"agreementVersion": candidate.AgreementVersion, "buyPlanVersion": candidate.BuyPlanVersion,
		} {
			if text != "" && !sourcingReference(text) {
				return none, fmt.Errorf("%w: candidate %s: %s is not a version label", ErrInvalidChannelSelectionSourcing, candidate.Candidate, field)
			}
		}
	}
	spec.AllowedChannels = append([]ChannelCandidateID(nil), spec.AllowedChannels...)
	spec.Candidates = append([]ChannelCandidateSourcing(nil), spec.Candidates...)
	return ChannelSelectionSourcing{spec: spec}, nil
}

// sourcingReference 收一格别处登记册上的引用：不空、两端没有空白、不带控制字符、不过长。
func sourcingReference(text string) bool {
	return text != "" && strings.TrimSpace(text) == text && len(text) <= 200 && strings.IndexFunc(text, unicode.IsControl) < 0
}

func (sourcing ChannelSelectionSourcing) Tenant() TenantID                { return sourcing.spec.Tenant }
func (sourcing ChannelSelectionSourcing) Scope() CommercialScopeReference { return sourcing.spec.Scope }
func (sourcing ChannelSelectionSourcing) Constraint() ChannelConstraintKind {
	return sourcing.spec.Constraint
}
func (sourcing ChannelSelectionSourcing) PricingScope() string { return sourcing.spec.PricingScope }

// AllowedChannels 交回限定的那几个渠道的副本；无约束时为空。
func (sourcing ChannelSelectionSourcing) AllowedChannels() []ChannelCandidateID {
	return append([]ChannelCandidateID(nil), sourcing.spec.AllowedChannels...)
}

// Candidates 按登记的次序交回各候选的指名的副本。
func (sourcing ChannelSelectionSourcing) Candidates() []ChannelCandidateSourcing {
	return append([]ChannelCandidateSourcing(nil), sourcing.spec.Candidates...)
}

// CandidateSourcing 交回一个候选的指名；这个候选没登即第二个返回值为假。
func (sourcing ChannelSelectionSourcing) CandidateSourcing(candidate ChannelCandidateID) (ChannelCandidateSourcing, bool) {
	for _, registered := range sourcing.spec.Candidates {
		if registered.Candidate == candidate {
			return registered, true
		}
	}
	return ChannelCandidateSourcing{}, false
}
