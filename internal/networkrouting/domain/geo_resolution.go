package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
)

var ErrInvalidServiceAreaCoverage = errors.New("network routing: invalid service area coverage")

// GeoResolutionSide 是地理解析投影的一侧（寄件或收件）：国家 / 地区码与邮编各至多一格。值原样携带——
// 规范化走参考配置（ADR-0148 决定二），本上下文不去空白、不改大小写；在场标志让「没报」与「报了空白」分得开。
type GeoResolutionSide struct {
	country       string
	hasCountry    bool
	postalCode    string
	hasPostalCode bool
	// addressNature 只在收件一侧有：路由比价算各段成本时，住宅附加费那类价卡规则要读它。不参与服务区域覆盖匹配。
	addressNature string
}

func NewGeoResolutionSide(country string, hasCountry bool, postalCode string, hasPostalCode bool) GeoResolutionSide {
	if !hasCountry {
		country = ""
	}
	if !hasPostalCode {
		postalCode = ""
	}
	return GeoResolutionSide{country: country, hasCountry: hasCountry, postalCode: postalCode, hasPostalCode: hasPostalCode}
}

func (side GeoResolutionSide) Country() (string, bool) {
	return side.country, side.hasCountry
}

func (side GeoResolutionSide) PostalCode() (string, bool) {
	return side.postalCode, side.hasPostalCode
}

// WithAddressNature 交回带上地址性质的一侧，值原样；空串即没报。
func (side GeoResolutionSide) WithAddressNature(nature string) GeoResolutionSide {
	side.addressNature = nature
	return side
}

func (side GeoResolutionSide) AddressNature() (string, bool) {
	return side.addressNature, side.addressNature != ""
}

// HasUsableCountry 答这一侧的国家 / 地区码在场且成形。覆盖匹配答资料不足时，国家码可用就说明缺的是邮编。
func (side GeoResolutionSide) HasUsableCountry() bool {
	return side.hasCountry && isCountryCodeShape(side.country)
}

// GeoResolutionProjection 是随判断请求携带的地理解析投影（ADR-0075；ADR-0148 决定二）：PS 地址要素的寄件段
// 与收件段。它是判断对象那一版的内容，本上下文只在判断里读它，不保存地址本体。
//
// 零值是「发起方没带投影」，与「带了、某一侧缺国家码」分得开：两者都落`资料不足`，但前者缺的是请求没把地址
// 带来，向客户要资料补不上它，缺口要单独点名。
type GeoResolutionProjection struct {
	sender   GeoResolutionSide
	delivery GeoResolutionSide
	carried  bool
}

func NewGeoResolutionProjection(sender, delivery GeoResolutionSide) GeoResolutionProjection {
	return GeoResolutionProjection{sender: sender, delivery: delivery, carried: true}
}

// Carried 答发起方是否随请求带了投影。
func (projection GeoResolutionProjection) Carried() bool {
	return projection.carried
}

func (projection GeoResolutionProjection) Sender() GeoResolutionSide {
	return projection.sender
}

func (projection GeoResolutionProjection) Delivery() GeoResolutionSide {
	return projection.delivery
}

// geoProjectionCanonicalVersion 是投影摘要的规范化版本（ADR-0014）。形状变了就换号，不改这一版的字节。两侧都没报地址性质
// 的投影照旧按 GRP-1 摘，字节与加这一格之前相同：此前入账的交接、触发与判断依据不因部署变成另一份。报了才按 GRP-2 摘。
const (
	geoProjectionCanonicalVersion           = "GRP-1"
	geoProjectionWithNatureCanonicalVersion = "GRP-2"
)

// ContentDigest 是所携投影的版本化内容摘要。地址本体不进这串；同一投影两次摘要相同，任一格变了摘要就变。
func (projection GeoResolutionProjection) ContentDigest() string {
	version := geoProjectionCanonicalVersion
	parts := []string{
		geoSideCanonical(projection.sender),
		geoSideCanonical(projection.delivery),
		boolCanonical(projection.carried),
	}
	_, senderNature := projection.sender.AddressNature()
	_, deliveryNature := projection.delivery.AddressNature()
	if senderNature || deliveryNature {
		version = geoProjectionWithNatureCanonicalVersion
		parts = append(parts, projection.sender.addressNature, projection.delivery.addressNature)
	}
	payload := strings.Join(append([]string{version}, parts...), "\n")
	sum := sha256.Sum256([]byte(payload))
	return version + ":" + hex.EncodeToString(sum[:])
}

func geoSideCanonical(side GeoResolutionSide) string {
	country, hasCountry := side.Country()
	postal, hasPostal := side.PostalCode()
	return strings.Join([]string{boolCanonical(hasCountry), country, boolCanonical(hasPostal), postal}, "\x00")
}

func boolCanonical(value bool) string {
	if value {
		return "1"
	}
	return "0"
}

// CoverageMatch 是一侧地址对一版服务区域覆盖的封闭答案。`资料不足`单独一格：它不是「不覆盖」，
// 把缺国家码读成不覆盖，会把一个缺资料的包裹判成不可达。
type CoverageMatch uint8

const (
	CoverageMatchInvalid CoverageMatch = iota
	CoverageCovered
	CoverageNotCovered
	CoverageInsufficient
)

func (match CoverageMatch) String() string {
	switch match {
	case CoverageCovered:
		return "COVERED"
	case CoverageNotCovered:
		return "NOT_COVERED"
	case CoverageInsufficient:
		return "INSUFFICIENT"
	default:
		return ""
	}
}

// ServiceAreaCoverage 是服务区域一版的地理覆盖，首版文法两种形态（ADR-0148 决定二）：整个国家 / 地区，或国家 /
// 地区加一组邮编前缀。覆盖的取值是租户的目录内容；形态与匹配规则归产品。前缀按字典序规整，同一组前缀
// 只有一种写法。
type ServiceAreaCoverage struct {
	country  string
	prefixes []string
}

func NewServiceAreaCoverage(country string, prefixes []string) (ServiceAreaCoverage, error) {
	if !isCountryCodeShape(country) {
		return ServiceAreaCoverage{}, fmt.Errorf("%w: country %q is not two upper-case letters", ErrInvalidServiceAreaCoverage, country)
	}
	ordered := append([]string(nil), prefixes...)
	sort.Strings(ordered)
	for index, prefix := range ordered {
		if strings.TrimSpace(prefix) == "" {
			return ServiceAreaCoverage{}, fmt.Errorf("%w: blank postal prefix", ErrInvalidServiceAreaCoverage)
		}
		if index > 0 && ordered[index-1] == prefix {
			return ServiceAreaCoverage{}, fmt.Errorf("%w: postal prefix %q appears twice", ErrInvalidServiceAreaCoverage, prefix)
		}
	}
	return ServiceAreaCoverage{country: country, prefixes: ordered}, nil
}

func (coverage ServiceAreaCoverage) Country() string {
	return coverage.country
}

// PostalPrefixes 交回一份拷贝；空即整国家 / 地区覆盖。
func (coverage ServiceAreaCoverage) PostalPrefixes() []string {
	return append([]string(nil), coverage.prefixes...)
}

// Match 判一侧地址落不落在这版覆盖里。国家码缺席或不成形答资料不足；国家不同即不覆盖，不再看邮编；前缀形态下
// 缺邮编答资料不足，有邮编就逐字比前缀。
func (coverage ServiceAreaCoverage) Match(side GeoResolutionSide) CoverageMatch {
	country, hasCountry := side.Country()
	if !hasCountry || !isCountryCodeShape(country) {
		return CoverageInsufficient
	}
	if country != coverage.country {
		return CoverageNotCovered
	}
	if len(coverage.prefixes) == 0 {
		return CoverageCovered
	}
	postalCode, hasPostalCode := side.PostalCode()
	if !hasPostalCode {
		return CoverageInsufficient
	}
	for _, prefix := range coverage.prefixes {
		if strings.HasPrefix(postalCode, prefix) {
			return CoverageCovered
		}
	}
	return CoverageNotCovered
}

// isCountryCodeShape 判 ISO 3166 两位大写字母的形状；不查产品内置的国家目录（refdata）——构造函数与读回都只验形状，已在册的目录外覆盖照样读得回。新登记的覆盖是否在目录内，由登记口（application 的 normalizeServiceAreaCoverage）判，ADR-0345 决定五。
func isCountryCodeShape(value string) bool {
	if len(value) != 2 {
		return false
	}
	for index := 0; index < len(value); index++ {
		if value[index] < 'A' || value[index] > 'Z' {
			return false
		}
	}
	return true
}
