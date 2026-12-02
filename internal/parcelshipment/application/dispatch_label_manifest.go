package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是渠道交接清单的出向编排：一张`已建立`的清单，查渠道端点 → 标成已发往渠道 → 调那家渠道的清单口 → 按处置格
// 记结果或标不确定。纪律与面单交易的出向编排（DispatchLabelToChannelHandler）是同一套：
//   - 发起之前先把`已发往渠道`落库并提交事务：进程死在半路，库里停着的是`已发往渠道`，下一次有人点「发往渠道」被状态门
//     挡住——渠道那一侧一张面单只进一张清单，重发一次要么被拒、要么让两边各有一张。
//   - `答案未确定`不重发，只标`结果不确定`，交人到渠道门户核实之后录入结果。
//   - 未配置、渠道没有清单口都在改状态之前拦。

// LabelManifestDispatchOutcome 是发往渠道一步的结果代数。
type LabelManifestDispatchOutcome uint8

const (
	LabelManifestDispatchOutcomeInvalid LabelManifestDispatchOutcome = iota
	// LabelManifestDispatchResultRecorded：渠道答了（受理或拒绝），结果已记在清单上。
	LabelManifestDispatchResultRecorded
	// LabelManifestDispatchResultUncertain：渠道没答清楚，清单标成`结果不确定`。
	LabelManifestDispatchResultUncertain
	// LabelManifestDispatchChannelNotConfigured：清单的渠道账号没登端点、登的那家适配器产品里没有，或适配器自查出缺口
	// （Missing() 列出）；状态没动。
	LabelManifestDispatchChannelNotConfigured
	// LabelManifestDispatchNotOfferedByChannel：这家渠道的适配器没有清单口；状态没动。
	LabelManifestDispatchNotOfferedByChannel
	// LabelManifestDispatchStepRefused：清单不在、此刻不收这一步或被别人先走了一步，原答复在 Step()。
	LabelManifestDispatchStepRefused
)

func (outcome LabelManifestDispatchOutcome) String() string {
	switch outcome {
	case LabelManifestDispatchResultRecorded:
		return "RESULT_RECORDED"
	case LabelManifestDispatchResultUncertain:
		return "RESULT_UNCERTAIN"
	case LabelManifestDispatchChannelNotConfigured:
		return "CHANNEL_NOT_CONFIGURED"
	case LabelManifestDispatchNotOfferedByChannel:
		return "MANIFEST_NOT_OFFERED_BY_CHANNEL"
	case LabelManifestDispatchStepRefused:
		return "STEP_REFUSED"
	default:
		return ""
	}
}

type LabelManifestDispatchResult struct {
	outcome     LabelManifestDispatchOutcome
	step        LabelManifestResult
	missing     []string
	disposition outbound.Disposition
	evidence    string
}

func (result LabelManifestDispatchResult) Outcome() LabelManifestDispatchOutcome {
	return result.outcome
}

// Step 是最后一步的答复（含清单此刻的样子）；没走到写步的各格是读回的那一张。
func (result LabelManifestDispatchResult) Step() LabelManifestResult { return result.step }

func (result LabelManifestDispatchResult) Missing() []string {
	return append([]string(nil), result.missing...)
}

// Disposition 只在调过渠道之后在场。
func (result LabelManifestDispatchResult) Disposition() outbound.Disposition {
	return result.disposition
}

func (result LabelManifestDispatchResult) Evidence() string { return result.evidence }

// LabelManifestDispatchSteps 是本编排要的清单各步，**已套事务壳**：每步各一笔。
type LabelManifestDispatchSteps interface {
	SubmitToChannel(ctx context.Context, command LabelManifestStepCommand) (LabelManifestResult, error)
	MarkResultUncertain(ctx context.Context, command LabelManifestStepCommand) (LabelManifestResult, error)
	RecordResult(ctx context.Context, command RecordLabelManifestResultCommand) (LabelManifestResult, error)
}

type DispatchLabelManifestDeps struct {
	Manifests ports.LabelManifestRepository
	Endpoints ports.LabelChannelEndpointRegistry
	Gateways  LabelChannelGatewayResolver
	Steps     LabelManifestDispatchSteps
	Clock     ports.Clock
}

type DispatchLabelManifestHandler struct {
	deps DispatchLabelManifestDeps
}

func NewDispatchLabelManifestHandler(deps DispatchLabelManifestDeps) (*DispatchLabelManifestHandler, error) {
	switch {
	case deps.Manifests == nil:
		return nil, fmt.Errorf("%w: label manifest repository", ErrNilDependency)
	case deps.Endpoints == nil:
		return nil, fmt.Errorf("%w: label channel endpoint registry", ErrNilDependency)
	case deps.Gateways == nil:
		return nil, fmt.Errorf("%w: label channel gateway resolver", ErrNilDependency)
	case deps.Steps == nil:
		return nil, fmt.Errorf("%w: label manifest dispatch steps", ErrNilDependency)
	case deps.Clock == nil:
		return nil, fmt.Errorf("%w: clock", ErrNilDependency)
	}
	return &DispatchLabelManifestHandler{deps: deps}, nil
}

// Dispatch 把一张`已建立`的清单发往渠道，并按处置格记结果。
func (handler *DispatchLabelManifestHandler) Dispatch(ctx context.Context, command LabelManifestStepCommand) (LabelManifestDispatchResult, error) {
	deps := handler.deps
	manifest, found, err := deps.Manifests.FindByID(ctx, command.Tenant, command.ID)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: %w", err)
	}
	if !found {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchStepRefused, step: LabelManifestResult{outcome: LabelManifestNotFound}}, nil
	}
	readBack := LabelManifestResult{outcome: LabelManifestAlreadyApplied, manifest: manifest, present: true}
	if manifest.State() != domain.LabelManifestEstablished {
		refused := LabelManifestResult{outcome: LabelManifestStepNotAdmitted, manifest: manifest, present: true}
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchStepRefused, step: refused}, nil
	}

	record, registered, err := deps.Endpoints.FindCurrent(ctx, command.Tenant, manifest.ChannelAccount())
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: %w", err)
	}
	if !registered {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchChannelNotConfigured, step: readBack}, nil
	}
	gateway, known := deps.Gateways.GatewayFor(record.Endpoint.Kind())
	if !known || gateway == nil {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchChannelNotConfigured, step: readBack}, nil
	}
	manifester, offered := gateway.(ports.LabelChannelManifester)
	if !offered {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchNotOfferedByChannel, step: readBack}, nil
	}
	request, err := labelManifestRequestOf(record.Endpoint, manifest)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: %w", err)
	}
	if readiness, checks := gateway.(ports.LabelManifestReadiness); checks {
		if missing := readiness.MissingManifestConfiguration(request); len(missing) > 0 {
			return LabelManifestDispatchResult{outcome: LabelManifestDispatchChannelNotConfigured, step: readBack, missing: missing}, nil
		}
	}

	// 从这里起不随调用方的取消而停：渠道那边可能已经出了清单，结果记不下来，清单号与文件就丢了。
	ctx = context.WithoutCancel(ctx)
	submitted, err := deps.Steps.SubmitToChannel(ctx, command)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: %w", err)
	}
	if submitted.Outcome() != LabelManifestApplied {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchStepRefused, step: submitted}, nil
	}
	answer, err := manifester.SubmitManifest(ctx, request)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("%w: manifest: %w", ErrLabelChannelCallFailed, err)
	}

	disposition := answer.Outcome.Disposition()
	result := RecordLabelManifestResultCommand{Tenant: command.Tenant, ID: command.ID, ObservedAt: deps.Clock.Now()}
	switch disposition {
	case outbound.Accepted:
		if strings.TrimSpace(answer.ChannelReference) == "" {
			// 适配器答受理却没带清单号：有没有出清单说不清，不替它编一个号。
			return handler.uncertain(ctx, command, outbound.AnswerUndetermined)
		}
		result.Accepted, result.ChannelReference = true, answer.ChannelReference
		if len(answer.Document.Content) > 0 {
			format, err := domain.NewLabelDocumentFormat(answer.Document.Format)
			if err != nil {
				return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: document format: %w", err)
			}
			result.Document = &LabelManifestDocumentUpload{
				Format: format, MediaType: labelDocumentMediaType(answer.Document.Format), Body: answer.Document.Content,
			}
		}
	case outbound.Rejected, outbound.ProvenNotAccepted:
		result.Reason = strings.TrimSpace(answer.Outcome.Evidence())
		if result.Reason == "" {
			result.Reason = disposition.String()
		}
	case outbound.AnswerUndetermined:
		return handler.uncertain(ctx, command, disposition)
	default:
		return LabelManifestDispatchResult{}, fmt.Errorf("%w: manifest disposition %q after the call was admitted", ErrLabelChannelCallFailed, disposition.String())
	}
	// 渠道受理了而结果没记下（记的那一步出错，或有人在调用进行当中先录了结果）：清单号不能跟着丢，写进错误与实据，
	// 操作员照它核对已经录下的那一份。
	unrecorded := ""
	if result.Accepted {
		unrecorded = "the channel issued manifest " + strings.TrimSpace(answer.ChannelReference) + " but it was not recorded"
	}
	recorded, err := deps.Steps.RecordResult(ctx, result)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: record result (%s): %w", unrecorded, err)
	}
	if recorded.Outcome() != LabelManifestApplied {
		evidence := answer.Outcome.Evidence()
		if unrecorded != "" {
			evidence = unrecorded
		}
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchStepRefused, step: recorded, disposition: disposition, evidence: evidence}, nil
	}
	return LabelManifestDispatchResult{outcome: LabelManifestDispatchResultRecorded, step: recorded, disposition: disposition, evidence: answer.Outcome.Evidence()}, nil
}

func (handler *DispatchLabelManifestHandler) uncertain(ctx context.Context, command LabelManifestStepCommand, disposition outbound.Disposition) (LabelManifestDispatchResult, error) {
	marked, err := handler.deps.Steps.MarkResultUncertain(ctx, command)
	if err != nil {
		return LabelManifestDispatchResult{}, fmt.Errorf("dispatch label manifest: mark uncertain: %w", err)
	}
	if marked.Outcome() != LabelManifestApplied {
		return LabelManifestDispatchResult{outcome: LabelManifestDispatchStepRefused, step: marked, disposition: disposition}, nil
	}
	return LabelManifestDispatchResult{outcome: LabelManifestDispatchResultUncertain, step: marked, disposition: disposition}, nil
}

// labelManifestRequestOf 把端点与清单装成出向请求。
func labelManifestRequestOf(endpoint domain.LabelChannelEndpoint, manifest domain.LabelManifest) (ports.LabelManifestRequest, error) {
	timeout, err := outbound.NewCallTimeout(endpoint.Timeout())
	if err != nil {
		return ports.LabelManifestRequest{}, err
	}
	configuration, err := outbound.NewChannelConfiguration(endpoint.Endpoint(), endpoint.CredentialVar(), timeout)
	if err != nil {
		return ports.LabelManifestRequest{}, err
	}
	entries := manifest.Entries()
	identifiers := make([]string, 0, len(entries))
	for _, entry := range entries {
		identifiers = append(identifiers, entry.Identifier().String())
	}
	return ports.LabelManifestRequest{
		Tenant: manifest.Tenant(), Manifest: manifest.ID(), Configuration: configuration, Settings: endpoint.Settings(),
		HandoverDate: manifest.HandoverDate(), EntryPostalCode: manifest.EntryPostalCode(), Origin: manifest.Origin(),
		Identifiers: identifiers,
	}, nil
}
