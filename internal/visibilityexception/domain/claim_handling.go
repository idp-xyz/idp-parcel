package domain

import (
	"errors"
	"strings"
	"time"
)

// ErrInvalidClaimHandling 说一笔索赔办理记录缺了它那一种动作必备的格，或带了不归它的格。
var ErrInvalidClaimHandling = errors.New("visibility exception: invalid claim handling record")

// ClaimReference 指名一项索赔：批次引用只在租户内唯一，项标识只在批次内唯一，两格合起来才认得出是哪一项。
type ClaimReference struct {
	Batch ClaimBatchReference
	Item  ClaimItemID
}

func (reference ClaimReference) valid() bool {
	return reference.Batch.valid() && reference.Item.valid()
}

// Reference 是这项索赔自己的（批次，项）。
func (claim *ClaimItem) Reference() ClaimReference {
	return ClaimReference{Batch: claim.batch, Item: claim.id}
}

// ClaimDimension 是资格审核核的五件事（CONTEXT「逐项核对」）。
type ClaimDimension uint8

const (
	ClaimDimensionInvalid ClaimDimension = iota
	ClaimContractScopeDimension
	ClaimFilingDeadlineDimension
	ClaimDuplicateDimension
	ClaimMaterialsDimension
	ClaimAuthorizationDimension
)

func (dimension ClaimDimension) String() string {
	switch dimension {
	case ClaimContractScopeDimension:
		return "CONTRACT_SCOPE"
	case ClaimFilingDeadlineDimension:
		return "FILING_DEADLINE"
	case ClaimDuplicateDimension:
		return "DUPLICATE_RELATION"
	case ClaimMaterialsDimension:
		return "MINIMUM_MATERIALS"
	case ClaimAuthorizationDimension:
		return "APPLICANT_AUTHORIZATION"
	default:
		return ""
	}
}

// ParseClaimDimension 按词认出一件核对的事；不认得的词答假。
func ParseClaimDimension(value string) (ClaimDimension, bool) {
	for dimension := ClaimContractScopeDimension; dimension <= ClaimAuthorizationDimension; dimension++ {
		if dimension.String() == value {
			return dimension, true
		}
	}
	return ClaimDimensionInvalid, false
}

// ClaimRuling 是人对一件系统核不了的事作出的裁定，每一个词只属于一件事（Dimension）。合同保不保这种类型没有裁定词：那一件
// 只看登记，登错了改登记。
type ClaimRuling uint8

const (
	ClaimRulingInvalid ClaimRuling = iota
	// 首次索赔期限：规则没登、规则里是系统算不了的词，或起算的那件事还没有记录。
	ClaimFiledWithinDeadline
	ClaimFiledAfterDeadline
	// 重复关系：同一客户、同一包裹、同一类型还有别的在办索赔。
	ClaimNotDuplicate
	ClaimIsDuplicate
	// 最低材料：规则没登该交哪些，或补充期限过了仍不齐。
	ClaimMaterialsSufficient
	ClaimMaterialsNotSupplied
	// 申请人授权：授权名单没登，或存量索赔没带申请人。
	ClaimApplicantVerified
)

func (ruling ClaimRuling) String() string {
	switch ruling {
	case ClaimFiledWithinDeadline:
		return "WITHIN_DEADLINE"
	case ClaimFiledAfterDeadline:
		return "AFTER_DEADLINE"
	case ClaimNotDuplicate:
		return "NOT_DUPLICATE"
	case ClaimIsDuplicate:
		return "DUPLICATE"
	case ClaimMaterialsSufficient:
		return "MATERIALS_SUFFICIENT"
	case ClaimMaterialsNotSupplied:
		return "MATERIALS_NOT_SUPPLIED"
	case ClaimApplicantVerified:
		return "APPLICANT_VERIFIED"
	default:
		return ""
	}
}

// ParseClaimRuling 按词认出裁定；不认得的词答假。
func ParseClaimRuling(value string) (ClaimRuling, bool) {
	for ruling := ClaimFiledWithinDeadline; ruling <= ClaimApplicantVerified; ruling++ {
		if ruling.String() == value {
			return ruling, true
		}
	}
	return ClaimRulingInvalid, false
}

// Dimension 是这一裁定说的是哪一件事。
func (ruling ClaimRuling) Dimension() ClaimDimension {
	switch ruling {
	case ClaimFiledWithinDeadline, ClaimFiledAfterDeadline:
		return ClaimFilingDeadlineDimension
	case ClaimNotDuplicate, ClaimIsDuplicate:
		return ClaimDuplicateDimension
	case ClaimMaterialsSufficient, ClaimMaterialsNotSupplied:
		return ClaimMaterialsDimension
	case ClaimApplicantVerified:
		return ClaimAuthorizationDimension
	default:
		return ClaimDimensionInvalid
	}
}

// Passes 说这一裁定是让这一件事通过，还是据此不予受理。
func (ruling ClaimRuling) Passes() bool {
	switch ruling {
	case ClaimFiledWithinDeadline, ClaimNotDuplicate, ClaimMaterialsSufficient, ClaimApplicantVerified:
		return true
	default:
		return false
	}
}

// ClaimHandlingAction 是一项索赔上由人办的一步。客户自己经接口提交的那一步不在这里：提交事实就在索赔行上。
type ClaimHandlingAction uint8

const (
	ClaimHandlingActionInvalid ClaimHandlingAction = iota
	ClaimRecordedOnBehalf
	ClaimEligibilityScreened
	ClaimDimensionRuled
	ClaimSupplementExtended
	ClaimLiabilityConcluded
	ClaimLiabilityReviewed
	ClaimWithdrawnOnBehalf
)

func (action ClaimHandlingAction) String() string {
	switch action {
	case ClaimRecordedOnBehalf:
		return "RECORDED_ON_BEHALF"
	case ClaimEligibilityScreened:
		return "ELIGIBILITY_SCREENED"
	case ClaimDimensionRuled:
		return "DIMENSION_RULED"
	case ClaimSupplementExtended:
		return "SUPPLEMENT_EXTENDED"
	case ClaimLiabilityConcluded:
		return "LIABILITY_CONCLUDED"
	case ClaimLiabilityReviewed:
		return "LIABILITY_REVIEWED"
	case ClaimWithdrawnOnBehalf:
		return "WITHDRAWN_ON_BEHALF"
	default:
		return ""
	}
}

// ParseClaimHandlingAction 按词认出动作；不认得的词答假。
func ParseClaimHandlingAction(value string) (ClaimHandlingAction, bool) {
	for action := ClaimRecordedOnBehalf; action <= ClaimWithdrawnOnBehalf; action++ {
		if action.String() == value {
			return action, true
		}
	}
	return ClaimHandlingActionInvalid, false
}

// ClaimHandlingRecord 是办理记录的一笔：谁、什么时候、办了哪一步、凭什么。索赔行只留当前状态，从登记到复核每一步的经过在这里，
// 只增不改。
//
//   - Note 是这一步的依据：代录与撤回是所凭原件，裁定与延期是理由，结论与复核是认定依据。审核不带——它的依据就是 Checks。
//   - Screen 只在审核那一步，Checks 是那一次五件事各核出什么。
//   - Ruling 只在裁定那一步；Against 是裁定重复关系时看到的那几项，后来再冒出来的不在这次裁定之内。
//   - Conclusion 只在结论与复核两步。
//   - Deadline 在延期是新的补充截止，在结论是复核截止；RuleVersion 说复核截止照哪一版规则算的，空即由审核方定。
type ClaimHandlingRecord struct {
	Action      ClaimHandlingAction
	Note        string
	Screen      EligibilityScreen
	Checks      []ClaimCheck
	Ruling      ClaimRuling
	Against     []ClaimReference
	Conclusion  LiabilityConclusion
	Deadline    time.Time
	RuleVersion string
	RecordedBy  string
	RecordedAt  time.Time
}

// NewClaimHandlingRecord 核一笔记录的形状：依据与办的人必备，各格只在归它的那一步在场。库里读回也经这里，一次坏写入不会变成
// 一段看起来合法的经过。
func NewClaimHandlingRecord(record ClaimHandlingRecord) (ClaimHandlingRecord, error) {
	record.Note = strings.TrimSpace(record.Note)
	screened := record.Action == ClaimEligibilityScreened
	ruled := record.Action == ClaimDimensionRuled
	judged := record.Action == ClaimLiabilityConcluded || record.Action == ClaimLiabilityReviewed
	dated := record.Action == ClaimSupplementExtended || record.Action == ClaimLiabilityConcluded
	if record.Action.String() == "" || strings.TrimSpace(record.RecordedBy) == "" || record.RecordedAt.IsZero() ||
		(record.Note == "") != screened ||
		record.Screen.valid() != screened || (len(record.Checks) > 0) != screened ||
		(record.Ruling != ClaimRulingInvalid) != ruled ||
		record.Conclusion.valid() != judged ||
		record.Deadline.IsZero() == dated ||
		(record.RuleVersion != "" && record.Action != ClaimLiabilityConcluded) ||
		(len(record.Against) > 0) != (record.Ruling.Dimension() == ClaimDuplicateDimension) {
		return ClaimHandlingRecord{}, ErrInvalidClaimHandling
	}
	for _, other := range record.Against {
		if !other.valid() {
			return ClaimHandlingRecord{}, ErrInvalidClaimHandling
		}
	}
	// 截到微秒：库存 timestamptz 只到微秒，写进去与读回来的同一笔才逐格相等。
	record.RecordedAt = record.RecordedAt.UTC().Truncate(time.Microsecond)
	if !record.Deadline.IsZero() {
		record.Deadline = record.Deadline.UTC()
	}
	return record, nil
}

// Covers 说这次裁定看到过 others 里的每一项；少看一项，裁定就管不到现在的情形。
func (record ClaimHandlingRecord) Covers(others []ClaimReference) bool {
	seen := make(map[ClaimReference]struct{}, len(record.Against))
	for _, other := range record.Against {
		seen[other] = struct{}{}
	}
	for _, other := range others {
		if _, ok := seen[other]; !ok {
			return false
		}
	}
	return true
}

// ClaimCheckOutcome 是一件事核出来的落法。
type ClaimCheckOutcome uint8

const (
	ClaimCheckOutcomeInvalid ClaimCheckOutcome = iota
	ClaimCheckPassed
	// ClaimCheckDenied 据此不予受理。
	ClaimCheckDenied
	ClaimCheckShortOfMaterials
	// ClaimCheckUndecided 系统核不了，等登记补上、等事实到，或由人裁定。
	ClaimCheckUndecided
	// ClaimCheckRefused 只由申请人授权给出：名单在册、这位不在名单里，请求从他手里立不住。
	ClaimCheckRefused
)

func (outcome ClaimCheckOutcome) String() string {
	switch outcome {
	case ClaimCheckPassed:
		return "PASSED"
	case ClaimCheckDenied:
		return "DENIED"
	case ClaimCheckShortOfMaterials:
		return "SHORT_OF_MATERIALS"
	case ClaimCheckUndecided:
		return "UNDECIDED"
	case ClaimCheckRefused:
		return "REFUSED"
	default:
		return ""
	}
}

// ParseClaimCheckOutcome 按词认出核对的落法；不认得的词答假。
func ParseClaimCheckOutcome(value string) (ClaimCheckOutcome, bool) {
	for outcome := ClaimCheckPassed; outcome <= ClaimCheckRefused; outcome++ {
		if outcome.String() == value {
			return outcome, true
		}
	}
	return ClaimCheckOutcomeInvalid, false
}

// ClaimCheck 是五件事里的一件核出什么、凭什么。Finding 是核对的结果词（应用层那一组依据词），其余各格是给人看的来由：照哪一版
// 规则、从哪件事的哪一刻起算、算到哪一刻，该交哪些、缺哪些，还有哪几项同样的索赔在办，以及这一件是不是由人裁定的。
//
// 它随审核那一步的办理记录一起留底：事后看一次不予受理，要能读出当时凭什么，而不是拿今天的规则重算一遍。
type ClaimCheck struct {
	Dimension   ClaimDimension
	Outcome     ClaimCheckOutcome
	Finding     string
	RuleVersion string
	StartEvent  string
	StartedAt   time.Time
	Deadline    time.Time
	Required    []string
	Missing     []string
	Others      []ClaimReference
	RuledBy     string
}

// ClaimStage 是一项索赔走到哪一步、下一步该谁动，由三判与撤回推出来，不另存一格。
type ClaimStage uint8

const (
	ClaimStageInvalid ClaimStage = iota
	// ClaimAwaitsScreening 等我方核资格：刚受理的，或者客户已经把要的材料补齐、等我方回来重核的。
	ClaimAwaitsScreening
	// ClaimAwaitsSupplement 等客户补材料，期限还没到。
	ClaimAwaitsSupplement
	// ClaimSupplementOverdue 补充期限过了：延期、按现有材料往下审，还是不予受理，要我方定。
	ClaimSupplementOverdue
	// ClaimAwaitsConclusion 资格通过，等我方认定责任。
	ClaimAwaitsConclusion
	// ClaimAwaitsCompensation 有了责任结论，等我方核定赔多少；复核把结论改成不成立而先前赔过的，也在这里等人定收不收回。
	ClaimAwaitsCompensation
	ClaimStageConcluded
	ClaimStageIneligible
	ClaimStageWithdrawn
)

func (stage ClaimStage) String() string {
	switch stage {
	case ClaimAwaitsScreening:
		return "AWAITING_SCREEN"
	case ClaimAwaitsSupplement:
		return "AWAITING_SUPPLEMENT"
	case ClaimSupplementOverdue:
		return "SUPPLEMENT_OVERDUE"
	case ClaimAwaitsConclusion:
		return "AWAITING_CONCLUSION"
	case ClaimAwaitsCompensation:
		return "AWAITING_COMPENSATION"
	case ClaimStageConcluded:
		return "CONCLUDED"
	case ClaimStageIneligible:
		return "INELIGIBLE"
	case ClaimStageWithdrawn:
		return "WITHDRAWN"
	default:
		return ""
	}
}

// Stage 答这项索赔此刻走到哪一步，received 是它名下现存的收讫材料。要的材料收齐了就轮到我方重核，不论补充期限过没过——留在「等
// 客户」里没有人会回来看它，等到期限过了又会被当成客户逾期。列表按它筛，落在库里是同一组判据的一段表达式（adapters/postgres 的 claimStageExpression），两处由
// 真库测试逐格对照。
func (claim *ClaimItem) Stage(now time.Time, received []MaterialRequirementReference, compensation ClaimCompensation) ClaimStage {
	_, concluded := claim.Conclusion()
	switch {
	case claim.withdrawn:
		return ClaimStageWithdrawn
	case concluded && claim.awaitsCompensation(compensation):
		return ClaimAwaitsCompensation
	case concluded:
		return ClaimStageConcluded
	case claim.screen == ClaimIneligible:
		return ClaimStageIneligible
	case claim.screen == ClaimEligible:
		return ClaimAwaitsConclusion
	case claim.screen == ClaimAwaitingSupplement && claim.supplement.MissingMaterials.allIn(received):
		return ClaimAwaitsScreening
	case claim.screen == ClaimAwaitingSupplement && claim.supplement.Deadline.After(now):
		return ClaimAwaitsSupplement
	case claim.screen == ClaimAwaitingSupplement:
		return ClaimSupplementOverdue
	default:
		return ClaimAwaitsScreening
	}
}
