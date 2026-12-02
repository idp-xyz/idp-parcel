package domain

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 本文件是「渠道端点」：一个渠道账号对到的连接器配置——走哪家适配器、去哪个地址、凭据在运行环境里叫什么、等多久、
// 委托资料里哪几条喂给面单请求的哪一格，以及这家渠道要的其余固定取值。它是实例半边（ADR-0090 决定五「未配置即不得
// 发起」里那个「配置」），登记进来之前连接器对这个账号一律答`出向未配置`。
//
// 凭据只记变量名、不记值，形同通知渠道的纪律：连接器会把变量的值当密钥送出去，不限定名字就等于一次登记能把进程环境里
// 的任何值送出去。名字另绑到租户上：端点的地址是登记的人填的，名字不绑租户的话，一个租户可以把端点指向自己的地址、
// 再指名另一个租户的变量，连接器就把那一家的渠道凭据送过去（dox/decisions.md「面单渠道」）。

var ErrInvalidLabelChannelEndpoint = errors.New("parcel shipment: invalid label channel endpoint")

// LabelChannelCredentialPrefix 是渠道凭据变量名必带的前缀；其后是租户段、两个下划线、租户自己起的名字。
const LabelChannelCredentialPrefix = "IDP_PARCEL_LABEL_"

// labelChannelCredentialSeparator 隔开租户段与名字。租户段按第一处分隔符切出来再整段比，不按前缀比：按前缀比的话，
// 租户 `A` 的前缀也是租户 `A-B` 的变量名的前缀。
const labelChannelCredentialSeparator = "__"

var labelChannelCredentialOwnName = regexp.MustCompile(`^[A-Z0-9][A-Z0-9_]*$`)

// LabelChannelCredentialTenantSegment 交回凭据变量名里的租户段：租户标识转大写，字母数字之外的字符各换成一个下划线。
// 两个租户标识只差大小写或标点时租户段相同；换出来的段里含分隔符的租户登记不了端点（NewLabelChannelEndpoint 拒）。
func LabelChannelCredentialTenantSegment(tenant TenantID) string {
	var segment strings.Builder
	for _, character := range strings.ToUpper(tenant.String()) {
		if (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9') {
			segment.WriteRune(character)
			continue
		}
		segment.WriteByte('_')
	}
	return segment.String()
}

// labelChannelCredentialBelongsTo 核变量名是不是这个租户的：前缀、租户段、分隔符、名字四段都对。
func labelChannelCredentialBelongsTo(tenant TenantID, name string) bool {
	body, prefixed := strings.CutPrefix(name, LabelChannelCredentialPrefix)
	if !prefixed {
		return false
	}
	segment, ownName, separated := strings.Cut(body, labelChannelCredentialSeparator)
	return separated && segment == LabelChannelCredentialTenantSegment(tenant) && labelChannelCredentialOwnName.MatchString(ownName)
}

// LabelChannelKind 是走哪家适配器的名字（`USPS`……）。它是产品策略的词：随产品发布的适配器各认一个，登记一个产品里
// 没有的词不是错——那是「这家适配器还没随产品发布」，组合根对它答未配置。
type LabelChannelKind struct{ requiredValue }

func NewLabelChannelKind(value string) (LabelChannelKind, error) {
	required, err := newRequiredValue("label channel kind", strings.ToUpper(strings.TrimSpace(value)))
	return LabelChannelKind{required}, err
}

// LabelChannelEndpointSpec 是登记一个渠道端点的全部输入。
//
// Settings 是这家渠道要的、委托资料里没有的固定取值（USPS 的 mailClass、processingCategory、CRID、MID……），键由适配器定义
// 并在它的文档里列出，登记不认内容。寄收件地址与件的重量尺寸不在这里——它们是委托资料上的地址要素与声明测量，按产品自己
// 的要素名读，不经任何映射。
type LabelChannelEndpointSpec struct {
	Tenant         TenantID
	ChannelAccount ChannelAccountReference
	Kind           LabelChannelKind
	Endpoint       string
	CredentialVar  string
	Timeout        time.Duration
	Settings       map[string]string
}

// LabelChannelEndpoint 是登记好的一个渠道端点。
type LabelChannelEndpoint struct {
	tenant         TenantID
	channelAccount ChannelAccountReference
	kind           LabelChannelKind
	endpoint       *url.URL
	credentialVar  string
	timeout        time.Duration
	settings       map[string]string
}

// NewLabelChannelEndpoint 把登记输入过门：地址只收绝对的 https（回环上的 http 给本机沙箱替身用）、不带账号口令；凭据变量
// 名必带前缀与本租户的租户段；超时必须给且为正（ADR-0090 决定五：没有默认超时）；固定取值的键不能空白。
func NewLabelChannelEndpoint(spec LabelChannelEndpointSpec) (LabelChannelEndpoint, error) {
	if !spec.Tenant.valid() || !spec.ChannelAccount.valid() || !spec.Kind.valid() {
		return LabelChannelEndpoint{}, fmt.Errorf("%w: tenant, channel account and kind are required", ErrInvalidLabelChannelEndpoint)
	}
	parsed, err := url.Parse(strings.TrimSpace(spec.Endpoint))
	if err != nil || !parsed.IsAbs() || parsed.Hostname() == "" {
		return LabelChannelEndpoint{}, fmt.Errorf("%w: endpoint must be an absolute URL", ErrInvalidLabelChannelEndpoint)
	}
	if parsed.User != nil {
		return LabelChannelEndpoint{}, fmt.Errorf("%w: endpoint carries userinfo", ErrInvalidLabelChannelEndpoint)
	}
	switch parsed.Scheme {
	case "https":
	case "http":
		if ip := net.ParseIP(parsed.Hostname()); parsed.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return LabelChannelEndpoint{}, fmt.Errorf("%w: plain http is only for a loopback endpoint", ErrInvalidLabelChannelEndpoint)
		}
	default:
		return LabelChannelEndpoint{}, fmt.Errorf("%w: scheme %q", ErrInvalidLabelChannelEndpoint, parsed.Scheme)
	}
	credential := strings.TrimSpace(spec.CredentialVar)
	if !labelChannelCredentialBelongsTo(spec.Tenant, credential) {
		return LabelChannelEndpoint{}, fmt.Errorf("%w: credential variable must be named %s%s%s<NAME>", ErrInvalidLabelChannelEndpoint,
			LabelChannelCredentialPrefix, LabelChannelCredentialTenantSegment(spec.Tenant), labelChannelCredentialSeparator)
	}
	if spec.Timeout <= 0 {
		return LabelChannelEndpoint{}, fmt.Errorf("%w: timeout must be positive", ErrInvalidLabelChannelEndpoint)
	}
	settings := make(map[string]string, len(spec.Settings))
	for key, value := range spec.Settings {
		if strings.TrimSpace(key) == "" {
			return LabelChannelEndpoint{}, fmt.Errorf("%w: blank settings key", ErrInvalidLabelChannelEndpoint)
		}
		settings[strings.TrimSpace(key)] = value
	}
	return LabelChannelEndpoint{
		tenant: spec.Tenant, channelAccount: spec.ChannelAccount, kind: spec.Kind, endpoint: parsed,
		credentialVar: credential, timeout: spec.Timeout, settings: settings,
	}, nil
}

func (endpoint LabelChannelEndpoint) Tenant() TenantID { return endpoint.tenant }
func (endpoint LabelChannelEndpoint) ChannelAccount() ChannelAccountReference {
	return endpoint.channelAccount
}
func (endpoint LabelChannelEndpoint) Kind() LabelChannelKind { return endpoint.kind }
func (endpoint LabelChannelEndpoint) Endpoint() string       { return endpoint.endpoint.String() }
func (endpoint LabelChannelEndpoint) CredentialVar() string  { return endpoint.credentialVar }
func (endpoint LabelChannelEndpoint) Timeout() time.Duration { return endpoint.timeout }

// Setting 交回某个固定取值；没登即第二个返回值为假。
func (endpoint LabelChannelEndpoint) Setting(key string) (string, bool) {
	value, found := endpoint.settings[key]
	return value, found
}

// Settings 交回副本。
func (endpoint LabelChannelEndpoint) Settings() map[string]string {
	copied := make(map[string]string, len(endpoint.settings))
	for key, value := range endpoint.settings {
		copied[key] = value
	}
	return copied
}

// SettingKeys 按序交回全部键，给读面稳定排版。
func (endpoint LabelChannelEndpoint) SettingKeys() []string {
	keys := make([]string, 0, len(endpoint.settings))
	for key := range endpoint.settings {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
