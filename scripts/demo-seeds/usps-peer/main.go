// demo-seeds/usps-peer 是演示用的合成 USPS 对端，**仅限本机隔离环境**。它照产品随附的 USPS 面单连接器与轨迹源连接器
// 用到的那几个口的公开形状答：
//
//	POST   /oauth2/v3/token                     client_credentials 换令牌
//	POST   /payments/v3/payment-authorization   付款授权令牌
//	POST   /labels/v3/label                     买一张面单：答跟踪号与面单文件
//	DELETE /labels/v3/label/{trackingNumber}    作废一张面单
//	POST   /scan-forms/v3/scan-form             把一批跟踪号汇成一张 SCAN form：答清单号与清单文件
//	GET    /tracking/v3/tracking/{number}       这个跟踪号到此刻的全部事件
//
// 每调一次买面单就多发一张、给一个新的跟踪号——真对端不按客户参考号去重，同一件重发就是再买一张，这一格照它来。跟踪号
// 由客户参考号与这是它的第几张派生，看得出是哪一件的。买过哪些号、哪些作废了、哪些上过清单只记在内存里，进程一停就
// 忘。只认本对端自己发过的号——清单里列了别处来的号、作废或查询一个没发过的号，照 4xx 拒。
//
// 面单与清单文件是一页写着「SYNTHETIC」的 PDF，不是邮资，不能拿去交寄。它不证 USPS 真实环境的字段细节与校验，证据只记 S。
// 只听回环地址：渠道端点登记只收回环上的明文 http，这里也不给绑到别处的口子。
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// label 是本对端发过的一张面单。
type label struct {
	issuedAt     time.Time
	originZIP    string
	voided       bool
	manifestedAt time.Time
}

// peer 是对端的全部状态：收哪一对凭据，以及发过的面单。
type peer struct {
	clientID, clientSecret string
	now                    func() time.Time

	mutex  sync.Mutex
	labels map[string]*label
	// bought 记每个客户参考号买过几张。
	bought map[string]int
}

const (
	accessToken  = "SYN-USPS-ACCESS-TOKEN"
	paymentToken = "SYN-USPS-PAYMENT-TOKEN"
)

func newPeer(clientID, clientSecret string, now func() time.Time) *peer {
	return &peer{clientID: clientID, clientSecret: clientSecret, now: now, labels: map[string]*label{}, bought: map[string]int{}}
}

func (peer *peer) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", peer.token)
	mux.HandleFunc("POST /payments/v3/payment-authorization", peer.authorized(peer.paymentAuthorization))
	mux.HandleFunc("POST /labels/v3/label", peer.authorized(peer.buyLabel))
	mux.HandleFunc("DELETE /labels/v3/label/{trackingNumber}", peer.authorized(peer.voidLabel))
	mux.HandleFunc("POST /scan-forms/v3/scan-form", peer.authorized(peer.scanForm))
	mux.HandleFunc("GET /tracking/v3/tracking/{trackingNumber}", peer.authorized(peer.tracking))
	return mux
}

func writeJSON(response http.ResponseWriter, status int, body any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(body)
}

// refuse 照 USPS 错误体的形答：error.code 与 error.message。
func refuse(response http.ResponseWriter, status int, message string) {
	writeJSON(response, status, map[string]any{"error": map[string]string{"code": fmt.Sprint(status), "message": message}})
}

func decode(request *http.Request, target any) bool {
	raw, err := io.ReadAll(io.LimitReader(request.Body, 1<<20))
	return err == nil && json.Unmarshal(raw, target) == nil
}

func (peer *peer) token(response http.ResponseWriter, request *http.Request) {
	var body struct {
		GrantType    string `json:"grant_type"`
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
	}
	if !decode(request, &body) || body.GrantType != "client_credentials" || body.ClientID != peer.clientID || body.ClientSecret != peer.clientSecret {
		refuse(response, http.StatusUnauthorized, "client credentials are not accepted")
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"access_token": accessToken, "token_type": "Bearer", "expires_in": 3600})
}

// authorized 只放行带着本对端发的令牌的请求。
func (peer *peer) authorized(next http.HandlerFunc) http.HandlerFunc {
	return func(response http.ResponseWriter, request *http.Request) {
		if request.Header.Get("Authorization") != "Bearer "+accessToken {
			refuse(response, http.StatusUnauthorized, "access token is missing or not issued by this peer")
			return
		}
		next(response, request)
	}
}

func (peer *peer) paymentAuthorization(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Roles []map[string]string `json:"roles"`
	}
	if !decode(request, &body) || len(body.Roles) == 0 {
		refuse(response, http.StatusBadRequest, "roles are required")
		return
	}
	for _, role := range body.Roles {
		for _, key := range []string{"roleName", "CRID", "MID", "accountType", "accountNumber"} {
			if strings.TrimSpace(role[key]) == "" {
				refuse(response, http.StatusBadRequest, "role "+role["roleName"]+" misses "+key)
				return
			}
		}
	}
	writeJSON(response, http.StatusOK, map[string]string{"paymentAuthorizationToken": paymentToken})
}

// trackingNumberOf 从客户参考号与它的第几张派生一个 22 位的号：样子照连接器测试里用的那种（9400 1 起头），其余取摘要的
// 十进制。没有校验位，它不是一个真号。
func trackingNumberOf(reference string, nth int) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s#%d", reference, nth)))
	digits := new(big.Int).SetBytes(sum[:]).String()
	return "94001" + digits[:17]
}

func (peer *peer) buyLabel(response http.ResponseWriter, request *http.Request) {
	if request.Header.Get("X-Payment-Authorization-Token") != paymentToken {
		refuse(response, http.StatusUnauthorized, "payment authorization token is missing or not issued by this peer")
		return
	}
	var body struct {
		ToAddress   map[string]string `json:"toAddress"`
		FromAddress map[string]string `json:"fromAddress"`
		Package     struct {
			MailClass string  `json:"mailClass"`
			Weight    float64 `json:"weight"`
		} `json:"packageDescription"`
		References []struct {
			Number string `json:"referenceNumber"`
		} `json:"customerReference"`
	}
	if !decode(request, &body) {
		refuse(response, http.StatusBadRequest, "request body is not JSON")
		return
	}
	for side, address := range map[string]map[string]string{"toAddress": body.ToAddress, "fromAddress": body.FromAddress} {
		for _, key := range []string{"streetAddress", "city", "state", "ZIPCode"} {
			if strings.TrimSpace(address[key]) == "" {
				refuse(response, http.StatusBadRequest, side+"."+key+" is required")
				return
			}
		}
	}
	if strings.TrimSpace(body.Package.MailClass) == "" || body.Package.Weight <= 0 {
		refuse(response, http.StatusBadRequest, "packageDescription.mailClass and a positive weight are required")
		return
	}
	if len(body.References) == 0 || strings.TrimSpace(body.References[0].Number) == "" {
		refuse(response, http.StatusBadRequest, "customerReference[0].referenceNumber is required")
		return
	}
	reference := body.References[0].Number
	peer.mutex.Lock()
	peer.bought[reference]++
	number := trackingNumberOf(reference, peer.bought[reference])
	peer.labels[number] = &label{issuedAt: peer.now().UTC(), originZIP: body.FromAddress["ZIPCode"]}
	peer.mutex.Unlock()
	log.Printf("买面单：参考号 %s，发跟踪号 %s", reference, number)
	image := syntheticPDF("SYNTHETIC - NOT POSTAGE", "Demo USPS label", "Tracking "+number,
		"To "+body.ToAddress["city"]+" "+body.ToAddress["state"]+" "+body.ToAddress["ZIPCode"])
	writeJSON(response, http.StatusOK, map[string]any{
		"labelMetadata": map[string]string{"trackingNumber": number},
		"labelImage":    base64.StdEncoding.EncodeToString(image),
	})
}

func (peer *peer) voidLabel(response http.ResponseWriter, request *http.Request) {
	number := request.PathValue("trackingNumber")
	peer.mutex.Lock()
	defer peer.mutex.Unlock()
	found, issued := peer.labels[number]
	switch {
	case !issued:
		refuse(response, http.StatusNotFound, "tracking number was not issued by this peer")
	case found.voided:
		refuse(response, http.StatusBadRequest, "label is already voided")
	default:
		found.voided = true
		log.Printf("作废面单 %s", number)
		writeJSON(response, http.StatusOK, map[string]string{"trackingNumber": number, "status": "CANCELED"})
	}
}

func (peer *peer) scanForm(response http.ResponseWriter, request *http.Request) {
	var body struct {
		MailingDate string `json:"mailingDate"`
		Shipment    struct {
			TrackingNumbers []string `json:"trackingNumbers"`
		} `json:"shipment"`
		FromAddress map[string]string `json:"fromAddress"`
	}
	if !decode(request, &body) || len(body.Shipment.TrackingNumbers) == 0 || strings.TrimSpace(body.MailingDate) == "" {
		refuse(response, http.StatusBadRequest, "mailingDate and shipment.trackingNumbers are required")
		return
	}
	numbers := append([]string(nil), body.Shipment.TrackingNumbers...)
	sort.Strings(numbers)
	peer.mutex.Lock()
	defer peer.mutex.Unlock()
	for _, number := range numbers {
		if found, issued := peer.labels[number]; !issued || found.voided {
			refuse(response, http.StatusBadRequest, "tracking number "+number+" was not issued by this peer or is voided")
			return
		}
	}
	at := peer.now().UTC()
	for _, number := range numbers {
		if peer.labels[number].manifestedAt.IsZero() {
			peer.labels[number].manifestedAt = at
		}
	}
	sum := sha256.Sum256([]byte(body.MailingDate + "|" + strings.Join(numbers, ",")))
	manifest := "92750" + new(big.Int).SetBytes(sum[:]).String()[:17]
	log.Printf("出 SCAN form %s，%d 个跟踪号", manifest, len(numbers))
	image := syntheticPDF("SYNTHETIC - NOT A USPS FORM", "Demo SCAN form", "Manifest "+manifest,
		fmt.Sprintf("%d labels, mailing date %s", len(numbers), body.MailingDate))
	writeJSON(response, http.StatusOK, map[string]any{
		"SCANFormMetadata": map[string]string{"manifestNumber": manifest},
		"SCANFormImage":    base64.StdEncoding.EncodeToString(image),
	})
}

// tracking 交回这个号到此刻的全部事件，新的在前：GX 是面单已建、等待交寄，MA 是已收到清单。两个码与事件名都是合成值，
// 连接器原样收下状态词、不解释，这里不保证它们与 USPS 的事件码表逐字一致。发生时刻只给 GMTTimestamp。
func (peer *peer) tracking(response http.ResponseWriter, request *http.Request) {
	number := request.PathValue("trackingNumber")
	peer.mutex.Lock()
	found, issued := peer.labels[number]
	var snapshot label
	if issued {
		snapshot = *found
	}
	peer.mutex.Unlock()
	if !issued {
		refuse(response, http.StatusNotFound, "no tracking information for this number")
		return
	}
	stamp := func(at time.Time) string { return at.UTC().Format(time.RFC3339) }
	events := []map[string]string{}
	if !snapshot.manifestedAt.IsZero() {
		events = append(events, map[string]string{
			"eventType": "Manifest Acknowledgment", "eventCode": "MA",
			"GMTTimestamp": stamp(snapshot.manifestedAt), "eventZIP": snapshot.originZIP, "eventCountry": "US",
		})
	}
	events = append(events, map[string]string{
		"eventType": "Shipping Label Created, USPS Awaiting Item", "eventCode": "GX",
		"GMTTimestamp": stamp(snapshot.issuedAt), "eventZIP": snapshot.originZIP, "eventCountry": "US",
	})
	writeJSON(response, http.StatusOK, map[string]any{"trackingNumber": number, "trackingEvents": events})
}

// syntheticPDF 排一页只有几行字的 PDF（4×6 英寸）。交叉引用表的偏移与内容流的长度照实算。字号取 11 磅：一行三十来个
// 字符排在页宽之内，再长的行会画到页外。
func syntheticPDF(lines ...string) []byte {
	var text strings.Builder
	text.WriteString("BT /F1 11 Tf 24 380 Td 16 TL\n")
	for _, line := range lines {
		escaped := strings.NewReplacer(`\`, `\\`, "(", `\(`, ")", `\)`).Replace(line)
		text.WriteString("(" + escaped + ") Tj T*\n")
	}
	text.WriteString("ET")
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 288 432] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", text.Len(), text.String()),
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
	}
	var out bytes.Buffer
	out.WriteString("%PDF-1.4\n")
	offsets := make([]int, 0, len(objects))
	for index, object := range objects {
		offsets = append(offsets, out.Len())
		fmt.Fprintf(&out, "%d 0 obj\n%s\nendobj\n", index+1, object)
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&out, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)
	return out.Bytes()
}

func main() {
	addr := flag.String("addr", "127.0.0.1:19181", "监听地址，只收回环")
	clientID := flag.String("client-id", "SYN-USPS-CLIENT", "收的 client_id")
	clientSecret := flag.String("client-secret", "SYN-USPS-SECRET", "收的 client_secret（合成值，不是任何真实凭据）")
	flag.Parse()
	host, _, err := net.SplitHostPort(*addr)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		fmt.Fprintf(os.Stderr, "usps-peer: 只听回环地址，%q 不收\n", *addr)
		os.Exit(2)
	}
	log.Printf("合成 USPS 对端听 http://%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, newPeer(*clientID, *clientSecret, time.Now).handler()))
}
