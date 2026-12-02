package domain

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是「轨迹源端点」：一个轨迹源对到的连接器配置——走哪家适配器、去哪个地址、凭据在运行环境里叫什么、等多久，以及
// 拉取节拍要的节拍参数：替哪个分配方的凭证去问、同一份凭证隔多久再问、一份凭证问多久为止、一拍最多问几份。它是实例半边
// （ADR-0090「未配置即拒」里那个「配置」），登记进来之前拉取节拍对这个源什么也不做。
//
// 节拍参数都没有默认：隔多久再问、问多久为止取决于承运商给这个账号的调用配额与这门生意的时效，产品替租户猜一个，
// 猜短了把配额耗尽、猜长了客户看不到轨迹。

var ErrInvalidTrackingSourceEndpoint = errors.New("transport fulfillment: invalid tracking source endpoint")

// MaxTrackingSourceTimeout 是一次调用最多等多久的上界。等多久是租户取值，上界是产品的：各租户的源排在同一只拉取循环里
// 依次问，一个源等着的时候别的租户的源都在它后面等，不设上界，一个租户登的数就能把别家的轨迹拖住。
const MaxTrackingSourceTimeout = time.Minute

// TrackingSourceCredentialPrefix 是轨迹源凭据变量名必带的前缀；其后是租户段、两个下划线、租户自己起的名字。变量名是不是
// 这个租户的、地址收不收，判据在 outbound 包里，与面单渠道端点共用一份。
const TrackingSourceCredentialPrefix = "IDP_PARCEL_TRACKING_"

// TrackingSourceKind 是走哪家适配器的名字（`USPS`……）。它是产品策略的词：随产品发布的适配器各认一个。登记一个产品里
// 没有的词收得下——那是「这家适配器还没随产品发布」；拉取节拍对它不发起任何调用，每一拍报它没准备好。
type TrackingSourceKind struct{ requiredValue }

func NewTrackingSourceKind(value string) (TrackingSourceKind, error) {
	required, err := newRequiredValue("tracking source kind", strings.ToUpper(strings.TrimSpace(value)))
	return TrackingSourceKind{required}, err
}

// TrackingSourceEndpointSpec 是登记一个轨迹源端点的全部输入。
//
// Source 与有效时间规则、里程碑映射里登记的是同一个词。Assigner 是外部承运凭证登记册上的分配方：这个源只替这一个分配方
// 发出的凭证去问。PullWindow 从凭证的适用起点算起——认领不解释原始状态词，「已经妥投所以不必再问」这一句本上下文说不出，
// 停下来只能凭时间，或凭凭证被作废、失效、替代。
type TrackingSourceEndpointSpec struct {
	Tenant             TenantID
	Source             TrackingSourceReference
	Kind               TrackingSourceKind
	Endpoint           string
	CredentialVar      string
	Timeout            time.Duration
	Assigner           CredentialAssignerReference
	PullInterval       time.Duration
	PullWindow         time.Duration
	MaxSubjectsPerBeat int
}

// TrackingSourceEndpoint 是登记好的一个轨迹源端点。
type TrackingSourceEndpoint struct {
	tenant             TenantID
	source             TrackingSourceReference
	kind               TrackingSourceKind
	endpoint           *url.URL
	credentialVar      string
	timeout            time.Duration
	assigner           CredentialAssignerReference
	pullInterval       time.Duration
	pullWindow         time.Duration
	maxSubjectsPerBeat int
}

// NewTrackingSourceEndpoint 把登记输入过门：地址过 outbound.ParseEndpointAddress，凭据变量名过
// outbound.CredentialVariableBelongsTo；超时、拉取间隔、拉取期与一拍份数必须给且为正，超时不超过 MaxTrackingSourceTimeout。
func NewTrackingSourceEndpoint(spec TrackingSourceEndpointSpec) (TrackingSourceEndpoint, error) {
	if !spec.Tenant.valid() || !spec.Source.valid() || !spec.Kind.valid() || !spec.Assigner.valid() {
		return TrackingSourceEndpoint{}, fmt.Errorf("%w: tenant, source, kind and assigner are required", ErrInvalidTrackingSourceEndpoint)
	}
	parsed, err := outbound.ParseEndpointAddress(spec.Endpoint)
	if err != nil {
		return TrackingSourceEndpoint{}, fmt.Errorf("%w: %w", ErrInvalidTrackingSourceEndpoint, err)
	}
	credential := strings.TrimSpace(spec.CredentialVar)
	if !outbound.CredentialVariableBelongsTo(TrackingSourceCredentialPrefix, spec.Tenant.String(), credential) {
		return TrackingSourceEndpoint{}, fmt.Errorf("%w: credential variable must be named %s", ErrInvalidTrackingSourceEndpoint,
			outbound.CredentialVariableShape(TrackingSourceCredentialPrefix, spec.Tenant.String()))
	}
	if spec.Timeout <= 0 || spec.PullInterval <= 0 || spec.PullWindow <= 0 || spec.MaxSubjectsPerBeat <= 0 {
		return TrackingSourceEndpoint{}, fmt.Errorf("%w: timeout, pull interval, pull window and subjects per beat must be positive", ErrInvalidTrackingSourceEndpoint)
	}
	if spec.Timeout > MaxTrackingSourceTimeout {
		return TrackingSourceEndpoint{}, fmt.Errorf("%w: timeout must not exceed %s", ErrInvalidTrackingSourceEndpoint, MaxTrackingSourceTimeout)
	}
	return TrackingSourceEndpoint{
		tenant: spec.Tenant, source: spec.Source, kind: spec.Kind, endpoint: parsed, credentialVar: credential,
		timeout: spec.Timeout, assigner: spec.Assigner, pullInterval: spec.PullInterval, pullWindow: spec.PullWindow,
		maxSubjectsPerBeat: spec.MaxSubjectsPerBeat,
	}, nil
}

func (endpoint TrackingSourceEndpoint) Tenant() TenantID                { return endpoint.tenant }
func (endpoint TrackingSourceEndpoint) Source() TrackingSourceReference { return endpoint.source }
func (endpoint TrackingSourceEndpoint) Kind() TrackingSourceKind        { return endpoint.kind }
func (endpoint TrackingSourceEndpoint) Endpoint() string                { return endpoint.endpoint.String() }
func (endpoint TrackingSourceEndpoint) CredentialVar() string           { return endpoint.credentialVar }
func (endpoint TrackingSourceEndpoint) Timeout() time.Duration          { return endpoint.timeout }
func (endpoint TrackingSourceEndpoint) Assigner() CredentialAssignerReference {
	return endpoint.assigner
}
func (endpoint TrackingSourceEndpoint) PullInterval() time.Duration { return endpoint.pullInterval }
func (endpoint TrackingSourceEndpoint) PullWindow() time.Duration   { return endpoint.pullWindow }
func (endpoint TrackingSourceEndpoint) MaxSubjectsPerBeat() int     { return endpoint.maxSubjectsPerBeat }
