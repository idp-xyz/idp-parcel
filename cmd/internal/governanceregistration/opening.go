package governanceregistration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// 「开通」把一对准入要求接成放行：先在本租户登准入范围对照（这对要求落到哪个对象范围），再在治理登记册登本产品在同一个对象
// 范围、同一对能力与事实类型上的生产权威区间。两本册属两个上下文，各自一笔：停在半路时答复照实说哪一步已落、哪一步没到，
// 重跑同一份请求从没到的那一步接着做——已在册的对照、已覆盖的区间都答「已在位」，不另登第二行。

// 开通各步的状态词。
const (
	stepLanded         = "LANDED"
	stepAlreadyInPlace = "ALREADY_IN_PLACE"
	stepRefused        = "REFUSED"
	stepNotReached     = "NOT_REACHED"
	stepUndecided      = "UNDECIDED"
)

// OpenAdmission 逐对开通。一对停下不拦下一对：每对的两步各自答。
func (desk *Desk) OpenAdmission(ctx context.Context, request governancehttp.OpeningRequest) ([]governancehttp.OpeningItemAnswer, error) {
	answers := make([]governancehttp.OpeningItemAnswer, 0, len(request.Items))
	for _, item := range request.Items {
		requirement := accessidentity.AdmissionRequirement{
			Capability: strings.TrimSpace(item.Capability),
			FactKind:   strings.TrimSpace(item.FactKind),
		}
		answer := governancehttp.OpeningItemAnswer{
			Capability: requirement.Capability,
			FactKind:   requirement.FactKind,
			Interval:   step(stepNotReached, "", "对照没落，区间这一步没走"),
		}
		answer.Mapping = desk.openMapping(ctx, request, requirement)
		if answer.Mapping.State == stepLanded || answer.Mapping.State == stepAlreadyInPlace {
			answer.Interval = desk.openInterval(ctx, request, requirement)
		}
		answers = append(answers, answer)
	}
	return answers, nil
}

func (desk *Desk) openMapping(
	ctx context.Context,
	request governancehttp.OpeningRequest,
	requirement accessidentity.AdmissionRequirement,
) governancehttp.OpeningStep {
	tenant := request.Requester.Tenant
	recorded, err := desk.mappings.FindAdmissionScopeMappings(ctx, tenant, requirement)
	if err != nil {
		return step(stepUndecided, "", "读不动准入范围对照，重跑同一份即可续办")
	}
	scope, found, err := accessidentity.ResolveAdmissionObjectScope(recorded, request.StartsAt)
	switch {
	case errors.Is(err, accessidentity.ErrConflictingAdmissionScopeMappings):
		return step(stepRefused, "MAPPING_CONFLICT", "这一对在所选时刻有两行对照同时生效，先结束其中一行")
	case err != nil:
		return step(stepUndecided, "", "读不动准入范围对照，重跑同一份即可续办")
	case found && scope != request.ObjectScope:
		return step(stepRefused, "MAPPED_TO_ANOTHER_SCOPE",
			fmt.Sprintf("这一对已对照到对象范围 %s，不是所选的 %s；要换先结束那一行对照", scope, request.ObjectScope))
	case found:
		return step(stepAlreadyInPlace, accessidentity.AdmissionScopeMappingAlreadyRegistered.String(), "对照已在册")
	}

	interval, err := accessidentity.NewEffectiveInterval(request.StartsAt, time.Time{})
	if err != nil {
		return step(stepRefused, "", "生效起点不成立")
	}
	mapping, err := accessidentity.NewAdmissionScopeMapping(tenant, openingMappingID(requirement, request.StartsAt),
		requirement, request.ObjectScope, interval, request.Basis)
	switch {
	case errors.Is(err, accessidentity.ErrAdmissionRequirementUnknown):
		return step(stepRefused, "ADMISSION_REQUIREMENT_UNKNOWN", "没有哪一口问这一对准入要求")
	case err != nil:
		return step(stepRefused, "", "对照缺件：对象范围、生效起点与依据都要给")
	}
	var outcome accessidentity.AdmissionScopeMappingOutcome
	if err := desk.regs.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		var err error
		outcome, err = desk.mappings.RegisterAdmissionScopeMapping(txCtx, mapping)
		return err
	}); err != nil {
		return step(stepUndecided, "", "对照落没落不知道，重跑同一份即可续办")
	}
	switch outcome {
	case accessidentity.AdmissionScopeMappingRecorded:
		return step(stepLanded, outcome.String(), "对照已登")
	case accessidentity.AdmissionScopeMappingAlreadyRegistered:
		return step(stepAlreadyInPlace, outcome.String(), "对照已在册")
	case accessidentity.AdmissionScopeMappingOverlaps:
		return step(stepRefused, outcome.String(), "这一对在所选起点之后已有别的对照生效；先结束那一行，或把起点挪到它结束之后")
	default:
		return step(stepRefused, outcome.String(), "同标识的对照已按另一份内容在册")
	}
}

func (desk *Desk) openInterval(
	ctx context.Context,
	request governancehttp.OpeningRequest,
	requirement accessidentity.AdmissionRequirement,
) governancehttp.OpeningStep {
	if strings.TrimSpace(desk.selfAuthority) == "" {
		return step(stepRefused, "SELF_AUTHORITY_NOT_CONFIGURED", "本产品在治理登记册里的权威串未配置，区间登不了；部署方配上之后重跑即可")
	}
	covered, err := desk.coverage.CoversEach(ctx, []application.AuthorityCoordinates{{
		ObjectScope: request.ObjectScope, Capability: requirement.Capability, FactKind: requirement.FactKind,
	}}, request.StartsAt)
	if err != nil {
		return step(stepUndecided, "", "读不动生产权威区间，重跑同一份即可续办")
	}
	if len(covered) == 1 && covered[0] {
		return step(stepAlreadyInPlace, application.IntervalAlreadyRegistered.String(), "区间已覆盖所选起点")
	}
	raw, err := json.Marshal(authorityIntervalDocument{
		ObjectScope: request.ObjectScope, Capability: requirement.Capability, FactKind: requirement.FactKind,
		Authority: desk.selfAuthority, FromAt: request.StartsAt,
	})
	if err != nil {
		return step(stepUndecided, "", "区间输入没拼成")
	}
	answer := Execute(ctx, domain.ChannelCommandAuthorityInterval, raw, OperatorChannel(request.Requester.Operator), desk.regs)
	switch {
	case answer.Landed && answer.Outcome == application.IntervalRegistered.String():
		return step(stepLanded, answer.Outcome, "区间已登")
	case answer.Landed:
		return step(stepAlreadyInPlace, answer.Outcome, "区间已在册")
	case answer.Verdict == Undecided:
		return step(stepUndecided, "", "区间落没落不知道，重跑同一份即可续办")
	default:
		refused := step(stepRefused, answer.Outcome, answer.Message)
		refused.Conflicts = nonNil(answer.Conflicts)
		return refused
	}
}

// openingMappingID 是开通登的对照标识：同一对要求、同一个起点总是同一个标识，重放答「已在册」。
func openingMappingID(requirement accessidentity.AdmissionRequirement, startsAt time.Time) string {
	return "OPENING/" + requirement.Capability + "/" + requirement.FactKind + "/" + startsAt.UTC().Format("20060102T150405Z")
}

func step(state, outcome, message string) governancehttp.OpeningStep {
	return governancehttp.OpeningStep{State: state, Outcome: outcome, Message: message, Conflicts: []string{}}
}
