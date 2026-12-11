package dispatch

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
)

// 停放：预算耗尽的信封移出 outbox 分区，由派发器自己的表接着送。
//
// 框架（idp-bento-go）的存储合同只有 Claim / MarkPublished / RecordFailure / Abandon：每次认领加一次尝试，每次记失败加一次
// 失败，到上限落 ABANDONED，没有「推后而不计次」的口，也没有按失败种类分开的预算。两道上限倒都是调用方逐次传的参数
// （OutboxClaim.MaxAttempts、DeliveryFailure.MaxFailures），所以失败码怎么分、到上限之后怎么办，可以全留在本包定，不动框架。
//
// 不在原分区里往后推，是因为分区按入队序串行：头上那一份推后一小时，同分区后面的信封就一起等一小时，而有的分区键粗到整个
// 租户。移出分区与今天落 ABANDONED 时分区照常往下走是同一个次序语义，多出来的只是一条把它送到的路。

// failureClaimLimitExceeded 是认领次数到顶时落下的码。字面量与框架自己在认领处弃单时写的相同：同一种情形在库里只有一种码。
const failureClaimLimitExceeded eventing.FailureCode = "outbox.claim_limit_exceeded"

// Abandonment 是一份刚在 outbox 里落 ABANDONED 的投递，连同落下的理由与之后怎么办。
type Abandonment struct {
	Delivery eventing.Delivery
	Code     eventing.FailureCode
	// Cause 是最后一次的原始错误；认领次数到顶时没有这次发布，为 nil。
	Cause error
	At    time.Time
	// RedriveAt 非零表示消费方未决、到点自动重投；零值表示不再自动重投，等人在页面上决定。
	RedriveAt time.Time
}

// AbandonmentLedger 收下停放的投递。Park 在 outbox 落 ABANDONED 的同一笔事务里调：两边要么一起落，要么都不落——只落了
// 前一半，信封就既不在分区里、也不在停放表里，正是本包要消灭的那种无声丢失。
type AbandonmentLedger interface {
	Park(ctx context.Context, abandonment Abandonment) error
}

// RedrivePolicy 是停放之后的重投节奏。零值不可用，各格由装配方从部署形态给出。
type RedrivePolicy struct {
	// RetryAfter 是起步间隔，与派发一拍的 Config.RetryAfter 同一个数：未决按它翻倍退避，硬失败按它原样重试。
	RetryAfter time.Duration
	// BackoffCeiling 是未决退避的封顶：等多久再试一次，最多这么久。
	BackoffCeiling time.Duration
	// Horizon 是未决自动重投的期限，从停放（或人请求重新投递）那一刻起算；过了就改记 ABANDONED 等人，不让它无人看见地永远转。
	Horizon time.Duration
	// MaxHardFailures 是重投途中硬失败的预算，与派发一拍的 Config.MaxAttempts 同一个数：硬失败的预算不因停放而变宽。
	MaxHardFailures uint32
}

func (policy RedrivePolicy) validate() error {
	if policy.RetryAfter <= 0 || policy.BackoffCeiling <= 0 || policy.Horizon <= 0 || policy.MaxHardFailures == 0 {
		return errors.New("dispatch: redrive policy fields must all be positive")
	}
	return nil
}

// backoff 是第 n 次（从 0 起）未决重投之前要等多久：RetryAfter·2^(n+1)，封顶 BackoffCeiling。从 2 倍起，是因为停放之前
// 已经在分区里按 RetryAfter 原样试过一整轮预算。
func (policy RedrivePolicy) backoff(n uint32) time.Duration {
	wait := policy.RetryAfter
	for step := uint32(0); step <= n; step++ {
		if wait >= policy.BackoffCeiling/2 {
			return policy.BackoffCeiling
		}
		wait *= 2
	}
	if wait > policy.BackoffCeiling {
		return policy.BackoffCeiling
	}
	return wait
}

// firstRedriveAt 是一份刚停放的投递什么时候第一次自动重投：只有未决才有，别的码答零值。
func (policy RedrivePolicy) firstRedriveAt(code eventing.FailureCode, at time.Time) time.Time {
	if code != failureConsumerUndecided {
		return time.Time{}
	}
	return at.Add(policy.backoff(0))
}

// WithAbandonmentLedger 让预算耗尽的信封停放而不是无声留在 ABANDONED 里。transactor 必须与 outbox 的存储同一个库：
// 框架的 RecordFailure / Abandon 在已有事务里嵌套进去，停放与落 ABANDONED 才是同一笔。
//
// 不注入时派发一拍与今天逐字相同（ADR-0095 Decision 四的同一条纪律）。注入后有两处不同，都只在预算耗尽那一刻：
// 落下的那一笔同时写停放表；认领上限多给框架一次，让「租约一再过期、从没记上失败」的那种信封最后一次被认领时由本包
// 弃单并停放，而不是在框架的认领处无声弃掉——发布次数不变，到顶那一次不发布。
func WithAbandonmentLedger(ledger AbandonmentLedger, transactor application.Transactor, policy RedrivePolicy) Option {
	return func(dispatcher *Dispatcher) {
		dispatcher.ledger = ledger
		dispatcher.transactor = transactor
		dispatcher.redrivePolicy = policy
	}
}
