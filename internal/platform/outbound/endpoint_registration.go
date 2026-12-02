package outbound

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"
)

// 本文件是登记一个出向端点时两道共用的门：地址收不收、凭据变量名是不是这个租户的。面单渠道端点与轨迹源端点各在自己的
// 上下文里登记，这两道门的判据却是同一句（dox/decisions.md「面单渠道」），各写一份迟早有一份先松。
//
// 两道门都只看字符串：不解析域名、不发起任何调用。

// ErrEndpointRegistrationRefused 是这两道门的拒绝。
var ErrEndpointRegistrationRefused = errors.New("outbound: endpoint registration refused")

// ParseEndpointAddress 收一个出向端点的地址：只收绝对的 https、不带账号口令；回环上的 http 另收，给本机沙箱替身用。
//
// 明文 http 只许回环，是因为连接器会把凭据随请求送到这个地址；主机名按整段比，`localhost.evil.example` 不是回环。
func ParseEndpointAddress(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !parsed.IsAbs() || parsed.Hostname() == "" {
		return nil, fmt.Errorf("%w: endpoint must be an absolute URL", ErrEndpointRegistrationRefused)
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("%w: endpoint carries userinfo", ErrEndpointRegistrationRefused)
	}
	switch parsed.Scheme {
	case "https":
	case "http":
		if ip := net.ParseIP(parsed.Hostname()); parsed.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return nil, fmt.Errorf("%w: plain http is only for a loopback endpoint", ErrEndpointRegistrationRefused)
		}
	default:
		return nil, fmt.Errorf("%w: scheme %q", ErrEndpointRegistrationRefused, parsed.Scheme)
	}
	return parsed, nil
}

// credentialVariableSeparator 隔开租户段与名字。租户段按第一处分隔符切出来再整段比，不按前缀比：按前缀比的话，租户 `A`
// 的前缀也是租户 `A-B` 的变量名的前缀。
const credentialVariableSeparator = "__"

var credentialVariableOwnName = regexp.MustCompile(`^[A-Z0-9][A-Z0-9_]*$`)

// CredentialTenantSegment 交回凭据变量名里的租户段：租户标识转大写，字母数字之外的字符各换成一个下划线。两个租户标识
// 只差大小写或标点时租户段相同；换出来的段里含分隔符的租户指名不了任何变量（CredentialVariableBelongsTo 拒）。
func CredentialTenantSegment(tenant string) string {
	var segment strings.Builder
	for _, character := range strings.ToUpper(tenant) {
		if (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9') {
			segment.WriteRune(character)
			continue
		}
		segment.WriteByte('_')
	}
	return segment.String()
}

// CredentialVariableShape 交回某租户在某前缀下的变量名该长什么样，给拒绝时的说明用。
func CredentialVariableShape(prefix, tenant string) string {
	return prefix + CredentialTenantSegment(tenant) + credentialVariableSeparator + "<NAME>"
}

// CredentialVariableBelongsTo 核一个凭据变量名是不是这个租户的：前缀、租户段、分隔符、名字四段都对。
//
// 凭据只登变量名、值留在运行环境里。名字不限定，一次登记就能把进程环境里的任何值当凭据送出去；名字不绑租户，同一进程
// 里的另一个租户就能把端点指向自己的地址、指名别家的变量。
func CredentialVariableBelongsTo(prefix, tenant, name string) bool {
	body, prefixed := strings.CutPrefix(name, prefix)
	if !prefixed || strings.TrimSpace(tenant) == "" {
		return false
	}
	segment, ownName, separated := strings.Cut(body, credentialVariableSeparator)
	return separated && segment == CredentialTenantSegment(tenant) && credentialVariableOwnName.MatchString(ownName)
}
