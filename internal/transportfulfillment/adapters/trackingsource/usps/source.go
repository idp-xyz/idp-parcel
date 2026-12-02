// Package usps 是对着 USPS APIs v3 公开规范接的轨迹源适配器（dox/decisions.md「产品形态」：连接器对着公开规范、沙箱或
// 模拟源接）。它只做线格式翻译与处置判定：一份凭证问一次，把 USPS 交回的每条轨迹事件原样包成一条待收编的素材——状态词
// 不解释，发生时间只取 USPS 给的 GMT 时间戳。
//
// 用到的两个口（都在登记的端点地址之下）：`POST /oauth2/v3/token`（client_credentials）、
// `GET /tracking/v3/tracking/{trackingNumber}?expand=DETAIL`。
package usps

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/platform/outboundhttp"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Kind 是本适配器在轨迹源端点上的名字。
const Kind = "USPS"

// Source 实现 ports.TrackingSource。
type Source struct {
	client *http.Client
	getenv func(string) string
	now    func() time.Time
	tokens *outboundhttp.ClientCredentialTokens
}

var (
	_ ports.TrackingSource          = (*Source)(nil)
	_ ports.TrackingSourceReadiness = (*Source)(nil)
)

// New 用给定的 client（nil 取不带超时的默认值——超时逐次按端点配置设在 ctx 上）、环境读取函数（nil 取 os.Getenv）与时钟。
// 不跟随重定向：请求带着令牌，跟过去会把它送到登记之外的地址。
func New(client *http.Client, getenv func(string) string, now func() time.Time) *Source {
	if client == nil {
		client = &http.Client{}
	}
	own := *client
	own.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if getenv == nil {
		getenv = os.Getenv
	}
	if now == nil {
		now = time.Now
	}
	return &Source{client: &own, getenv: getenv, now: now, tokens: outboundhttp.NewClientCredentialTokens(&own, now)}
}

// MissingConfiguration 列出发起之前就看得出的缺口：凭据变量在运行环境里没有值，或不是 clientId:clientSecret。
func (source *Source) MissingConfiguration(request ports.TrackingPullRequest) []string {
	if _, _, ok := source.credential(request.Configuration.CredentialReference()); !ok {
		return []string{"credential variable " + request.Configuration.CredentialReference()}
	}
	return nil
}

func (source *Source) credential(variable string) (clientID, clientSecret string, ok bool) {
	clientID, clientSecret, found := strings.Cut(source.getenv(variable), ":")
	if !found || strings.TrimSpace(clientID) == "" || strings.TrimSpace(clientSecret) == "" {
		return "", "", false
	}
	return clientID, clientSecret, true
}

// Pull 对请求里的那一份凭证问一次。USPS 一次只答一个跟踪号、每次交回它的全部事件，所以不分页：NextCursor 恒空。
//
// 处置：2xx 受理，事件逐条成素材；401 / 403 是请求在受理之前被挡，`确证未受理`；其余 4xx 是对端读过请求后的拒绝——刚买的
// 面单还没有任何扫描时 USPS 就这样答，那是正常的一格，下一个间隔再问；5xx、超时与读不动的答复一律`答案未确定`。
func (source *Source) Pull(ctx context.Context, request ports.TrackingPullRequest) (ports.TrackingPullOutcome, error) {
	offered := ports.TrackingPullOutcome{Support: ports.TrackingPullOffered}
	if outcome, admitted := outbound.AdmitCall(request.Configuration); !admitted {
		offered.Outcome = outcome
		return offered, nil
	}
	if len(request.Subjects) != 1 || strings.TrimSpace(request.Subjects[0].CredentialReference) == "" {
		return ports.TrackingPullOutcome{}, errors.New("usps tracking: a pull asks about exactly one credential")
	}
	subject := request.Subjects[0]
	clientID, clientSecret, found := source.credential(request.Configuration.CredentialReference())
	if !found {
		offered.Outcome = outbound.NotAccepted("credential variable " + request.Configuration.CredentialReference() + " is empty or not clientId:clientSecret")
		return offered, nil
	}
	base := strings.TrimRight(request.Configuration.EndpointReference(), "/")
	timeout := request.Configuration.Timeout().Duration()
	tokenKey := outboundhttp.TokenCacheKey(request.Configuration.CredentialReference(), base)
	token, problem := source.tokens.Token(ctx, base+"/oauth2/v3/token", timeout, tokenKey, clientID, clientSecret)
	if problem != "" {
		offered.Outcome = outbound.NotAccepted(problem)
		return offered, nil
	}

	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	address := base + "/tracking/v3/tracking/" + url.PathEscape(strings.TrimSpace(subject.CredentialReference)) + "?expand=DETAIL"
	httpRequest, err := http.NewRequestWithContext(callCtx, http.MethodGet, address, nil)
	if err != nil {
		return ports.TrackingPullOutcome{}, err
	}
	httpRequest.Header.Set("Authorization", "Bearer "+token)
	httpRequest.Header.Set("Accept", "application/json")
	response, err := source.client.Do(httpRequest)
	if err != nil {
		offered.Outcome = outboundhttp.TransportDisposition(err)
		return offered, nil
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		offered.Outcome = outbound.Undetermined()
		return offered, nil
	}
	switch status := response.StatusCode; {
	case status >= 200 && status < 300:
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		if status == http.StatusUnauthorized {
			source.tokens.Forget(tokenKey)
		}
		offered.Outcome = outbound.NotAccepted(fmt.Sprintf("HTTP %d", status))
		return offered, nil
	case status >= 400 && status < 500:
		offered.Outcome = outbound.Reject(fmt.Sprintf("HTTP %d: %s", status, briefly(payload)))
		return offered, nil
	default:
		offered.Outcome = outbound.Undetermined()
		return offered, nil
	}

	var parsed struct {
		Events []json.RawMessage `json:"trackingEvents"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil {
		// 对端答 2xx 却读不出来：有没有事件说不清，按未确定——下一个间隔再问。
		offered.Outcome = outbound.Undetermined()
		return offered, nil
	}
	receivedAt := source.now().UTC()
	for _, raw := range parsed.Events {
		offered.Materials = append(offered.Materials, materialOf(request.Source, subject, raw, receivedAt))
	}
	offered.Outcome = outbound.Accept()
	return offered, nil
}

// trackingEvent 是 USPS 一条轨迹事件里本适配器读的几格。
type trackingEvent struct {
	EventType      string `json:"eventType"`
	EventCode      string `json:"eventCode"`
	EventTimestamp string `json:"eventTimestamp"`
	GMTTimestamp   string `json:"GMTTimestamp"`
	EventZIP       string `json:"eventZIP"`
	EventCity      string `json:"eventCity"`
	EventState     string `json:"eventState"`
	EventCountry   string `json:"eventCountry"`
}

// materialOf 把一条 USPS 事件包成素材。
//
// 状态词取 eventCode，没有就取 eventType——原样，不解释。发生时间只取 GMTTimestamp（它没写时区时按 UTC 读，这一格的
// 定义就是 GMT）；没有它就是「源没给」，不拿接到的时刻顶替，也不读 eventTimestamp——那是事件所在地的当地时间，带不带
// 时区后缀都不能当成绝对时刻用，本适配器不替它猜时区。
//
// 源事件标识由 USPS 自己给的几格拼成（跟踪号、时间戳、事件码、邮编）：USPS 不给事件号，而它每次都把全部事件再交回来
// 一遍，没有一个稳定的标识，同一条事件每个拉取间隔都会落成一条新事实。拼的都是源给的格，不取内容摘要——事件上别的格
// （城市写法、补充说明）变了不该让它变成另一条事件。
func materialOf(sourceReference ports.TrackingSourceReference, subject ports.TrackingSubject, raw json.RawMessage, receivedAt time.Time) ports.TrackingMaterial {
	var event trackingEvent
	_ = json.Unmarshal(raw, &event)
	status := strings.TrimSpace(event.EventCode)
	if status == "" {
		status = strings.TrimSpace(event.EventType)
	}
	stamp := strings.TrimSpace(event.GMTTimestamp)
	if stamp == "" {
		stamp = strings.TrimSpace(event.EventTimestamp)
	}
	digest := sha256.Sum256(raw)
	material := ports.TrackingMaterial{
		Source:          sourceReference,
		Subject:         subject,
		SourceEventID:   strings.Join([]string{strings.TrimSpace(subject.CredentialReference), stamp, status, strings.TrimSpace(event.EventZIP)}, "|"),
		ReceivedAt:      receivedAt,
		StatusReference: status,
		PayloadDigest:   hex.EncodeToString(digest[:]),
		Payload:         append([]byte(nil), raw...),
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05"} {
		if at, err := time.Parse(layout, strings.TrimSpace(event.GMTTimestamp)); err == nil {
			material.OccurredAt = ports.SourceTime{Given: true, At: at.UTC()}
			break
		}
	}
	return material
}

// briefly 从 USPS 的错误体里取 error.message（或 error.code），拿不到就截前 200 字节。
func briefly(payload []byte) string {
	var parsed struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(payload, &parsed); err == nil {
		if parsed.Error.Message != "" {
			return strings.TrimSpace(parsed.Error.Code + " " + parsed.Error.Message)
		}
		if parsed.Error.Code != "" {
			return parsed.Error.Code
		}
	}
	text := strings.TrimSpace(string(payload))
	if len(text) > 200 {
		text = text[:200]
	}
	return text
}
