package outboundhttp_test

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/platform/outboundhttp"
)

// Covers: 令牌件——取到的令牌缓存到过期前一分钟，其间不再问令牌口；过了那一刻、或被 Forget 之后重新取；缓存键带端点地址，
// 同一个凭据变量换了地址不沿用头一份；令牌口答非 2xx 或答复里没有 access_token 都是「没取到」并说明为什么，不缓存。
func TestClientCredentialTokensAreCachedPerKeyUntilAMinuteBeforeExpiry(t *testing.T) {
	var calls atomic.Int32
	answer := atomic.Value{}
	answer.Store(`{"access_token":"SYN-TOKEN","expires_in":600}`)
	status := atomic.Int32{}
	status.Store(http.StatusOK)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(int(status.Load()))
		_, _ = w.Write([]byte(answer.Load().(string)))
	}))
	defer server.Close()

	now := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)
	tokens := outboundhttp.NewClientCredentialTokens(server.Client(), func() time.Time { return now })
	key := outboundhttp.TokenCacheKey("IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS", server.URL)
	ask := func(cacheKey string) (string, string) {
		return tokens.Token(context.Background(), server.URL, 5*time.Second, cacheKey, "SYN-CLIENT", "SYN-SECRET")
	}

	if token, problem := ask(key); token != "SYN-TOKEN" || problem != "" {
		t.Fatalf("第一次取：%q / %q", token, problem)
	}
	now = now.Add(8 * time.Minute)
	if token, _ := ask(key); token != "SYN-TOKEN" || calls.Load() != 1 {
		t.Fatalf("过期前一分钟之内又问了令牌口：%d 次", calls.Load())
	}
	now = now.Add(90 * time.Second)
	if _, _ = ask(key); calls.Load() != 2 {
		t.Fatalf("过了过期前一分钟没重新取：%d 次", calls.Load())
	}
	tokens.Forget(key)
	if _, _ = ask(key); calls.Load() != 3 {
		t.Fatalf("Forget 之后没重新取：%d 次", calls.Load())
	}
	if _, _ = ask(outboundhttp.TokenCacheKey("IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS", "https://other.syn.example")); calls.Load() != 4 {
		t.Fatalf("同一个凭据变量换了地址却沿用了头一份令牌：%d 次", calls.Load())
	}

	tokens.Forget(key)
	status.Store(http.StatusUnauthorized)
	if token, problem := ask(key); token != "" || problem != "token endpoint answered HTTP 401" {
		t.Fatalf("令牌口答 401：%q / %q", token, problem)
	}
	status.Store(http.StatusOK)
	answer.Store(`{"expires_in":600}`)
	if token, problem := ask(key); token != "" || problem == "" {
		t.Fatalf("答复里没有 access_token：%q / %q", token, problem)
	}
	before := calls.Load()
	answer.Store(`{"access_token":"SYN-TOKEN-2","expires_in":600}`)
	if token, _ := ask(key); token != "SYN-TOKEN-2" || calls.Load() != before+1 {
		t.Fatalf("没取到的那两次被缓存了：%q，令牌口 %d 次", token, calls.Load()-before)
	}
}

// Covers: 线路错落哪一格——连接没建立（拨号失败、域名解不出）是请求没发出去的实据；超时与其余的错请求可能已经写出，一律
// 说不清（ADR-0090：超时没有例外）。
func TestTransportErrorsAreProvenNotAcceptedOnlyWhenTheConnectionWasNeverMade(t *testing.T) {
	dial := &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
	if got := outboundhttp.TransportDisposition(dial).Disposition(); got != outbound.ProvenNotAccepted {
		t.Fatalf("拨号失败 = %s", got)
	}
	if got := outboundhttp.TransportDisposition(&net.DNSError{Err: "no such host", Name: "syn.example"}).Disposition(); got != outbound.ProvenNotAccepted {
		t.Fatalf("域名解不出 = %s", got)
	}
	for name, err := range map[string]error{
		"deadline":   context.DeadlineExceeded,
		"read reset": &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")},
		"other":      errors.New("unexpected EOF"),
	} {
		if got := outboundhttp.TransportDisposition(err).Disposition(); got != outbound.AnswerUndetermined {
			t.Fatalf("%s = %s, want 答案未确定", name, got)
		}
	}
}
