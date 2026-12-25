package visibilityhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// TriageReviewReader 是异常分诊与处置协调页消费的读口：信号发作期册（连同分诊
// 结论）与处置请求册（管理台 exception-triage 页，票 admin-skeleton-closure-batch/06）。
type TriageReviewReader interface {
	ListSignalEpisodes(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SignalEpisodeCatalogueRow], error)
	ListDispositionRequests(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.DispositionRequestCatalogueRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ TriageReviewReader = ports.TriageReviewRead(nil)

const (
	outcomeSignalEpisodesListed      = "SIGNAL_EPISODES_LISTED"
	outcomeDispositionRequestsListed = "DISPOSITION_REQUESTS_LISTED"
)

const (
	registrySignalEpisode      = "signal-episode"
	registryDispositionRequest = "disposition-request"
)

// triageRegistryPages 按 registry 取那一册的查询声明：选择器的每个取值各是一册（ADR-0144 决定四），不在表里的取值即集外。
var triageRegistryPages = map[string]*cataloguepage.Catalogue{
	registrySignalEpisode:      ports.SignalEpisodePages,
	registryDispositionRequest: ports.DispositionRequestPages,
}

// NewQueryExceptionTriageRecordsEndpoint 交回异常分诊与处置协调页两本册子的 HTTP
// 入口（GET /exception-triage-records，票 admin-skeleton-closure-batch/06）。
//
// 查阅不分诊、不建案、不发处置请求——查询端点只消费存储读面，不接应用编排
// （ADR-0077 Decision 一）。准入复用运营追踪查阅的 OperationsTrackingIntake，不新立
// 一路：案件侧查阅与投影查阅同属租户内运营读面，授权边界同为租户（判据同
// /visibility-catalogues 那句）。目录侧三本已接线的册子在 query_visibility_catalogues.go，
// 本端点不触碰。
//
// **不下推分诊决定参数**：页面的四结果决定集（关联既有案件、自动建立案件、进入人工
// 复核、不建案）是分诊命令面的事，查阅面收下决定参数就等于让目录读口长出第二种
// 「处置」语义。发作期册的 outcome 筛选维不是决定参数：它只按行上已记下的分诊结论收窄，
// 不替任何一段发作期下结论。
//
// 翻页、排序与筛选照 ADR-0144：registry 选定那一册，按该册声明解码（writePageQueryProblem 头注），坏参数答 400 带
// 理由散文，答复加 page。registry 与其余查询参数一样在 Intake 之后才读：未配置 Intake 对一切请求同答 403（ADR-0055
// 决定三）；配置了的渠道上 registry 缺席或集外答不带理由的坏请求，与迁移前同答。
func NewQueryExceptionTriageRecordsEndpoint(
	intake OperationsTrackingIntake,
	reader TriageReviewReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeOperationsQuery(request.Context(), request)
		if err != nil {
			writeOperationsIntakeProblem(response, err)
			return
		}
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		registry := values.Get("registry")
		catalogue, known := triageRegistryPages[registry]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := catalogue.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		tenant := query.Scope.Tenant()

		switch registry {
		case registrySignalEpisode:
			serveSignalEpisodes(response, request, reader, tenant, query.Scope.Customers(), query.Limit, pageQuery)
		case registryDispositionRequest:
			serveDispositionRequests(response, request, reader, tenant, query.Scope.Customers(), query.Limit, pageQuery)
		}
	})
}

func serveSignalEpisodes(
	response http.ResponseWriter,
	request *http.Request,
	reader TriageReviewReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListSignalEpisodes(request.Context(), tenant, customers, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]signalEpisodeBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := signalEpisodeBody{
			EpisodeID:       row.EpisodeID,
			Parcel:          row.Parcel,
			Kind:            row.Kind,
			CausalCondition: row.CausalCondition,
			FactBasis:       make([]signalFactBasisBody, 0, len(row.FactBasis)),
			Rule:            row.Rule,
			Confidence:      row.Confidence,
			Hits:            row.Hits,
			StartedAt:       catalogueInstant(row.StartedAt),
			ReleaseBasis:    row.ReleaseBasis,
			EndedBy:         row.EndedBy,
			PriorEpisode:    row.PriorEpisode,
			LastHitAt:       catalogueInstant(row.LastHitAt),
			Step:            row.Step,
			Notice:          signalNoticeBodyOf(row.Notice),
		}
		if held := row.OnCase; held != nil {
			body.Case = &signalCaseBody{
				CaseID: held.CaseID, DocumentNumber: held.DocumentNumber, Phase: held.Phase,
				Linkage: held.Linkage, Grounds: held.Grounds, LinkedBy: held.LinkedBy, LinkedAt: catalogueInstant(held.LinkedAt),
			}
		}
		for _, basis := range row.FactBasis {
			body.FactBasis = append(body.FactBasis, signalFactBasisBody(basis))
		}
		if row.EndedAt != nil {
			body.EndedAt = catalogueInstant(*row.EndedAt)
		}
		if row.TriagedAt != nil {
			body.Triage = &triageConclusionBody{
				Outcome:   row.Outcome,
				Rule:      row.OutcomeRule,
				TriagedAt: catalogueInstant(*row.TriagedAt),
			}
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, signalEpisodeListResponse{
		Outcome:  outcomeSignalEpisodesListed,
		Episodes: bodies,
		Page:     page.Page(limit),
		Facets:   page.Facets,
	})
}

func serveDispositionRequests(
	response http.ResponseWriter,
	request *http.Request,
	reader TriageReviewReader,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	pageQuery cataloguepage.Query,
) {
	page, err := reader.ListDispositionRequests(request.Context(), tenant, customers, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]dispositionRequestBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := dispositionRequestBody{
			RequestID:          row.RequestID,
			CaseID:             row.CaseID,
			CaseDocumentNumber: row.CaseDocumentNumber,
			TargetContext:      row.TargetContext,
			Action:             row.Action,
			Scope:              row.Scope,
			Reason:             row.Reason,
			Evidence:           row.Evidence,
			IntentVersion:      row.IntentVersion,
			SentAt:             catalogueInstant(row.SentAt),
			Judgment:           row.Judgment,
			Cancellation:       row.Cancellation,
			SupersededBy:       row.SupersededBy,
		}
		if row.AcceptanceWindow != nil {
			body.AcceptanceWindow = catalogueInstant(*row.AcceptanceWindow)
		}
		if row.JudgedAt != nil {
			body.JudgedAt = catalogueInstant(*row.JudgedAt)
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, dispositionRequestListResponse{
		Outcome:  outcomeDispositionRequestsListed,
		Requests: bodies,
		Page:     page.Page(limit),
	})
}

type signalEpisodeListResponse struct {
	Outcome  string              `json:"outcome"`
	Episodes []signalEpisodeBody `json:"episodes"`
	Page     cataloguepage.Page  `json:"page"`
	// Facets 给出停在每一步的各有几条（step）、对客户走到每一步的各有几条（notice）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// signalEpisodeBody 逐字段透出一段信号发作期连同它的分诊结论。
//
// triage 三件成对在场（0002 把发作期与结论钉成同笔提交），outcome 是分诊四结果的
// 封闭词，原样透出不折并——「进入人工复核」与「不建案」都是分诊结论，折成布尔会把
// 队列该停在哪一步这层真话抹掉。ended 两件缺席表示发作期仍活跃。因果条件与事实依据
// 照发作期行上登记的原样透出（VE 迁移 0029）；factBasis 恒为数组：存量行（因果条件
// RECORDED_BEFORE_CAUSAL_CONDITION）是空数组，缺键与空数组不混用。
//
// step 是此刻停在哪一步，case 是归到的那件案件（没归即缺席），notice 是对它的客户走到哪一步；三样都由行上已有的事实推出。
type signalEpisodeBody struct {
	EpisodeID       string                `json:"episodeId"`
	Parcel          string                `json:"parcel"`
	Kind            string                `json:"kind"`
	CausalCondition string                `json:"causalCondition"`
	FactBasis       []signalFactBasisBody `json:"factBasis"`
	Rule            string                `json:"rule"`
	Confidence      string                `json:"confidence"`
	Hits            int64                 `json:"hits"`
	StartedAt       string                `json:"startedAt"`
	LastHitAt       string                `json:"lastHitAt"`
	ReleaseBasis    string                `json:"releaseBasis,omitempty"`
	EndedAt         string                `json:"endedAt,omitempty"`
	EndedBy         string                `json:"endedBy,omitempty"`
	PriorEpisode    string                `json:"priorEpisode,omitempty"`
	Triage          *triageConclusionBody `json:"triage,omitempty"`
	Step            string                `json:"step"`
	Case            *signalCaseBody       `json:"case,omitempty"`
	Notice          signalNoticeBody      `json:"notice"`
}

type signalCaseBody struct {
	CaseID         string `json:"caseId"`
	DocumentNumber string `json:"documentNumber,omitempty"`
	Phase          string `json:"phase"`
	Linkage        string `json:"linkage"`
	Grounds        string `json:"grounds,omitempty"`
	LinkedBy       string `json:"linkedBy,omitempty"`
	LinkedAt       string `json:"linkedAt"`
}

// signalNoticeBody 是对客户走到哪一步。没判过时只有 stage；生成过通知的才有通知各格；channel 与 deadline（照通知策略要在什么时候之前告诉到）在要告诉而还没告诉时就答。
type signalNoticeBody struct {
	Stage          string                      `json:"stage"`
	Customer       string                      `json:"customer,omitempty"`
	Policy         string                      `json:"policy,omitempty"`
	Content        string                      `json:"content,omitempty"`
	DecidedBy      string                      `json:"decidedBy,omitempty"`
	DecidedAt      string                      `json:"decidedAt,omitempty"`
	Authorized     bool                        `json:"authorized,omitempty"`
	NotificationID string                      `json:"notificationId,omitempty"`
	Channel        string                      `json:"channel,omitempty"`
	Obligation     string                      `json:"obligation,omitempty"`
	Deadline       string                      `json:"deadline,omitempty"`
	Milestones     []notificationMilestoneBody `json:"milestones,omitempty"`
	ManualRecord   *manualNotificationBody     `json:"manualRecord,omitempty"`
}

func signalNoticeBodyOf(row ports.SignalNoticeRow) signalNoticeBody {
	body := signalNoticeBody{
		Stage: row.Stage, Customer: row.Customer, Policy: row.Policy, Content: row.Content, DecidedBy: row.DecidedBy,
		Authorized: row.Authorized, NotificationID: row.NotificationID, Channel: row.Channel, Obligation: row.Obligation,
	}
	if row.DecidedAt != nil {
		body.DecidedAt = catalogueInstant(*row.DecidedAt)
	}
	if row.Deadline != nil {
		body.Deadline = catalogueInstant(*row.Deadline)
	}
	for _, node := range row.Milestones {
		body.Milestones = append(body.Milestones, notificationMilestoneBody{Milestone: node.Milestone, RecordedAt: catalogueInstant(node.RecordedAt)})
	}
	if manual := row.ManualRecord; manual != nil {
		body.ManualRecord = &manualNotificationBody{
			NotifiedBy: manual.NotifiedBy, Method: manual.Method, Original: manual.Original, RecordedAt: catalogueInstant(manual.RecordedAt),
		}
	}
	return body
}

type signalFactBasisBody struct {
	Source    string `json:"source"`
	Fact      string `json:"fact"`
	Version   string `json:"version"`
	Judgement string `json:"judgement,omitempty"`
}

type triageConclusionBody struct {
	Outcome   string `json:"outcome"`
	Rule      string `json:"rule"`
	TriagedAt string `json:"triagedAt"`
}

type dispositionRequestListResponse struct {
	Outcome  string                   `json:"outcome"`
	Requests []dispositionRequestBody `json:"requests"`
	Page     cataloguepage.Page       `json:"page"`
}

// dispositionRequestBody 逐字段透出一份处置请求。
//
// judgment 两键成对缺席表示源上下文尚无答复（封闭四走向）；cancellation 只在已判断
// 后可能在场；supersededBy 在场即这行已被替代——替代不是删除（0005），原请求照列，
// 版本链在册面上完整可见。实际执行结果没有键：那是目标上下文按事实返回的东西，
// 行内没有它的字段，代填会把请求演成结果。caseDocumentNumber 是所属案件的单据号，案件没有号时缺席，不拿 caseId 顶。
type dispositionRequestBody struct {
	RequestID          string `json:"requestId"`
	CaseID             string `json:"caseId"`
	CaseDocumentNumber string `json:"caseDocumentNumber,omitempty"`
	TargetContext      string `json:"targetContext"`
	Action             string `json:"action"`
	Scope              string `json:"scope"`
	Reason             string `json:"reason"`
	Evidence           string `json:"evidence"`
	IntentVersion      int64  `json:"intentVersion"`
	SentAt             string `json:"sentAt"`
	AcceptanceWindow   string `json:"acceptanceWindow,omitempty"`
	Judgment           string `json:"judgment,omitempty"`
	JudgedAt           string `json:"judgedAt,omitempty"`
	Cancellation       string `json:"cancellation,omitempty"`
	SupersededBy       string `json:"supersededBy,omitempty"`
}
