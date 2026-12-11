// Package shipmenthttp 是 parcel-shipment 的 HTTP 入站适配器，按 ADR-0022 把应用结果
// 映射成响应：状态码只回答服务端有没有形成答案，业务判别一律进响应体的 `outcome`。
//
// 包名与目录名不一致是刻意的。目录按 ADR-0018 的落位结论叫 `adapters/http`，而把包名也叫
// `http` 会遮住标准库，使本包每一处 `http.ResponseWriter` 都得写成别名。
package shipmenthttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// ErrMalformedRequest 表示这次请求构造不出命令，且重发同样的内容不会改变结果。
//
// SubmissionIntake 的实现用它包裹调用方的错，本包据以回 4xx；不带它的失败一律是 5xx。这条
// 分法直接决定离线客户端的动作——4xx 出队交给人，5xx 留在队里重发——所以把依赖不可用误包成
// 它，会让一条本该重试的请求被丢掉。
var ErrMalformedRequest = errors.New("parcel shipment http: malformed request")

// malformedFieldError 是点得出是哪一格的坏报文：除了 ErrMalformedRequest 本身，还带着载荷里那一格的路径与拒因，
// writeIntakeProblem 据此在答复的 `detail` 里点名。路径出自调用方自己的报文形状，拒因只说这一格错在哪、不带它的值，所以
// 这段散文只谈调用方自己的载荷（ADR-0140 Decision 三给 `detail` 划的边界）。只有本包自己立的这一类带 `detail`：别处包着
// ErrMalformedRequest 交上来的错，措辞不由本包把关。
type malformedFieldError struct {
	field string
	cause error
}

func malformedField(field string, cause error) error {
	return &malformedFieldError{field: field, cause: cause}
}

func (malformed *malformedFieldError) Error() string {
	return fmt.Sprintf("%v: %s: %v", ErrMalformedRequest, malformed.field, malformed.cause)
}

func (malformed *malformedFieldError) Unwrap() []error {
	return []error{ErrMalformedRequest, malformed.cause}
}

func (malformed *malformedFieldError) detail() string {
	return malformed.field + ": " + malformed.cause.Error()
}

// SubmissionIntake 把一次已认证的接入请求翻译成一条提交命令。
//
// 它是接口而不是本包内的解析代码，因为翻译要用到的三样东西没有一样是本包能自己定的。下面三条
// 说的是租户既有渠道的适配那一族（ADR-0139 决定一）；首方客户族的三样由产品定，实现是
// CustomerSubmissionIntake：
//
//   - 来源信封（租户、货主客户账户、来源、请求标识）按 `UC-PS-001` 的输入语义契约整组
//     「客户不可声明」，只能来自认证结果。真实接入渠道的认证方式属 `PAR-INT-01` 待提供，
//     而采信客户自报的租户号会穿透 ADR-0003 的最高数据隔离边界。
//   - 载荷摘要由领域侧 `CanonicalizeSubmissionPayload` 按版本化规范化形状产出（ADR-0014，
//     形状已实现）；但把渠道原始载荷翻译成 `SubmissionPayloadSpec` 词表的规则属该渠道的
//     接入契约，与认证方式同在 `PAR-INT-01` 待提供。
//   - 准入范围与期望规则修订由试点准入控制按 `PAR-GOV-03..07` 装配；适配器自己造一个，
//     等于替治理规则决定「完整拟受理范围」是什么，而 `UC-PS-001` 步骤 3B 把那件事判给了
//     试点准入控制。
//
// 既有渠道适配那一族三项未决期间，本包不为它带任何实现，包括「开发用」的采信头部版本——那正是
// 红线所禁的生产默认值。
type SubmissionIntake interface {
	IntakeSubmission(ctx context.Context, request *http.Request) (application.SubmitShipmentRequestCommand, error)
}

// SubmissionHandler 是本适配器转交的应用编排。适配器不判断任何业务结果，只转交与映射。
type SubmissionHandler interface {
	Handle(
		ctx context.Context,
		command application.SubmitShipmentRequestCommand,
	) (application.SubmitShipmentRequestResult, error)
}

// 传输层错误码。它们不是业务原因目录：业务原因走 `outcome`，这里只说明为什么没有 `outcome`。
const (
	codeMethodNotAllowed = "METHOD_NOT_ALLOWED"
	codeMalformedRequest = "MALFORMED_REQUEST"
	codeIntakeFailed     = "INTAKE_FAILED"
	codeNoAnswerFormed   = "NO_ANSWER_FORMED"
	codeUnnamedOutcome   = "UNNAMED_OUTCOME"
)

// NewSubmitShipmentRequestEndpoint 交回 `UC-PS-001` 提交编排的 HTTP 入口。
func NewSubmitShipmentRequestEndpoint(intake SubmissionIntake, handler SubmissionHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		problem := problemDetails(response, request)
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			problem(http.StatusMethodNotAllowed, codeMethodNotAllowed, "")
			return
		}

		command, err := intake.IntakeSubmission(request.Context(), request)
		if err != nil {
			answerIntakeFailure(problem, err)
			return
		}

		result, err := handler.Handle(request.Context(), command)
		if err != nil {
			problem(http.StatusInternalServerError, codeNoAnswerFormed, "")
			return
		}
		writeOutcome(response, problem, result)
	})
}

// submitResponse 是本端点的封闭响应形状。`outcome` 取应用结果枚举的原名，传输层不合并、
// 不改名，也没有「其他」这一格——留那一格就是给下一次合成一格开的门。
//
// `priorOutcome` 只随 `EXISTING_RESULT` 在场，取原处理答出的那一格原名（UC-PS-001「已有结果」一行「原接入处理结果」）：
// 原来被拒（输入未受理、原委托不可见、关联不适用）的重发没有归属决定可带，少了这一格客户只知道办过了。
//
// `documentNumber` 是所指名委托的单据号（客户面前叫运单号，ADR-0355 决定十一），随 `shipmentRequestId` 指名委托时在场：首次建成
// 答刚开立的号，重放读回原号。新增字段，既有各格的名字与语义不动（ADR-0140）。委托没有单据号时这一格整键不出现，不答空串、
// 不拿委托标识顶——顶了，客户系统会把内部标识记成运单号；`documentNumberAbsence` 如实说是哪一种：`ISSUED_BEFORE_NUMBERING`
// （单据号上线之前建的委托）或 `NUMBERING_TIME_ZONE_NOT_CONFIGURED`（建单时租户的单据编号时区未配置），哪一种都事后不补号。
type submitResponse struct {
	Outcome               string                `json:"outcome"`
	PriorOutcome          string                `json:"priorOutcome,omitempty"`
	ShipmentRequestID     string                `json:"shipmentRequestId,omitempty"`
	DocumentNumber        string                `json:"documentNumber,omitempty"`
	DocumentNumberAbsence string                `json:"documentNumberAbsence,omitempty"`
	SubmissionVersionID   string                `json:"submissionVersionId,omitempty"`
	Parcels               []submittedParcelView `json:"parcels,omitempty"`
	ProductionOwnership   *ownershipView        `json:"productionOwnership,omitempty"`
	GateBlockReasons      []string              `json:"gateBlockReasons,omitempty"`
	// Cause 与 Field 只随这一次答出的`输入未受理`在场：哪一格不成立、为什么。重放不带。
	Cause string `json:"cause,omitempty"`
	Field string `json:"field,omitempty"`
}

// submittedParcelView 是答复里的一件（ADR-0223 决定一）。`customerParcelReference` 与草案 `parcels[]` 那一格同名，客户系统
// 按它把自己的件对上 `parcelId`，再拿 `parcelId` 去查客户追踪视图；回显的只是这份委托自己声明过的号。回显的是委托上的
// 声明值，接单入口已去掉单元格两端空白（ADR-0184「越权风险点 2 的事实更正」定的入口纪律），客户系统按去过两端空白的值
// 配对；这里不再折算，也不回送原样字节——委托只有这一个声明值。没声明号的件整键不出现，不拿空串或内部标识顶替——顶替了，
// 客户系统会把一个不是它给的号记成它的参考。
type submittedParcelView struct {
	ParcelID                string `json:"parcelId"`
	CustomerParcelReference string `json:"customerParcelReference,omitempty"`
}

// ownershipView 交回归属决定本身而不只是一个结论字符串。`UC-PS-001` 的结果语义要求非本产品
// 归属报出当前权威方与安全交接结果、归属未决报出当前缺口与安全续办引用；少了它们，调用方
// 只知道被挡了，不知道该找治理还是找客户。
//
// 决定上的两种交接证据各占一格、不合并（ADR-0128 决定四）：`handoffReference` 是治理接管记录里的
// 停写证据，答「前任停笔了没有」；`handoffConfirmationReference` 是这一笔范围交过去之后对方给的确认
// 引用，即 `UC-PS-001` 步 3B 要返回的渠道中立关联，答「对方确认了没有」。合成一格，读的人就分不出
// 「有停写证据但交接没确认」与「交接已确认」。
//
// `unresolvedReason` 与 `continuationReference` 两格由归属本身未决与交接未决共用：结果行都是
// 「生产归属未决 + 安全续办引用」，管理台按这两个名字读，分两套名字只会让同一个结果行在页面上有
// 两个位置。两套原因词表（归属未决的 `OwnershipUnresolvedReason`、交接未决的 `HandoffUnresolvedReason`）
// 没有同名项，且 `authority` 一格已经说明是哪一种未决。
type ownershipView struct {
	DecisionID                   string `json:"decisionId"`
	Authority                    string `json:"authority"`
	AdmissionControl             string `json:"admissionControl"`
	RuleVersion                  string `json:"ruleVersion"`
	Revision                     string `json:"revision"`
	OtherAuthority               string `json:"otherAuthority,omitempty"`
	HandoffReference             string `json:"handoffReference,omitempty"`
	UnresolvedReason             string `json:"unresolvedReason,omitempty"`
	ContinuationReference        string `json:"continuationReference,omitempty"`
	HandoffConfirmationReference string `json:"handoffConfirmationReference,omitempty"`
	SuspensionReference          string `json:"suspensionReference,omitempty"`
}

// problemResponse 不带底层失败的措辞。那种措辞会捎带租户、客户账户或线路的存在性，而 `UC-PS-001` 要求错误信息不得泄露
// 其他客户的存在、业务量或内容；调用方要分流靠稳定的 `code`，要细节去查带关联标识的服务端记录。
type problemResponse struct {
	Error problemDetail `json:"error"`
}

type problemDetail struct {
	Code string `json:"code"`
	// Detail 只随「改请求才会好」的 MALFORMED_REQUEST 在场，只说调用方自己这份载荷错在哪一格、为什么（ADR-0140 Decision
	// 三）。它是散文，客户端不据此分支；没有可说的时候整键不出现。
	Detail string `json:"detail,omitempty"`
	// Reason 是一个码底下停在哪一格的稳定细码，今天只随 CHANNEL_BASIS_TRANSLATION_STOPPED 在场（ports.ChannelBasisStop）：
	// 管理台据它说去哪里改。没有可说的时候整键不出现。
	Reason string `json:"reason,omitempty"`
}

func writeOutcome(response http.ResponseWriter, problem problemWriter, result application.SubmitShipmentRequestResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		// 应用层交回了一个没有名字的结果。这是编程错误，不是业务答案，因此不能带 `outcome`
		// 上线——空字符串会被客户端当成一种新的业务结果。
		problem(http.StatusInternalServerError, codeUnnamedOutcome, "")
		return
	}

	body := submitResponse{Outcome: outcome, Cause: result.NotAcceptedCause(), Field: result.NotAcceptedField()}
	if prior, present := result.PriorOutcome(); present {
		body.PriorOutcome = prior.String()
	}
	if requestID, present := result.ShipmentRequestID(); present {
		body.ShipmentRequestID = requestID.String()
		numbering := result.DocumentNumbering()
		if number, numbered := numbering.Number(); numbered {
			body.DocumentNumber = number.String()
		}
		if absence, absent := numbering.Absence(); absent {
			body.DocumentNumberAbsence = absence.String()
		}
	}
	if versionID, present := result.SubmissionVersionID(); present {
		body.SubmissionVersionID = versionID.String()
	}
	for _, parcel := range result.Parcels() {
		view := submittedParcelView{ParcelID: parcel.Parcel().String()}
		if number, declared := parcel.CustomerParcelNumber(); declared {
			view.CustomerParcelReference = number.String()
		}
		body.Parcels = append(body.Parcels, view)
	}
	if decision, present := result.OwnershipDecision(); present {
		body.ProductionOwnership = newOwnershipView(decision)
	}
	for _, reason := range result.GateBlockReasons() {
		body.GateBlockReasons = append(body.GateBlockReasons, reason.String())
	}

	status := http.StatusOK
	if result.Outcome() == application.OutcomeSubmitted {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

func newOwnershipView(decision domain.ProductionOwnershipDecision) *ownershipView {
	view := &ownershipView{
		DecisionID:       decision.DecisionID().String(),
		Authority:        decision.Authority().String(),
		AdmissionControl: decision.AdmissionControl().String(),
		RuleVersion:      decision.RuleVersion().String(),
		Revision:         decision.Revision().String(),
	}
	if other, present := decision.OtherAuthorityReference(); present {
		view.OtherAuthority = other.String()
	}
	if handoff, present := decision.HandoffReference(); present {
		view.HandoffReference = handoff.String()
	}
	if reason, continuation, present := decision.UnresolvedDetails(); present {
		view.UnresolvedReason = reason.String()
		view.ContinuationReference = continuation.String()
	}
	// 交接评估只记在`其他权威`决定上（WithSafeHandoff 守的），而 UnresolvedDetails 只对归属本身未决的
	// 决定作答，两个分支不会同时写同一格。已确认与未决由评估的状态格判，不看观察格：观察是对方说了
	// 什么，评估才是本方认不认（范围不符的完整确认在评估里是未决）。
	if assessment, recorded := decision.SafeHandoff(); recorded {
		if reason, unresolved := assessment.UnresolvedReason(); unresolved {
			view.UnresolvedReason = reason.String()
			if continuation, present := assessment.ContinuationReference(); present {
				view.ContinuationReference = continuation.String()
			}
		}
		if confirmation, confirmed := assessment.ConfirmationReference(); confirmed {
			view.HandoffConfirmationReference = confirmation.String()
		}
	}
	if suspension, present := decision.SuspensionReference(); present {
		view.SuspensionReference = suspension.String()
	}
	return view
}

func writeProblem(response http.ResponseWriter, status int, code string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code}})
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}
