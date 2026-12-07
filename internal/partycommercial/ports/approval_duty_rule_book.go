package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// ApprovalDutyRuleRecord 是册上那一条审批职责规则连同登记事实：何时登的、谁登的。受控命令登记的行没有操作者，
// Registrant 是零值——零值不读成任何人。
type ApprovalDutyRuleRecord struct {
	Rule         domain.ApprovalDutyRule
	RegisteredAt time.Time
	Registrant   domain.OperatorSubjectReference
}

// ApprovalDutyRuleBook 是管理台登记面消费的那一面：带登记人写、连登记事实读。判据与 ApprovalDutyRuleRegistry 是同一条
// （一租户一条、同内容是重放、异内容是冲突而不覆盖），差别只在这一面必须说得出登记人。
type ApprovalDutyRuleBook interface {
	ReadApprovalDutyRuleRecord(ctx context.Context, tenant domain.TenantID) (ApprovalDutyRuleRecord, bool, error)
	RegisterApprovalDutyRule(
		ctx context.Context,
		rule domain.ApprovalDutyRule,
		registrant domain.OperatorSubjectReference,
	) (ApprovalDutyRuleSaveOutcome, error)
}

// HoldableApproverLevels 答操作者主体可能持有的等级全集。批准门拿规则要求的等级去比批准者的授予集；规则若要求一个
// 谁都不可能持有的等级，批准门就永远答批准者不合格，而规则撞键不覆盖——所以登记面要先知道哪些等级持得到。
type HoldableApproverLevels interface {
	HoldableApproverLevels() []domain.AuthorityLevel
}
