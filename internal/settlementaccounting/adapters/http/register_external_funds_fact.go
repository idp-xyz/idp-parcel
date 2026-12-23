package settlementhttp

import (
	"context"
	"errors"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 外部资金事实采用与更正的在线登记口（票 sa-cc/31，27 裁决 2 第二步；ADR-0085 决定一：在线口与登记 CLI
// `parcel-settlement-register` 消费同一登记用例、答案代数一致）。这是本包第一份命令文件：此前 settlementhttp
// 只有四张管理台页的目录查阅端点。
//
// 外部资金事实进产品只经本上下文采用这一口（ADR-0137 决定四）：`customs-compliance` 的税费付款核对等的那封
// 采用信封由采用编排在同一笔事务里交出，CC 侧不开第二个铸造或补录入口。本口开的是人工 / 受控写面的门，
// 不自动采用——任何回调 / 文件到达都不在这里（UC-SA-005「不因接收回调自动采用」）。

// ExternalFundsFactRegistrationIntake 把一次已认证的接入请求翻译成外部资金事实首版的采用命令。
//
// 两个 Intake 都是接口而不是本包内的解析代码，判据同 customshttp 的登记口（ADR-0085 决定二）：登记输入本体
// 的译装在 adapters/registrationjson 已有一份（与受控 CLI 的 -input 同源，本包不得另写）。提交方认证有两族并存：外部系统
// 走集成客户端族（ADR-0149，IntegrationClientIntake），租户的财务人员手工采用走运营决定能力面（ADR-0236，OperatorDecisionIntake）；
// 两族的租户都取认证结果，载荷自报租户即拒。逐类分设而不合成一个按种类
// 分派的口子：两类命令类型互不相同，合成一个就得在 Intake 里先认种类再定形状。
type ExternalFundsFactRegistrationIntake interface {
	IntakeExternalFundsFactRegistration(
		ctx context.Context,
		request *http.Request,
	) (application.AdoptFundsFactCommand, error)
}

// ExternalFundsFactCorrectionRegistrationIntake 同上，翻译一次外部更正的采用：同一事实回指当前链头的新版本，
// 金额变，付款人只补原先没写的；来源、种类、币种与发生时刻从链头照抄，命令上不接（application.CorrectFundsFactCommand 头注）。
type ExternalFundsFactCorrectionRegistrationIntake interface {
	IntakeExternalFundsFactCorrectionRegistration(
		ctx context.Context,
		request *http.Request,
	) (application.CorrectFundsFactCommand, error)
}

// ExternalFundsFactRegistrar 是采用端点转交的编排。事务边界在编排之外给出（装配点的事务壳），适配器只转交与
// 映射。方法名取用例方法名而不叫 Handle（判据同 customshttp 的 DutyCollaborationRegistrar 头注）：采用与更正同住
// 一个 MapExternalFundsHandler，两个契约若都叫 Handle 就得在装配点再包一层只为改名；按用例方法名分设，那个
// handler 本身就同时满足两个契约，而端点各自只消费其中一个——接错编译期就红。
type ExternalFundsFactRegistrar interface {
	AdoptFact(
		ctx context.Context,
		command application.AdoptFundsFactCommand,
	) (application.FundsResult, error)
}

// ExternalFundsFactCorrectionRegistrar 是更正端点转交的编排，命名判据同上。
type ExternalFundsFactCorrectionRegistrar interface {
	CorrectFact(
		ctx context.Context,
		command application.CorrectFundsFactCommand,
	) (application.FundsResult, error)
}

// NewRegisterExternalFundsFactEndpoint 交回外部资金事实首版采用的 HTTP 入口。它采用的是一条事实的首版：
// 同版本字面异内容、同事实第二个首版都是内容冲突（绝不覆盖）；更正走另一口回指链头。
func NewRegisterExternalFundsFactEndpoint(
	intake ExternalFundsFactRegistrationIntake,
	registrar ExternalFundsFactRegistrar,
) http.Handler {
	return newFundsRegistrationEndpoint(intake.IntakeExternalFundsFactRegistration, registrar.AdoptFact)
}

// NewRegisterExternalFundsFactCorrectionEndpoint 交回外部更正采用的 HTTP 入口。回指非链头、更正一条未采用的
// 事实、回指自己都是`未受理`——提交矛盾，改内容再来，不是重试。
func NewRegisterExternalFundsFactCorrectionEndpoint(
	intake ExternalFundsFactCorrectionRegistrationIntake,
	registrar ExternalFundsFactCorrectionRegistrar,
) http.Handler {
	return newFundsRegistrationEndpoint(intake.IntakeExternalFundsFactCorrectionRegistration, registrar.CorrectFact)
}

// newFundsRegistrationEndpoint 是采用与更正两口共用的端点体：方法门 → Intake 分流 → 编排 → 答案转写。
// 接入渠道这一层的状态与读面同一套映射，不按端点族另立：未配置、令牌不过、未授予、不在准入范围、依赖故障、畸形、其余故障。
func newFundsRegistrationEndpoint[Command any](
	intake func(context.Context, *http.Request) (Command, error),
	register func(context.Context, Command) (application.FundsResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		command, err := intake(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}

		result, err := register(request.Context(), command)
		if err != nil {
			// 编排交回 error 即没形成答案（ADR-0022）：事务壳已回滚，行没落、信封没出。只有采用信封被框架确定性
			// 拒收这一格是调用方的错（票 sa-cc/32 裁决 2 / 3）：同一份再交永远同一个结果，答 500 会叫人稍后重试。
			if errors.Is(err, ports.ErrFundsFactHandoffRejected) {
				writeProblem(response, http.StatusBadRequest, codeHandoffEnvelopeRejected)
				return
			}
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeFundsAnswer(response, result)
	})
}

// 传输层错误码（续 catalogue_intake.go 那一组）。业务判别走 `outcome`，这里只说明为什么没有 `outcome`。
const (
	// codeUnnamedOutcome：用例交回一个 String() 为空的格是实现坏了，不是业务答案。
	codeUnnamedOutcome = "UNNAMED_OUTCOME"
	// codeHandoffNotSent：记录已落、向 CC 交的采用信封未出（FundsResult.FundsHandoffReference 非空）。
	// 判据见 writeFundsAnswer 头注。
	codeHandoffNotSent = "HANDOFF_NOT_SENT"
	// codeHandoffEnvelopeRejected：采用信封被框架确定性校验拒收（ports.ErrFundsFactHandoffRejected），事务已回滚、什么都
	// 没登记；要改的是引用的长度或形，与 MALFORMED_REQUEST 同一条分流纪律（4xx 出队交给人）。与 customs-compliance 外部
	// 结果口的同名码同族——同一种失败在两个上下文的接入面上叫同一个名字。
	codeHandoffEnvelopeRejected = "HANDOFF_ENVELOPE_REJECTED"
)

// fundsRegistrationResponse 是采用与更正两口的封闭响应形状。`outcome` 取 application.FundsOutcome 原名；
// `undecidedReason` 只随业务未决在场，说的是在等谁（形状同 customshttp 的协作 / 核对两口）。
// `overAppliedMinor` 只随超核的更正在场：更正本身成立（外部系统拥有资金事实，状态码仍是 201 已采用），可新金额低于事实
// 上未撤销核销的合计，差额在这里——采用方据此知道有核销要人去撤，字段缺席即没有超核（ADR-0285 决定一）。
// `unreconciledScopes` 只随账已不平的更正在场：更正照采，但事实落到的这几个客户应收作用域已确认未结按账求出为负、推进不了，
// 入账余额留在原值——「账已更正、余额还没跟上」是哪几个作用域在这里点名，要人核对指向它们的核销与调整（ADR-0285 决定三）。
type fundsRegistrationResponse struct {
	Outcome string `json:"outcome"`
	// Cause 只随`未受理`在场，说要改哪一格（FundsResult.Refusal）；Field 是那一格在请求里的名字，单格之过才有。
	Cause string `json:"cause,omitempty"`
	Field string `json:"field,omitempty"`
	// UnappliedMinor 只随映射、核销与撤销在场：这一步之后这笔钱还有多少没核。指针是为了让「核完了」的 0 也过线。
	UnappliedMinor     *int64                  `json:"unappliedMinor,omitempty"`
	UndecidedReason    string                  `json:"undecidedReason,omitempty"`
	OverAppliedMinor   int64                   `json:"overAppliedMinor,omitempty"`
	UnreconciledScopes []unreconciledScopeBody `json:"unreconciledScopes,omitempty"`
}

// unreconciledScopeBody 是一个没推进的客户应收作用域的身份：法人、结算账户、币种。
type unreconciledScopeBody struct {
	LegalEntity string `json:"legalEntity"`
	Account     string `json:"account"`
	Currency    string `json:"currency"`
}

// writeFundsAnswer 把 application.FundsOutcome 那一族的答案逐名转写。状态码只答「有没有形成答案」（ADR-0022），
// 业务判别一律在 `outcome`：已存在、内容冲突、`未受理`都是登记册对这次登记作出的判断，走 200 原名——受控 CLI
// 把它们归进不同的退出码（fundsAnswer）是因为退出码只有一个通道；HTTP 有响应体，把判断折进 4xx 会让离线客户端
// 把一条该改内容的请求当成该改请求形状的请求丢掉。201 只给形成格：事实采用、映射、核销与撤销各自那一格；
// 其余具名格原名过线，用例多一格对新格仍然诚实。
//
// 本族的「未决」今天只有一种来路：FundsUndecidedReason 的每一格都是存储不可用——依赖故障，编排把它折成一格值而
// 不是 error，可它说的正是「登记与否未知」，与编排交回 error 同格：500 NO_ANSWER_FORMED 且不带 outcome。
// businessUndecidedFunds 逐名点出业务未决而不是反过来点依赖故障（判据同 customshttp 的 businessUndecided）：用例
// 日后多一格未决原因，默认落进「没形成答案」一侧——ADR-0022 点名判错的方向是把依赖不可用报成客户端不再重试
// 的那类。今天那张名单是空的，函数仍立在这里，让「哪几格是业务答案」这个判断有一处可写。
//
// **行已落、信封未出**（FundsHandoffReference 非空）不与已采用同格，判据与 fundsAnswer 同一条：事实已采用是
// 真的，但 CC 等的那封没出去，它需要人重发同一份补发同一封（Outbox 按认领键吞重，重放交的是同一封）。HTTP 上
// 「重发同一份」正是 5xx 的恢复动作，所以折成 500 并带专名 HANDOFF_NOT_SENT、不带 outcome——答 2xx 带原名会让
// 一个只看状态与 outcome 的调用方（管理台的登记签正是这样读的）把 CC 永远等不到的那封当成已出。续办引用本身
// 不进响应：它由租户、事实引用与版本拼成，调用方手里的正是这三样；专名错误码已经把「该做什么」说清了。
// 自票 sa-cc/32 起这一格只对依赖故障成立：信封被框架确定性拒收的那一格编排返 error、在端点体映成 400
// HANDOFF_ENVELOPE_REJECTED，到不了这里——「重发同一份」因此只对还能补发的因说话。
func writeFundsAnswer(response http.ResponseWriter, result application.FundsResult) {
	name := result.Outcome().String()
	if name == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	if result.Outcome() == application.FundsUndecided && !businessUndecidedFunds(result.UndecidedReason()) {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	if result.FundsHandoffReference() != "" {
		writeProblem(response, http.StatusInternalServerError, codeHandoffNotSent)
		return
	}
	status := http.StatusOK
	switch result.Outcome() {
	case application.FundsFactAdopted, application.FundsMapped, application.SettlementApplied, application.ApplicationReversedOutcome:
		status = http.StatusCreated
	}
	body := fundsRegistrationResponse{Outcome: name, Cause: result.Refusal(), Field: result.RefusalField(), OverAppliedMinor: result.OverAppliedMinor()}
	if unapplied, ok := result.FactUnappliedMinor(); ok {
		body.UnappliedMinor = &unapplied
	}
	if reason := result.UndecidedReason().String(); reason != "" {
		body.UndecidedReason = reason
	}
	for _, scope := range result.UnreconciledScopes() {
		body.UnreconciledScopes = append(body.UnreconciledScopes, unreconciledScopeBody{
			LegalEntity: scope.LegalEntity().String(), Account: scope.Account().String(), Currency: scope.Currency().String(),
		})
	}
	writeJSON(response, status, body)
}

// businessUndecidedFunds 点名本族里「形成了答案」的未决原因——重发同一份不会变、要等别人补一样东西的那几格；
// 表外的未决一律按依赖故障处理（writeFundsAnswer 头注）。今天 FundsUndecidedReason 的每一格都是存储不可用，
// 名单为空。
func businessUndecidedFunds(application.FundsUndecidedReason) bool {
	return false
}
