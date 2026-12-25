package tfhttp

import (
	"context"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// ExternalTrackingFactReviewReader 是本端点消费的读口：外部承运轨迹事实的当前版列表（管理台「有效时间
// 判断」页，label-channel/21）。查询对象按 ports.ExternalTrackingFactPages 解（ADR-0144）。
type ExternalTrackingFactReviewReader interface {
	ListCurrentExternalTrackingFacts(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		source domain.TrackingSourceReference,
		filter ports.EffectiveTimeReviewFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.ExternalTrackingFactReviewRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ ExternalTrackingFactReviewReader = ports.ExternalTrackingFactReviewRead(nil)

const (
	outcomePendingEffectiveTimeFactsListed    = "PENDING_EFFECTIVE_TIME_FACTS_LISTED"
	outcomeCurrentExternalTrackingFactsListed = "CURRENT_EXTERNAL_TRACKING_FACTS_LISTED"
)

// 视图词是传输形状，与 ports.EffectiveTimeReviewFilter 一一对应；两格各有自己的 outcome 词，读的人不必
// 回看请求就知道拿到的是「该判哪几条」还是「这家源此刻的全部当前版」。
const (
	viewPending = "pending"
	viewCurrent = "current"
)

// NewQueryExternalTrackingFactsEndpoint 交回外部承运轨迹事实查阅的 HTTP 入口
// （GET /transport-fulfillment-external-tracking-facts?view=pending|current，另可带 source=）。
//
// 它是判断面的读半边：判断人先看这家源有哪些待判断的当前版，再逐条到写口判。查阅零登记零编辑零披露，
// 消费本上下文自己的存储读面，因此走目录查阅那条准入（CatalogueQueryIntake，ADR-0077/0078）；写半边在
// judge_effective_time.go，挂命令面的准入，两边的 Intake 不可互换。
//
// 源点名只看一家，不带即各家都列：判断人多半照货看，不必先知道轨迹是哪家报来的；带了却是空白的照坏请求拒，不当成没带。视图
// 必备——「没传就当待判断」是隐含默认，与读口拒绝集外过滤词是同一条纪律。状态词原样透出不解释
// （ADR-0102 决定五）；**不给任何「推荐的有效时间」**——那是替所有者判断（票 21 红线）。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/05）：source 与 view 是选择器，其余查询参数按
// ports.ExternalTrackingFactPages 解，集外的键、可排维与词表之外的取值、别源别视图或过期的游标都答 400 带理由。选择器与
// 查询参数都在准入之后判：渠道未配置时对一切请求同答 403（ADR-0055 决定三），坏源、坏视图的也一样。
func NewQueryExternalTrackingFactsEndpoint(
	intake CatalogueQueryIntake,
	reader ExternalTrackingFactReviewReader,
) http.Handler {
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
		var source domain.TrackingSourceReference
		if values.Has("source") {
			if source, err = domain.NewTrackingSourceReference(values.Get("source")); err != nil {
				writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
				return
			}
		}
		var filter ports.EffectiveTimeReviewFilter
		var outcome string
		switch strings.TrimSpace(values.Get("view")) {
		case viewPending:
			filter, outcome = ports.PendingEffectiveTimeOnly, outcomePendingEffectiveTimeFactsListed
		case viewCurrent:
			filter, outcome = ports.EveryCurrentVersion, outcomeCurrentExternalTrackingFactsListed
		default:
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := ports.ExternalTrackingFactPages.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListCurrentExternalTrackingFacts(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), source, filter, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]externalTrackingFactBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, externalTrackingFactBody{
				Fact:                 row.Fact,
				Version:              row.Version,
				Source:               row.Source,
				Credential:           row.Credential,
				Assigner:             row.Assigner,
				Object:               row.Object,
				SourceEvent:          row.SourceEvent,
				Status:               row.Status,
				OccurredAt:           rfc3339(row.OccurredAt),
				ReceivedAt:           rfc3339(row.ReceivedAt),
				EffectiveBasis:       row.EffectiveBasis,
				EffectiveAt:          optionalInstant(row.EffectiveAt),
				EffectiveRule:        row.EffectiveRule,
				EffectiveRuleVersion: row.EffectiveRuleVersion,
				Supersedes:           row.Supersedes,
				Origin:               row.Origin,
				RecordedAt:           rfc3339(row.RecordedAt),
				EffectiveJudgedBy:    row.EffectiveJudgedBy,
				ManualEntry:          manualEntryBodyOf(row.ManualEntry),
			})
		}
		writeJSON(response, http.StatusOK, externalTrackingFactListResponse{Outcome: outcome, Facts: bodies, Page: page.Page(query.Limit)})
	})
}

type externalTrackingFactListResponse struct {
	Outcome string                     `json:"outcome"`
	Facts   []externalTrackingFactBody `json:"facts"`
	Page    cataloguepage.Page         `json:"page"`
}

// externalTrackingFactBody 逐字段透出一条当前版。
//
// 三个时间三键，归属不同（ADR-0102）：occurredAt 源给、receivedAt 本上下文铸、effectiveAt 只在判断过时在场
// ——待判断整键缺席，缺席就是「还没有人判」，不拿另两个时间顶上。effectiveRule 两键只随按规则判断在场；
// supersedes 首版缺席；origin 分素材到达（MATERIAL）与判断（JUDGMENT）形成的版本。sourceEvent 源未给即缺席
// （ADR-0102 决定四：不按内容补一个）。effectiveJudgedBy 是显式判断这一版的操作者（ADR-0303），只在记下了时在场：
// 规则判断、素材到达与规则生效之前的判断都整键缺席，缺席读作「没记下是谁」，不读作「没有人判过」——那一问看 effectiveBasis。
// assigner 是发出这份凭证的那一家，凭证没登记过即缺席。
type externalTrackingFactBody struct {
	Fact                 string `json:"fact"`
	Version              string `json:"version"`
	Source               string `json:"source"`
	Credential           string `json:"credential"`
	Assigner             string `json:"assigner,omitempty"`
	Object               string `json:"object"`
	SourceEvent          string `json:"sourceEvent,omitempty"`
	Status               string `json:"status"`
	OccurredAt           string `json:"occurredAt"`
	ReceivedAt           string `json:"receivedAt"`
	EffectiveBasis       string `json:"effectiveBasis"`
	EffectiveAt          string `json:"effectiveAt,omitempty"`
	EffectiveRule        string `json:"effectiveRule,omitempty"`
	EffectiveRuleVersion string `json:"effectiveRuleVersion,omitempty"`
	Supersedes           string `json:"supersedes,omitempty"`
	Origin               string `json:"origin"`
	RecordedAt           string `json:"recordedAt"`
	EffectiveJudgedBy    string `json:"effectiveJudgedBy,omitempty"`
	// ManualEntry 只在这条事实是人工录入的时在场；整键缺席即轨迹源送来的。
	ManualEntry *manualEntryBody `json:"manualEntry,omitempty"`
}

// manualEntryBody 是人工录入的留痕：谁录的、凭哪份原件、何时录的。订舱答复册共用。
type manualEntryBody struct {
	EnteredBy string `json:"enteredBy"`
	Original  string `json:"original"`
	EnteredAt string `json:"enteredAt"`
}

func manualEntryBodyOf(note *ports.ManualEntryNote) *manualEntryBody {
	if note == nil {
		return nil
	}
	return &manualEntryBody{EnteredBy: note.EnteredBy, Original: note.Original, EnteredAt: rfc3339(note.EnteredAt)}
}

// PendingEffectiveTimeSourceReader 是下面那个端点消费的读口。
type PendingEffectiveTimeSourceReader interface {
	ListPendingEffectiveTimeSources(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility) ([]ports.PendingEffectiveTimeSource, error)
}

var _ PendingEffectiveTimeSourceReader = ports.PendingEffectiveTimeSourceRead(nil)

const outcomePendingEffectiveTimeSourcesListed = "PENDING_EFFECTIVE_TIME_SOURCES_LISTED"

// NewQueryPendingEffectiveTimeSourcesEndpoint 交回「哪些轨迹源有待判断的事实」这一问的 HTTP 入口
// （GET /transport-fulfillment-pending-effective-time-sources）。
//
// 各家各有几条、最早一条从何时起在等，首页据它数这支队列。只答有待判断的源，等得最久的在前；不收任何查询参数，一个租户的源不翻页。准入与事实查阅口同一个 Intake。
func NewQueryPendingEffectiveTimeSourcesEndpoint(intake CatalogueQueryIntake, reader PendingEffectiveTimeSourceReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		sources, err := reader.ListPendingEffectiveTimeSources(request.Context(), query.Scope.Tenant(), query.Scope.Customers())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]pendingEffectiveTimeSourceBody, 0, len(sources))
		for _, source := range sources {
			bodies = append(bodies, pendingEffectiveTimeSourceBody{
				Source:           source.Source,
				Pending:          source.Pending,
				OldestReceivedAt: rfc3339(source.OldestReceivedAt),
			})
		}
		writeJSON(response, http.StatusOK, pendingEffectiveTimeSourcesResponse{Outcome: outcomePendingEffectiveTimeSourcesListed, Sources: bodies})
	})
}

type pendingEffectiveTimeSourcesResponse struct {
	Outcome string                           `json:"outcome"`
	Sources []pendingEffectiveTimeSourceBody `json:"sources"`
}

// pendingEffectiveTimeSourceBody 是一家源上待判断的当前版：条数与最早一条的接收时刻。
type pendingEffectiveTimeSourceBody struct {
	Source           string `json:"source"`
	Pending          int64  `json:"pending"`
	OldestReceivedAt string `json:"oldestReceivedAt"`
}
