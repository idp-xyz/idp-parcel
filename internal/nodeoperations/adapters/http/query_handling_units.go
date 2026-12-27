package nodeopshttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// HandlingUnitStandingReader 是「网点收到的每件货」读面消费的读口。
type HandlingUnitStandingReader interface {
	ListHandlingUnitStandings(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.HandlingUnitStandingRow], error)
}

var _ HandlingUnitStandingReader = ports.HandlingUnitStandingRead(nil)

// outcomeHandlingUnitsListed 是读面唯一的业务结果：空册如实答空列表。
const outcomeHandlingUnitsListed = "HANDLING_UNITS_LISTED"

// NewQueryHandlingUnitsEndpoint 交回「网点收到的每件货」读面（GET /node-handling-units）。授权边界同节点作业各册的查阅口。
func NewQueryHandlingUnitsEndpoint(intake CatalogueQueryIntake, reader HandlingUnitStandingReader) http.Handler {
	return scopeReadEndpoint(intake, func(response http.ResponseWriter, request *http.Request, query CatalogueQuery) {
		pageQuery, err := ports.HandlingUnitStandingPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListHandlingUnitStandings(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]handlingUnitBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, handlingUnitBodyOf(row))
		}
		writeJSON(response, http.StatusOK, handlingUnitListResponse{
			Outcome: outcomeHandlingUnitsListed, Units: bodies, Page: page.Page(query.Limit), Facets: page.Facets,
		})
	})
}

type handlingUnitListResponse struct {
	Outcome string               `json:"outcome"`
	Units   []handlingUnitBody   `json:"units"`
	Page    cataloguepage.Page   `json:"page"`
	Facets  cataloguepage.Facets `json:"facets,omitempty"`
}

// handlingUnitBody 逐字段透出一件作业实物此刻的样子，各格口径见 ports.HandlingUnitStandingRow。releasedAt 缺席即还在网点控制中；
// measurement 缺席即没有仍有效的实际测量。
type handlingUnitBody struct {
	Unit         string                 `json:"unit"`
	NextStep     string                 `json:"nextStep"`
	WaitingSince string                 `json:"waitingSince"`
	ReceivedAt   string                 `json:"receivedAt"`
	Parcel       string                 `json:"parcel,omitempty"`
	Control      handlingUnitControl    `json:"control"`
	ServiceEnded string                 `json:"serviceEnded,omitempty"`
	ContainedIn  string                 `json:"containedIn,omitempty"`
	Measurement  *actualMeasurementBody `json:"measurement,omitempty"`
	Measured     int64                  `json:"measured"`
	Heads        []handlingUnitHeadBody `json:"heads"`
}

type handlingUnitControl struct {
	Node          string `json:"node"`
	Kind          string `json:"kind"`
	EstablishedAt string `json:"establishedAt"`
	ReleasedAt    string `json:"releasedAt,omitempty"`
	ReleasedBy    string `json:"releasedBy,omitempty"`
}

// handlingUnitHeadBody 是一条判断链的当前有效版本：待识别册那一行的各格，另带收寄册与处置文档上的几格。
type handlingUnitHeadBody struct {
	unidentifiedItemBody
	Kind               string                   `json:"kind"`
	DeliveredBy        string                   `json:"deliveredBy"`
	ServiceMarkers     []string                 `json:"serviceMarkers"`
	ServiceResultCheck string                   `json:"serviceResultCheck,omitempty"`
	EnteredBy          string                   `json:"enteredBy,omitempty"`
	OriginalDocument   string                   `json:"originalDocument,omitempty"`
	Disposition        *identityDispositionBody `json:"disposition,omitempty"`
}

func handlingUnitBodyOf(row ports.HandlingUnitStandingRow) handlingUnitBody {
	body := handlingUnitBody{
		Unit:         row.Unit,
		NextStep:     string(row.NextStep),
		WaitingSince: rfc3339(row.WaitingSince),
		ReceivedAt:   rfc3339(row.ReceivedAt),
		Parcel:       row.Parcel,
		Control: handlingUnitControl{
			Node: row.Control.Node, Kind: row.Control.Kind, EstablishedAt: rfc3339(row.Control.EstablishedAt),
			ReleasedAt: optionalInstant(row.Control.ReleasedAt), ReleasedBy: row.Control.ReleasedBy,
		},
		ServiceEnded: row.ServiceEnded,
		ContainedIn:  row.ContainedIn,
		Measured:     row.Measured,
		Heads:        make([]handlingUnitHeadBody, 0, len(row.Heads)),
	}
	if row.Measurement != nil {
		measurement := actualMeasurementBodyOf(*row.Measurement)
		body.Measurement = &measurement
	}
	for _, head := range row.Heads {
		one := handlingUnitHeadBody{
			unidentifiedItemBody: unidentifiedItemBodyOf(head.UnidentifiedItemCatalogueRow),
			Kind:                 head.Kind,
			DeliveredBy:          head.DeliveredBy,
			ServiceMarkers:       append([]string{}, head.ServiceMarkers...),
			ServiceResultCheck:   head.ServiceResultCheck.String(),
			EnteredBy:            head.EnteredBy,
			OriginalDocument:     head.OriginalDocument,
		}
		if head.Disposition.Recorded() {
			one.Disposition = identityDispositionBodyOf(head.Disposition)
		}
		body.Heads = append(body.Heads, one)
	}
	return body
}
