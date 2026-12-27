package shipmenthttp

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 渠道择优决定查阅端点（票 label-channel/23；票 14 裁决「谁读它：运营查阅面，沿 ADR-0077 读面通例另立读口
// 与票；本票只落登记」——本文件就是那个读面）。
//
// 本端点只有读。并列的人工裁决在 `/label-transactions/tie-rulings`：它重比一遍，裁决挂在重比出的那条并列决定上。
// 读面把决定上已有的裁决一并带出（裁给了谁、谁裁的、凭什么、何时），并给每条并列决定标出去向：还等不等人裁，由
// 它之后同一件包裹有没有更新的决定、有没有建成面单交易判出（domain.JudgeChannelTieStanding）。先前停在并列、之后
// 另起一次裁掉的那条旧决定因此不再留在等人裁的清单上。
//
// 逐候选透出候选引用、评价引用、选中/落选/出局/并列、出局因由，与当时比的成本金额；没有评价内容。看得到成本的与看得到采购
// 价卡的是同一种读授予，不因此多放出去。

// ChannelSelectionDecisionQuery 是一次已授权的渠道择优决定查阅：读作用域与页大小，两样都由接入面按渠道契约裁决，
// 不采信调用方自报。
//
// 择优对象是商业范围与产品—渠道映射，不是客户账户；决定上记下了比的那件包裹，按客户可见范围收窄就落在那件包裹所属委托的
// 客户账户上（ADR-0385）。没记包裹的决定认不出客户，只看得见一部分客户的人看不见它。
type ChannelSelectionDecisionQuery struct {
	Scope domain.ShipmentReadScope
	Limit int
}

// ChannelSelectionDecisionQueryIntake 把一次已认证的运营查阅请求翻译成查询。它是接口而非解析代码，理由同本包
// 其余 Intake：作用域整组只能来自认证与授权结果（操作者渠道 ADR-0100，真实现是 OperatorOperationsReadIntake），采信自报
// 租户会穿透 ADR-0003 的隔离边界。本包不带任何采信实现，包括「开发用」的采信头部版本。
type ChannelSelectionDecisionQueryIntake interface {
	IntakeChannelSelectionDecisionQuery(ctx context.Context, request *http.Request) (ChannelSelectionDecisionQuery, error)
}

// ChannelSelectionDecisionsReader 是本端点消费的读口：查阅不触发判断、决定或披露，所以接存储读面，不接应用编排。
type ChannelSelectionDecisionsReader interface {
	ListTiedChannelSelectionDecisions(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		filter ports.TiedChannelSelectionFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.ChannelSelectionDecision], error)
	FindChannelSelectionDecision(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		id domain.ChannelSelectionDecisionID,
	) (domain.ChannelSelectionDecision, bool, error)
	ListChannelSelectionDecisionsOfParcel(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		parcel domain.DeclaredParcelID,
		limit int,
	) ([]domain.ChannelSelectionDecision, error)
	ListChannelTieRulings(
		ctx context.Context,
		tenant domain.TenantID,
		decisions []domain.ChannelSelectionDecisionID,
	) ([]domain.ChannelTieRuling, error)
	ListChannelTieFollowUps(
		ctx context.Context,
		tenant domain.TenantID,
		decisions []domain.ChannelSelectionDecisionID,
	) ([]ports.ChannelTieFollowUp, error)
}

// 编译期锁缝：读口形状与端口保持一致——本适配器不新造查询语义。
var _ ChannelSelectionDecisionsReader = ports.ChannelSelectionDecisionRead(nil)

// 未配置一格同本包其余 Intake：不读请求，只答未配置。真实现是 OperatorOperationsReadIntake。
var _ ChannelSelectionDecisionQueryIntake = UnconfiguredIntake{}

// IntakeChannelSelectionDecisionQuery 不读请求（参数匿名）：渠道未配置就无从铸造作用域。
func (UnconfiguredIntake) IntakeChannelSelectionDecisionQuery(context.Context, *http.Request) (ChannelSelectionDecisionQuery, error) {
	return ChannelSelectionDecisionQuery{}, ErrAccessChannelNotConfigured
}

// 业务结果的封闭集合。没有冲突仍是 LISTED：空列表是「该租户此刻没有等人工裁决的择优」这个如实答案，与
// 「接入渠道未配置」（403）分得开。没选出的那份清单另一个词，调用方不必回头看自己问的是哪个视图。单份查阅查不到不在这里——
// 按 ADR-0022 它是 404，`统一不可见结果`不区分「不存在」与「属别的租户」，也因此 4xx 不携带 outcome。
const (
	outcomeTiedChannelSelectionDecisionsListed       = "TIED_CHANNEL_SELECTION_DECISIONS_LISTED"
	outcomeUnselectedChannelSelectionDecisionsListed = "UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED"
	outcomeChannelSelectionDecision                  = "CHANNEL_SELECTION_DECISION"
	outcomeChannelSelectionDecisionsOfParcel         = "CHANNEL_SELECTION_DECISIONS_OF_PARCEL"
)

// codeChannelSelectionDecisionNotVisible 是`统一不可见结果`的传输层表达：单一 code、无自由文本，对象存在与否、
// 属谁，从这格答复里读不出来（ADR-0029 的探针纪律）。
const codeChannelSelectionDecisionNotVisible = "CHANNEL_SELECTION_DECISION_NOT_VISIBLE"

// 视图词是传输形状，封闭三格：awaiting 只列还等人裁的并列（待办面），tied 列全部并列（连已经处理过的），unselected 列还没
// 处理的没选出——出面单答「没有合格的候选」之后，此后既没再比过、也没建成交易的那些，逐候选的出局因由随决定带出。它必备——
// 「没传就当全部」是隐含默认，而「全部决定」是另一种读法（择优历史按对象看，在写口伴生的 ListBySubject 上），不在
// 本端点顺手长出来。
const (
	viewTiedChannelSelections       = "tied"
	viewAwaitingChannelSelections   = "awaiting"
	viewUnselectedChannelSelections = "unselected"
)

// NewQueryChannelSelectionDecisionsEndpoint 交回渠道择优决定查阅的 HTTP 入口（GET /channel-selection-decisions）。
//
// 列表与单份共用一个端点，按 `decisionId` 查询参数分派（与 /shipment-request-views 同一形状）：参数是否在场属
// 传输形状，先于 Intake；读它不构成读业务内容——未配置 Intake 对两条分支同答 403，分支选择不泄露任何东西。
//
// 列表分支：`view` 必备，取 `awaiting`、`tied` 或 `unselected`；`scope` 与 `mapping` 要么都给（按对象收窄）、要么都不给，只给一半是说不清对象的
// 请求。带 `parcel` 时是第三条分支：这件包裹比过的各次，不论结论，最近的在前，不翻页。不做任何按时间的隐式截断（票 label-channel/23「先答再开工」里「保留期与读面」）：窄口由查询参数显式给，今天只有对象一维。
func NewQueryChannelSelectionDecisionsEndpoint(
	intake ChannelSelectionDecisionQueryIntake,
	reader ChannelSelectionDecisionsReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		// 分派先于 Intake，只能照 URL.Query() 宽松地看键在不在，理由在 cataloguepage.ParseQuery 头注。
		if request.URL.Query().Has("decisionId") {
			serveChannelSelectionDecision(response, request, intake, reader)
			return
		}
		if request.URL.Query().Has("parcel") {
			serveChannelSelectionDecisionsOfParcel(response, request, intake, reader)
			return
		}
		serveTiedChannelSelectionDecisions(response, request, intake, reader)
	})
}

func serveTiedChannelSelectionDecisions(
	response http.ResponseWriter,
	request *http.Request,
	intake ChannelSelectionDecisionQueryIntake,
	reader ChannelSelectionDecisionsReader,
) {
	// 选择器与查询参数都在 Intake 之后读：未配置的渠道对一切请求同答（ADR-0055 决定三），坏选择器也一样。
	query, err := intake.IntakeChannelSelectionDecisionQuery(request.Context(), request)
	if err != nil {
		writeIntakeProblem(response, err)
		return
	}
	values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	filter, err := tiedChannelSelectionFilterOf(values)
	if err != nil {
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		return
	}
	// view、scope、mapping 在声明里登为选择器（端点自己读、保持原义），其余键按 ADR-0144 解码。
	pageQuery, err := ports.TiedChannelSelectionPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		query.Limit = pageQuery.PageSize
	}

	page, err := reader.ListTiedChannelSelectionDecisions(request.Context(), query.Scope, filter, query.Limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	after, err := channelTieAftermathOf(request.Context(), reader, query.Scope.TenantID(), page.Rows)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	outcome := outcomeTiedChannelSelectionDecisionsListed
	if filter.Conclusion() == domain.ChannelSelectionConcludedNoneQualified {
		outcome = outcomeUnselectedChannelSelectionDecisionsListed
	}
	// 空列表交回空数组而不是 null：调用方判「没有冲突」不该先判「有没有字段」。
	bodies := make([]channelSelectionDecisionBody, 0, len(page.Rows))
	for _, decision := range page.Rows {
		body, err := channelSelectionDecisionBodyOf(decision, after)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, channelSelectionDecisionsListResponse{
		Outcome:   outcome,
		Decisions: bodies,
		Page:      page.Page(query.Limit),
	})
}

// tiedChannelSelectionFilterOf 从查询参数读列表分支的传输形状：视图词与可选的对象收窄。
func tiedChannelSelectionFilterOf(values url.Values) (ports.TiedChannelSelectionFilter, error) {
	narrow := func(filter ports.TiedChannelSelectionFilter) ports.TiedChannelSelectionFilter { return filter }
	switch values.Get("view") {
	case viewTiedChannelSelections:
	case viewAwaitingChannelSelections:
		narrow = ports.TiedChannelSelectionFilter.AwaitingOnly
	case viewUnselectedChannelSelections:
		narrow = func(filter ports.TiedChannelSelectionFilter) ports.TiedChannelSelectionFilter {
			return filter.Unselected().AwaitingOnly()
		}
	default:
		return ports.TiedChannelSelectionFilter{}, fmt.Errorf("%w: view must be %q, %q or %q", ErrMalformedRequest,
			viewAwaitingChannelSelections, viewTiedChannelSelections, viewUnselectedChannelSelections)
	}
	hasScope, hasMapping := values.Has("scope"), values.Has("mapping")
	if !hasScope && !hasMapping {
		return narrow(ports.EveryTiedChannelSelection()), nil
	}
	if hasScope != hasMapping {
		return ports.TiedChannelSelectionFilter{}, fmt.Errorf("%w: scope and mapping must be given together", ErrMalformedRequest)
	}
	scope, err := domain.NewCommercialScopeReference(strings.TrimSpace(values.Get("scope")))
	if err != nil {
		return ports.TiedChannelSelectionFilter{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	mapping, err := domain.NewProductChannelMappingReference(strings.TrimSpace(values.Get("mapping")))
	if err != nil {
		return ports.TiedChannelSelectionFilter{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	subject, err := domain.NewChannelSelectionSubject(scope, mapping)
	if err != nil {
		return ports.TiedChannelSelectionFilter{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return narrow(ports.TiedChannelSelectionsOf(subject)), nil
}

func serveChannelSelectionDecision(
	response http.ResponseWriter,
	request *http.Request,
	intake ChannelSelectionDecisionQueryIntake,
	reader ChannelSelectionDecisionsReader,
) {
	// 标识在 Intake 之后读：未配置的渠道对一切请求同答（ADR-0055 决定三），空标识也一样。标识只定位候选对象，不单独
	// 证明查询权限——权限在 Intake 交出的租户上；读定位参数属传输形状，不是被禁的授权输入（ADR-0078 Decision 二）。
	query, err := intake.IntakeChannelSelectionDecisionQuery(request.Context(), request)
	if err != nil {
		writeIntakeProblem(response, err)
		return
	}
	id, err := domain.NewChannelSelectionDecisionID(strings.TrimSpace(request.URL.Query().Get("decisionId")))
	if err != nil {
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		return
	}

	decision, found, err := reader.FindChannelSelectionDecision(request.Context(), query.Scope, id)
	if err != nil {
		// 读不回是答案未形成，不是「不可见」——伪装成后者会让一次该重试的故障变成终局。
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	if !found {
		writeProblem(response, http.StatusNotFound, codeChannelSelectionDecisionNotVisible)
		return
	}
	after, err := channelTieAftermathOf(request.Context(), reader, query.Scope.TenantID(), []domain.ChannelSelectionDecision{decision})
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	body, err := channelSelectionDecisionBodyOf(decision, after)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	writeJSON(response, http.StatusOK, channelSelectionDecisionResponse{
		Outcome:  outcomeChannelSelectionDecision,
		Decision: &body,
	})
}

// serveChannelSelectionDecisionsOfParcel 列比的是这件包裹的各条决定。包裹看不见与没比过同答空数组。
func serveChannelSelectionDecisionsOfParcel(
	response http.ResponseWriter,
	request *http.Request,
	intake ChannelSelectionDecisionQueryIntake,
	reader ChannelSelectionDecisionsReader,
) {
	query, err := intake.IntakeChannelSelectionDecisionQuery(request.Context(), request)
	if err != nil {
		writeIntakeProblem(response, err)
		return
	}
	parcel, err := domain.NewDeclaredParcelID(strings.TrimSpace(request.URL.Query().Get("parcel")))
	if err != nil {
		writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		return
	}
	decisions, err := reader.ListChannelSelectionDecisionsOfParcel(request.Context(), query.Scope, parcel, query.Limit)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	after, err := channelTieAftermathOf(request.Context(), reader, query.Scope.TenantID(), decisions)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]channelSelectionDecisionBody, 0, len(decisions))
	for _, decision := range decisions {
		body, err := channelSelectionDecisionBodyOf(decision, after)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, channelSelectionDecisionsOfParcelResponse{
		Outcome:   outcomeChannelSelectionDecisionsOfParcel,
		Decisions: bodies,
	})
}

type channelSelectionDecisionsOfParcelResponse struct {
	Outcome   string                         `json:"outcome"`
	Decisions []channelSelectionDecisionBody `json:"decisions"`
}

type channelSelectionDecisionsListResponse struct {
	Outcome   string                         `json:"outcome"`
	Decisions []channelSelectionDecisionBody `json:"decisions"`
	Page      cataloguepage.Page             `json:"page"`
}

type channelSelectionDecisionResponse struct {
	Outcome  string                        `json:"outcome"`
	Decision *channelSelectionDecisionBody `json:"decision"`
}

// channelSelectionDecisionBody 逐字段透出一条决定记录。selectedCandidate 只在有选中者时在场：并列冲突与无人参选
// 两格都没有选中者，缺席就是「这一次没选出来」，不拿空串顶上。四格与因由词原样透出，是领域封闭集的 String()。
// parcel 是这一次比的那件包裹，没记的决定缺席。
type channelSelectionDecisionBody struct {
	DecisionID        string                          `json:"decisionId"`
	Scope             string                          `json:"scope"`
	Mapping           string                          `json:"mapping"`
	Parcel            string                          `json:"parcel,omitempty"`
	AssembledAsOf     string                          `json:"assembledAsOf"`
	Rule              string                          `json:"rule"`
	DecidedAt         string                          `json:"decidedAt"`
	Conclusion        string                          `json:"conclusion"`
	SelectedCandidate string                          `json:"selectedCandidate,omitempty"`
	Candidates        []channelSelectionCandidateBody `json:"candidates"`
	// Ruling 只在这条决定上有并列裁决时在场。它不改 conclusion：决定照实记的是「比出来并列」。
	Ruling *channelTieRulingBody `json:"ruling,omitempty"`
	// TieStanding 只随并列的决定在场，是它的去向（domain.ChannelTieStanding 原名）；UnselectedStanding 只随没选出的决定在场，
	// 同一组原名，AWAITING 读作还等人补齐再出面单。EstablishedTransaction 只随 ESTABLISHED 在场，是这条决定之后最早建成、
	// 覆盖这件包裹的那笔面单交易。
	TieStanding            string `json:"tieStanding,omitempty"`
	UnselectedStanding     string `json:"unselectedStanding,omitempty"`
	EstablishedTransaction string `json:"establishedTransaction,omitempty"`
	// ShipmentRequest 与 DocumentNumber 是比的那件包裹所属的委托与运单号，只随并列与没选出的决定在场（这两格才要人接着办）；
	// 包裹不在任何委托上即缺席，委托没有运单号时只有前者。
	ShipmentRequest string `json:"shipmentRequest,omitempty"`
	DocumentNumber  string `json:"documentNumber,omitempty"`
}

// channelTieRulingBody 是一条并列裁决：点名的候选、依据、裁的人与时刻。
type channelTieRulingBody struct {
	Candidate string `json:"candidate"`
	Basis     string `json:"basis"`
	RuledBy   string `json:"ruledBy"`
	RuledAt   string `json:"ruledAt"`
}

// channelTieAftermath 是一批并列决定之后的登记册事实，按决定标识索引：已有的裁决，与判去向用的两样。
type channelTieAftermath struct {
	rulings   map[domain.ChannelSelectionDecisionID]domain.ChannelTieRuling
	followUps map[domain.ChannelSelectionDecisionID]ports.ChannelTieFollowUp
}

// channelTieAftermathOf 取这一批决定之后的事实。只有结论为并列的决定才谈得上裁决，并列与没选出的才谈得上去向，选出唯一
// 一家的不去问。
func channelTieAftermathOf(
	ctx context.Context,
	reader ChannelSelectionDecisionsReader,
	tenant domain.TenantID,
	decisions []domain.ChannelSelectionDecision,
) (channelTieAftermath, error) {
	var tied, pending []domain.ChannelSelectionDecisionID
	for _, decision := range decisions {
		switch decision.Conclusion() {
		case domain.ChannelSelectionConcludedTied:
			tied = append(tied, decision.ID())
			pending = append(pending, decision.ID())
		case domain.ChannelSelectionConcludedNoneQualified:
			pending = append(pending, decision.ID())
		}
	}
	if len(pending) == 0 {
		return channelTieAftermath{}, nil
	}
	var rulings []domain.ChannelTieRuling
	if len(tied) > 0 {
		var err error
		if rulings, err = reader.ListChannelTieRulings(ctx, tenant, tied); err != nil {
			return channelTieAftermath{}, err
		}
	}
	followUps, err := reader.ListChannelTieFollowUps(ctx, tenant, pending)
	if err != nil {
		return channelTieAftermath{}, err
	}
	after := channelTieAftermath{
		rulings:   make(map[domain.ChannelSelectionDecisionID]domain.ChannelTieRuling, len(rulings)),
		followUps: make(map[domain.ChannelSelectionDecisionID]ports.ChannelTieFollowUp, len(followUps)),
	}
	for _, ruling := range rulings {
		after.rulings[ruling.Decision()] = ruling
	}
	for _, followUp := range followUps {
		after.followUps[followUp.Decision] = followUp
	}
	return after, nil
}

// channelSelectionCandidateBody 是逐候选一行：评价引用有则带（没登记价卡的候选没经过评价，如实缺席），出局因由
// 只随 EXCLUDED 在场。cost 是当时比的成本，出局的与没记下成本的决定缺席。
type channelSelectionCandidateBody struct {
	Candidate  string                    `json:"candidate"`
	Evaluation string                    `json:"evaluation,omitempty"`
	Outcome    string                    `json:"outcome"`
	Exclusion  string                    `json:"exclusion,omitempty"`
	Cost       *channelCandidateCostBody `json:"cost,omitempty"`
}

type channelCandidateCostBody struct {
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
}

func channelSelectionCandidateBodiesOf(results []domain.ChannelCandidateResult) []channelSelectionCandidateBody {
	bodies := make([]channelSelectionCandidateBody, 0, len(results))
	for _, result := range results {
		body := channelSelectionCandidateBody{Candidate: result.Candidate().String(), Outcome: result.Outcome().String()}
		if evaluation, present := result.Evaluation(); present {
			body.Evaluation = evaluation.String()
		}
		if grade, excluded := result.Exclusion(); excluded {
			body.Exclusion = grade.String()
		}
		if amount, currency, recorded := result.Cost(); recorded {
			body.Cost = &channelCandidateCostBody{Amount: amount.String(), Currency: currency.String()}
		}
		bodies = append(bodies, body)
	}
	return bodies
}

func channelSelectionDecisionBodyOf(decision domain.ChannelSelectionDecision, after channelTieAftermath) (channelSelectionDecisionBody, error) {
	body := channelSelectionDecisionBody{
		DecisionID:    decision.ID().String(),
		Scope:         decision.Subject().Scope().String(),
		Mapping:       decision.Subject().Mapping().String(),
		AssembledAsOf: decision.AssembledAsOf().UTC().Format(time.RFC3339Nano),
		Rule:          decision.Rule().String(),
		DecidedAt:     decision.DecidedAt().UTC().Format(time.RFC3339Nano),
		Conclusion:    decision.Conclusion().String(),
		Candidates:    channelSelectionCandidateBodiesOf(decision.Results()),
	}
	if selected, chosen := decision.Selected(); chosen {
		body.SelectedCandidate = selected.String()
	}
	if parcel, recorded := decision.Parcel(); recorded {
		body.Parcel = parcel.String()
	}
	if conclusion := decision.Conclusion(); conclusion == domain.ChannelSelectionConcludedTied || conclusion == domain.ChannelSelectionConcludedNoneQualified {
		// 没在交回里的决定（没记包裹的）两样事实都按没有算，去向由领域照「没记包裹」判成判不出。
		followUp := after.followUps[decision.ID()]
		standing, err := domain.JudgeChannelTieStanding(decision, followUp.Superseded, followUp.Established)
		if err != nil {
			return channelSelectionDecisionBody{}, err
		}
		if conclusion == domain.ChannelSelectionConcludedTied {
			body.TieStanding = standing.String()
		} else {
			body.UnselectedStanding = standing.String()
		}
		if standing == domain.ChannelTieEstablished {
			body.EstablishedTransaction = followUp.Transaction.String()
		}
		body.ShipmentRequest, body.DocumentNumber = followUp.ShipmentRequest, followUp.DocumentNumber
	}
	if ruling, ruled := after.rulings[decision.ID()]; ruled {
		body.Ruling = &channelTieRulingBody{
			Candidate: ruling.Candidate().String(), Basis: ruling.Basis(), RuledBy: ruling.RuledBy(),
			RuledAt: ruling.RuledAt().UTC().Format(time.RFC3339Nano),
		}
	}
	return body, nil
}
