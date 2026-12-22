package networkhttp

import (
	"context"
	"net/http"
	"net/url"
	"strings"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

const outcomeCatalogVersionNumberingRead = "NETWORK_CATALOG_VERSION_NUMBERING_READ"

// CatalogVersionNumberReader 是「下一版叫什么」消费的读口。
type CatalogVersionNumberReader interface {
	TakenCatalogVersions(ctx context.Context, tenant domain.TenantID, subject ports.VersionNumberingSubject) ([]int32, error)
}

var _ CatalogVersionNumberReader = ports.CatalogVersionNumberRead(nil)

var numberedFamilies = map[string]ports.NumberedFamily{
	familyNode:                   ports.NumberedNode,
	familyConnection:             ports.NumberedConnection,
	familyLine:                   ports.NumberedLine,
	familyServiceArea:            ports.NumberedServiceArea,
	familyServiceCalendar:        ports.NumberedServiceCalendar,
	familyAvailabilityAdjustment: ports.NumberedAvailabilityAdjustment,
	familyRouteStrategy:          ports.NumberedRouteStrategy,
}

// NewQueryCatalogVersionNumberingEndpoint 交回「这个对象下一版叫什么」的 HTTP 入口
// （GET /network-catalog/version-numbering?family=<族>&code=<编码>，服务日历另带 targetKind）。
//
// 版本号由系统排、不由人起：管理台的登记表单照这里答的 `nextVersion` 送，排法只在 domain.NextCatalogVersion 一处——
// 列表是分页读的，页面自己数会把页外已有的号再排一次。带着号进来的载体（登记 CLI、JSON 原文）照旧按它写的号收，那是
// 迁移与对接的路。对象还没登过也答 200，答的就是它的第一版。查询串封闭：family 与 code 各恰一个，targetKind 只在
// 服务日历上带、也只在那里必带；多一个键或写错都答 400。Intake 先于读参数，与目录查阅同一个接入面。
func NewQueryCatalogVersionNumberingEndpoint(intake CatalogueQueryIntake, reader CatalogVersionNumberReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		family, subject, ok := decodeVersionNumberingQuery(request.URL.RawQuery)
		if !ok {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		taken, err := reader.TakenCatalogVersions(request.Context(), query.Scope.Tenant(), subject)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, catalogVersionNumberingResponse{
			Outcome:       outcomeCatalogVersionNumberingRead,
			Family:        family,
			Code:          subject.Code,
			TargetKind:    subject.TargetKind.String(),
			NextVersion:   domain.NextCatalogVersion(taken),
			TakenVersions: append(make([]int32, 0, len(taken)), taken...),
		})
	})
}

func decodeVersionNumberingQuery(raw string) (string, ports.VersionNumberingSubject, bool) {
	none := ports.VersionNumberingSubject{}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return "", none, false
	}
	single := func(key string) (string, bool) {
		got := values[key]
		if len(got) != 1 || got[0] == "" || strings.TrimSpace(got[0]) != got[0] {
			return "", false
		}
		return got[0], true
	}
	family, ok := single("family")
	numbered, known := numberedFamilies[family]
	if !ok || !known {
		return "", none, false
	}
	code, ok := single("code")
	if !ok {
		return "", none, false
	}
	subject := ports.VersionNumberingSubject{Family: numbered, Code: code}
	allowed := 2
	if numbered == ports.NumberedServiceCalendar {
		word, ok := single("targetKind")
		if !ok {
			return "", none, false
		}
		kind, err := ports.CatalogTargetKindFrom(word)
		if err != nil {
			return "", none, false
		}
		subject.TargetKind = kind
		allowed = 3
	}
	if len(values) != allowed {
		return "", none, false
	}
	return family, subject, true
}

type catalogVersionNumberingResponse struct {
	Outcome       string  `json:"outcome"`
	Family        string  `json:"family"`
	Code          string  `json:"code"`
	TargetKind    string  `json:"targetKind,omitempty"`
	NextVersion   int32   `json:"nextVersion"`
	TakenVersions []int32 `json:"takenVersions"`
}
