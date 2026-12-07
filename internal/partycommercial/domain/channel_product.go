package domain

import (
	"errors"
	"time"
)

// ErrInvalidChannelProductRegistration 拒绝立不住的渠道产品登记信封。
var ErrInvalidChannelProductRegistration = errors.New("party commercial: invalid channel product registration")

// ChannelProductName 是渠道产品给人看的名称，如「Meridian · UPS Ground」。
type ChannelProductName struct{ requiredValue }

func NewChannelProductName(value string) (ChannelProductName, error) {
	required, err := newRequiredValue("channel product name", value)
	return ChannelProductName{required}, err
}

// ChannelProductBasisReference 指向一次渠道产品登记所依据的东西（渠道合作确认、价目表、停用通知）。
// 不与 MappingBasisReference 共用：登记渠道产品与把它配给某个服务产品是两件事，依据取自不同的文件。
type ChannelProductBasisReference struct{ requiredValue }

func NewChannelProductBasisReference(value string) (ChannelProductBasisReference, error) {
	required, err := newRequiredValue("channel product basis reference", value)
	return ChannelProductBasisReference{required}, err
}

// ChannelProductSpec 是一笔渠道产品登记的正文。
//
// Provider 是渠道服务方：卖这项服务、开面单、开账单的那一方，经渠道商买的是渠道商，直签的是承运商自己。
// Carrier 是标称承运商：这项服务名义上走哪家的网络，可缺（零值即没声明）。它只供人看与筛选，不是实际承运商的
// 证据——包裹实际由谁运，由 transport-fulfillment 凭收寄扫描、交接等证据判断，品牌与单号都不算来源。
type ChannelProductSpec struct {
	Name      ChannelProductName
	Provider  PartyID
	Carrier   PartyID
	Effective EffectiveInterval
	Basis     ChannelProductBasisReference
}

// ChannelProductRegistration 给一个渠道产品一个登记册身份：租户 + 渠道产品标识 + 修订。标识就是映射、账号使用授权与
// 渠道择优取数里引用的那一串；改名、换服务方或停用都形成新修订，不原地改写。停用是带上结束时刻的新修订。
type ChannelProductRegistration struct {
	tenant   TenantID
	channel  ChannelProductReference
	revision int
	spec     ChannelProductSpec
}

func NewChannelProductRegistration(
	tenant TenantID,
	channel ChannelProductReference,
	revision int,
	spec ChannelProductSpec,
) (ChannelProductRegistration, error) {
	if !tenant.valid() || !channel.valid() || revision < 1 ||
		!spec.Name.valid() || !spec.Provider.valid() || !spec.Effective.valid() || !spec.Basis.valid() {
		return ChannelProductRegistration{}, ErrInvalidChannelProductRegistration
	}
	return ChannelProductRegistration{tenant: tenant, channel: channel, revision: revision, spec: spec}, nil
}

func (registration ChannelProductRegistration) Tenant() TenantID { return registration.tenant }

func (registration ChannelProductRegistration) Channel() ChannelProductReference {
	return registration.channel
}

func (registration ChannelProductRegistration) Revision() int { return registration.revision }

func (registration ChannelProductRegistration) Name() ChannelProductName {
	return registration.spec.Name
}

func (registration ChannelProductRegistration) Provider() PartyID { return registration.spec.Provider }

// Carrier 交回标称承运商，第二个返回值为 false 即没声明。
func (registration ChannelProductRegistration) Carrier() (PartyID, bool) {
	return registration.spec.Carrier, registration.spec.Carrier.valid()
}

func (registration ChannelProductRegistration) Effective() EffectiveInterval {
	return registration.spec.Effective
}

func (registration ChannelProductRegistration) Basis() ChannelProductBasisReference {
	return registration.spec.Basis
}

// CoversStartOf 答引用它的那一笔（映射或账号使用授权）从起点起能不能指着它：起点落在渠道产品的有效区间里。
// 还没开始的渠道产品不能先被指着，已停用的不再收新的引用；已登记的引用不因渠道产品后来停用而追溯。
func (registration ChannelProductRegistration) CoversStartOf(interval EffectiveInterval) bool {
	return registration.spec.Effective.Contains(interval.StartsAt())
}

// OfferedAt 答这一时刻能不能新用这个渠道产品下单：时刻落在有效区间里。已停用的不再被择优选中。
func (registration ChannelProductRegistration) OfferedAt(at time.Time) bool {
	return registration.spec.Effective.Contains(at)
}
