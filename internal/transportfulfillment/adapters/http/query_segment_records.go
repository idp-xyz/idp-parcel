package tfhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 本文件是查阅端点上实际履约段那一组四册的转写（ports.ActualFulfillmentSegmentPages 等）。与其余各册同一条纪律：读口答什么
// 就写什么，派生的状况词由读面 SQL 一处算出，这里不再推；没有的格整键不出现，不拿零值兼表缺席。

const (
	outcomeActualFulfillmentSegmentsListed  = "ACTUAL_FULFILLMENT_SEGMENTS_LISTED"
	outcomeFulfillmentParticipationsListed  = "FULFILLMENT_PARTICIPATIONS_LISTED"
	outcomeActualCarrierJudgmentsListed     = "ACTUAL_CARRIER_JUDGMENTS_LISTED"
	outcomeSegmentCommissionAdoptionsListed = "SEGMENT_COMMISSION_ADOPTIONS_LISTED"
)

// serveActualFulfillmentSegments 上列实际履约段：一段一行，带段状况、在场件数、当前承运商判断与最新一代采用；分面给出各段状况的
// 段数。单据页按 segment 点名读一段的头。
func serveActualFulfillmentSegments(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListActualFulfillmentSegments(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]actualFulfillmentSegmentBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := actualFulfillmentSegmentBody{
			Segment:          row.Segment,
			ServiceAction:    row.ServiceAction,
			Standing:         row.Standing,
			CarrierStanding:  row.CarrierStanding,
			HandedTo:         row.HandedTo,
			AdoptionStanding: row.AdoptionStanding,
			EstablishedAt:    rfc3339(row.EstablishedAt),
			ObjectCount:      row.ObjectCount,
			InControl:        row.InControl,
			AwaitingSince:    optionalInstant(row.AwaitingClosureSince),
			ClosedAt:         optionalInstant(row.ClosedAt),
			ClosedBy:         row.ClosedBy,
			ClosedByRule:     row.ClosedByRule,
			RecordedAt:       rfc3339(row.RecordedAt),
		}
		if carrier := row.Carrier; carrier != nil {
			body.Carrier = &segmentCarrierBody{
				Version:       carrier.Version,
				SubjectKind:   carrier.SubjectKind,
				Subject:       carrier.Subject,
				PendingReason: carrier.PendingReason,
				BusinessTime:  rfc3339(carrier.BusinessTime),
			}
		}
		if adoption := row.Adoption; adoption != nil {
			body.Adoption = &segmentAdoptionHeadBody{
				Generation:           adoption.Generation,
				Commission:           adoption.Commission,
				commissionNumberKeys: commissionNumberKeysOf(adoption.CommissionDocumentNumber),
				Provider:             adoption.Provider,
				StartedAt:            rfc3339(adoption.StartedAt),
				Withdrawn:            adoption.Withdrawn,
			}
		}
		if declared := row.SelfPerformance; declared != nil {
			body.SelfPerformance = &segmentSelfPerformanceHeadBody{
				Generation: declared.Generation,
				Basis:      declared.Basis,
				DeclaredBy: declared.DeclaredBy,
				RecordedAt: rfc3339(declared.RecordedAt),
				Withdrawn:  declared.Withdrawn,
			}
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, actualFulfillmentSegmentListResponse{
		Outcome:  outcomeActualFulfillmentSegmentsListed,
		Segments: bodies,
		Page:     page.Page(limit),
		Facets:   page.Facets,
	})
}

type actualFulfillmentSegmentListResponse struct {
	Outcome  string                         `json:"outcome"`
	Segments []actualFulfillmentSegmentBody `json:"segments"`
	Page     cataloguepage.Page             `json:"page"`
	Facets   cataloguepage.Facets           `json:"facets,omitempty"`
}

// actualFulfillmentSegmentBody 是段册上的一段。awaitingClosureSince 只随待关段出现，是有效参与里最晚的一次离场（一次都没有时
// 缺席）；closedAt、closedBy 与 closedByRule 只随已关段出现：人关的带操作者（可缺），系统按规则关的带规则版次；handedTo 是交接单上写的接收方，
// 没有交接单声明进这一段的缺席；carrier 缺席即这一段
// 还没有承运商判断，adoption 缺席即从没采用过——解除了的最新一代仍在，withdrawn 为真；selfPerformance 同此，是最新一代自营声明，
// 页面据它的代次解除或接着再声明。
type actualFulfillmentSegmentBody struct {
	Segment          string                          `json:"segment"`
	ServiceAction    string                          `json:"serviceAction"`
	Standing         string                          `json:"standing"`
	CarrierStanding  string                          `json:"carrierStanding"`
	HandedTo         string                          `json:"handedTo,omitempty"`
	AdoptionStanding string                          `json:"adoptionStanding"`
	EstablishedAt    string                          `json:"establishedAt"`
	ObjectCount      int64                           `json:"objectCount"`
	InControl        int64                           `json:"inControl"`
	AwaitingSince    string                          `json:"awaitingClosureSince,omitempty"`
	ClosedAt         string                          `json:"closedAt,omitempty"`
	ClosedBy         string                          `json:"closedBy,omitempty"`
	ClosedByRule     int                             `json:"closedByRule,omitempty"`
	RecordedAt       string                          `json:"recordedAt"`
	Carrier          *segmentCarrierBody             `json:"carrier,omitempty"`
	Adoption         *segmentAdoptionHeadBody        `json:"adoption,omitempty"`
	SelfPerformance  *segmentSelfPerformanceHeadBody `json:"selfPerformance,omitempty"`
}

type segmentSelfPerformanceHeadBody struct {
	Generation int    `json:"generation"`
	Basis      string `json:"basis"`
	DeclaredBy string `json:"declaredBy"`
	RecordedAt string `json:"recordedAt"`
	Withdrawn  bool   `json:"withdrawn"`
}

// segmentCarrierBody 是当前一版承运商判断：已识别带 subjectKind 与 subject，待确认带 pendingReason，两组互斥。
type segmentCarrierBody struct {
	Version       int    `json:"version"`
	SubjectKind   string `json:"subjectKind,omitempty"`
	Subject       string `json:"subject,omitempty"`
	PendingReason string `json:"pendingReason,omitempty"`
	BusinessTime  string `json:"businessTime"`
}

type segmentAdoptionHeadBody struct {
	Generation int    `json:"generation"`
	Commission string `json:"commission"`
	commissionNumberKeys
	Provider  string `json:"provider"`
	StartedAt string `json:"startedAt"`
	Withdrawn bool   `json:"withdrawn"`
}

// serveFulfillmentParticipations 上列履约参与的各版本。按 object 点名就是这件东西进过哪些段、各在哪一刻进出，运单旅程拿它对计划段。
func serveFulfillmentParticipations(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListFulfillmentParticipations(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]fulfillmentParticipationBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, fulfillmentParticipationBody{
			Segment:       row.Segment,
			Object:        row.Object,
			EntryKind:     row.EntryKind,
			EntryBasis:    row.EntryBasis,
			EnteredAt:     rfc3339(row.EnteredAt),
			PlannedLeg:    row.Planned,
			EndKind:       row.EndKind,
			EndBasis:      row.EndBasis,
			EndedAt:       optionalInstant(row.EndedAt),
			TerminatedBy:  row.TerminatedBy,
			Supersedes:    row.Supersedes,
			State:         row.State,
			ServiceAction: row.ServiceAction,
			SegmentClosed: row.SegmentClosed,
			RecordedAt:    rfc3339(row.RecordedAt),
		})
	}
	writeJSON(response, http.StatusOK, fulfillmentParticipationListResponse{
		Outcome:        outcomeFulfillmentParticipationsListed,
		Participations: bodies,
		Page:           page.Page(limit),
	})
}

type fulfillmentParticipationListResponse struct {
	Outcome        string                         `json:"outcome"`
	Participations []fulfillmentParticipationBody `json:"participations"`
	Page           cataloguepage.Page             `json:"page"`
}

// fulfillmentParticipationBody 是参与册上的一版。plannedLeg 是登记方声明的计划段引用，没指就不出现；离场三键只随离场出现，
// terminatedBy 只随明确终止；supersedes 是这一版替代的那一版的入场依据，链首不出现。
type fulfillmentParticipationBody struct {
	Segment       string `json:"segment"`
	Object        string `json:"object"`
	EntryKind     string `json:"entryKind"`
	EntryBasis    string `json:"entryBasis"`
	EnteredAt     string `json:"enteredAt"`
	PlannedLeg    string `json:"plannedLeg,omitempty"`
	EndKind       string `json:"endKind,omitempty"`
	EndBasis      string `json:"endBasis,omitempty"`
	EndedAt       string `json:"endedAt,omitempty"`
	TerminatedBy  string `json:"terminatedBy,omitempty"`
	Supersedes    string `json:"supersedes,omitempty"`
	State         string `json:"state"`
	ServiceAction string `json:"serviceAction"`
	SegmentClosed bool   `json:"segmentClosed"`
	RecordedAt    string `json:"recordedAt"`
}

// serveActualCarrierJudgments 上列实际承运商判断的各版本；按 segment 点名就是这一段的版本链，新的在前。
func serveActualCarrierJudgments(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListActualCarrierJudgmentVersions(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]actualCarrierJudgmentBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, actualCarrierJudgmentBody{
			Segment:       row.Segment,
			Version:       row.Version,
			SubjectKind:   row.SubjectKind,
			Subject:       row.Subject,
			PendingReason: row.PendingReason,
			BusinessTime:  rfc3339(row.BusinessTime),
			FormedAt:      rfc3339(row.FormedAt),
			RecordedAt:    rfc3339(row.RecordedAt),
		})
	}
	writeJSON(response, http.StatusOK, actualCarrierJudgmentListResponse{
		Outcome:   outcomeActualCarrierJudgmentsListed,
		Judgments: bodies,
		Page:      page.Page(limit),
	})
}

type actualCarrierJudgmentListResponse struct {
	Outcome   string                      `json:"outcome"`
	Judgments []actualCarrierJudgmentBody `json:"judgments"`
	Page      cataloguepage.Page          `json:"page"`
}

type actualCarrierJudgmentBody struct {
	Segment       string `json:"segment"`
	Version       int    `json:"version"`
	SubjectKind   string `json:"subjectKind,omitempty"`
	Subject       string `json:"subject,omitempty"`
	PendingReason string `json:"pendingReason,omitempty"`
	BusinessTime  string `json:"businessTime"`
	FormedAt      string `json:"formedAt"`
	RecordedAt    string `json:"recordedAt"`
}

// serveSegmentCommissionAdoptions 上列段采用委托的各代，解除挂在被解除的那一代上；按 segment 点名就是这一段的采用历史，新的在前。
// 解除与再采用都要点名是哪一代（CONTEXT「委托、订舱、容量、装载」），页面从这里取代号。
func serveSegmentCommissionAdoptions(
	response http.ResponseWriter,
	request *http.Request,
	reader ReviewCatalogueReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) {
	page, err := reader.ListSegmentCommissionAdoptions(request.Context(), tenant, customers, limit, query)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]segmentAdoptionGenerationBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := segmentAdoptionGenerationBody{
			Segment:              row.Segment,
			Generation:           row.Generation,
			Commission:           row.Commission,
			commissionNumberKeys: commissionNumberKeysOf(row.CommissionDocumentNumber),
			Provider:             row.Provider,
			StartBasis:           row.StartBasis,
			StartedAt:            rfc3339(row.StartedAt),
			AdoptedBy:            row.AdoptedBy,
			RecordedAt:           rfc3339(row.RecordedAt),
		}
		if withdrawal := row.Withdrawal; withdrawal != nil {
			body.Withdrawal = &segmentAdoptionWithdrawalBody{
				WithdrawnBy:      withdrawal.WithdrawnBy,
				StartChange:      withdrawal.StartChange,
				StartBeforeBasis: withdrawal.StartBeforeBasis,
				StartBeforeAt:    rfc3339(withdrawal.StartBeforeAt),
				StartAfterBasis:  withdrawal.StartAfterBasis,
				StartAfterAt:     optionalInstant(withdrawal.StartAfterAt),
				RecordedAt:       rfc3339(withdrawal.RecordedAt),
			}
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, segmentCommissionAdoptionListResponse{
		Outcome:   outcomeSegmentCommissionAdoptionsListed,
		Adoptions: bodies,
		Page:      page.Page(limit),
	})
}

type segmentCommissionAdoptionListResponse struct {
	Outcome   string                          `json:"outcome"`
	Adoptions []segmentAdoptionGenerationBody `json:"adoptions"`
	Page      cataloguepage.Page              `json:"page"`
}

// segmentAdoptionGenerationBody 是一代采用。adoptedBy 可缺（ADR-0303）；withdrawal 只随已解除的那一代出现。
type segmentAdoptionGenerationBody struct {
	Segment    string `json:"segment"`
	Generation int    `json:"generation"`
	Commission string `json:"commission"`
	commissionNumberKeys
	Provider   string                         `json:"provider"`
	StartBasis string                         `json:"startBasis"`
	StartedAt  string                         `json:"startedAt"`
	AdoptedBy  string                         `json:"adoptedBy,omitempty"`
	RecordedAt string                         `json:"recordedAt"`
	Withdrawal *segmentAdoptionWithdrawalBody `json:"withdrawal,omitempty"`
}

// segmentAdoptionWithdrawalBody 是一次解除：startChange 是委托开始的去向（撤回、重新派生或不变），撤回时没有变后的依据与时刻。
type segmentAdoptionWithdrawalBody struct {
	WithdrawnBy      string `json:"withdrawnBy"`
	StartChange      string `json:"startChange"`
	StartBeforeBasis string `json:"startBeforeBasis"`
	StartBeforeAt    string `json:"startBeforeAt"`
	StartAfterBasis  string `json:"startAfterBasis,omitempty"`
	StartAfterAt     string `json:"startAfterAt,omitempty"`
	RecordedAt       string `json:"recordedAt"`
}
