package commercialhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
)

// 本端点唯一的业务成格。
const outcomeRegistrationNumberTypeReferencesListed = "REGISTRATION_NUMBER_TYPE_REFERENCES_LISTED"

// RegistrationNumberTypeReferenceReader 交回随产品发布的注册号类型参考配置。读不出走 error，不折成空表：空表会被页面读成
// 「产品没有随附任何参考配置」。
type RegistrationNumberTypeReferenceReader interface {
	RegistrationNumberTypeReferences() ([]registrationjson.RegistrationNumberTypeReference, error)
}

// ReleasedRegistrationNumberTypeReferences 是生产用的读口：装配时把已发布的参考配置读好放进来，之后每一问答同一份。
// 装配时就读，是为了一份坏掉的参考配置让进程启动即退，不等到有人打开这一页。
type ReleasedRegistrationNumberTypeReferences []registrationjson.RegistrationNumberTypeReference

func (released ReleasedRegistrationNumberTypeReferences) RegistrationNumberTypeReferences() ([]registrationjson.RegistrationNumberTypeReference, error) {
	return released, nil
}

// NewQueryRegistrationNumberTypeReferencesEndpoint 交回注册号类型参考配置查阅的 HTTP 入口
// （GET /commercial-registration-number-type-references）：随产品发布的每一份参考配置里有哪几类号、各长什么样，管理台
// 「基础数据 › 注册号类型」拿它列「采用」的候选。登记口的 `adopt` 一格填的就是这里每份的 reference。
//
// 答的是产品内容、不是租户数据，各租户看到的一样；仍挂操作者查阅读，渠道未配置时对一切请求同答 403（ADR-0055 决定三）。
// 没有查询参数、不分页——全表是几十份小文件，页面一次取回、自己按国家 / 地区挑。
func NewQueryRegistrationNumberTypeReferencesEndpoint(
	intake CommercialCatalogueIntake,
	reader RegistrationNumberTypeReferenceReader,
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
		references, err := reader.RegistrationNumberTypeReferences()
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]registrationNumberTypeReferenceBody, 0, len(references))
		for _, reference := range references {
			body := registrationNumberTypeReferenceBody{
				Reference:   reference.Reference,
				CountryCode: reference.CountryCode,
				Version:     reference.Version,
				Title:       reference.Title,
				Source:      reference.Source,
				Types:       make([]registrationNumberTypeReferenceItemBody, 0, len(reference.Types)),
			}
			for _, item := range reference.Types {
				samples := item.Samples
				if samples == nil {
					samples = []string{}
				}
				body.Types = append(body.Types, registrationNumberTypeReferenceItemBody{
					TypeCode: item.TypeCode, Name: item.Name, Layer: item.Layer, Format: item.Format, CheckDigit: item.CheckDigit, Samples: samples,
				})
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, registrationNumberTypeReferenceListResponse{
			Outcome:    outcomeRegistrationNumberTypeReferencesListed,
			References: bodies,
		})
	})
}

type registrationNumberTypeReferenceListResponse struct {
	Outcome    string                                `json:"outcome"`
	References []registrationNumberTypeReferenceBody `json:"references"`
}

type registrationNumberTypeReferenceBody struct {
	// Reference 是「标识@版本」，采用时原样填进登记口的 adopt。
	Reference   string                                    `json:"reference"`
	CountryCode string                                    `json:"countryCode"`
	Version     int                                       `json:"version"`
	Title       string                                    `json:"title"`
	Source      string                                    `json:"source"`
	Types       []registrationNumberTypeReferenceItemBody `json:"types"`
}

type registrationNumberTypeReferenceItemBody struct {
	TypeCode string `json:"typeCode"`
	Name     string `json:"name"`
	Layer    string `json:"layer"`
	Format   string `json:"format"`
	// CheckDigit 只在这一类核对校验位时出现，值是算法的原词。
	CheckDigit string `json:"checkDigit,omitempty"`
	// Samples 是随参考配置发布的合成样例，不指向任何真实主体。
	Samples []string `json:"samples"`
}
