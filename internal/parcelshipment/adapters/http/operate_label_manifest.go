package shipmenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是渠道交接清单的运营入口：建立、发往渠道（连接器）、照渠道回执录入结果（手工），与查看。建立与发往凭
// OperatorDecisionLabelTransactionOperation，录入结果凭 OperatorDecisionLabelChannelResultEntry——清单不另立授予。

// labelManifestLabelPayload 指名清单上的一张面单。
type labelManifestLabelPayload struct {
	Transaction string `json:"transaction"`
	Parcel      string `json:"parcel"`
}

// labelManifestOriginPayload 是清单上的发件地址。
type labelManifestOriginPayload struct {
	Street     string `json:"street"`
	City       string `json:"city"`
	Region     string `json:"region"`
	PostalCode string `json:"postalCode"`
}

// labelManifestEstablishmentPayload 是建立一张清单的线格式。manifest 由调用方给，同一个再建即已建立；labels 逐张指名
// （面单交易，包裹），面单号不收——从交易上读；handoverDate 写 YYYY-MM-DD，是交接地点的当地日期；entryPostalCode 是交接
// 地点的邮编。handoverDate、entryPostalCode 与 origin 都没有默认。
type labelManifestEstablishmentPayload struct {
	Manifest        string                      `json:"manifest"`
	ChannelAccount  string                      `json:"channelAccount"`
	Labels          []labelManifestLabelPayload `json:"labels"`
	HandoverDate    string                      `json:"handoverDate"`
	EntryPostalCode string                      `json:"entryPostalCode"`
	Origin          labelManifestOriginPayload  `json:"origin"`
}

// labelManifestStepPayload 指名一张清单。
type labelManifestStepPayload struct {
	Manifest string `json:"manifest"`
}

// labelManifestDocumentPayload 是随结果上传的清单文件：从渠道门户下载的那份原样 base64；mediaType 可缺席，按 format 推。
type labelManifestDocumentPayload struct {
	Format    string `json:"format"`
	MediaType string `json:"mediaType"`
	Body      string `json:"body"`
}

// labelManifestResultPayload 是照渠道回执录入结果的线格式。accepted 为真带 channelReference（渠道给的清单号），文件可缺；
// 为假带 reason。observedAt 是渠道给出结果的时刻；original 必带——门户上的单号或存档引用。
type labelManifestResultPayload struct {
	Manifest         string                        `json:"manifest"`
	Accepted         bool                          `json:"accepted"`
	ChannelReference string                        `json:"channelReference"`
	Reason           string                        `json:"reason"`
	ObservedAt       string                        `json:"observedAt"`
	Original         string                        `json:"original"`
	Document         *labelManifestDocumentPayload `json:"document"`
}

// LabelManifestIntake 译清单各写口的请求。
type LabelManifestIntake interface {
	IntakeLabelManifestEstablishment(ctx context.Context, request *http.Request) (application.EstablishLabelManifestCommand, error)
	IntakeLabelManifestDispatch(ctx context.Context, request *http.Request) (application.LabelManifestStepCommand, error)
	IntakeLabelManifestResult(ctx context.Context, request *http.Request, now time.Time) (application.RecordLabelManifestResultCommand, error)
}

var _ LabelManifestIntake = (*OperatorDecisionIntake)(nil)

// LabelManifestOperator 是清单各口转交的编排（事务壳在组合根）。
type LabelManifestOperator interface {
	Establish(ctx context.Context, command application.EstablishLabelManifestCommand) (application.LabelManifestResult, error)
	Dispatch(ctx context.Context, command application.LabelManifestStepCommand) (application.LabelManifestDispatchResult, error)
	RecordResult(ctx context.Context, command application.RecordLabelManifestResultCommand) (application.LabelManifestResult, error)
}

// LabelManifestsReader 是查看口读的窄面：按读作用域列，按客户账户收窄时每张只带看得见的行。
type LabelManifestsReader interface {
	List(ctx context.Context, scope domain.ShipmentReadScope, limit int) ([]ports.LabelManifestListing, error)
}

func (intake *OperatorDecisionIntake) IntakeLabelManifestEstablishment(ctx context.Context, request *http.Request) (application.EstablishLabelManifestCommand, error) {
	none := application.EstablishLabelManifestCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelManifestEstablishmentPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	id, err := domain.NewLabelManifestID(strings.TrimSpace(payload.Manifest))
	if err != nil {
		return none, fmt.Errorf("%w: manifest: %v", ErrMalformedRequest, err)
	}
	account, err := domain.NewChannelAccountReference(strings.TrimSpace(payload.ChannelAccount))
	if err != nil {
		return none, fmt.Errorf("%w: channelAccount: %v", ErrMalformedRequest, err)
	}
	labels := make([]application.LabelManifestLabel, 0, len(payload.Labels))
	parcels := make([]domain.DeclaredParcelID, 0, len(payload.Labels))
	for _, label := range payload.Labels {
		transaction, err := domain.NewLabelTransactionID(strings.TrimSpace(label.Transaction))
		if err != nil {
			return none, fmt.Errorf("%w: labels.transaction: %v", ErrMalformedRequest, err)
		}
		parcel, err := domain.NewDeclaredParcelID(strings.TrimSpace(label.Parcel))
		if err != nil {
			return none, fmt.Errorf("%w: labels.parcel: %v", ErrMalformedRequest, err)
		}
		labels = append(labels, application.LabelManifestLabel{Transaction: transaction, Parcel: parcel})
		parcels = append(parcels, parcel)
	}
	// 清单上点到的每一件都要落在操作者看得见的客户账户上。
	if err := intake.requireVisibleLabelParcels(ctx, operator, parcels); err != nil {
		return none, err
	}
	return application.EstablishLabelManifestCommand{
		Tenant: operator.Tenant, ID: id, ChannelAccount: account, Labels: labels,
		HandoverDate: payload.HandoverDate, EntryPostalCode: payload.EntryPostalCode,
		Origin: domain.LabelManifestOrigin{
			Street: payload.Origin.Street, City: payload.Origin.City, Region: payload.Origin.Region, PostalCode: payload.Origin.PostalCode,
		},
	}, nil
}

func (intake *OperatorDecisionIntake) IntakeLabelManifestDispatch(ctx context.Context, request *http.Request) (application.LabelManifestStepCommand, error) {
	none := application.LabelManifestStepCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelManifestStepPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	id, err := domain.NewLabelManifestID(strings.TrimSpace(payload.Manifest))
	if err != nil {
		return none, fmt.Errorf("%w: manifest: %v", ErrMalformedRequest, err)
	}
	if err := intake.requireVisibleLabelManifest(ctx, operator, id); err != nil {
		return none, err
	}
	return application.LabelManifestStepCommand{Tenant: operator.Tenant, ID: id}, nil
}

// IntakeLabelManifestResult 译照渠道回执录入的结果。录入人取认证出的操作者，原件必带。
func (intake *OperatorDecisionIntake) IntakeLabelManifestResult(ctx context.Context, request *http.Request, now time.Time) (application.RecordLabelManifestResultCommand, error) {
	none := application.RecordLabelManifestResultCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelChannelResultEntry)
	if err != nil {
		return none, err
	}
	var payload labelManifestResultPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	id, err := domain.NewLabelManifestID(strings.TrimSpace(payload.Manifest))
	if err != nil {
		return none, fmt.Errorf("%w: manifest: %v", ErrMalformedRequest, err)
	}
	if err := intake.requireVisibleLabelManifest(ctx, operator, id); err != nil {
		return none, err
	}
	original := strings.TrimSpace(payload.Original)
	if original == "" {
		return none, fmt.Errorf("%w: original is required", ErrMalformedRequest)
	}
	observedAt, err := parsePastInstant("observedAt", payload.ObservedAt, now)
	if err != nil {
		return none, err
	}
	command := application.RecordLabelManifestResultCommand{
		Tenant: operator.Tenant, ID: id, Accepted: payload.Accepted, ChannelReference: payload.ChannelReference, Reason: payload.Reason,
		ObservedAt: observedAt, Entry: application.ManualLabelEntry{EnteredBy: operatorEvidence(operator), Original: original},
	}
	if payload.Document != nil {
		format, err := domain.NewLabelDocumentFormat(strings.TrimSpace(payload.Document.Format))
		if err != nil {
			return none, fmt.Errorf("%w: document.format: %v", ErrMalformedRequest, err)
		}
		body, err := decodeLabelDocumentBody(payload.Document.Body)
		if err != nil {
			return none, err
		}
		mediaType := strings.TrimSpace(payload.Document.MediaType)
		if mediaType == "" {
			mediaType = labelDocumentMediaTypeOf(format)
		}
		command.Document = &application.LabelManifestDocumentUpload{Format: format, MediaType: mediaType, Body: body}
	}
	return command, nil
}

// labelManifestEntryBody 是清单上一张面单的传输形。
type labelManifestEntryBody struct {
	Transaction string `json:"transaction"`
	Parcel      string `json:"parcel"`
	Identifier  string `json:"identifier"`
}

// labelManifestBody 是一张清单的传输形。定局那几格在定局之前缺席；documentDigest 在场时文件经 `/label-documents` 按它下载。
type labelManifestBody struct {
	Manifest         string                     `json:"manifest"`
	ChannelAccount   string                     `json:"channelAccount"`
	ServiceProvider  string                     `json:"serviceProvider"`
	State            string                     `json:"state"`
	HandoverDate     string                     `json:"handoverDate"`
	EntryPostalCode  string                     `json:"entryPostalCode"`
	Origin           labelManifestOriginPayload `json:"origin"`
	Entries          []labelManifestEntryBody   `json:"entries"`
	EstablishedAt    string                     `json:"establishedAt"`
	SubmittedAt      string                     `json:"submittedAt,omitempty"`
	ChannelReference string                     `json:"channelReference,omitempty"`
	RejectionReason  string                     `json:"rejectionReason,omitempty"`
	DocumentDigest   string                     `json:"documentDigest,omitempty"`
	DocumentFormat   string                     `json:"documentFormat,omitempty"`
	EnteredBy        string                     `json:"enteredBy,omitempty"`
	Original         string                     `json:"original,omitempty"`
	SettledAt        string                     `json:"settledAt,omitempty"`
}

func labelManifestBodyOf(manifest domain.LabelManifest) *labelManifestBody {
	origin := manifest.Origin()
	body := &labelManifestBody{
		Manifest: manifest.ID().String(), ChannelAccount: manifest.ChannelAccount().String(),
		ServiceProvider: manifest.ServiceProvider().String(), State: manifest.State().String(),
		HandoverDate: manifest.HandoverDate(), EntryPostalCode: manifest.EntryPostalCode(),
		Origin:        labelManifestOriginPayload{Street: origin.Street, City: origin.City, Region: origin.Region, PostalCode: origin.PostalCode},
		Entries:       []labelManifestEntryBody{},
		EstablishedAt: manifest.EstablishedAt().UTC().Format(time.RFC3339Nano),
	}
	for _, entry := range manifest.Entries() {
		body.Entries = append(body.Entries, labelManifestEntryBody{
			Transaction: entry.Transaction().String(), Parcel: entry.Parcel().String(), Identifier: entry.Identifier().String(),
		})
	}
	if at, submitted := manifest.SubmittedAt(); submitted {
		body.SubmittedAt = at.UTC().Format(time.RFC3339Nano)
	}
	if settlement, settled := manifest.Settlement(); settled {
		body.ChannelReference, body.RejectionReason = settlement.Reference.String(), settlement.Reason
		body.DocumentDigest, body.DocumentFormat = settlement.DocumentDigest.String(), settlement.DocumentFormat.String()
		body.EnteredBy, body.Original = settlement.EnteredBy, settlement.Original
		body.SettledAt = settlement.SettledAt.UTC().Format(time.RFC3339Nano)
	}
	return body
}

// labelManifestListingBodyOf 是查看口的一行：只带读的人看得见的那些行。清单上还有他看不见的件时不带清单文件那两格——
// 那份文件盖着整张，下载口对他同样答不在。
func labelManifestListingBodyOf(listing ports.LabelManifestListing) labelManifestBody {
	body := *labelManifestBodyOf(listing.Manifest)
	body.Entries = make([]labelManifestEntryBody, 0, len(listing.Visible))
	for _, entry := range listing.Visible {
		body.Entries = append(body.Entries, labelManifestEntryBody{
			Transaction: entry.Transaction().String(), Parcel: entry.Parcel().String(), Identifier: entry.Identifier().String(),
		})
	}
	if listing.Partial {
		body.DocumentDigest, body.DocumentFormat = "", ""
	}
	return body
}

type labelManifestResponse struct {
	Outcome  string             `json:"outcome"`
	Refusal  string             `json:"refusal,omitempty"`
	Manifest *labelManifestBody `json:"manifest,omitempty"`
	// Cause 与 Field 只随`未受理`在场：哪一格不成立、为什么（refusal 是同一件事的英文原话）。前端原样示出，不据此分支。
	Cause string `json:"cause,omitempty"`
	Field string `json:"field,omitempty"`
}

type labelManifestDispatchResponse struct {
	Outcome     string             `json:"outcome"`
	Step        string             `json:"step,omitempty"`
	Missing     []string           `json:"missing,omitempty"`
	Disposition string             `json:"disposition,omitempty"`
	Evidence    string             `json:"evidence,omitempty"`
	Manifest    *labelManifestBody `json:"manifest,omitempty"`
}

type labelManifestsListResponse struct {
	Outcome string              `json:"outcome"`
	Rows    []labelManifestBody `json:"rows"`
}

const (
	outcomeLabelManifestsListed = "LABEL_MANIFESTS_LISTED"
	// labelManifestListLimit 是查看口一次交回的张数：按建立时刻从新到旧。清单是一次交接一张，近的这些盖得住在办的。
	labelManifestListLimit = 200
)

// writeLabelManifestResult 写清单一步的答复：落下了 201，其余 200——与面单交易各口「记下 201、没动 200」同一口径。
func writeLabelManifestResult(response http.ResponseWriter, result application.LabelManifestResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := labelManifestResponse{Outcome: outcome, Refusal: result.Refusal(), Cause: result.NotAcceptedCause(), Field: result.NotAcceptedField()}
	if manifest, present := result.Manifest(); present {
		body.Manifest = labelManifestBodyOf(manifest)
	}
	status := http.StatusOK
	if result.Outcome() == application.LabelManifestApplied {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

// NewEstablishLabelManifestEndpoint 交回建立口（POST /label-manifests/establishments）。
func NewEstablishLabelManifestEndpoint(intake LabelManifestIntake, operator LabelManifestOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelManifestEstablishment(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.Establish(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeLabelManifestResult(response, result)
	})
}

// NewRecordLabelManifestResultEndpoint 交回录入结果口（POST /label-manifests/channel-results）。
func NewRecordLabelManifestResultEndpoint(intake LabelManifestIntake, operator LabelManifestOperator, now func() time.Time) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelManifestResult(request.Context(), request, now())
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.RecordResult(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeLabelManifestResult(response, result)
	})
}

// NewDispatchLabelManifestEndpoint 交回发往渠道口（POST /label-manifests/channel-dispatches）。清单上记下了东西（结果或
// 不确定）答 201，拦在发起之前或被状态门挡住答 200。
func NewDispatchLabelManifestEndpoint(intake LabelManifestIntake, operator LabelManifestOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelManifestDispatch(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.Dispatch(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrLabelChannelCallFailed):
			writeProblem(response, http.StatusBadGateway, codeLabelChannelCallFailed)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := labelManifestDispatchResponse{
			Outcome: outcome, Step: result.Step().Outcome().String(), Missing: result.Missing(),
			Disposition: result.Disposition().String(), Evidence: result.Evidence(),
		}
		if manifest, present := result.Step().Manifest(); present {
			body.Manifest = labelManifestBodyOf(manifest)
		}
		status := http.StatusOK
		if result.Outcome() == application.LabelManifestDispatchResultRecorded || result.Outcome() == application.LabelManifestDispatchResultUncertain {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}

// NewQueryLabelManifestsEndpoint 交回查看口（GET /label-manifests）：读的人看得见的清单，按建立时刻从新到旧。
func NewQueryLabelManifestsEndpoint(intake LabelTransactionQueryIntake, reader LabelManifestsReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeLabelTransactionQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		manifests, err := reader.List(request.Context(), query.Scope, labelManifestListLimit)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		rows := make([]labelManifestBody, 0, len(manifests))
		for _, listing := range manifests {
			rows = append(rows, labelManifestListingBodyOf(listing))
		}
		writeJSON(response, http.StatusOK, labelManifestsListResponse{Outcome: outcomeLabelManifestsListed, Rows: rows})
	})
}
