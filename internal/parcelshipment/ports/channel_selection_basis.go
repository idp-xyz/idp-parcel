package ports

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// ChannelSelectionBasisTranslator 把择优步选中的候选译成建立面单交易所需的「择优结果」（票
// `label-channel/29`）：候选标识本身是 party-commercial 的渠道产品引用，七类依据引用要从那一侧的账号使用
// 授权与供应商协议、以及委托接受时的商业解析上取——编排住应用层，架构门禁不许它导入 party-commercial，
// 所以它看得见的只有这个口，翻译只在 `adapters/partycommercial` 发生。
//
// 费率不在这里取：它随择优步带出（SelectedChannelCandidate.Rate），实现不再问 `parcel-pricing`。
//
// 停下的格由实现具名（授权 / 协议 / 接受时解析未配置、授权渠道不等于候选、授权不在有效期或已撤销、协议
// 不在有效期或已终止……），调用方一律不建立交易、不写决定记录——择优留痕在择优那一步已写完。
type ChannelSelectionBasisTranslator interface {
	TranslateSelectedCandidate(
		ctx context.Context,
		query ChannelSelectionQuery,
		selected domain.SelectedChannelCandidate,
	) (domain.SelectedChannelBasis, error)
}

// ChannelBasisStop 是翻译停下的一格，带一个稳定的停因码。具名停下的那几格（授权未配置、协议那一版不在用、渠道产品停用……）
// 由实现用它立错误值，调用方仍按 errors.Is 认各格；传输层按 ChannelBasisStopReasonOf 取码交给管理台，让经办的人看见停在
// 哪一格、去哪里改，而不只是「没有建立」。码只说租户自己登的配置，不带金额与别的客户，所以可以出到操作者面前。
type ChannelBasisStop struct {
	reason  string
	message string
}

// NewChannelBasisStop 立一格停下。reason 是大写下划线的稳定码，message 是给日志看的英文原文。
func NewChannelBasisStop(reason, message string) *ChannelBasisStop {
	return &ChannelBasisStop{reason: reason, message: message}
}

func (stop *ChannelBasisStop) Error() string  { return stop.message }
func (stop *ChannelBasisStop) Reason() string { return stop.reason }

// ChannelBasisStopReasonOf 在错误链上找具名的那一格并交回停因码；链上没有（依赖故障、写坏的查询）即空串。
func ChannelBasisStopReasonOf(err error) string {
	var stop *ChannelBasisStop
	if errors.As(err, &stop) {
		return stop.reason
	}
	return ""
}
