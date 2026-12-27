package nodeopshttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"

	"go.idp.xyz/idp-bento-go/eventing"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是手工登记集包的命令口（node-operations「集运与封装」）：没有作业终端的网点照装袋单把开袋、装进、取出、封袋、开封与关掉录
// 进来，走的是批量导入背后同一个用例的六口。一次请求只办一步：那六口的锁序约定一笔事务只推进一只单元（见
// application.ConsolidateParcelsHandler），一袋装几件由页面逐件送，断在中间时已经装进去的照样作数。

// OperatorDecisionManualConsolidationEntry 是照装袋单手工登记一步集包作业。词与接入身份的决定种类相同。
const OperatorDecisionManualConsolidationEntry OperatorDecision = "MANUAL_CONSOLIDATION_ENTRY"

// ConsolidationHandler 是集运六口的编排，装配负责把每一口各包进一笔事务，移入之前先判好方向依据。
type ConsolidationHandler interface {
	Open(context.Context, application.OpenUnitCommand) (application.ConsolidationResult, error)
	AddMember(context.Context, application.AddMemberCommand) (application.ConsolidationResult, error)
	RemoveMember(context.Context, application.RemoveMemberCommand) (application.ConsolidationResult, error)
	Seal(context.Context, application.SealUnitCommand) (application.ConsolidationResult, error)
	Unseal(context.Context, application.UnsealUnitCommand) (application.ConsolidationResult, error)
	Close(context.Context, application.CloseUnitCommand) (application.ConsolidationResult, error)
}

// ManualConsolidationWork 是译好的一步集包作业：交给六口里的哪一口在译的时候就定了。
type ManualConsolidationWork func(context.Context, ConsolidationHandler) (application.ConsolidationResult, error)

// ManualConsolidationIntake 把一次运营决定译成一步集包作业。录入人取出示的操作者，不取载荷。
type ManualConsolidationIntake interface {
	IntakeManualConsolidation(context.Context, *http.Request) (ManualConsolidationWork, error)
}

var (
	_ ManualConsolidationIntake = (*OperatorDecisionIntake)(nil)
	_ ManualConsolidationIntake = UnconfiguredIntake{}
)

// manualConsolidationDocument 是一步集包作业的载荷。action 取作业事实登记的词（OPEN_UNIT 等六个），四格专属的只在各自的步上填：
// 填了用不上的一格说明这一步选错了，答载荷不成形，不悄悄丢掉。证据就是所凭的那张单，不另设一格。
type manualConsolidationDocument struct {
	SourceID         string `json:"sourceId"`
	Action           string `json:"action"`
	Unit             string `json:"unit"`
	Asset            string `json:"asset"`
	Member           string `json:"member"`
	Seal             string `json:"seal"`
	Basis            string `json:"basis"`
	PerformedBy      string `json:"performedBy"`
	OriginalDocument string `json:"originalDocument"`
	OccurredAt       string `json:"occurredAt"`
}

func (UnconfiguredIntake) IntakeManualConsolidation(context.Context, *http.Request) (ManualConsolidationWork, error) {
	return nil, ErrAccessChannelNotConfigured
}

// IntakeManualConsolidation 先认证、后解载荷：没有这一种决定的人看不到载荷校验的结果。
func (intake *OperatorDecisionIntake) IntakeManualConsolidation(ctx context.Context, request *http.Request) (ManualConsolidationWork, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionManualConsolidationEntry)
	if err != nil {
		return nil, err
	}
	var document manualConsolidationDocument
	if err := decodeClosedDocument(request, &document); err != nil {
		return nil, err
	}
	return manualConsolidationWork(operator, document)
}

func manualConsolidationWork(operator OperatorIdentity, document manualConsolidationDocument) (ManualConsolidationWork, error) {
	malformed := func(field string, err error) (ManualConsolidationWork, error) {
		return nil, fmt.Errorf("%w: %s: %v", ErrMalformedRequest, field, err)
	}
	if err := boundedSourceID(document.SourceID); err != nil {
		return nil, err
	}
	if err := document.cellsFitAction(); err != nil {
		return nil, err
	}
	occurredAt, err := time.Parse(time.RFC3339, document.OccurredAt)
	if err != nil {
		return malformed("occurredAt", err)
	}
	unit, err := domain.NewConsolidationUnitID(document.Unit)
	if err != nil {
		return malformed("unit", err)
	}
	// 单元号连同租户号做封装快照意图的分区键，越过框架上限的单元开得了、封不上，所以六步都在门口挡。
	if limit := min(eventing.MaxSubjectLength, eventing.MaxPartitionKeyLength-len(operator.Tenant.String())-len("/")); len(document.Unit) > limit {
		return nil, fmt.Errorf("%w: unit exceeds %d bytes", ErrMalformedRequest, limit)
	}
	performedBy, err := domain.NewPerformingPartyReference(document.PerformedBy)
	if err != nil {
		return malformed("performedBy", err)
	}
	entry, err := domain.NewManualWorkEntry(operator.Operator, document.OriginalDocument)
	if err != nil {
		return malformed("originalDocument", err)
	}
	evidence, err := domain.NewExecutionEvidenceReference(entry.OriginalDocument())
	if err != nil {
		return malformed("originalDocument", err)
	}
	source, err := domain.NewWorkFactSource(document.SourceID, performedBy, evidence, occurredAt)
	if err != nil {
		return malformed("source", err)
	}
	tenant := operator.Tenant

	switch document.Action {
	case domain.OpenUnitAction.String():
		asset, err := domain.NewCarrierAssetReference(document.Asset)
		if err != nil {
			return malformed("asset", err)
		}
		return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
			return handler.Open(ctx, application.OpenUnitCommand{TenantID: tenant, Unit: unit, Asset: asset, Source: source, Entry: entry})
		}, nil
	case domain.AddMemberAction.String(), domain.RemoveMemberAction.String():
		member, err := domain.NewHandlingUnitID(document.Member)
		if err != nil {
			return malformed("member", err)
		}
		if document.Action == domain.RemoveMemberAction.String() {
			return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
				return handler.RemoveMember(ctx, application.RemoveMemberCommand{TenantID: tenant, Unit: unit, Member: member, Source: source, Entry: entry})
			}, nil
		}
		return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
			return handler.AddMember(ctx, application.AddMemberCommand{TenantID: tenant, Unit: unit, Member: member, Source: source, Entry: entry})
		}, nil
	case domain.SealUnitAction.String():
		seal, err := domain.NewSealReference(document.Seal)
		if err != nil {
			return malformed("seal", err)
		}
		basis, err := domain.NewWorkBasisReference(document.Basis)
		if err != nil {
			return malformed("basis", err)
		}
		return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
			return handler.Seal(ctx, application.SealUnitCommand{TenantID: tenant, Unit: unit, Seal: seal, Basis: basis, Source: source, Entry: entry})
		}, nil
	case domain.UnsealUnitAction.String():
		basis, err := domain.NewWorkBasisReference(document.Basis)
		if err != nil {
			return malformed("basis", err)
		}
		return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
			return handler.Unseal(ctx, application.UnsealUnitCommand{TenantID: tenant, Unit: unit, Basis: basis, Source: source, Entry: entry})
		}, nil
	case domain.CloseUnitAction.String():
		command := application.CloseUnitCommand{TenantID: tenant, Unit: unit, Source: source, Entry: entry}
		// 处置依据只在里面还有货时才要；还有没有货是单元此刻的事，由领域判。
		if document.Basis != "" {
			disposition, err := domain.NewWorkBasisReference(document.Basis)
			if err != nil {
				return malformed("basis", err)
			}
			command.Disposition = disposition
		}
		return func(ctx context.Context, handler ConsolidationHandler) (application.ConsolidationResult, error) {
			return handler.Close(ctx, command)
		}, nil
	default:
		return nil, fmt.Errorf("%w: action %q is not a consolidation action", ErrMalformedRequest, document.Action)
	}
}

// consolidationActionCells 是每一步用得上的专属格；别的步上填了它们就是选错了步。
var consolidationActionCells = map[string]map[string]bool{
	domain.OpenUnitAction.String():     {"asset": true},
	domain.AddMemberAction.String():    {"member": true},
	domain.RemoveMemberAction.String(): {"member": true},
	domain.SealUnitAction.String():     {"seal": true, "basis": true},
	domain.UnsealUnitAction.String():   {"basis": true},
	domain.CloseUnitAction.String():    {"basis": true},
}

func (document manualConsolidationDocument) cellsFitAction() error {
	allowed, known := consolidationActionCells[document.Action]
	if !known {
		return fmt.Errorf("%w: action %q is not a consolidation action", ErrMalformedRequest, document.Action)
	}
	for _, cell := range []struct{ name, value string }{
		{"asset", document.Asset}, {"member", document.Member}, {"seal", document.Seal}, {"basis", document.Basis},
	} {
		if cell.value != "" && !allowed[cell.name] {
			return fmt.Errorf("%w: %s does not belong to %s", ErrMalformedRequest, cell.name, document.Action)
		}
	}
	for _, value := range []string{document.Unit, document.Asset, document.Member, document.Seal, document.Basis, document.PerformedBy, document.OriginalDocument} {
		if strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return fmt.Errorf("%w: a cell carries a control character", ErrMalformedRequest)
		}
	}
	return nil
}

// NewManualConsolidationEndpoint 交回手工登记集包口（`/node-operations/manual-consolidation-work`）。新形成一条作业事实答 201；已有
// 结果与没办成的各格都是形成了的答案，答 200 带 outcome。本方册读写失败答 5xx，册上什么都没留，再按一次即可。
func NewManualConsolidationEndpoint(intake ManualConsolidationIntake, handler ConsolidationHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		work, err := intake.IntakeManualConsolidation(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := work(request.Context(), handler)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeConsolidationOutcome(response, result)
	})
}

// consolidationWorkResponse 是本口的封闭响应形状。unit 三格是办完以后那只单元的现状，答不出单元的几格（单元不在册、来源冲突、未
// 受理）整组缺席；elsewhere 只在货装在别的单元里时出现，lineage 只在会套成圈时出现，notBefore 只在登得比前一步早时出现，都是人据以
// 改正的那一样。directionalBasis 只随移入出现，说的是落册时那一份，不挡移入。
type consolidationWorkResponse struct {
	Outcome          string                 `json:"outcome"`
	Unit             *consolidationWorkUnit `json:"unit,omitempty"`
	Elsewhere        string                 `json:"elsewhere,omitempty"`
	Lineage          []string               `json:"lineage,omitempty"`
	NotBefore        string                 `json:"notBefore,omitempty"`
	DirectionalBasis *directionalBasisBody  `json:"directionalBasis,omitempty"`
}

type consolidationWorkUnit struct {
	UnitID      string `json:"unitId"`
	Phase       string `json:"phase"`
	MemberCount int    `json:"memberCount"`
}

func writeConsolidationOutcome(response http.ResponseWriter, result application.ConsolidationResult) {
	outcome := result.Outcome()
	if outcome.String() == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := consolidationWorkResponse{Outcome: outcome.String(), Elsewhere: result.Elsewhere().String(), DirectionalBasis: directionalBasisBodyOf(result.DirectionalBasis())}
	if unit, present := result.Unit(); present {
		phase := domain.ConsolidationPhaseOpen
		switch {
		case unit.Closed():
			phase = domain.ConsolidationPhaseClosed
		case unit.Sealed():
			phase = domain.ConsolidationPhaseSealed
		}
		body.Unit = &consolidationWorkUnit{UnitID: unit.ID().String(), Phase: phase, MemberCount: len(unit.Members())}
	}
	for _, unit := range result.Lineage() {
		body.Lineage = append(body.Lineage, unit.String())
	}
	if at := result.NotBefore(); !at.IsZero() {
		body.NotBefore = at.UTC().Format(time.RFC3339Nano)
	}
	status := http.StatusOK
	switch outcome {
	case application.UnitOpened, application.MemberAdded, application.MemberRemoved,
		application.UnitSealedRecorded, application.UnitUnsealed, application.UnitClosedRecorded:
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
