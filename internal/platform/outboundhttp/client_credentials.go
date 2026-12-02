// Package outboundhttp 放各家出向适配器共用的 HTTP 传输件。它与 outbound 分两个包：outbound 是出向缝本身，不许看见
// 传输层；这里的东西只给适配器用，适配器读状态码、判处置，本包不替它们判。
package outboundhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// ClientCredentialTokens 取并缓存 OAuth 客户端凭据令牌：向令牌口 POST 一份 JSON（grant_type、client_id、client_secret），
// 读回 access_token 与 expires_in，缓存到过期前一分钟。同一家平台的几只适配器（买面单、拉轨迹）各持一只。
//
// 缓存键由调用方给，且要带上端点地址：只按凭据变量名的话，同一个变量重登到另一个地址（测试环境换生产环境）之后，头一份
// 令牌会被带到新地址上去。
type ClientCredentialTokens struct {
	client *http.Client
	now    func() time.Time

	mutex  sync.Mutex
	cached map[string]cachedToken
}

type cachedToken struct {
	value   string
	expires time.Time
}

// NewClientCredentialTokens 收调用方的 client 与时钟；都不给默认——适配器已经有自己的那一只（不跟随重定向）。
func NewClientCredentialTokens(client *http.Client, now func() time.Time) *ClientCredentialTokens {
	return &ClientCredentialTokens{client: client, now: now, cached: map[string]cachedToken{}}
}

// TokenCacheKey 把凭据变量名与端点地址拼成缓存键。
func TokenCacheKey(credentialVariable, base string) string {
	return credentialVariable + "\x00" + base
}

// Token 交回一份可用的令牌。第二个返回值非空即没取到、说明为什么——此刻业务请求还没发出去，调用方拿它当
// `确证未受理`的实据。线路上的错同样落在这一格，不交 error：令牌口是幂等的，没取到就是没取到。
func (tokens *ClientCredentialTokens) Token(ctx context.Context, tokenURL string, timeout time.Duration, cacheKey, clientID, clientSecret string) (string, string) {
	tokens.mutex.Lock()
	if cached, found := tokens.cached[cacheKey]; found && tokens.now().Before(cached.expires) {
		tokens.mutex.Unlock()
		return cached.value, ""
	}
	tokens.mutex.Unlock()

	body, _ := json.Marshal(map[string]string{"grant_type": "client_credentials", "client_id": clientID, "client_secret": clientSecret})
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, bytes.NewReader(body))
	if err != nil {
		return "", "token request could not be formed: " + err.Error()
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := tokens.client.Do(request)
	if err != nil {
		return "", "token endpoint not reached: " + err.Error()
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", "token endpoint answer could not be read: " + err.Error()
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Sprintf("token endpoint answered HTTP %d", response.StatusCode)
	}
	var parsed struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil || strings.TrimSpace(parsed.AccessToken) == "" {
		return "", "token endpoint answered without access_token"
	}
	tokens.mutex.Lock()
	tokens.cached[cacheKey] = cachedToken{value: parsed.AccessToken, expires: tokens.now().Add(time.Duration(parsed.ExpiresIn)*time.Second - time.Minute)}
	tokens.mutex.Unlock()
	return parsed.AccessToken, ""
}

// Forget 丢掉缓存里的那一份。对端在业务口答 401 时调：令牌被对端提前作废的话，留着它到期之前每一笔都会失败。
func (tokens *ClientCredentialTokens) Forget(cacheKey string) {
	tokens.mutex.Lock()
	delete(tokens.cached, cacheKey)
	tokens.mutex.Unlock()
}

// TransportDisposition 判线路上的错落哪一格：连接没建立（拨号失败、域名解不出）是请求没发出去的实据，`确证未受理`；
// 超时与其余的错请求都可能已经写出，一律`答案未确定`（ADR-0090 决定二：超时没有例外）。
//
// 这一步不读状态码——没有答复可读；读状态码判处置仍是各家适配器自己的事。
func TransportDisposition(err error) outbound.Outcome {
	var operation *net.OpError
	if errors.As(err, &operation) && operation.Op == "dial" {
		return outbound.NotAccepted("connection not established: " + operation.Err.Error())
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return outbound.NotAccepted("host not resolved: " + dnsErr.Error())
	}
	return outbound.Undetermined()
}
