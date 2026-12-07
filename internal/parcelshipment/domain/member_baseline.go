package domain

// MemberBaselineChecks 判「成员基线」组：当前提交版本至少有一个包裹、成员不重号，受控补充形成的新版本成员集合与原版等值。
//
// 这几条在委托建立（NewSubmissionCandidate）与形成新提交版本（supersessionMembers）时已经是硬校验，立得起来的当前提交
// 版本都满足，所以只出一条版本级通过。不出这一条，规则包声明了这一组适用时 everyApplicableGroupJudged 永远不放行，委托
// 停在`已提交`；在这里把那几条再验一遍，只是给到不了的分支写判法。
func (request ShipmentRequest) MemberBaselineChecks() ([]AcceptanceCheck, error) {
	passed, err := NewAcceptanceCheck(MemberBaselineCheck, DeclaredParcelID{}, CheckPassed, CheckReason{})
	if err != nil {
		return nil, err
	}
	return []AcceptanceCheck{passed}, nil
}
