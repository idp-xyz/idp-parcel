// Package customscompliance 把 network-routing 的候选投影接到 customs-compliance 的
// 关务适用性判断口（票 routing-first-cut/12，ADR-0148 决定三）。位置由 ADR-0025 定死：
// 只有消费侧的 adapters/<provider>/ 可以导入提供方上下文——口岸与申报路径过不过关务边
// 界是提供方说的，这里只把投影翻译过去、把答案翻译回来，不自行判一格。
package customscompliance

import (
	"context"
	"errors"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// errUntranslatable 说提供方交回了本桥认不出的形状（答案缺格、三格与负载对不上、候选
// 对不齐）：逐格分派不留兜底，认不出就上抛，不折成一个像样的硬约束（ADR-0031）。
var errUntranslatable = errors.New("network routing: untranslatable customs applicability answer")

// ErrCustomsCatalogUnreadable 说 CC 读不到口岸与申报路径目录。CC 把它答成状态未知（分诊裁定
// 三把「依赖读不到」收进 CC 的答案代数），到本上下文却是依赖调不通：
// nrports.CustomsApplicabilitySource 只许它走 error，由应用层据以形成答复——经可达性视图是
// `未形成判断`，经初始路由视图是`未决`；译成缺口，一次目录故障就进了`资料不足`统计
// （nrdomain.EvidenceGap）。
var ErrCustomsCatalogUnreadable = errors.New("network routing: customs applicability: the customs port and path catalog is unreadable")

// Judge 是 customs-compliance 判断服务的窄面：按（租户，时点，候选投影）逐条作答，答案
// 词形与出处都在提供方 domain 上。装配时把 CC 的应用处理器直接接进来。
type Judge interface {
	Handle(
		ctx context.Context,
		query ccports.CustomsApplicabilityQuery,
	) ([]ccdomain.CustomsApplicabilityJudgment, error)
}

// CustomsApplicabilityAssessor 实现 nrports.CustomsApplicabilitySource：翻译投影、逐候
// 选译回硬约束事实与出处。
type CustomsApplicabilityAssessor struct {
	judge Judge
}

func NewCustomsApplicabilityAssessor(judge Judge) (*CustomsApplicabilityAssessor, error) {
	if judge == nil {
		return nil, fmt.Errorf("network routing: customs applicability: judge is nil")
	}
	return &CustomsApplicabilityAssessor{judge: judge}, nil
}

var _ nrports.CustomsApplicabilitySource = (*CustomsApplicabilityAssessor)(nil)

// AssessCustomsApplicability 的映射口径（routing-first-cut/12 分诊裁定三轮次四落定）：
// 可用 → 满足；不可用 → 适用限制，限制引用指回判断标识与理由（原因链上指得回来源，
// 「已解除」才核对得了）；状态未知 → 逐类缺口与再次判断条件，唯独目录读不到整份交回
// ErrCustomsCatalogUnreadable。出处逐候选带回——判断标识加目录版本引用，随判断记录留痕。
func (assessor *CustomsApplicabilityAssessor) AssessCustomsApplicability(
	ctx context.Context,
	query nrports.CustomsApplicabilityQuery,
) (nrports.CustomsApplicabilityAssessment, error) {
	none := nrports.CustomsApplicabilityAssessment{}
	if len(query.Candidates) == 0 {
		return none, nil
	}

	tenant, err := ccdomain.NewTenantID(query.Tenant.String())
	if err != nil {
		return none, fmt.Errorf("translate customs query: %w", err)
	}
	ccQuery := ccports.CustomsApplicabilityQuery{
		Tenant:     tenant,
		AsOf:       query.AsOf,
		Candidates: make([]ccports.CustomsApplicabilityCandidate, 0, len(query.Candidates)),
	}
	for _, candidate := range query.Candidates {
		reference, err := ccdomain.NewRouteCandidateReference(candidate.Candidate.String())
		if err != nil {
			return none, fmt.Errorf("translate customs query: %w", err)
		}
		ccQuery.Candidates = append(ccQuery.Candidates, ccports.CustomsApplicabilityCandidate{
			Candidate:      reference,
			Origin:         candidate.Origin,
			HasOrigin:      candidate.HasOrigin,
			Destination:    candidate.Destination,
			HasDestination: candidate.HasDestination,
		})
	}

	judgments, err := assessor.judge.Handle(ctx, ccQuery)
	if err != nil {
		return none, fmt.Errorf("assess customs applicability: %w", err)
	}
	if len(judgments) != len(query.Candidates) {
		return none, fmt.Errorf("%w: %d candidates asked, %d judgments returned",
			errUntranslatable, len(query.Candidates), len(judgments))
	}
	byCandidate := make(map[string]ccdomain.CustomsApplicabilityJudgment, len(judgments))
	for _, judgment := range judgments {
		byCandidate[judgment.Candidate().String()] = judgment
	}

	findings := make([]nrdomain.HardConstraintFinding, 0, len(query.Candidates))
	citations := make([]nrdomain.CustomsApplicabilityCitation, 0, len(query.Candidates))
	for _, candidate := range query.Candidates {
		judgment, ok := byCandidate[candidate.Candidate.String()]
		if !ok {
			return none, fmt.Errorf("%w: no answer for candidate %s", errUntranslatable, candidate.Candidate)
		}
		finding, citation, err := translate(candidate.Candidate, judgment)
		if err != nil {
			return none, err
		}
		findings = append(findings, finding)
		citations = append(citations, citation)
	}
	return nrports.CustomsApplicabilityAssessment{Findings: findings, Citations: citations}, nil
}

// translate 把一份 CC 作答译成一条硬约束事实加一条出处。
func translate(
	candidate nrdomain.CandidateID,
	judgment ccdomain.CustomsApplicabilityJudgment,
) (nrdomain.HardConstraintFinding, nrdomain.CustomsApplicabilityCitation, error) {
	cite := func() (nrdomain.CustomsApplicabilityCitation, error) {
		return nrdomain.NewCustomsApplicabilityCitation(nrdomain.CustomsApplicabilityCitationSpec{
			Candidate: candidate,
			Judgment:  judgment.JudgmentID(),
			Versions:  judgment.Versions(),
		})
	}
	var finding nrdomain.HardConstraintFinding
	switch judgment.Outcome() {
	case ccdomain.CustomsAvailable:
		var err error
		finding, err = nrdomain.NewHardConstraintFinding(nrdomain.HardConstraintFindingSpec{
			Candidate: candidate,
			Outcome:   nrdomain.ConstraintSatisfied,
		})
		if err != nil {
			return finding, nrdomain.CustomsApplicabilityCitation{}, err
		}
	case ccdomain.CustomsUnavailable:
		restriction, err := nrdomain.NewRestrictionReference("CUSTOMS_APPLICABILITY/" +
			judgment.JudgmentID() + "/" + judgment.UnavailableReason().String())
		if err != nil {
			return finding, nrdomain.CustomsApplicabilityCitation{}, err
		}
		finding, err = nrdomain.NewHardConstraintFinding(nrdomain.HardConstraintFindingSpec{
			Candidate:   candidate,
			Outcome:     nrdomain.RestrictionApplies,
			Restriction: restriction,
		})
		if err != nil {
			return finding, nrdomain.CustomsApplicabilityCitation{}, err
		}
	case ccdomain.CustomsStatusUnknown:
		missing, reassess, awaitsRegistration, err := unknownGap(judgment)
		if err != nil {
			return finding, nrdomain.CustomsApplicabilityCitation{}, err
		}
		finding, err = nrdomain.NewHardConstraintFinding(nrdomain.HardConstraintFindingSpec{
			Candidate: candidate,
			Outcome:   nrdomain.ConstraintStatusUnknown,
			Missing:   missing,
			Reassess:  reassess,

			AwaitsRegistration: awaitsRegistration,
		})
		if err != nil {
			return finding, nrdomain.CustomsApplicabilityCitation{}, err
		}
	default:
		return finding, nrdomain.CustomsApplicabilityCitation{},
			fmt.Errorf("%w: outcome %d", errUntranslatable, judgment.Outcome())
	}
	citation, err := cite()
	if err != nil {
		return finding, nrdomain.CustomsApplicabilityCitation{}, err
	}
	return finding, citation, nil
}

// unknownGap 把状态未知译成缺口与再次判断条件：同类缺口同一对词，缺国家码再指名哪一
// 端，缺口岸或口岸国家的指名哪个口岸，目录只空一个方向的指名方向——缺口点名要补的那一格，
// 重判条件点名换了什么再判。第三个返回值答这一格是不是等租户登记：缺国家码向客户要，其余都
// 是租户自己的关务目录没登齐。目录读不到没有缺口可译：缺口要指名一份业务证据，而那里缺的是
// 一个调得通的依赖。
func unknownGap(
	judgment ccdomain.CustomsApplicabilityJudgment,
) (nrdomain.EvidenceGapReference, nrdomain.ReassessmentCondition, bool, error) {
	missing, reassess, awaitsRegistration := "", "", true
	switch judgment.UnknownReason() {
	case ccdomain.EndpointCountryMissing:
		side, ok := judgment.EndpointSide()
		if !ok {
			return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, false, errUntranslatable
		}
		missing, reassess = "CUSTOMS_ENDPOINT_COUNTRY_MISSING/"+side.String(), "CUSTOMS_ENDPOINT_COUNTRY_SUPPLEMENTED"
		awaitsRegistration = false
	case ccdomain.CatalogEmpty:
		missing, reassess = "CUSTOMS_PORT_PATH_CATALOG_EMPTY", "CUSTOMS_PORT_PATH_CATALOG_REGISTERED"
		if direction, ok := judgment.EmptyDirection(); ok {
			missing += "/" + direction.String()
		}
	case ccdomain.PortNotRegistered, ccdomain.PortCountryMissing:
		port, ok := judgment.UnregisteredPort()
		if !ok {
			return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, false, errUntranslatable
		}
		missing, reassess = "CUSTOMS_PORT_COUNTRY_MISSING/"+port.String(), "CUSTOMS_PORT_COUNTRY_REGISTERED"
		if judgment.UnknownReason() == ccdomain.PortNotRegistered {
			missing, reassess = "CUSTOMS_PORT_MISSING/"+port.String(), "CUSTOMS_PORT_REGISTERED"
		}
	case ccdomain.CatalogUnreadable:
		return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, false,
			fmt.Errorf("%w: candidate %s", ErrCustomsCatalogUnreadable, judgment.Candidate())
	default:
		return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, false,
			fmt.Errorf("%w: unknown reason %d", errUntranslatable, judgment.UnknownReason())
	}
	gap, condition, err := gapPair(missing, reassess)
	return gap, condition, awaitsRegistration, err
}

func gapPair(
	missing, reassess string,
) (nrdomain.EvidenceGapReference, nrdomain.ReassessmentCondition, error) {
	gap, err := nrdomain.NewEvidenceGapReference(missing)
	if err != nil {
		return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, err
	}
	condition, err := nrdomain.NewReassessmentCondition(reassess)
	if err != nil {
		return nrdomain.EvidenceGapReference{}, nrdomain.ReassessmentCondition{}, err
	}
	return gap, condition, nil
}
