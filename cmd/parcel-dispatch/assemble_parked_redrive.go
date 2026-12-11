package main

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
)

// parkedRedriveBeat 在派发一拍之后跑一拍停放重投（dispatch.Redriver）：预算耗尽而停放的信封，未决的到点经同一只发布通道再送，
// 有人请求了重新投递的立刻送。
//
// 重投之前先对一遍装配缺口（dispatch.AssemblyGapSettler）：每拍都对，不只在进程起来时对一次——修好装配要重新部署，部署
// 就是起一个新进程，而每拍对的代价只是部分索引上的一问；起来那一拍对上的与之后哪一拍对上的，走的是同一条路。这类事件有
// 路了，排回 WAITING 的行就在同一拍的重投里送出；登为终局了，直接了结。几步互不拦：哪一步报错别的照跑，错误合在一起交给
// Loop 记下。
type parkedRedriveBeat struct {
	inner    Beat
	gaps     *dispatch.AssemblyGapSettler
	redriver *dispatch.Redriver
}

func (beat parkedRedriveBeat) DispatchOnce(ctx context.Context) (int, error) {
	published, err := beat.inner.DispatchOnce(ctx)
	_, gapErr := beat.gaps.SettleOnce(ctx)
	redelivered, redriveErr := beat.redriver.RedriveOnce(ctx)
	return published + redelivered, errors.Join(err, gapErr, redriveErr)
}

// redrivePolicy 拼出停放之后的重投节奏。起步间隔与硬失败预算取派发一拍的同一个数：停放不让硬失败多出预算，未决从派发的
// 节奏起翻倍退避。
func (settings dispatchSettings) redrivePolicy() dispatch.RedrivePolicy {
	return dispatch.RedrivePolicy{
		RetryAfter:      settings.config.RetryAfter,
		BackoffCeiling:  settings.undecidedBackoffCeiling,
		Horizon:         settings.undecidedHorizon,
		MaxHardFailures: settings.config.MaxAttempts,
	}
}
