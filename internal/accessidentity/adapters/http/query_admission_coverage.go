package identityhttp

import (
	"errors"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// AdmissionCoveragePath 是准入现状查阅的路径。parcel-api 端点表挂这一行。
const AdmissionCoveragePath = "/admission-coverage"

// outcomeAdmissionCoverageAnswered 是本端点唯一的业务成格。权威串没配也是这一格（configured 为假）：那是对整本准入现状的
// 确定陈述，不是读口未配置——读口配没配看铸造器，答 403 ACCESS_CHANNEL_NOT_CONFIGURED。
const outcomeAdmissionCoverageAnswered = "ADMISSION_COVERAGE_ANSWERED"

// AdmissionCoverageHandler 把已装好的处理器交回端点表；没装时答未配置，理由同 WorkDeviceCatalogueHandler。
func AdmissionCoverageHandler(wired http.Handler) http.Handler {
	if wired == nil {
		return unconfiguredOperatorRead()
	}
	return wired
}

// NewQueryAdmissionCoverageEndpoint 交回准入现状查阅的 HTTP 入口。只接受 GET、不读查询串；租户只来自认证结果，时刻取 now。
// 守口是主数据与运营查阅读：看得到试点治理页的人就看得到本租户哪些写放行了。
func NewQueryAdmissionCoverageEndpoint(
	authenticator OperatorCatalogueAuthenticator,
	coverage accessidentity.AdmissionCoverage,
	now func() time.Time,
) (http.Handler, error) {
	if authenticator == nil || coverage == nil || now == nil {
		return nil, errors.New("access identity http: admission coverage endpoint needs an authenticator, a coverage and a clock")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, err := authenticator.AuthenticateCatalogueRead(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeCatalogueProblem(response, err)
			return
		}
		at := now()
		answer, err := coverage.AdmissionCoverage(request.Context(), tenant, at)
		if err != nil {
			// 读不动是答案未形成，不折成「都没放行」：折了会让人去登其实早已登好的对照与区间。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		requirements := make([]admissionStandingBody, 0, len(answer.Standings))
		for _, standing := range answer.Standings {
			requirements = append(requirements, admissionStandingBody{
				Family:      string(standing.Family),
				Capability:  standing.Requirement.Capability,
				FactKind:    standing.Requirement.FactKind,
				Standing:    string(standing.Kind),
				ObjectScope: standing.ObjectScope,
			})
		}
		body := admissionCoverageResponse{
			Outcome:      outcomeAdmissionCoverageAnswered,
			Configured:   answer.Configured,
			Requirements: requirements,
		}
		if answer.Configured {
			body.At = at.UTC().Format(time.RFC3339Nano)
		}
		writeJSON(response, http.StatusOK, body)
	}), nil
}

// admissionCoverageResponse 的 requirements 恒在场、权威串没配时是空数组。at 是作答的那一刻，现状只对这一刻成立；权威串没配时
// 缺席——那时的答复对哪一刻都一样，带上时刻反倒让同一个答复每次字节不同。
type admissionCoverageResponse struct {
	Outcome      string                  `json:"outcome"`
	Configured   bool                    `json:"configured"`
	At           string                  `json:"at,omitempty"`
	Requirements []admissionStandingBody `json:"requirements"`
}

// admissionStandingBody 的 objectScope 只在对照生效时在场，缺席是真话。
type admissionStandingBody struct {
	Family      string `json:"family"`
	Capability  string `json:"capability"`
	FactKind    string `json:"factKind"`
	Standing    string `json:"standing"`
	ObjectScope string `json:"objectScope,omitempty"`
}
