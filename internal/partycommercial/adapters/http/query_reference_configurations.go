package commercialhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
)

// 本端点唯一的业务成格。
const outcomeReferenceConfigurationsListed = "REFERENCE_CONFIGURATIONS_LISTED"

// ReferenceConfigurationReader 交回随产品发布的参考配置。读不出走 error，不折成空表：空表会被页面读成「产品没有随附任何
// 参考配置」，人就只好手敲引用串。
type ReferenceConfigurationReader interface {
	ReferenceConfigurations() ([]registrationjson.ReferenceConfiguration, error)
}

// ReleasedReferenceConfigurations 是生产用的读口：装配时读好放进来，之后每一问答同一份。装配时就读，一份坏掉的参考配置
// 让进程启动即退。
type ReleasedReferenceConfigurations []registrationjson.ReferenceConfiguration

func (released ReleasedReferenceConfigurations) ReferenceConfigurations() ([]registrationjson.ReferenceConfiguration, error) {
	return released, nil
}

// NewQueryReferenceConfigurationsEndpoint 交回参考配置查阅的 HTTP 入口（GET /commercial-reference-configurations）：
// 随产品发布的每一版参考配置的引用串与标题，管理台在接单规则包的引用格上拿它列候选。
//
// 答的是产品内容、不是租户数据，各租户看到的一样；仍挂操作者查阅读，渠道未配置时对一切请求同答 403（ADR-0055 决定三）。
// 没有查询参数、不分页——全表是几十份小文件，页面按标识的目录自己挑。
func NewQueryReferenceConfigurationsEndpoint(
	intake CommercialCatalogueIntake,
	reader ReferenceConfigurationReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		if _, err := intake.IntakeCatalogueQuery(request.Context(), request); err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		references, err := reader.ReferenceConfigurations()
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]referenceConfigurationBody, 0, len(references))
		for _, reference := range references {
			bodies = append(bodies, referenceConfigurationBody{
				Citation:   reference.Citation,
				Identifier: reference.Identifier,
				Version:    reference.Version,
				Title:      reference.Title,
			})
		}
		writeJSON(response, http.StatusOK, referenceConfigurationListResponse{
			Outcome:    outcomeReferenceConfigurationsListed,
			References: bodies,
		})
	})
}

type referenceConfigurationListResponse struct {
	Outcome    string                       `json:"outcome"`
	References []referenceConfigurationBody `json:"references"`
}

type referenceConfigurationBody struct {
	// Citation 是 `REFCFG-1:标识@版本`，登记时原样填进引用格。
	Citation   string `json:"citation"`
	Identifier string `json:"identifier"`
	Version    int    `json:"version"`
	Title      string `json:"title"`
}
