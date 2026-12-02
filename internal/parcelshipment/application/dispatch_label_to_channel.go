package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是面单交易的出向编排（ADR-0090 的落点）：一笔`已建立`的交易，查渠道端点 → 译内容 → 标成已提交 → 调渠道 → 按处置格
// 记结果或标不确定、收面单文件。它接在 06 编排与存放口之上，自己不写任何表。
//
// 两条纪律是形状本身：
//   - **发起之前先把`已提交渠道`落库并提交事务**。调用发出去之后进程若死在半路，库里停着的是`已提交渠道`而不是`已建立`，
//     下一次有人点「发往渠道」被状态门挡住——重发一次取面单调用产生的是真实的供应商成本与第二个运输标识。
//   - **`答案未确定`不得重发**：只标`结果不确定`，之后走查询口（SettleLabelSubmission）去问对端受理了没有。
//
//   - **一件包裹不替它买第二张还算数的面单**。发起之前逐件核覆盖的包裹在别的交易上的面单：重试交易照抄原交易的覆盖时，
//     原交易上已经买到、没作废的那几件不该再买一张。
//
// 未配置、缺格与已有面单都在改状态之前拦：那几格的续办是登记端点、补资料、改覆盖，不该在交易上留下一次「提交」。
//
// 它不持 Transactor：每段事务由组合根的壳开（dispatchStep 收的是已套好壳的步）。

// ErrLabelChannelCallFailed 标明渠道调用本身没能进行到交回处置（适配器把线路上的事都该落进处置格，交 error 的只能是调用方
// 的错——请求不合法、上下文取消）。此时交易停在`已提交渠道`、没有结果，操作员按实情标不确定或录结果。
var ErrLabelChannelCallFailed = errors.New("parcel shipment: label channel call did not return a disposition")

// LabelDispatchOutcome 是出向一步的结果代数，按调用方的恢复动作分格。
type LabelDispatchOutcome uint8

const (
	LabelDispatchOutcomeInvalid LabelDispatchOutcome = iota
	// LabelDispatchResultRecorded：渠道答了（受理或拒绝），结果与件已记在交易上；看 Transaction() 的结果。
	LabelDispatchResultRecorded
	// LabelDispatchResultUncertain：渠道没答清楚，交易标成`结果不确定`；续办是查询口，不是重发。
	LabelDispatchResultUncertain
	// LabelDispatchChannelNotConfigured：这笔交易的渠道账号没登记端点，或登记的那家适配器产品里没有，或适配器自查出端点
	// 还没配齐（Missing() 列出缺的凭据变量与固定取值）；状态没动。
	LabelDispatchChannelNotConfigured
	// LabelDispatchContentIncomplete：委托资料缺面单要的格（Missing() 列出）；状态没动。
	LabelDispatchContentIncomplete
	// LabelDispatchStepRefused：06 编排拒了某一步（状态不允许、交易不在、版本冲突），原答复在 Step()。
	LabelDispatchStepRefused
	// LabelDispatchParcelAlreadyLabelled：覆盖的包裹里有的在别的交易上还拿着一张算数的面单，或那一笔的渠道结果还没定
	// （Missing() 逐件列出是哪一笔）；状态没动。
	LabelDispatchParcelAlreadyLabelled
)

func (outcome LabelDispatchOutcome) String() string {
	switch outcome {
	case LabelDispatchResultRecorded:
		return "RESULT_RECORDED"
	case LabelDispatchResultUncertain:
		return "RESULT_UNCERTAIN"
	case LabelDispatchChannelNotConfigured:
		return "CHANNEL_NOT_CONFIGURED"
	case LabelDispatchContentIncomplete:
		return "CONTENT_INCOMPLETE"
	case LabelDispatchStepRefused:
		return "STEP_REFUSED"
	case LabelDispatchParcelAlreadyLabelled:
		return "PARCEL_ALREADY_LABELLED"
	default:
		return ""
	}
}

// LabelDispatchResult 交回停在哪一格、交易此刻的样子、缺的格、以及渠道处置的原词。
type LabelDispatchResult struct {
	outcome     LabelDispatchOutcome
	step        LabelTransactionResult
	missing     []string
	disposition outbound.Disposition
	evidence    string
}

func (result LabelDispatchResult) Outcome() LabelDispatchOutcome { return result.outcome }

// Step 是最后一次经 06 编排的答复（含交易本体）；未配置与缺格时是读回的那一笔（outcome 为 ALREADY_APPLIED 形的只读交回）。
func (result LabelDispatchResult) Step() LabelTransactionResult { return result.step }

func (result LabelDispatchResult) Missing() []string { return append([]string(nil), result.missing...) }

// Disposition 是渠道那一次调用落在哪一格（outbound 的词），只在发起过调用的两格在场。
func (result LabelDispatchResult) Disposition() outbound.Disposition { return result.disposition }

func (result LabelDispatchResult) Evidence() string { return result.evidence }

// DispatchLabelToChannelCommand 只指名交易：渠道由交易上的渠道账号决定。
type DispatchLabelToChannelCommand struct {
	Tenant        domain.TenantID
	TransactionID domain.LabelTransactionID
}

// LabelDispatchSteps 是本编排要的 06 那几步，**已套事务壳**：每步各一笔。
type LabelDispatchSteps interface {
	SubmitToChannel(ctx context.Context, command SubmitLabelTransactionCommand) (LabelTransactionResult, error)
	MarkResultUncertain(ctx context.Context, command MarkLabelResultUncertainCommand) (LabelTransactionResult, error)
	RecordChannelResult(ctx context.Context, command RecordLabelChannelResultCommand) (LabelTransactionResult, error)
}

// LabelDocumentAttacher 是收件那一步，**已套事务壳**（本体与记录同笔）。
type LabelDocumentAttacher interface {
	AttachLabelDocument(ctx context.Context, command AttachLabelDocumentCommand) (LabelTransactionResult, error)
}

// LabelChannelGatewayResolver 按渠道端点交回那家适配器；产品里没有这家即 found 为假。
type LabelChannelGatewayResolver interface {
	GatewayFor(kind domain.LabelChannelKind) (ports.LabelChannelGateway, bool)
}

type DispatchLabelToChannelDeps struct {
	Transactions ports.LabelTransactionRepository
	// ByParcel 答一件包裹还关联着哪些面单交易：发起之前核它在别的交易上有没有还算数的面单。
	ByParcel  ports.LabelTransactionsByParcelView
	Endpoints ports.LabelChannelEndpointRegistry
	Content   ports.LabelRequestContentSource
	Gateways  LabelChannelGatewayResolver
	Steps     LabelDispatchSteps
	Documents LabelDocumentAttacher
	Clock     ports.Clock
}

type DispatchLabelToChannelHandler struct {
	deps DispatchLabelToChannelDeps
}

func NewDispatchLabelToChannelHandler(deps DispatchLabelToChannelDeps) (*DispatchLabelToChannelHandler, error) {
	for _, dependency := range []struct {
		name    string
		missing bool
	}{
		{"label transaction repository", deps.Transactions == nil},
		{"label transactions by parcel view", deps.ByParcel == nil},
		{"label channel endpoint registry", deps.Endpoints == nil},
		{"label request content source", deps.Content == nil},
		{"label channel gateway resolver", deps.Gateways == nil},
		{"label dispatch steps", deps.Steps == nil},
		{"label document attacher", deps.Documents == nil},
		{"clock", deps.Clock == nil},
	} {
		if dependency.missing {
			return nil, fmt.Errorf("%w: %s", ErrNilDependency, dependency.name)
		}
	}
	return &DispatchLabelToChannelHandler{deps: deps}, nil
}

// Dispatch 见文件头注。
func (handler *DispatchLabelToChannelHandler) Dispatch(ctx context.Context, command DispatchLabelToChannelCommand) (LabelDispatchResult, error) {
	deps := handler.deps
	transaction, found, err := deps.Transactions.FindByID(ctx, command.Tenant, command.TransactionID)
	if err != nil {
		return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: %w", err)
	}
	if !found {
		return LabelDispatchResult{outcome: LabelDispatchStepRefused, step: LabelTransactionResult{outcome: LabelTransactionNotAccepted}}, nil
	}
	readBack := labelTransactionAlreadyApplied(transaction)
	if transaction.State() != domain.LabelTransactionEstablished {
		// 先用状态门答，省得为一笔不可能提交的交易去查端点、译内容。
		return LabelDispatchResult{outcome: LabelDispatchStepRefused, step: labelTransactionRefused(LabelTransactionStepNotAdmitted, &transaction)}, nil
	}

	standing, err := handler.standingLabels(ctx, transaction)
	if err != nil {
		return LabelDispatchResult{}, err
	}
	if len(standing) > 0 {
		return LabelDispatchResult{outcome: LabelDispatchParcelAlreadyLabelled, step: readBack, missing: standing}, nil
	}

	endpoint, gateway, configured, err := handler.resolve(ctx, transaction)
	if err != nil {
		return LabelDispatchResult{}, err
	}
	if !configured {
		return LabelDispatchResult{outcome: LabelDispatchChannelNotConfigured, step: readBack}, nil
	}
	content, err := deps.Content.LoadLabelRequestContent(ctx, endpoint, transaction)
	if err != nil {
		return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: %w", err)
	}
	if content.Outcome != ports.LabelRequestContentComplete {
		missing := content.Missing
		if content.Outcome == ports.LabelRequestContentSourceMissing && len(missing) == 0 {
			missing = []string{"shipment request"}
		}
		return LabelDispatchResult{outcome: LabelDispatchContentIncomplete, step: readBack, missing: missing}, nil
	}
	request, err := labelChannelRequestOf(endpoint, transaction, content.Content)
	if err != nil {
		return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: %w", err)
	}
	// 端点登了不等于配齐了：凭据变量在运行环境里可能还没有值，渠道要的固定取值可能没登全。适配器自查得出的缺口同样是未配置。
	if readiness, checks := gateway.(ports.LabelChannelReadiness); checks {
		if missing := readiness.MissingConfiguration(request); len(missing) > 0 {
			return LabelDispatchResult{outcome: LabelDispatchChannelNotConfigured, step: readBack, missing: missing}, nil
		}
	}

	// 从这里起不随调用方的取消而停：操作员关掉页面会取消请求的上下文，而渠道那边可能已经把面单卖出来了——结果记不下来，
	// 买到的面单号与文件就丢了。每次渠道调用仍有端点登记的超时。
	ctx = context.WithoutCancel(ctx)
	submitted, err := deps.Steps.SubmitToChannel(ctx, SubmitLabelTransactionCommand{Tenant: command.Tenant, TransactionID: command.TransactionID})
	if err != nil {
		return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: %w", err)
	}
	if submitted.Outcome() != LabelTransactionApplied {
		return LabelDispatchResult{outcome: LabelDispatchStepRefused, step: submitted}, nil
	}

	answer, err := gateway.SubmitLabelRequest(ctx, request)
	if err != nil {
		return LabelDispatchResult{}, fmt.Errorf("%w: %w", ErrLabelChannelCallFailed, err)
	}
	return handler.settle(ctx, command, transaction, answer.Outcome, answer.ParcelOutcomes, answer.Documents)
}

// settle 把一次调用的处置译成交易上的一步。受理与拒绝都是「对端答了」，记结果；`确证未受理`也记成失败——它准许重发，而本
// 上下文的重发形是另建一笔 RETRY 交易指回这一笔（原交易须已定案），所以这里要先把它定下来；`答案未确定`只标不确定。
func (handler *DispatchLabelToChannelHandler) settle(
	ctx context.Context,
	command DispatchLabelToChannelCommand,
	transaction domain.LabelTransaction,
	outcome outbound.Outcome,
	parcelOutcomes []ports.LabelChannelParcelOutcome,
	documents []ports.LabelDocument,
) (LabelDispatchResult, error) {
	deps := handler.deps
	now := deps.Clock.Now()
	switch outcome.Disposition() {
	case outbound.Accepted, outbound.Rejected, outbound.ProvenNotAccepted:
		results, state := parcelResultsOf(transaction, outcome, parcelOutcomes)
		recorded, err := deps.Steps.RecordChannelResult(ctx, RecordLabelChannelResultCommand{
			Tenant: command.Tenant, TransactionID: command.TransactionID, Outcome: state, ParcelResults: results, ObservedAt: now,
		})
		if err != nil {
			return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: record result: %w", err)
		}
		if recorded.Outcome() != LabelTransactionApplied {
			return LabelDispatchResult{outcome: LabelDispatchStepRefused, step: recorded, disposition: outcome.Disposition(), evidence: outcome.Evidence()}, nil
		}
		last := recorded
		for _, document := range documents {
			attached, err := handler.attach(ctx, command, document, now)
			if err != nil {
				return LabelDispatchResult{}, err
			}
			if attached.Outcome() == LabelTransactionApplied {
				last = attached
			}
		}
		return LabelDispatchResult{outcome: LabelDispatchResultRecorded, step: last, disposition: outcome.Disposition(), evidence: outcome.Evidence()}, nil
	case outbound.AnswerUndetermined:
		marked, err := deps.Steps.MarkResultUncertain(ctx, MarkLabelResultUncertainCommand{Tenant: command.Tenant, TransactionID: command.TransactionID})
		if err != nil {
			return LabelDispatchResult{}, fmt.Errorf("dispatch label to channel: mark uncertain: %w", err)
		}
		if marked.Outcome() != LabelTransactionApplied {
			return LabelDispatchResult{outcome: LabelDispatchStepRefused, step: marked, disposition: outcome.Disposition()}, nil
		}
		// 逐件调用的渠道可能在说不清之前已经交出了前几件的面单：那几张是买到了的。件照收（`结果不确定`收载荷记录），
		// 面单号写进实据——逐件结果此刻记不了（交易还没定案），操作员照它们录结果时要用。
		last := marked
		for _, document := range documents {
			attached, err := handler.attach(ctx, command, document, now)
			if err != nil {
				return LabelDispatchResult{}, err
			}
			if attached.Outcome() == LabelTransactionApplied {
				last = attached
			}
		}
		return LabelDispatchResult{outcome: LabelDispatchResultUncertain, step: last, disposition: outcome.Disposition(), evidence: issuedLabelsEvidence(parcelOutcomes)}, nil
	default:
		// 未配置格在发起之前就判过（AdmitCall）；适配器在这里仍答它，或答一个没名字的格，都是适配器坏了——交易停在`已提交渠道`，
		// 不替它编一个结果。
		return LabelDispatchResult{}, fmt.Errorf("%w: disposition %q after the call was admitted", ErrLabelChannelCallFailed, outcome.Disposition().String())
	}
}

func (handler *DispatchLabelToChannelHandler) attach(ctx context.Context, command DispatchLabelToChannelCommand, document ports.LabelDocument, observedAt time.Time) (LabelTransactionResult, error) {
	role, err := domain.NewLabelDocumentRole(document.Role)
	if err != nil {
		return LabelTransactionResult{}, fmt.Errorf("dispatch label to channel: document role: %w", err)
	}
	format, err := domain.NewLabelDocumentFormat(document.Format)
	if err != nil {
		return LabelTransactionResult{}, fmt.Errorf("dispatch label to channel: document format: %w", err)
	}
	attached, err := handler.deps.Documents.AttachLabelDocument(ctx, AttachLabelDocumentCommand{
		Tenant:         command.Tenant,
		TransactionID:  command.TransactionID,
		Role:           role,
		Format:         format,
		MediaType:      labelDocumentMediaType(document.Format),
		Granularity:    document.Granularity,
		CoveredParcels: document.CoveredParcels,
		Body:           document.Content,
		ObservedAt:     observedAt,
	})
	if err != nil {
		return LabelTransactionResult{}, fmt.Errorf("dispatch label to channel: attach document: %w", err)
	}
	return attached, nil
}

// standingLabels 逐件核覆盖的包裹在别的交易上的面单，交回不该再买的那几件各一句。两种情形都拦：那一笔的渠道结果还没定
// （已提交渠道、结果不确定——可能已经买到了），或那一件已受理而没被渠道作废、也没被换单替代。`替代`关系指回的那一笔不算：
// 换单就是要在原面单还在的时候买新的。手工一路不在这里拦——操作员在渠道门户上已经下了单，拦着不让记是把事实藏起来。
func (handler *DispatchLabelToChannelHandler) standingLabels(ctx context.Context, transaction domain.LabelTransaction) ([]string, error) {
	var replaced domain.LabelTransactionID
	replacing := false
	if link, linked := transaction.PriorLink(); linked && link.Kind() == domain.LabelTransactionReplacement {
		replaced, replacing = link.PriorTransactionID(), true
	}
	var standing []string
	for _, parcel := range transaction.CoveredParcels() {
		others, err := handler.deps.ByParcel.ListByCoveredParcel(ctx, transaction.Tenant(), parcel)
		if err != nil {
			return nil, fmt.Errorf("dispatch label to channel: list transactions of parcel %s: %w", parcel, err)
		}
		for _, other := range others {
			if other.ID() == transaction.ID() || (replacing && other.ID() == replaced) {
				continue
			}
			if state := other.State(); state == domain.LabelTransactionSubmitted || state == domain.LabelTransactionResultUncertain {
				standing = append(standing, fmt.Sprintf("parcel %s: transaction %s has no settled channel result yet", parcel, other.ID()))
				continue
			}
			identifier, accepted := acceptedLabelIdentifier(other, parcel)
			if !accepted || channelVoidRecorded(other, parcel) || labelReplaced(other, parcel) {
				continue
			}
			standing = append(standing, fmt.Sprintf("parcel %s: label %s on transaction %s still stands", parcel, identifier, other.ID()))
		}
	}
	return standing, nil
}

// resolve 查这笔交易的渠道账号有没有登端点、那家适配器在不在产品里。
func (handler *DispatchLabelToChannelHandler) resolve(ctx context.Context, transaction domain.LabelTransaction) (domain.LabelChannelEndpoint, ports.LabelChannelGateway, bool, error) {
	record, found, err := handler.deps.Endpoints.FindCurrent(ctx, transaction.Tenant(), transaction.ChannelAccount())
	if err != nil {
		return domain.LabelChannelEndpoint{}, nil, false, fmt.Errorf("dispatch label to channel: %w", err)
	}
	if !found {
		return domain.LabelChannelEndpoint{}, nil, false, nil
	}
	gateway, known := handler.deps.Gateways.GatewayFor(record.Endpoint.Kind())
	if !known || gateway == nil {
		return domain.LabelChannelEndpoint{}, nil, false, nil
	}
	return record.Endpoint, gateway, true, nil
}

// labelChannelRequestOf 把端点与内容装成出向请求；配置三样由端点给，AdmitCall 在适配器里再判一次。
func labelChannelRequestOf(endpoint domain.LabelChannelEndpoint, transaction domain.LabelTransaction, content ports.LabelRequestContent) (ports.LabelChannelRequest, error) {
	timeout, err := outbound.NewCallTimeout(endpoint.Timeout())
	if err != nil {
		return ports.LabelChannelRequest{}, err
	}
	configuration, err := outbound.NewChannelConfiguration(endpoint.Endpoint(), endpoint.CredentialVar(), timeout)
	if err != nil {
		return ports.LabelChannelRequest{}, err
	}
	return ports.LabelChannelRequest{
		Tenant:         transaction.Tenant(),
		TransactionID:  transaction.ID(),
		CoveredParcels: transaction.CoveredParcels(),
		Configuration:  configuration,
		Settings:       endpoint.Settings(),
		Content:        content,
	}, nil
}

// parcelResultsOf 把渠道的逐件结果译成聚合的逐件结果规格，并从中推交易级结果：全受理成功、全未受理失败、否则部分成功。
// 渠道只给交易级答复、不给逐件（拒绝或确证未受理）时，按交易级答复给每一件各记一条——两层结果都要有，聚合不互推。
func parcelResultsOf(transaction domain.LabelTransaction, outcome outbound.Outcome, parcelOutcomes []ports.LabelChannelParcelOutcome) ([]domain.LabelTransactionParcelResultSpec, domain.LabelTransactionState) {
	byParcel := make(map[domain.DeclaredParcelID]ports.LabelChannelParcelOutcome, len(parcelOutcomes))
	for _, parcelOutcome := range parcelOutcomes {
		byParcel[parcelOutcome.Parcel] = parcelOutcome
	}
	reason := strings.TrimSpace(outcome.Evidence())
	if reason == "" {
		reason = outcome.Disposition().String()
	}
	var results []domain.LabelTransactionParcelResultSpec
	accepted, refused := 0, 0
	for _, parcel := range transaction.CoveredParcels() {
		spec := domain.LabelTransactionParcelResultSpec{Parcel: parcel}
		if parcelOutcome, present := byParcel[parcel]; present && parcelOutcome.HasResult {
			spec.Accepted = parcelOutcome.Accepted
			if parcelOutcome.Accepted && strings.TrimSpace(parcelOutcome.Identifier) != "" {
				spec.Identifier, _ = domain.NewChannelParcelIdentifier(parcelOutcome.Identifier)
			}
			if !parcelOutcome.Accepted {
				text := strings.TrimSpace(parcelOutcome.ReasonReference)
				if text == "" {
					text = reason
				}
				spec.Reason, _ = domain.NewChannelResultReasonReference(text)
			}
		} else {
			// 渠道没逐件作答：受理的调用没给这一件结果按未受理记（没有面单号就没有面单），拒绝与未受理按交易级原因记。
			spec.Accepted = false
			spec.Reason, _ = domain.NewChannelResultReasonReference(reason)
		}
		if spec.Accepted {
			accepted++
		} else {
			refused++
		}
		results = append(results, spec)
	}
	state := domain.LabelTransactionPartiallySucceeded
	switch {
	case refused == 0:
		state = domain.LabelTransactionSucceeded
	case accepted == 0:
		state = domain.LabelTransactionFailed
	}
	return results, state
}

// issuedLabelsEvidence 列出渠道在这次调用里已经交出面单号的那几件；一件都没有即空串。
func issuedLabelsEvidence(parcelOutcomes []ports.LabelChannelParcelOutcome) string {
	var issued []string
	for _, parcelOutcome := range parcelOutcomes {
		if parcelOutcome.HasResult && parcelOutcome.Accepted && strings.TrimSpace(parcelOutcome.Identifier) != "" {
			issued = append(issued, parcelOutcome.Parcel.String()+"="+strings.TrimSpace(parcelOutcome.Identifier))
		}
	}
	if len(issued) == 0 {
		return ""
	}
	return "labels already issued before the answer became uncertain: " + strings.Join(issued, ", ")
}

// labelDocumentMediaType 按渠道声明的格式词给媒体类型；认不出按字节流。与 HTTP 适配器的那张表同一份口径，放在应用层是因为
// 连接器来路的件不经 HTTP 入口。
func labelDocumentMediaType(format string) string {
	switch strings.ToUpper(strings.TrimSpace(format)) {
	case "PDF":
		return "application/pdf"
	case "PNG":
		return "image/png"
	case "JPG", "JPEG":
		return "image/jpeg"
	case "GIF":
		return "image/gif"
	case "TIF", "TIFF":
		return "image/tiff"
	case "ZPL", "ZPLII", "EPL", "EPL2":
		return "text/plain; charset=utf-8"
	case "SVG":
		return "image/svg+xml"
	default:
		return "application/octet-stream"
	}
}
