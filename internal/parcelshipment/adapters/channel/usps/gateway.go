// Package usps 是对着 USPS APIs v3 公开规范接的面单渠道适配器（dox/decisions.md「产品形态」：连接器对着公开规范、沙箱或
// 模拟源接）。它只做线格式翻译与处置判定；要买什么、给谁买、按哪份依据买，都在调它之前定好了。
//
// 用到的三个口（都在登记的端点地址之下）：`POST /oauth2/v3/token`（client_credentials）、`POST /payments/v3/payment-authorization`
// （换付款授权令牌）、`POST /labels/v3/label`（买一张国内面单）；作废走 `DELETE /labels/v3/label/{trackingNumber}`。一次调用一张
// 面单：交易覆盖几件就逐件调几次。
//
// 处置判定是本包唯一不可替代的职责（ADR-0090 决定三），规则在 dispositionOf：不从状态码直接推，先分「请求发出去没有」。
package usps

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// Kind 是本适配器在渠道端点上的名字。
const Kind = "USPS"

// 渠道端点 Settings 里本适配器读的键。标必填的是租户的（CRID、MID、付款账号）或租户选的（邮寄类别、费率标识、处理类别），
// 一个都不默认：缺了即未配置（MissingConfiguration 列出缺哪个键）。标可缺的是连接器的出单形态（图像格式、版式、入口设施
// 类型），缺了取各行写明的那一格。
const (
	SettingMailClass          = "mailClass"                    // 必填，如 USPS_GROUND_ADVANTAGE、PRIORITY_MAIL
	SettingRateIndicator      = "rateIndicator"                // 必填，如 SP（single piece）
	SettingProcessingCategory = "processingCategory"           // 必填，如 MACHINABLE、NON_MACHINABLE
	SettingImageType          = "imageType"                    // 可缺，缺省 PDF；另认 TIFF、JPG、SVG、ZPL203DPI、ZPL300DPI
	SettingLabelType          = "labelType"                    // 可缺，缺省 4X6LABEL
	SettingDestinationEntry   = "destinationEntryFacilityType" // 可缺，缺省 NONE
	SettingCRID               = "CRID"                         // 必填：USPS 客户登记号
	SettingMID                = "MID"                          // 必填：邮件人标识
	SettingManifestMID        = "manifestMID"                  // 可缺，缺省同 MID
	SettingAccountType        = "accountType"                  // 必填：EPS 或 PERMIT
	SettingAccountNumber      = "accountNumber"                // 必填：付款账号
	SettingSenderZIP          = "senderZIPCode"                // 可缺：寄件邮编缺席时用（注入点的邮编）
)

// Gateway 实现 ports.LabelChannelGateway。
type Gateway struct {
	client *http.Client
	getenv func(string) string
	now    func() time.Time

	tokens sync.Mutex
	cached map[string]cachedToken
}

type cachedToken struct {
	value   string
	expires time.Time
}

var (
	_ ports.LabelChannelGateway   = (*Gateway)(nil)
	_ ports.LabelChannelVoider    = (*Gateway)(nil)
	_ ports.LabelChannelReadiness = (*Gateway)(nil)
)

// requiredSettings 是买一张面单必须在渠道端点上登过的键：前四个取付款授权要，后三个面单请求要。
var requiredSettings = []string{
	SettingCRID, SettingMID, SettingAccountType, SettingAccountNumber,
	SettingMailClass, SettingRateIndicator, SettingProcessingCategory,
}

// MissingConfiguration 列出发起之前就看得出的缺口：凭据变量在运行环境里没有值（或不是 clientId:clientSecret），必填的固定
// 取值没登。只读环境与请求，不发起任何调用。
func (gateway *Gateway) MissingConfiguration(request ports.LabelChannelRequest) []string {
	var missing []string
	if _, _, ok := gateway.credential(request.Configuration.CredentialReference()); !ok {
		missing = append(missing, "credential variable "+request.Configuration.CredentialReference())
	}
	for _, key := range requiredSettings {
		if strings.TrimSpace(request.Settings[key]) == "" {
			missing = append(missing, "setting "+key)
		}
	}
	return missing
}

// credential 从运行环境读凭据变量，拆成 clientId 与 clientSecret；变量没有值或不是这个形状即 ok 为假。
func (gateway *Gateway) credential(variable string) (clientID, clientSecret string, ok bool) {
	clientID, clientSecret, found := strings.Cut(gateway.getenv(variable), ":")
	if !found || strings.TrimSpace(clientID) == "" || strings.TrimSpace(clientSecret) == "" {
		return "", "", false
	}
	return clientID, clientSecret, true
}

// New 用给定的 client（nil 取不带超时的默认值——超时逐次按端点配置设在 ctx 上）与环境读取函数（nil 取 os.Getenv）。
// 不跟随重定向：面单请求带付款授权，跟过去会把它送到登记之外的地址。
func New(client *http.Client, getenv func(string) string, now func() time.Time) *Gateway {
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
	return &Gateway{client: &own, getenv: getenv, now: now, cached: map[string]cachedToken{}}
}

// SubmitLabelRequest 逐件买面单。整笔的处置：有一件说不清即`答案未确定`（停在那一件，之后的不再发——不确定的那张可能已经
// 买到了，再往下发会让一笔交易里混着两种没人记得的状态）；一件都没发出去即`确证未受理`；发出去且对端都答了即按逐件结果
// 定`受理`或`拒绝`（全拒是拒绝，有受理的算受理，逐件结果里说清谁没过）。
func (gateway *Gateway) SubmitLabelRequest(ctx context.Context, request ports.LabelChannelRequest) (ports.LabelSubmissionOutcome, error) {
	if outcome, admitted := outbound.AdmitCall(request.Configuration); !admitted {
		return ports.LabelSubmissionOutcome{Outcome: outcome}, nil
	}
	if len(request.Content.Parcels) == 0 {
		return ports.LabelSubmissionOutcome{}, errors.New("usps: a label request needs at least one parcel")
	}
	session, notAccepted, err := gateway.openSession(ctx, request)
	if err != nil {
		return ports.LabelSubmissionOutcome{}, err
	}
	if notAccepted != "" {
		return ports.LabelSubmissionOutcome{Outcome: outbound.NotAccepted(notAccepted)}, nil
	}

	result := ports.LabelSubmissionOutcome{DocumentAvailability: ports.LabelDocumentsReturnedWithSubmission}
	accepted, rejected := 0, 0
	for _, parcel := range request.Content.Parcels {
		body, problem := gateway.labelBody(request, parcel)
		if problem != "" {
			// 这一件内容按渠道要求装不出请求：没发出去，按未受理记，带实据。
			result.ParcelOutcomes = append(result.ParcelOutcomes, ports.LabelChannelParcelOutcome{Parcel: parcel.Parcel, HasResult: true, Accepted: false, ReasonReference: "USPS_REQUEST_NOT_FORMED: " + problem})
			rejected++
			continue
		}
		answer := gateway.purchase(ctx, request.Configuration, session, body)
		switch answer.disposition.Disposition() {
		case outbound.Accepted:
			accepted++
			result.ParcelOutcomes = append(result.ParcelOutcomes, ports.LabelChannelParcelOutcome{Parcel: parcel.Parcel, HasResult: true, Accepted: true, Identifier: answer.trackingNumber})
			result.ChannelReference = answer.trackingNumber
			if len(answer.image) > 0 {
				result.Documents = append(result.Documents, ports.LabelDocument{
					Role: "LABEL", Format: answer.format, Granularity: domain.LabelDocumentPerParcel,
					CoveredParcels: []domain.DeclaredParcelID{parcel.Parcel}, Digest: digestOf(answer.image), Content: answer.image,
				})
			}
		case outbound.Rejected:
			rejected++
			result.ParcelOutcomes = append(result.ParcelOutcomes, ports.LabelChannelParcelOutcome{Parcel: parcel.Parcel, HasResult: true, Accepted: false, ReasonReference: answer.disposition.Evidence()})
		case outbound.ProvenNotAccepted:
			if accepted == 0 && rejected == 0 {
				result.Outcome = answer.disposition
				return result, nil
			}
			rejected++
			result.ParcelOutcomes = append(result.ParcelOutcomes, ports.LabelChannelParcelOutcome{Parcel: parcel.Parcel, HasResult: true, Accepted: false, ReasonReference: "NOT_ACCEPTED: " + answer.disposition.Evidence()})
		default:
			result.Outcome = outbound.Undetermined()
			return result, nil
		}
	}
	switch {
	case accepted > 0:
		result.Outcome = outbound.Accept()
	default:
		result.Outcome = outbound.Reject(firstReason(result.ParcelOutcomes))
	}
	return result, nil
}

// FetchLabelDocuments：USPS 随下单一并交回面单，没有事后取件的口。调它是调用方的错。
func (gateway *Gateway) FetchLabelDocuments(context.Context, ports.LabelChannelRequest) (ports.LabelDocumentFetchOutcome, error) {
	return ports.LabelDocumentFetchOutcome{}, errors.New("usps: labels are returned with the submission; there is nothing to fetch")
}

// QuerySubmission：USPS 没有按我方引用查原提交下落的口（面单只按它签的跟踪号认），如实答「该源无查询口」。
func (gateway *Gateway) QuerySubmission(_ context.Context, request ports.LabelChannelRequest) (ports.LabelSubmissionQueryOutcome, error) {
	if outcome, admitted := outbound.AdmitCall(request.Configuration); !admitted {
		return ports.LabelSubmissionQueryOutcome{Outcome: outcome}, nil
	}
	return ports.LabelSubmissionQueryOutcome{Support: ports.LabelChannelQueryNotOfferedByChannel}, nil
}

// VoidLabel 作废一张已买的面单（`DELETE /labels/v3/label/{trackingNumber}`）。处置：2xx 受理；404 拒绝（对端说没有这张）；
// 其余同买面单的规则。
func (gateway *Gateway) VoidLabel(ctx context.Context, request ports.LabelChannelRequest, trackingNumber string) (outbound.Outcome, error) {
	if outcome, admitted := outbound.AdmitCall(request.Configuration); !admitted {
		return outcome, nil
	}
	trackingNumber = strings.TrimSpace(trackingNumber)
	if trackingNumber == "" {
		return outbound.Outcome{}, errors.New("usps: void needs the tracking number")
	}
	session, notAccepted, err := gateway.openSession(ctx, request)
	if err != nil {
		return outbound.Outcome{}, err
	}
	if notAccepted != "" {
		return outbound.NotAccepted(notAccepted), nil
	}
	ctx, cancel := context.WithTimeout(ctx, request.Configuration.Timeout().Duration())
	defer cancel()
	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodDelete, strings.TrimRight(request.Configuration.EndpointReference(), "/")+"/labels/v3/label/"+trackingNumber, nil)
	if err != nil {
		return outbound.Outcome{}, err
	}
	httpRequest.Header.Set("Authorization", "Bearer "+session.accessToken)
	httpRequest.Header.Set("X-Payment-Authorization-Token", session.paymentToken)
	response, err := gateway.client.Do(httpRequest)
	if err != nil {
		return transportDisposition(err), nil
	}
	defer response.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if response.StatusCode == http.StatusUnauthorized {
		gateway.forgetToken(session.tokenKey)
	}
	return dispositionOf(response.StatusCode, payload), nil
}

// session 是一次会话要的两个令牌，加 OAuth 令牌在缓存里的键（对端答 401 时凭它丢掉那一份）。
type session struct {
	accessToken  string
	paymentToken string
	tokenKey     string
}

// tokenCacheKey 是 OAuth 令牌的缓存键：凭据变量名加端点地址。只按变量名的话，同一个变量重登到另一个地址（测试环境换
// 生产环境）之后，头一份令牌会被带到新地址上去。
func tokenCacheKey(credentialVariable, base string) string {
	return credentialVariable + "\x00" + base
}

// forgetToken 丢掉缓存里的 OAuth 令牌。对端答 401 时调：令牌被对端提前作废的话，留着它到期之前每一笔都会失败。
func (gateway *Gateway) forgetToken(key string) {
	gateway.tokens.Lock()
	delete(gateway.cached, key)
	gateway.tokens.Unlock()
}

// openSession 取 OAuth 令牌与付款授权。两者任一失败，面单请求都还没发出去——这是`确证未受理`最干净的实据。
func (gateway *Gateway) openSession(ctx context.Context, request ports.LabelChannelRequest) (session, string, error) {
	clientID, clientSecret, found := gateway.credential(request.Configuration.CredentialReference())
	if !found {
		return session{}, "credential variable " + request.Configuration.CredentialReference() + " is empty or not clientId:clientSecret", nil
	}
	for _, key := range []string{SettingCRID, SettingMID, SettingAccountType, SettingAccountNumber} {
		if strings.TrimSpace(request.Settings[key]) == "" {
			return session{}, "channel endpoint setting " + key + " is missing", nil
		}
	}
	base := strings.TrimRight(request.Configuration.EndpointReference(), "/")
	timeout := request.Configuration.Timeout().Duration()

	tokenKey := tokenCacheKey(request.Configuration.CredentialReference(), base)
	accessToken, problem, err := gateway.accessToken(ctx, base, timeout, tokenKey, clientID, clientSecret)
	if err != nil || problem != "" {
		return session{}, problem, err
	}
	manifestMID := request.Settings[SettingManifestMID]
	if strings.TrimSpace(manifestMID) == "" {
		manifestMID = request.Settings[SettingMID]
	}
	role := map[string]string{
		"CRID": request.Settings[SettingCRID], "MID": request.Settings[SettingMID], "manifestMID": manifestMID,
		"accountType": request.Settings[SettingAccountType], "accountNumber": request.Settings[SettingAccountNumber],
	}
	body, _ := json.Marshal(map[string]any{"roles": []map[string]string{withRole(role, "PAYER"), withRole(role, "LABEL_OWNER")}})
	status, payload, callErr := gateway.post(ctx, base+"/payments/v3/payment-authorization", timeout, accessToken, "", body)
	if callErr != nil {
		return session{}, "payment authorization not reached: " + callErr.Error(), nil
	}
	if status == http.StatusUnauthorized {
		gateway.forgetToken(tokenKey)
	}
	if status < 200 || status >= 300 {
		return session{}, fmt.Sprintf("payment authorization answered HTTP %d: %s", status, briefly(payload)), nil
	}
	var parsed struct {
		Token string `json:"paymentAuthorizationToken"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil || strings.TrimSpace(parsed.Token) == "" {
		return session{}, "payment authorization answered without a token", nil
	}
	return session{accessToken: accessToken, paymentToken: parsed.Token, tokenKey: tokenKey}, "", nil
}

func withRole(base map[string]string, role string) map[string]string {
	copied := map[string]string{"roleName": role}
	for key, value := range base {
		copied[key] = value
	}
	return copied
}

// accessToken 取（或复用）OAuth 令牌；按 tokenCacheKey 缓存到过期前一分钟。
func (gateway *Gateway) accessToken(ctx context.Context, base string, timeout time.Duration, cacheKey, clientID, clientSecret string) (string, string, error) {
	gateway.tokens.Lock()
	if cached, found := gateway.cached[cacheKey]; found && gateway.now().Before(cached.expires) {
		gateway.tokens.Unlock()
		return cached.value, "", nil
	}
	gateway.tokens.Unlock()

	body, _ := json.Marshal(map[string]string{"grant_type": "client_credentials", "client_id": clientID, "client_secret": clientSecret})
	status, payload, err := gateway.post(ctx, base+"/oauth2/v3/token", timeout, "", "", body)
	if err != nil {
		return "", "token endpoint not reached: " + err.Error(), nil
	}
	if status < 200 || status >= 300 {
		return "", fmt.Sprintf("token endpoint answered HTTP %d: %s", status, briefly(payload)), nil
	}
	var parsed struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil || strings.TrimSpace(parsed.AccessToken) == "" {
		return "", "token endpoint answered without access_token", nil
	}
	expires := gateway.now().Add(time.Duration(parsed.ExpiresIn)*time.Second - time.Minute)
	gateway.tokens.Lock()
	gateway.cached[cacheKey] = cachedToken{value: parsed.AccessToken, expires: expires}
	gateway.tokens.Unlock()
	return parsed.AccessToken, "", nil
}

type purchaseAnswer struct {
	disposition    outbound.Outcome
	trackingNumber string
	image          []byte
	format         string
}

// purchase 发一张面单的请求并判处置。
func (gateway *Gateway) purchase(ctx context.Context, configuration outbound.ChannelConfiguration, session session, body []byte) purchaseAnswer {
	base := strings.TrimRight(configuration.EndpointReference(), "/")
	status, payload, err := gateway.post(ctx, base+"/labels/v3/label", configuration.Timeout().Duration(), session.accessToken, session.paymentToken, body)
	if err != nil {
		return purchaseAnswer{disposition: transportDisposition(err)}
	}
	if status == http.StatusUnauthorized {
		gateway.forgetToken(session.tokenKey)
	}
	disposition := dispositionOf(status, payload)
	if disposition.Disposition() != outbound.Accepted {
		return purchaseAnswer{disposition: disposition}
	}
	var parsed struct {
		Metadata struct {
			TrackingNumber string `json:"trackingNumber"`
		} `json:"labelMetadata"`
		LabelImage string `json:"labelImage"`
	}
	if err := json.Unmarshal(payload, &parsed); err != nil || strings.TrimSpace(parsed.Metadata.TrackingNumber) == "" {
		// 对端答 2xx 却没有跟踪号：面单买没买到说不清，按未确定——这一格比任何一边的猜测都诚实。
		return purchaseAnswer{disposition: outbound.Undetermined()}
	}
	answer := purchaseAnswer{disposition: disposition, trackingNumber: strings.TrimSpace(parsed.Metadata.TrackingNumber)}
	if parsed.LabelImage != "" {
		if image, err := base64.StdEncoding.DecodeString(parsed.LabelImage); err == nil && len(image) > 0 {
			answer.image = image
			answer.format = imageFormatOf(body)
		}
	}
	return answer
}

// labelBody 把一件包裹装成 `/labels/v3/label` 的请求体。装不出来交回原因（不发）。
func (gateway *Gateway) labelBody(request ports.LabelChannelRequest, parcel ports.LabelParcelContent) ([]byte, string) {
	settings := request.Settings
	for _, key := range []string{SettingMailClass, SettingRateIndicator, SettingProcessingCategory} {
		if strings.TrimSpace(settings[key]) == "" {
			return nil, "channel endpoint setting " + key + " is missing"
		}
	}
	weight, problem := weightInPounds(parcel.WeightValue, parcel.WeightUnit)
	if problem != "" {
		return nil, problem
	}
	to, problem := addressOf(request.Content.Recipient, "recipient", "")
	if problem != "" {
		return nil, problem
	}
	from, problem := addressOf(request.Content.Shipper, "shipper", settings[SettingSenderZIP])
	if problem != "" {
		return nil, problem
	}
	imageType := strings.ToUpper(strings.TrimSpace(settings[SettingImageType]))
	if imageType == "" {
		imageType = "PDF"
	}
	labelType := strings.TrimSpace(settings[SettingLabelType])
	if labelType == "" {
		labelType = "4X6LABEL"
	}
	destinationEntry := strings.TrimSpace(settings[SettingDestinationEntry])
	if destinationEntry == "" {
		destinationEntry = "NONE"
	}
	description := map[string]any{
		"mailClass":                    settings[SettingMailClass],
		"rateIndicator":                settings[SettingRateIndicator],
		"processingCategory":           settings[SettingProcessingCategory],
		"weightUOM":                    "lb",
		"weight":                       weight,
		"mailingDate":                  gateway.now().UTC().Format("2006-01-02"),
		"destinationEntryFacilityType": destinationEntry,
	}
	if parcel.Length != "" {
		length, width, height, problem := dimensionsInInches(parcel)
		if problem != "" {
			return nil, problem
		}
		description["dimensionsUOM"] = "in"
		description["length"], description["width"], description["height"] = length, width, height
	}
	body := map[string]any{
		"imageInfo":          map[string]string{"imageType": imageType, "labelType": labelType, "receiptOption": "NONE"},
		"toAddress":          to,
		"fromAddress":        from,
		"packageDescription": description,
	}
	reference := strings.TrimSpace(parcel.CustomerReference)
	if reference == "" {
		reference = parcel.Parcel.String()
	}
	body["customerReference"] = []map[string]string{{"referenceNumber": reference}}
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, "request could not be encoded: " + err.Error()
	}
	return encoded, ""
}

// addressOf 把一方译成 USPS 地址；USPS 要州与五位邮编，姓名拆成 first / last（只有一个词时放 lastName，公司在 firm）。
func addressOf(party ports.LabelPartyContent, side, fallbackZIP string) (map[string]string, string) {
	zip := strings.TrimSpace(party.PostalCode)
	if zip == "" {
		zip = strings.TrimSpace(fallbackZIP)
	}
	if zip == "" || strings.TrimSpace(party.Street1) == "" || strings.TrimSpace(party.City) == "" || strings.TrimSpace(party.Region) == "" {
		return nil, side + " needs street, city, state and ZIP for a USPS domestic label"
	}
	country := strings.ToUpper(strings.TrimSpace(party.Country))
	if country != "" && country != "US" && country != "USA" {
		return nil, side + " country " + country + " is not US; this adapter only buys domestic labels"
	}
	zip5, zip4 := zip, ""
	if plus := strings.IndexByte(zip, '-'); plus > 0 {
		zip5, zip4 = zip[:plus], zip[plus+1:]
	}
	first, last := splitName(party.Name)
	address := map[string]string{
		"streetAddress": strings.TrimSpace(party.Street1),
		"city":          strings.TrimSpace(party.City),
		"state":         strings.ToUpper(strings.TrimSpace(party.Region)),
		"ZIPCode":       zip5,
	}
	if zip4 != "" {
		address["ZIPPlus4"] = zip4
	}
	if first != "" {
		address["firstName"] = first
	}
	if last != "" {
		address["lastName"] = last
	}
	if firm := strings.TrimSpace(party.Company); firm != "" {
		address["firm"] = firm
	}
	if street2 := strings.TrimSpace(party.Street2); street2 != "" {
		address["secondaryAddress"] = street2
	}
	if phone := strings.TrimSpace(party.Phone); phone != "" {
		address["phone"] = phone
	}
	if email := strings.TrimSpace(party.Email); email != "" {
		address["email"] = email
	}
	if first == "" && last == "" && address["firm"] == "" {
		return nil, side + " needs a name or a company"
	}
	return address, ""
}

func splitName(name string) (string, string) {
	fields := strings.Fields(name)
	switch len(fields) {
	case 0:
		return "", ""
	case 1:
		return "", fields[0]
	default:
		return strings.Join(fields[:len(fields)-1], " "), fields[len(fields)-1]
	}
}

// weightInPounds 把客户申报的重量换成磅（USPS 的 weightUOM 只认 lb）。认 LB / LBS / KG / G / OZ 四种单位词。
func weightInPounds(value, unit string) (float64, string) {
	number, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if err != nil || number <= 0 {
		return 0, "weight " + strconv.Quote(value) + " is not a positive number"
	}
	switch strings.ToUpper(strings.TrimSpace(unit)) {
	case "LB", "LBS", "POUND", "POUNDS":
		return round3(number), ""
	case "OZ", "OUNCE", "OUNCES":
		return round3(number / 16), ""
	case "KG", "KGS", "KILOGRAM", "KILOGRAMS":
		return round3(number * 2.2046226218), ""
	case "G", "GRAM", "GRAMS":
		return round3(number / 1000 * 2.2046226218), ""
	default:
		return 0, "weight unit " + strconv.Quote(unit) + " is not one of LB, OZ, KG, G"
	}
}

// dimensionsInInches 换三边为英寸；认 IN / CM / MM。
func dimensionsInInches(parcel ports.LabelParcelContent) (float64, float64, float64, string) {
	factor := 0.0
	switch strings.ToUpper(strings.TrimSpace(parcel.DimensionUnit)) {
	case "IN", "INCH", "INCHES":
		factor = 1
	case "CM":
		factor = 1 / 2.54
	case "MM":
		factor = 1 / 25.4
	default:
		return 0, 0, 0, "dimension unit " + strconv.Quote(parcel.DimensionUnit) + " is not one of IN, CM, MM"
	}
	values := [3]float64{}
	for index, raw := range []string{parcel.Length, parcel.Width, parcel.Height} {
		number, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
		if err != nil || number <= 0 {
			return 0, 0, 0, "dimension " + strconv.Quote(raw) + " is not a positive number"
		}
		values[index] = round3(number * factor)
	}
	return values[0], values[1], values[2], ""
}

func round3(value float64) float64 {
	return float64(int64(value*1000+0.5)) / 1000
}

// imageFormatOf 从请求体里把 imageType 读回来作文件格式词（PDF / TIFF / JPG / SVG / ZPL）。
func imageFormatOf(body []byte) string {
	var parsed struct {
		ImageInfo struct {
			ImageType string `json:"imageType"`
		} `json:"imageInfo"`
	}
	_ = json.Unmarshal(body, &parsed)
	format := strings.ToUpper(parsed.ImageInfo.ImageType)
	if strings.HasPrefix(format, "ZPL") {
		return "ZPL"
	}
	if format == "" {
		return "PDF"
	}
	return format
}

// post 发一次 JSON 请求，交回状态码与正文；线路上的错原样交回，由调用方判处置。
func (gateway *Gateway) post(ctx context.Context, url string, timeout time.Duration, bearer, paymentToken string, body []byte) (int, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	httpRequest.Header.Set("Content-Type", "application/json")
	httpRequest.Header.Set("Accept", "application/json")
	if bearer != "" {
		httpRequest.Header.Set("Authorization", "Bearer "+bearer)
	}
	if paymentToken != "" {
		httpRequest.Header.Set("X-Payment-Authorization-Token", paymentToken)
	}
	response, err := gateway.client.Do(httpRequest)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(response.Body, 16<<20))
	if err != nil {
		return response.StatusCode, nil, err
	}
	return response.StatusCode, payload, nil
}

// transportDisposition 判线路上的错：连接没建立（拨号失败、DNS 解不出）是请求没发出去的实据，`确证未受理`；超时与其余
// （请求可能已写出）一律`答案未确定`（ADR-0090 决定二：超时没有例外）。
func transportDisposition(err error) outbound.Outcome {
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

// dispositionOf 判对端答复：2xx 受理；401 / 403 是请求在受理之前就被挡（凭据或授权），`确证未受理`；其余 4xx 是对端读过
// 请求后的拒绝；5xx 与其它说不清，`答案未确定`。
func dispositionOf(status int, payload []byte) outbound.Outcome {
	switch {
	case status >= 200 && status < 300:
		return outbound.Accept()
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return outbound.NotAccepted(fmt.Sprintf("HTTP %d: %s", status, briefly(payload)))
	case status >= 400 && status < 500:
		return outbound.Reject(fmt.Sprintf("HTTP %d: %s", status, briefly(payload)))
	default:
		return outbound.Undetermined()
	}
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

func firstReason(outcomes []ports.LabelChannelParcelOutcome) string {
	for _, outcome := range outcomes {
		if outcome.HasResult && !outcome.Accepted && outcome.ReasonReference != "" {
			return outcome.ReasonReference
		}
	}
	return "USPS_REJECTED"
}

func digestOf(body []byte) string {
	digest, err := domain.DigestLabelDocumentBody(body)
	if err != nil {
		return ""
	}
	return digest.String()
}
