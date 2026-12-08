// Package tfhttp 是 transport-fulfillment 的 HTTP 入站适配器，按 ADR-0022 把应用结果
// 映射成响应：状态码只回答服务端有没有形成答案，业务判别（未生效、冲突、未决……）
// 一律进响应体的 `outcome`。
//
// 包名与目录名不一致是刻意的。目录按 ADR-0018 的落位结论叫 `adapters/http`，而把包名
// 也叫 `http` 会遮住标准库。
package tfhttp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// ErrMalformedRequest 表示这次请求构造不出命令，且重发同样的内容不会改变结果。
//
// DeliveryIntake 的实现用它包裹调用方的错，本包据以回 4xx；不带它的失败一律是 5xx。
// 这条分法直接决定离线设备的动作——4xx 出队交给人，5xx 留在队里重发。
var ErrMalformedRequest = errors.New("transport fulfillment http: malformed request")

// DeliveryIntake 把已认证的接入请求翻译成首登/更正命令。
//
// 端点收接口、不直接调本包的载荷解析：装配点要能逐端点在未配置即拒（UnconfiguredIntake，ADR-0055）与真渠道之间换，
// 处理器与路由不动。真渠道是操作者渠道「作业事实登记」能力面的 WorkFactCommandIntake——首登归此面（ADR-0149 决定二），
// POD 更正随原事实归此面（ADR-0151 决定四）。租户身份按 ADR-0003 只能来自它的认证结果；设备查无、停用或登在别的作业
// 范围上怎样分格，是认证层的话（见 accessidentity.ErrDeviceNotInUse）。本包不带任何采信头部自报的「开发用」实现。
//
// 与信封相反，**事实内容必须从请求体收**（ADR-0023）：对象、尝试、POD 证据引用与
// 更正时间都是设备/派送端记录的事实——服务器代铸任何一样，离线补传的重放就会被误判
// 成新事实。
//
// 两口各有自己的单方法接口、端点各收其一，DeliveryIntake 是合集；分法与理由同 HandoverIntake。
type DeliveryIntake interface {
	DeliveryRegistrationIntake
	DeliveryProofCorrectionIntake
}

// DeliveryRegistrationIntake 是交付生效首登口的 Intake。
type DeliveryRegistrationIntake interface {
	IntakeRegistration(ctx context.Context, request *http.Request) (application.RegisterEffectiveDeliveryCommand, error)
}

// DeliveryProofCorrectionIntake 是 POD 更正口的 Intake。
type DeliveryProofCorrectionIntake interface {
	IntakeCorrection(ctx context.Context, request *http.Request) (application.CorrectDeliveryProofCommand, error)
}

// EffectiveDeliveryPayload 是交付生效首登的线格式，逐格镜像 application.RegisterEffectiveDeliveryCommand 去掉租户，与既有
// 传输层替身的请求体同键。各格都是派送端记录的事实（ADR-0023），成不成形由编排答。
type EffectiveDeliveryPayload struct {
	Attempt   string `json:"attempt"`
	Object    string `json:"object"`
	Method    string `json:"method"`
	Recipient string `json:"recipient"`
	Proof     string `json:"proof"`
}

// Command 把载荷连同信封给的租户翻成首登命令。
func (payload EffectiveDeliveryPayload) Command(tenant domain.TenantID) (application.RegisterEffectiveDeliveryCommand, error) {
	if tenant.String() == "" {
		return application.RegisterEffectiveDeliveryCommand{}, ErrOperatorIdentityMissing
	}
	return application.RegisterEffectiveDeliveryCommand{
		TenantID:  tenant,
		Attempt:   payload.Attempt,
		Object:    payload.Object,
		Method:    payload.Method,
		Recipient: payload.Recipient,
		Proof:     payload.Proof,
	}, nil
}

// DeliveryHandler 是本适配器转交的应用编排。适配器不判断任何业务结果，只转交与映射。
type DeliveryHandler interface {
	Register(
		ctx context.Context,
		command application.RegisterEffectiveDeliveryCommand,
	) (application.RegisterEffectiveDeliveryResult, error)
	Correct(
		ctx context.Context,
		command application.CorrectDeliveryProofCommand,
	) (application.RegisterEffectiveDeliveryResult, error)
}

// 传输层错误码。它们不是业务原因目录：业务原因走 `outcome`，这里只说明为什么没有
// `outcome`。
const (
	codeMethodNotAllowed = "METHOD_NOT_ALLOWED"
	codeMalformedRequest = "MALFORMED_REQUEST"
	codeIntakeFailed     = "INTAKE_FAILED"
	codeNoAnswerFormed   = "NO_ANSWER_FORMED"
	codeUnnamedOutcome   = "UNNAMED_OUTCOME"
)

// NewRegisterEffectiveDeliveryEndpoint 交回交付生效首登的 HTTP 入口。
func NewRegisterEffectiveDeliveryEndpoint(intake DeliveryRegistrationIntake, handler DeliveryHandler) http.Handler {
	return endpoint(func(request *http.Request) (application.RegisterEffectiveDeliveryResult, error, bool) {
		command, err := intake.IntakeRegistration(request.Context(), request)
		if err != nil {
			return application.RegisterEffectiveDeliveryResult{}, err, false
		}
		result, err := handler.Register(request.Context(), command)
		return result, err, true
	})
}

// NewCorrectDeliveryProofEndpoint 交回 POD 更正的 HTTP 入口。首登与更正是两个端点：
// 它们的命令形状与恢复动作不同，合并成一个入口就得靠请求体里的模式字段分路——那是
// 给「第三种模式」开的门。
func NewCorrectDeliveryProofEndpoint(intake DeliveryProofCorrectionIntake, handler DeliveryHandler) http.Handler {
	return endpoint(func(request *http.Request) (application.RegisterEffectiveDeliveryResult, error, bool) {
		command, err := intake.IntakeCorrection(request.Context(), request)
		if err != nil {
			return application.RegisterEffectiveDeliveryResult{}, err, false
		}
		result, err := handler.Correct(request.Context(), command)
		return result, err, true
	})
}

// endpoint 收拢两个入口共同的传输层纪律：方法门、4xx/5xx 分法与结果映射。
func endpoint(
	invoke func(*http.Request) (application.RegisterEffectiveDeliveryResult, error, bool),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		result, err, intakeDone := invoke(request)
		if err != nil {
			if !intakeDone {
				if errors.Is(err, ErrAccessChannelNotConfigured) {
					writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
					return
				}
				if errors.Is(err, ErrOperatorCredentialRejected) {
					writeProblem(response, http.StatusUnauthorized, codeOperatorCredentialRejected)
					return
				}
				if errors.Is(err, ErrOperatorNotGranted) {
					writeProblem(response, http.StatusForbidden, codeOperatorNotGranted)
					return
				}
				if errors.Is(err, ErrDeviceNotInUse) {
					writeProblem(response, http.StatusForbidden, codeDeviceNotInUse)
					return
				}
				// 准入范围之外与 commandEndpoint 同一格：交付口也接运营决定面（人工登记有效交付），作业事实口也问准入。
				if errors.Is(err, ErrOutsideAdmissionScope) {
					writeProblem(response, http.StatusForbidden, codeOutsideAdmissionScope)
					return
				}
				if errors.Is(err, ErrIdentityDependencyUnavailable) {
					writeProblem(response, http.StatusServiceUnavailable, codeIdentityDependencyUnavailable)
					return
				}
				if errors.Is(err, ErrMalformedRequest) {
					writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
					return
				}
				writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
				return
			}
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeOutcome(response, result)
	})
}

// deliveryResponse 是两个端点共用的封闭响应形状。`outcome` 取应用结果枚举的原名，
// 传输层不合并、不改名，也没有「其他」这一格。更正答案带 `corrects`——版本链透出
// 前版引用，调用方据此核对更正落在了哪一版上。
type deliveryResponse struct {
	Outcome               string `json:"outcome"`
	DeliveryVersion       string `json:"deliveryVersion,omitempty"`
	Object                string `json:"object,omitempty"`
	Attempt               string `json:"attempt,omitempty"`
	Proof                 string `json:"proof,omitempty"`
	Corrects              string `json:"corrects,omitempty"`
	ContinuationReference string `json:"continuationReference,omitempty"`
	// ParticipationEnd 是交付落库后结束该对象履约参与那一半的答案（票 06）：PARTICIPATION_ENDED 或
	// NO_ACTIVE_PARTICIPATION 等；更正与重放时为空。
	ParticipationEnd string `json:"participationEnd,omitempty"`
	// GateReading 是在册那一版随记的交付门禁读数（ADR-0213 决定五）：重放交回的是首登时问来的那一份，不是此刻重问的；
	// 更正交回从前版承继的那一份。阻断也照样 201。没有在册那一版的答复（冲突、未生效、未受理、未决）上缺席。
	GateReading *deliveryGateReadingView `json:"gateReading,omitempty"`
}

// deliveryGateReadingView 是交付门禁读数回给登记方的线格式，与出发、交出读数同形：整格、问关务时交付意图的 at、本上下文
// 这一侧的停点与那件对象的那一格（得出了放行就不列，判法同出发读数）。交付意图没有去向，所以没有 onward。
//
// 关务判断标识与依据原文不回给登记方，只随交付落册供运营与 VE 查，口径同出发读数（ADR-0205 决定一）。
type deliveryGateReadingView struct {
	Answer  string                    `json:"answer"`
	At      string                    `json:"at,omitempty"`
	Stops   []string                  `json:"stops,omitempty"`
	Objects []departureGateObjectView `json:"objects,omitempty"`
}

func deliveryGateReadingViewOf(reading domain.DeliveryGateReading) *deliveryGateReadingView {
	view := &deliveryGateReadingView{Answer: reading.Answer().String()}
	if node, asked := reading.Node(); asked {
		view.At = node.String()
	}
	if stop, stopped := reading.Stop(); stopped {
		view.Stops = []string{stop.String()}
	}
	if finding, asked := reading.Finding(); asked {
		view.Objects = gateObjectViewsOf(domain.ExecutorGateCells([]domain.GateFinding{finding}))
	}
	return view
}

// problemResponse 刻意不带自由文本消息。底层失败的措辞会捎带租户、对象或尝试的存在
// 性；调用方要分流靠稳定的 `code`，要细节去查带关联标识的服务端记录（ADR-0029 同源
// 纪律：错误不泄露他租户的存在）。
type problemResponse struct {
	Error problemDetail `json:"error"`
}

type problemDetail struct {
	Code string `json:"code"`
	// Detail 只随目录查询参数的拒绝在场（ADR-0144 决定四，writePageQueryProblem）：说的是调用方自己这几个查询参数错在哪，
	// 是散文，客户端不据此分支。其余问题照旧只交 code——依赖故障的内部原文不外泄，没有可说的时候整键不出现。
	Detail string `json:"detail,omitempty"`
}

func writeOutcome(response http.ResponseWriter, result application.RegisterEffectiveDeliveryResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		// 应用层交回了一个没有名字的结果：编程错误，不是业务答案——空字符串会被
		// 设备当成一种新的业务结果。
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}

	body := deliveryResponse{Outcome: outcome, ParticipationEnd: result.ParticipationEnd().String()}
	if record, present := result.Record(); present {
		body.DeliveryVersion = record.Delivery.Version().String()
		body.Object = record.Delivery.Object().String()
		body.Attempt = record.Delivery.Attempt().String()
		body.Proof = record.Delivery.Proof().String()
		if predecessor, corrected := record.Delivery.Corrects(); corrected {
			body.Corrects = predecessor.String()
		}
		if reading, read := record.Delivery.GateReading(); read {
			body.GateReading = deliveryGateReadingViewOf(reading)
		}
	}
	if continuation := result.ContinuationReference(); continuation != "" {
		body.ContinuationReference = continuation
	}

	// ADR-0022：状态码只报有没有新落一版。首登与更正都持久化了新版本用 201；
	// 未生效（NOT_EFFECTIVE）、派送结果待确认、冲突、已有结果、未决、未受理都是形成了的答案（200）。交付门禁读数是阻断也照样 201：
	// 交付落册了，读数是记录里的一格，不是这一次登记的答复（ADR-0213 决定五）。
	status := http.StatusOK
	if result.Outcome() == application.DeliveryRegistered ||
		result.Outcome() == application.DeliveryCorrected {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

func writeProblem(response http.ResponseWriter, status int, code string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code}})
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}
