package tfhttp

import (
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// NewQueryCommissionWorkbenchEndpoint 交回运输委托签的读口（GET /transport-fulfillment-commission-workbench）：最近的实际履约段
// 各自采用了哪份委托、形成了几项发生项，以及最近提交的委托。门次序照本包查阅面通例：方法 → 准入；租户只来自准入结果。
//
// segment 与 commission 点名看一段、一份；q 与 object（可以给几个）收窄委托。都不给就是最近的一批。
func NewQueryCommissionWorkbenchEndpoint(intake CatalogueQueryIntake, reader ports.CommissionWorkbenchRead) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		read, err := reader.ReadCommissionWorkbench(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), ports.CommissionWorkbenchLook{
			Segment: strings.TrimSpace(values.Get("segment")), Commission: strings.TrimSpace(values.Get("commission")),
			Keyword: strings.TrimSpace(values.Get("q")), Objects: values["object"],
		})
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := commissionWorkbenchResponse{
			Outcome:         "COMMISSION_WORKBENCH_LISTED",
			Segments:        make([]workbenchSegmentBody, 0, len(read.Segments)),
			Commissions:     make([]workbenchCommissionBody, 0, len(read.Commissions)),
			SegmentTotal:    read.SegmentTotal,
			AwaitingTotal:   read.AwaitingTotal,
			CommissionTotal: read.CommissionTotal,
		}
		for _, segment := range read.Segments {
			body.Segments = append(body.Segments, workbenchSegmentBody{
				Segment: segment.Segment, ServiceAction: segment.ServiceAction, Carrier: segment.Carrier,
				Objects: nonNil(segment.Objects), StartedAt: startedText(segment.StartedAt, segment.HasStarted),
				Closed: segment.Closed, InControl: segment.InControl, Commission: segment.Commission, Generation: segment.Generation,
				Occurrences: segment.Occurrences, Heads: workbenchHeadBodies(segment.Heads), Unformed: segment.Unformed,
			})
		}
		for _, commission := range read.Commissions {
			body.Commissions = append(body.Commissions, workbenchCommissionBody{
				Commission: commission.Commission, DocumentNumber: commission.DocumentNumber, Provider: commission.Provider,
				AgreementObject: commission.AgreementObject, AgreementVersion: commission.AgreementVersion,
				Members: nonNil(commission.Members), SubmittedAt: commission.SubmittedAt.UTC().Format(time.RFC3339),
				StartedAt: startedText(commission.StartedAt, commission.HasStarted), Cancelled: commission.Cancelled,
				Revision: commission.Revision, RevisedVersion: commission.RevisedVersion,
				RevisedFrom: startedText(commission.RevisedFrom, commission.Revision > 0),
			})
		}
		writeJSON(response, http.StatusOK, body)
	})
}

// commissionWorkbenchResponse 带上册上的总数：列出的是一批，页面拿它说还有多少没列出、全部还没指定委托的段有几段。
type commissionWorkbenchResponse struct {
	Outcome         string                    `json:"outcome"`
	Segments        []workbenchSegmentBody    `json:"segments"`
	Commissions     []workbenchCommissionBody `json:"commissions"`
	SegmentTotal    int                       `json:"segmentTotal"`
	AwaitingTotal   int                       `json:"awaitingTotal"`
	CommissionTotal int                       `json:"commissionTotal"`
}

type workbenchSegmentBody struct {
	Segment       string                    `json:"segment"`
	ServiceAction string                    `json:"serviceAction,omitempty"`
	Carrier       string                    `json:"carrier,omitempty"`
	Objects       []string                  `json:"objects"`
	StartedAt     string                    `json:"startedAt,omitempty"`
	Closed        bool                      `json:"closed"`
	InControl     bool                      `json:"inControl"`
	Commission    string                    `json:"commission,omitempty"`
	Generation    int                       `json:"generation,omitempty"`
	Occurrences   int                       `json:"occurrences"`
	Heads         []workbenchOccurrenceBody `json:"heads"`
	Unformed      string                    `json:"unformed,omitempty"`
}

type workbenchOccurrenceBody struct {
	Occurrence  string   `json:"occurrence"`
	Version     string   `json:"version"`
	Agreement   string   `json:"agreement"`
	Journey     string   `json:"journey"`
	Objects     []string `json:"objects"`
	Invalidated bool     `json:"invalidated"`
}

func workbenchHeadBodies(heads []ports.CommissionWorkbenchOccurrence) []workbenchOccurrenceBody {
	bodies := make([]workbenchOccurrenceBody, 0, len(heads))
	for _, head := range heads {
		bodies = append(bodies, workbenchOccurrenceBody{
			Occurrence: head.Occurrence, Version: head.Version, Agreement: head.Agreement, Journey: head.Journey,
			Objects: nonNil(head.Objects), Invalidated: head.Invalidated,
		})
	}
	return bodies
}

type workbenchCommissionBody struct {
	Commission       string   `json:"commission"`
	DocumentNumber   string   `json:"documentNumber,omitempty"`
	Provider         string   `json:"provider"`
	AgreementObject  string   `json:"agreementObject,omitempty"`
	AgreementVersion string   `json:"agreementVersion,omitempty"`
	Members          []string `json:"members"`
	SubmittedAt      string   `json:"submittedAt"`
	StartedAt        string   `json:"startedAt,omitempty"`
	Cancelled        bool     `json:"cancelled"`
	Revision         int      `json:"revision,omitempty"`
	RevisedVersion   string   `json:"revisedVersion,omitempty"`
	RevisedFrom      string   `json:"revisedFrom,omitempty"`
}

func startedText(at time.Time, present bool) string {
	if !present {
		return ""
	}
	return at.UTC().Format(time.RFC3339)
}

func nonNil(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
