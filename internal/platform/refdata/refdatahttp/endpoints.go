// Package refdatahttp 是产品内置基础数据目录（国家 / 地区连同省州与国家组、币种、计量单位，ADR-0335）的运营查阅读口。
//
// 契约（读口形状，ADR-0335 决定六；管理台镜像此处，改这里须同改 apps/admin-web/src/pages/reference-data/api.ts）：
//
//	GET /reference-data/countries?q=&region=
//	  200 {"outcome":"COUNTRIES_LISTED","countries":[{"code","nameZh","nameEn","region","alpha3","numeric","callingCode"?,
//	       "postal":{"used","required","pattern"?,"examples"?},"subdivisionKind"?,"subdivisionCount","groups","currencies",
//	       "userAssigned"?}]}
//	GET /reference-data/subdivisions?country=
//	  200 {"outcome":"SUBDIVISIONS_LISTED","country","kind"?,"subdivisions":[{"key","name","latinName"?,"isoCode"?}]}
//	GET /reference-data/country-groups
//	  200 {"outcome":"COUNTRY_GROUPS_LISTED","groups":[{"code","nameZh","nameEn","members":[…两位码]}]}
//	GET /reference-data/currencies?q=
//	  200 {"outcome":"CURRENCIES_LISTED","currencies":[{"code","nameZh","nameEn","symbol","minorUnitScale","numeric",
//	       "countries":[…两位码],"withdrawnOn"?,"replacedBy"?}]}
//	GET /reference-data/units?q=&category=
//	  200 {"outcome":"UNITS_LISTED","units":[{"code","nameZh","nameEn","symbol","commonCode","category","baseUnit","factorToBase"}]}
//
// q 按码或名称检索（不分大小写、子串匹配），空检索答全表；region 是封闭七词、category 是封闭四词，写错答 400 而不是空表。
// 省州一次只答一个国家 / 地区的：country 必须是目录里的两位码，缺了或不在目录里答 400；目录没收这个国家 / 地区的省州时
// 答 200 加空表，kind 缺席。postal.pattern 是整段匹配的正则，对去掉首尾空白、转成大写的邮编用。
// 国家 / 地区的 currencies 是当地现行的法定货币（主要的在前），币种的 countries 是反过来的那一面。币种带 withdrawnOn（写到月）
// 即 ISO 4217 已撤销它：照旧列出来供已有的金额查名称与小数位，新登记不收，replacedBy 是接替它的现行码。
// 失败一律 {"error":{"code"}}：400 REGION_NOT_RECOGNIZED / CATEGORY_NOT_RECOGNIZED / COUNTRY_NOT_RECOGNIZED、401 OPERATOR_CREDENTIAL_REJECTED、
// 403 OPERATOR_NOT_GRANTED / ACCESS_CHANNEL_NOT_CONFIGURED、405 METHOD_NOT_ALLOWED、503 IDENTITY_DEPENDENCY_UNAVAILABLE。
//
// 租户只取自认证信封：请求里自报的租户（查询串、头）一概不采信，也不送给目录——目录本身不分租户，
// 信封在这里只证明“这是一个绑了租户、持有主数据与运营查阅读授予的操作者”。只读，不触发判断、决定或披露。
package refdatahttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// 各读口的路径。parcel-api 端点表按字面量登记同一批路径（管理台路径门禁只认端点表上的字符串，不认常量引用）。
const (
	CountriesPath  = "/reference-data/countries"
	CurrenciesPath = "/reference-data/currencies"
	UnitsPath      = "/reference-data/units"
	// SubdivisionsPath 与 CountryGroupsPath 是国家 / 地区目录的两本附册：省州一国一份，国家组是成批挑选用的现成名单。
	SubdivisionsPath  = "/reference-data/subdivisions"
	CountryGroupsPath = "/reference-data/country-groups"
)

const (
	outcomeCountriesListed  = "COUNTRIES_LISTED"
	outcomeCurrenciesListed = "CURRENCIES_LISTED"
	outcomeUnitsListed      = "UNITS_LISTED"

	outcomeSubdivisionsListed  = "SUBDIVISIONS_LISTED"
	outcomeCountryGroupsListed = "COUNTRY_GROUPS_LISTED"
)

const (
	codeMethodNotAllowed              = "METHOD_NOT_ALLOWED"
	codeAccessChannelNotConfigured    = "ACCESS_CHANNEL_NOT_CONFIGURED"
	codeOperatorCredentialRejected    = "OPERATOR_CREDENTIAL_REJECTED"
	codeOperatorNotGranted            = "OPERATOR_NOT_GRANTED"
	codeIdentityDependencyUnavailable = "IDENTITY_DEPENDENCY_UNAVAILABLE"
	codeIntakeFailed                  = "INTAKE_FAILED"
	codeRegionNotRecognized           = "REGION_NOT_RECOGNIZED"
	codeCategoryNotRecognized         = "CATEGORY_NOT_RECOGNIZED"
	codeCountryNotRecognized          = "COUNTRY_NOT_RECOGNIZED"
)

// 认证件交回的四格，各对一种恢复动作（ADR-0029）。从共享接入身份译过来的那一层在组合根（cmd/parcel-api）：
// platform 不得导入 accessidentity，所以这里只认自己的哨兵。
var (
	// ErrAccessChannelNotConfigured：发行方参数未设（403）——去配置接入渠道。
	ErrAccessChannelNotConfigured = errors.New("reference data http: access channel not configured")
	// ErrOperatorCredentialRejected：令牌缺失、过期或校验不过（401）——持令牌的人去登录或换令牌。
	ErrOperatorCredentialRejected = errors.New("reference data http: operator credential rejected")
	// ErrOperatorNotGranted：令牌有效，但不在册、不绑租户或没有主数据与运营查阅读的授予（403）——管授予的人去登记。
	ErrOperatorNotGranted = errors.New("reference data http: operator holds no master data and operations read grant")
	// ErrIdentityDependencyUnavailable：发行方公钥集或操作者册读不动（503）——运维去救依赖。
	ErrIdentityDependencyUnavailable = errors.New("reference data http: identity dependency unavailable")
)

// OperationsReadAuthenticator 认证一次主数据与运营查阅读出示，交回信封上的租户。失败只交回本包的四格。
type OperationsReadAuthenticator interface {
	AuthenticateOperationsRead(ctx context.Context, bearerToken string) (tenant string, err error)
}

// NewCountriesEndpoint 交回国家 / 地区目录查阅的 HTTP 入口。
func NewCountriesEndpoint(authenticator OperationsReadAuthenticator) (http.Handler, error) {
	return newEndpoint(authenticator, func(response http.ResponseWriter, request *http.Request) {
		region := refdata.Region(request.URL.Query().Get("region"))
		if region != "" && !region.Valid() {
			writeProblem(response, http.StatusBadRequest, codeRegionNotRecognized)
			return
		}
		rows := refdata.SearchCountries(request.URL.Query().Get("q"), region)
		bodies := make([]countryBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, countryBodyOf(row))
		}
		writeJSON(response, http.StatusOK, countryListResponse{Outcome: outcomeCountriesListed, Countries: bodies})
	})
}

func countryBodyOf(row refdata.CountryInfo) countryBody {
	groups := refdata.CountryGroupsOf(row.Code)
	if groups == nil {
		groups = []string{}
	}
	return countryBody{
		Code: row.Code, NameZh: row.NameZh, NameEn: row.NameEn, Region: string(row.Region),
		Alpha3: row.Alpha3, Numeric: row.Numeric, CallingCode: row.CallingCode,
		Postal: postalBody{
			Used: row.Postal.Used, Required: row.Postal.Required, Pattern: row.Postal.Pattern, Examples: row.Postal.Examples,
		},
		SubdivisionKind:  string(row.SubdivisionKind),
		SubdivisionCount: len(refdata.Subdivisions(row.Code)),
		Groups:           groups,
		Currencies:       orEmpty(row.Currencies),
		UserAssigned:     row.UserAssigned,
	}
}

// orEmpty 让空名单在线上写成 []：页面拿到的总是数组，不必分辨 null 与缺席。
func orEmpty(codes []string) []string {
	if codes == nil {
		return []string{}
	}
	return codes
}

// NewSubdivisionsEndpoint 交回省州目录查阅的 HTTP 入口：一次一个国家 / 地区。
func NewSubdivisionsEndpoint(authenticator OperationsReadAuthenticator) (http.Handler, error) {
	return newEndpoint(authenticator, func(response http.ResponseWriter, request *http.Request) {
		country, found := refdata.Country(request.URL.Query().Get("country"))
		if !found {
			writeProblem(response, http.StatusBadRequest, codeCountryNotRecognized)
			return
		}
		rows := refdata.Subdivisions(country.Code)
		bodies := make([]subdivisionBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, subdivisionBody{Key: row.Key, Name: row.Name, LatinName: row.LatinName, ISOCode: row.ISOCode})
		}
		writeJSON(response, http.StatusOK, subdivisionListResponse{
			Outcome: outcomeSubdivisionsListed, Country: country.Code, Kind: string(country.SubdivisionKind), Subdivisions: bodies,
		})
	})
}

// NewCountryGroupsEndpoint 交回国家组查阅的 HTTP 入口。
func NewCountryGroupsEndpoint(authenticator OperationsReadAuthenticator) (http.Handler, error) {
	return newEndpoint(authenticator, func(response http.ResponseWriter, _ *http.Request) {
		groups := refdata.CountryGroups()
		bodies := make([]countryGroupBody, 0, len(groups))
		for _, group := range groups {
			bodies = append(bodies, countryGroupBody{Code: group.Code, NameZh: group.NameZh, NameEn: group.NameEn, Members: group.Members})
		}
		writeJSON(response, http.StatusOK, countryGroupListResponse{Outcome: outcomeCountryGroupsListed, Groups: bodies})
	})
}

// NewCurrenciesEndpoint 交回币种目录查阅的 HTTP 入口。
func NewCurrenciesEndpoint(authenticator OperationsReadAuthenticator) (http.Handler, error) {
	return newEndpoint(authenticator, func(response http.ResponseWriter, request *http.Request) {
		rows := refdata.SearchCurrencies(request.URL.Query().Get("q"))
		bodies := make([]currencyBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, currencyBody{
				Code: row.Code, NameZh: row.NameZh, NameEn: row.NameEn, Symbol: row.Symbol, MinorUnitScale: row.MinorUnitScale,
				Numeric: row.Numeric, Countries: orEmpty(row.Countries), WithdrawnOn: row.WithdrawnOn, ReplacedBy: row.ReplacedBy,
			})
		}
		writeJSON(response, http.StatusOK, currencyListResponse{Outcome: outcomeCurrenciesListed, Currencies: bodies})
	})
}

// NewUnitsEndpoint 交回计量单位目录查阅的 HTTP 入口。
func NewUnitsEndpoint(authenticator OperationsReadAuthenticator) (http.Handler, error) {
	return newEndpoint(authenticator, func(response http.ResponseWriter, request *http.Request) {
		category := refdata.UnitCategory(request.URL.Query().Get("category"))
		if category != "" && !category.Valid() {
			writeProblem(response, http.StatusBadRequest, codeCategoryNotRecognized)
			return
		}
		rows := refdata.SearchUnits(request.URL.Query().Get("q"), category)
		bodies := make([]unitBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, unitBody{
				Code: row.Code, NameZh: row.NameZh, NameEn: row.NameEn, Symbol: row.Symbol, CommonCode: row.CommonCode,
				Category: string(row.Category), BaseUnit: row.BaseUnit, FactorToBase: row.FactorToBase,
			})
		}
		writeJSON(response, http.StatusOK, unitListResponse{Outcome: outcomeUnitsListed, Units: bodies})
	})
}

// newEndpoint 收拢各口共有的外壳：方法、认证、再交给各口自己的取数。认证在读参数之前——没有授予的人
// 连 400（参数不成立）都不该看见。其余目录读口有的先校验封闭选择参数再认证，这里取更保守的一头，不与它们同序。
func newEndpoint(authenticator OperationsReadAuthenticator, serve http.HandlerFunc) (http.Handler, error) {
	if authenticator == nil {
		return nil, errors.New("reference data http: endpoint needs an authenticator")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, err := authenticator.AuthenticateOperationsRead(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeAuthenticationProblem(response, err)
			return
		}
		// 铸出的信封没有租户是认证件的毛病，不是调用方的：不放行一个没绑租户的“操作者”。
		if tenant == "" {
			writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
			return
		}
		serve(response, request)
	}), nil
}

// HandlerOrUnconfigured 把已装好的处理器交回端点表；没装时答未配置（装配测试不建铸造器，仍要这一行在表上，
// 答复与发行方未设同一格）。
func HandlerOrUnconfigured(wired http.Handler) http.Handler {
	if wired == nil {
		return unconfigured()
	}
	return wired
}

func unconfigured() http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
	})
}

func writeAuthenticationProblem(response http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrAccessChannelNotConfigured):
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
	case errors.Is(err, ErrOperatorCredentialRejected):
		writeProblem(response, http.StatusUnauthorized, codeOperatorCredentialRejected)
	case errors.Is(err, ErrOperatorNotGranted):
		writeProblem(response, http.StatusForbidden, codeOperatorNotGranted)
	case errors.Is(err, ErrIdentityDependencyUnavailable):
		writeProblem(response, http.StatusServiceUnavailable, codeIdentityDependencyUnavailable)
	default:
		writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
	}
}

type countryBody struct {
	Code   string `json:"code"`
	NameZh string `json:"nameZh"`
	NameEn string `json:"nameEn"`
	Region string `json:"region"`

	Alpha3           string     `json:"alpha3"`
	Numeric          string     `json:"numeric"`
	CallingCode      string     `json:"callingCode,omitempty"`
	Postal           postalBody `json:"postal"`
	SubdivisionKind  string     `json:"subdivisionKind,omitempty"`
	SubdivisionCount int        `json:"subdivisionCount"`
	Groups           []string   `json:"groups"`
	Currencies       []string   `json:"currencies"`
	UserAssigned     bool       `json:"userAssigned,omitempty"`
}

type postalBody struct {
	Used     bool     `json:"used"`
	Required bool     `json:"required"`
	Pattern  string   `json:"pattern,omitempty"`
	Examples []string `json:"examples,omitempty"`
}

type subdivisionBody struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	LatinName string `json:"latinName,omitempty"`
	ISOCode   string `json:"isoCode,omitempty"`
}

type subdivisionListResponse struct {
	Outcome      string            `json:"outcome"`
	Country      string            `json:"country"`
	Kind         string            `json:"kind,omitempty"`
	Subdivisions []subdivisionBody `json:"subdivisions"`
}

type countryGroupBody struct {
	Code    string   `json:"code"`
	NameZh  string   `json:"nameZh"`
	NameEn  string   `json:"nameEn"`
	Members []string `json:"members"`
}

type countryGroupListResponse struct {
	Outcome string             `json:"outcome"`
	Groups  []countryGroupBody `json:"groups"`
}

type countryListResponse struct {
	Outcome   string        `json:"outcome"`
	Countries []countryBody `json:"countries"`
}

type currencyBody struct {
	Code           string   `json:"code"`
	NameZh         string   `json:"nameZh"`
	NameEn         string   `json:"nameEn"`
	Symbol         string   `json:"symbol"`
	MinorUnitScale uint8    `json:"minorUnitScale"`
	Numeric        string   `json:"numeric"`
	Countries      []string `json:"countries"`
	WithdrawnOn    string   `json:"withdrawnOn,omitempty"`
	ReplacedBy     string   `json:"replacedBy,omitempty"`
}

type currencyListResponse struct {
	Outcome    string         `json:"outcome"`
	Currencies []currencyBody `json:"currencies"`
}

type unitBody struct {
	Code   string `json:"code"`
	NameZh string `json:"nameZh"`
	NameEn string `json:"nameEn"`
	Symbol string `json:"symbol"`
	// CommonCode 是 UN/ECE 第 20 号建议书的单位代码。
	CommonCode   string `json:"commonCode"`
	Category     string `json:"category"`
	BaseUnit     string `json:"baseUnit"`
	FactorToBase string `json:"factorToBase"`
}

type unitListResponse struct {
	Outcome string     `json:"outcome"`
	Units   []unitBody `json:"units"`
}

type problemResponse struct {
	Error problemDetail `json:"error"`
}

type problemDetail struct {
	Code string `json:"code"`
}

func writeProblem(response http.ResponseWriter, status int, code string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code}})
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}
