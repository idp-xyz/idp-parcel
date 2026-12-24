package domain

import (
	"errors"
	"fmt"
	"time"
)

var (
	ErrInvalidAuthorityGrant       = errors.New("party commercial: invalid authority grant")
	ErrInvalidAuthorizationRequest = errors.New("party commercial: invalid authorization request")
	ErrNotAuthorized               = errors.New("party commercial: no effective grant authorizes this request")
	// ErrAuthorityRulesNotConfigured 说的是这个范围在这个时刻一条已生效的授权规则都没有，
	// 因此本上下文还答不了「许不许」。它与 ErrNotAuthorized 的恢复动作相反：前者要租户先把
	// `PAR-COM-14` 的授权规则登记上，后者是权威已经答过的业务拒绝，再登记也不会变。
	//
	// 首发尤其要紧：没有租户就没有任何授权规则，每一次请求都落在这一格上。压成`不允许`，
	// 等于把一个尚未配置的产品说成「你无权这么做」。
	ErrAuthorityRulesNotConfigured = errors.New("party commercial: no authorization rule is configured for this scope at this time")
	// ErrAuthorizationRequesterRequired 拦的是一次没带请求方的资料修订请求。资料修订的实际决定方
	// 只能从请求方解出（客户自己 / 代录时经委派解出委派方），不带请求方就答不了 UC-PS-002 要求的
	// 「实际决定方」——既有两格动作没有这条要求，所以只有资料修订在构造时就拒。
	ErrAuthorizationRequesterRequired = errors.New("party commercial: a source data amendment request must name its requester")
	// ErrDelegationAbsent 是 ErrNotAuthorized 的一个具名分格：授权规则在场、运营角色代客户请求，而该客户
	// 的合同没有把这一决定委派给它持的等级。它 Is ErrNotAuthorized——恢复动作同在业务侧（客户在合同里
	// 委派），不是租户去登记规则（ADR-0116 Decision 三，按 ADR-0029 的恢复动作分格）。
	ErrDelegationAbsent = fmt.Errorf("%w: no effective contract delegation hands this decision to the requesting operator role", ErrNotAuthorized)
	// ErrCustomerAccountCannotDecide 是 ErrNotAuthorized 的另一个具名分格：客户账户自己来请求受控关闭或重开。
	// CONTEXT「两者都是运营侧凭授权规则形成的决定，合同委派不参与。」——货主经客户合同或明确授权直接形成这两种决定
	// 的路在规则上不存在（ADR-0275 决定一），于是客户账户即便持有命中 grant 的等级也不能是决定方。它 Is
	// ErrNotAuthorized：恢复动作在业务侧（由授权的运营角色据货主的要求形成决定），不是租户去登记规则。要给货主开
	// 直接形成的路，须另立记录改授权规则，不是改这一道拒绝。
	ErrCustomerAccountCannotDecide = fmt.Errorf("%w: a customer account may only request a controlled closure or reopening; the decision is formed by an authorized operator role", ErrNotAuthorized)
	// ErrAuthorityApplicabilityConflict 说的是折完所挂版本的收尾之后，一个请求在同一刻被多于一条授予允许，或被委派方
	// 不同的多条委派命中（ADR-0261 决定三）。它既不 Is ErrNotAuthorized 也不 Is ErrAuthorityRulesNotConfigured：
	// 权威表过态、也允许了，只是答不出采用哪一版；恢复动作是商业责任方收尾旧版或撤去重复的那一条（ADR-0029 按恢复
	// 动作分格）。压成不允许会把一次换版未收尾说成「你无权」，取首个则让消费方保存一版谁也没选过的规则。
	ErrAuthorityApplicabilityConflict = errors.New("party commercial: more than one effective grant or delegation answers this request")
)

// AuthorityLevel 是商业权限等级，不是人事职级。它是版本化的业务授权：职务名称、
// 组织位置或技术账号都不会带来它，任何参与方角色也不能顶替它。
type AuthorityLevel struct{ requiredValue }

func NewAuthorityLevel(value string) (AuthorityLevel, error) {
	required, err := newRequiredValue("authority level", value)
	return AuthorityLevel{required}, err
}

type StructuredReason struct{ requiredValue }

func NewStructuredReason(value string) (StructuredReason, error) {
	required, err := newRequiredValue("structured reason", value)
	return StructuredReason{required}, err
}

type EvidenceReference struct{ requiredValue }

func NewEvidenceReference(value string) (EvidenceReference, error) {
	required, err := newRequiredValue("evidence reference", value)
	return EvidenceReference{required}, err
}

// AuthorizedAction 是一份授权允许做的事。人工复核与主动拒绝是两个动作，因为获准
// 复核并不等于获准直接拒掉这单业务；接受后客户原始资料的修订是又一个，同一条理由
// 逐字成立——各格互不蕴含、不得互相顶替（CONTEXT Rules，ADR-0116 Decision 一）。
// 受控关闭与重开再各占一格：CONTEXT 把关闭权与重开权分开说（PS「关闭权限可由授权运营
// 角色单独使用；重开必须由同级或更高授权角色形成」），获准关闭不等于获准重开；原词取
// parcel-shipment 的 ContinuedAttemptDecisionKind 同词，两侧一个词。「同级或更高」不由
// 本上下文比较等级——谁可重开由登进 REOPENING 那一格的等级集合承担（CONTEXT Rules，
// 票 party-commercial-context-gaps/13 裁决 ①）。
// 撤回不在集内：一票一格，它归 `PAR-COM-14`「客户及其授权代表」那条线。
// 仓配代办再占一格（ADR-0371）：实际决定方是货主客户账户，合同委派不挂它，与别的动作互不蕴含。
// 授权处置也自占一格（ADR-0132）：付款检查没过、策略交给授权角色时对去向的决定。它的一个去向正是拒绝这一票，所以不能让
// 只授了复核或拒绝的规则顶替。
type AuthorizedAction uint8

const (
	AuthorizedActionInvalid AuthorizedAction = iota
	ManualReviewAction
	ActiveRejectionAction
	SourceDataAmendmentAction
	ControlledClosureAction
	ReopeningAction
	WarehouseFulfillmentAgencyAction
	AuthorizedDispositionAction
)

func (action AuthorizedAction) valid() bool {
	return action >= ManualReviewAction && action <= AuthorizedDispositionAction
}

// decidedByCustomer 回答这个动作的决定权归不归客户。资料修订改的是客户已接受委托的原始资料，
// 决定权在客户：运营角色代录时必须经合同委派解出实际决定方，客户也只能委派自己拥有的决定。
// 人工复核、主动拒绝、授权处置、受控关闭与重开是运营侧凭授权规则自己作的决定，委派不参与。
func (action AuthorizedAction) decidedByCustomer() bool {
	return action == SourceDataAmendmentAction
}

// formedOnlyByOperatorRole 回答这个动作是不是客户账户连「决定方 = 请求方」那一支都走不了的：受控关闭与重开
// 「必须由运营企业责任法人授权的业务角色明确形成」，货主只能提出请求（PS CONTEXT Rules）；授权处置给欠着款的客户定去向，
// 更不能由那个客户自己定。人工复核与主动拒绝
// 虽也是运营侧的决定，但既有解法对客户账户请求方不设这道拒绝，本票不改它们（票 party-commercial-context-gaps/13
// 「既有三格一字不动」）。
func (action AuthorizedAction) formedOnlyByOperatorRole() bool {
	return action == ControlledClosureAction || action == ReopeningAction || action == AuthorizedDispositionAction
}

func (action AuthorizedAction) String() string {
	switch action {
	case ManualReviewAction:
		return "MANUAL_REVIEW"
	case ActiveRejectionAction:
		return "ACTIVE_REJECTION"
	case SourceDataAmendmentAction:
		return "SOURCE_DATA_AMENDMENT"
	case ControlledClosureAction:
		return "CONTROLLED_CLOSURE"
	case ReopeningAction:
		return "REOPENING"
	case WarehouseFulfillmentAgencyAction:
		return "WAREHOUSE_FULFILLMENT_AGENCY"
	case AuthorizedDispositionAction:
		return "AUTHORIZED_DISPOSITION"
	default:
		return ""
	}
}

// AuthorityGrant 是一条版本化授权：在哪个有效区间内，为哪个责任法人和适用范围、
// 以哪个商业权限等级，允许哪个动作。
type AuthorityGrant struct {
	version     CommercialVersion
	action      AuthorizedAction
	legalEntity LegalEntityReference
	level       AuthorityLevel
	scope       CommercialScopeReference
	effective   EffectiveInterval
	// closure 是装载时从版本册折进来的所挂授权规则版本的收尾（NarrowedBy、EndedBy），不是登记时的授予正文。
	closure versionFold
}

func NewAuthorityGrant(
	version CommercialVersion,
	action AuthorizedAction,
	legalEntity LegalEntityReference,
	level AuthorityLevel,
	scope CommercialScopeReference,
	effective EffectiveInterval,
) (AuthorityGrant, error) {
	if version.kind != AuthorizationRuleObject ||
		version.status != CommercialVersionEffective ||
		!action.valid() || !legalEntity.valid() || !level.valid() ||
		!scope.valid() || !effective.valid() {
		return AuthorityGrant{}, ErrInvalidAuthorityGrant
	}
	return AuthorityGrant{
		version:     version,
		action:      action,
		legalEntity: legalEntity,
		level:       level,
		scope:       scope,
		effective:   effective,
	}, nil
}

func (grant AuthorityGrant) Version() CommercialVersion {
	return grant.version
}

func (grant AuthorityGrant) Action() AuthorizedAction {
	return grant.action
}

func (grant AuthorityGrant) Level() AuthorityLevel {
	return grant.level
}

func (grant AuthorityGrant) LegalEntity() LegalEntityReference {
	return grant.legalEntity
}

func (grant AuthorityGrant) Scope() CommercialScopeReference {
	return grant.scope
}

func (grant AuthorityGrant) Effective() EffectiveInterval {
	return grant.effective
}

// NarrowedBy 交回被所挂授权规则版本壳上的区间更正（截止）收窄的同一条授予（ADR-0261 决定一）：判用区间终点取更正
// 终点与授予自身终点中较早的一个。折法见 versionFold，与自带区间的政策正文同一口径。授予册里的区间不改写。
func (grant AuthorityGrant) NarrowedBy(correction ValidityCorrection) (AuthorityGrant, error) {
	if !sameVersionKey(grant.version, correction.tenant, correction.kind, correction.objectID, correction.version) ||
		!correction.corrected.valid() {
		return AuthorityGrant{}, ErrInvalidAuthorityGrant
	}
	grant.closure = grant.closure.narrowedBy(correction)
	return grant, nil
}

// EndedBy 交回所挂授权规则版本已同起点退役的同一条授予：它不参与任何新的裁定（ADR-0261 决定一）。已作出的裁定与消费方
// 随决定保存的授权规则版本引用不在这里，收尾不追溯它们。
func (grant AuthorityGrant) EndedBy(retirement VersionRetirement) (AuthorityGrant, error) {
	if !sameVersionKey(grant.version, retirement.tenant, retirement.kind, retirement.objectID, retirement.version) ||
		retirement.at.IsZero() {
		return AuthorityGrant{}, ErrInvalidAuthorityGrant
	}
	grant.closure = grant.closure.closedWhole()
	return grant, nil
}

// InForceAt 答这条授予在 at 是不是现行规则：落在自身区间内，且没被所挂版本的收尾排除。「这个范围此刻有没有现行规则」
// 与「这条授予允不允许」都按它判——已退役与截止之后的授予两问都不算。
func (grant AuthorityGrant) InForceAt(at time.Time) bool {
	return grant.effective.Contains(at) && !grant.closure.excludes(at)
}

func (grant AuthorityGrant) permits(request AuthorizationRequest) bool {
	return grant.action == request.action &&
		grant.legalEntity == request.legalEntity &&
		grant.level == request.level &&
		grant.scope == request.scope &&
		grant.InForceAt(request.at)
}

// AuthorizationRequest 请求执行一个动作。它有意不携带参与方角色：承运商代理商或
// 渠道服务方即便持有某种关系角色，在这里也一无所得——授权只来自版本化的授权规则。
//
// 请求方不是参与方角色：它是提出请求的**主体引用**（客户账户自己，或代某客户账户的运营
// 角色），只用来解出实际决定方，不带来任何授权（ADR-0116 Decision 三）。
type AuthorizationRequest struct {
	action      AuthorizedAction
	legalEntity LegalEntityReference
	level       AuthorityLevel
	scope       CommercialScopeReference
	reason      StructuredReason
	evidence    EvidenceReference
	at          time.Time
	requester   AuthorizationRequester
}

// NewAuthorizationRequest 要求每个动作都带结构化原因和证据。缺了它们的主动拒绝
// 事后无从辩护，而自由文本理由会让拒绝无法按原因统计。
//
// 它不带请求方，是三步法里保留的旧构造器：parcel-shipment 两只既有适配器的调用点迁到
// NewAuthorizationRequestBy 之后删。经它裁出的授权没有实际决定方；决定权归客户的动作
// 在这里就拒——没有请求方就解不出决定方，而那正是 UC-PS-002 要的那一格。
func NewAuthorizationRequest(
	action AuthorizedAction,
	legalEntity LegalEntityReference,
	level AuthorityLevel,
	scope CommercialScopeReference,
	reason StructuredReason,
	evidence EvidenceReference,
	at time.Time,
) (AuthorizationRequest, error) {
	if action.valid() && action.decidedByCustomer() {
		return AuthorizationRequest{}, ErrAuthorizationRequesterRequired
	}
	return newAuthorizationRequest(AuthorizationRequester{}, action, legalEntity, level, scope, reason, evidence, at)
}

// NewAuthorizationRequestBy 是带请求方的构造器：请求方由谁提出、代谁提出，与原因、证据
// 一样是请求自带的事实，不由裁定方补。
func NewAuthorizationRequestBy(
	requester AuthorizationRequester,
	action AuthorizedAction,
	legalEntity LegalEntityReference,
	level AuthorityLevel,
	scope CommercialScopeReference,
	reason StructuredReason,
	evidence EvidenceReference,
	at time.Time,
) (AuthorizationRequest, error) {
	if !requester.valid() {
		return AuthorizationRequest{}, ErrInvalidAuthorizationRequest
	}
	return newAuthorizationRequest(requester, action, legalEntity, level, scope, reason, evidence, at)
}

func newAuthorizationRequest(
	requester AuthorizationRequester,
	action AuthorizedAction,
	legalEntity LegalEntityReference,
	level AuthorityLevel,
	scope CommercialScopeReference,
	reason StructuredReason,
	evidence EvidenceReference,
	at time.Time,
) (AuthorizationRequest, error) {
	if !action.valid() || !legalEntity.valid() || !level.valid() || !scope.valid() ||
		!reason.valid() || !evidence.valid() || at.IsZero() {
		return AuthorizationRequest{}, ErrInvalidAuthorizationRequest
	}
	return AuthorizationRequest{
		action:      action,
		legalEntity: legalEntity,
		level:       level,
		scope:       scope,
		reason:      reason,
		evidence:    evidence,
		at:          at.UTC(),
		requester:   requester,
	}, nil
}

// Requester 报出提出请求的主体。第二个返回值为 false 即请求经旧构造器形成、没带请求方。
func (request AuthorizationRequest) Requester() (AuthorizationRequester, bool) {
	return request.requester, request.requester.valid()
}

// ResolvesDeciderByDelegation 回答这次请求的实际决定方要不要经合同委派解出：只有运营角色代客户
// 请求决定权归客户的动作才要。编排据此决定装不装载委派——不要的那几格多问一次库没有意义，
// 而要的那一格没有委派读口就答不出来。
func (request AuthorizationRequest) ResolvesDeciderByDelegation() bool {
	return request.requester.kind == OperatorRoleRequester && request.action.decidedByCustomer()
}

func (request AuthorizationRequest) Action() AuthorizedAction {
	return request.action
}

func (request AuthorizationRequest) LegalEntity() LegalEntityReference {
	return request.legalEntity
}

func (request AuthorizationRequest) Level() AuthorityLevel {
	return request.level
}

func (request AuthorizationRequest) Scope() CommercialScopeReference {
	return request.scope
}

func (request AuthorizationRequest) Reason() StructuredReason {
	return request.reason
}

func (request AuthorizationRequest) Evidence() EvidenceReference {
	return request.evidence
}

func (request AuthorizationRequest) At() time.Time {
	return request.at
}

// Authorization 记录某条具体授权允许了某个具体请求，连同请求方给出的原因和证据，以及
// 解出的实际决定方（ADR-0116 Decision 三）。
type Authorization struct {
	action   AuthorizedAction
	grant    AuthorityGrant
	reason   StructuredReason
	evidence EvidenceReference
	at       time.Time
	decider  Decider
}

func (authorization Authorization) Action() AuthorizedAction {
	return authorization.action
}

func (authorization Authorization) GrantVersion() CommercialVersion {
	return authorization.grant.version
}

func (authorization Authorization) Reason() StructuredReason {
	return authorization.reason
}

func (authorization Authorization) Evidence() EvidenceReference {
	return authorization.evidence
}

func (authorization Authorization) At() time.Time {
	return authorization.at
}

// Decider 报出这次裁定的实际决定方。第二个返回值为 false 即请求经旧构造器形成、没带请求方，
// 于是解不出决定方——那只可能发生在既有两格动作上，消费方不读它就与从前无异。
func (authorization Authorization) Decider() (Decider, bool) {
	return authorization.decider, authorization.decider.valid()
}

// Authorize 寻找允许该请求的已生效授权。没有授权就是拒绝，绝不是放行：授权要么显式授予，要么就是没有。
//
// 没通过分成两格，按调用方的恢复动作而不是本上下文观察到的原因（ADR-0029）：这个范围在
// 这个时刻一条现行规则都没有时交回`未配置`，等租户把规则登记上；有规则而本请求不在其内
// 才是业务拒绝。
//
// 判据取**范围加时刻**，不取整份请求。责任法人、权限等级或动作任一不符，都说明权威已经就
// 这个范围表过态、只是没把这一项放进去——那是它给出的答案，不是它还没被问过。反过来，规则
// 全部过期与从未登记同落`未配置`：在请求那个时刻，这个范围都没有一条管得着的规则，两者要做
// 的事同为「让一条现行规则存在」。「现行」按折完所挂版本收尾的授予判（InForceAt）：已退役与截止
// 之后的授予不算（ADR-0261 决定一）。后继版本在同一范围登了接得住的授予时，一次成立的收尾不会把
// `已配置`变成`未配置`；收尾门只看两版的壳，不看后继版本上登没登授予，没登的那一段就答`未配置`。
//
// 命中多于一条授予答 ErrAuthorityApplicabilityConflict（ADR-0261 决定三）：不取首个，不按版本标签、
// 装载顺序或生效时点挑——任何这类规则都是在替租户挑一版，而消费方会把挑出来的那一版当作「所采用的
// 授权规则版本」保存下来。两条是同一授权规则对象换版未收尾，还是不同对象各授一份，同一答法。冲突先于
// 解决定方判：决定三不带例外，即便这次请求无论采用哪一条都会因决定方被拒（委派缺席、客户账户请求关闭或
// 重开），也先答冲突——多条命中本身是一处配置错误，理清之后同一请求照常答拒绝。
//
// 授权命中之后再解实际决定方（ADR-0116 Decision 三）。委派只回答「谁替谁」，顶替不了「许不许」：
// 规则缺席时不看委派照旧`未配置`；规则在场而运营角色代录的决定权归客户的动作没有有效委派，
// 是 ErrDelegationAbsent——它 Is ErrNotAuthorized，因为缺的是客户把决定权交出来，不是租户的规则。
//
// 「谁有权复核」同样走这里，带 ManualReviewAction，不另立一个按范围加时刻的谓词：那种谓词没有
// 主体、没有等级、没有三值，答不了「谁有权」，也不该答「要不要」——后者的单一权威是接单规则
// 正文的 ManualReviewDirective（ADR-0042），两问并格正是它要拦的事（UC-PC-003 第四项裁决）。
func Authorize(
	grants []AuthorityGrant,
	delegations []ContractDelegation,
	request AuthorizationRequest,
) (Authorization, error) {
	configured := false
	var hits []AuthorityGrant
	for _, grant := range grants {
		if grant.scope == request.scope && grant.InForceAt(request.at) {
			configured = true
		}
		if grant.permits(request) {
			hits = append(hits, grant)
		}
	}
	if len(hits) == 0 {
		if !configured {
			return Authorization{}, ErrAuthorityRulesNotConfigured
		}
		return Authorization{}, ErrNotAuthorized
	}
	if len(hits) > 1 {
		return Authorization{}, ErrAuthorityApplicabilityConflict
	}
	decider, err := resolveDecider(delegations, request)
	if err != nil {
		return Authorization{}, err
	}
	return Authorization{
		action:   request.action,
		grant:    hits[0],
		reason:   request.reason,
		evidence: request.evidence,
		at:       request.at,
		decider:  decider,
	}, nil
}

// resolveDecider 按请求方解实际决定方：客户账户自己请求，决定方就是它；运营角色请求它自己
// 拥有的动作（人工复核、主动拒绝、授权处置、受控关闭、重开），决定方就是它；运营角色代客户请求决定权归客户
// 的动作，决定方是把这一决定委派给它所持等级的委派方——没有委派，登录操作人不能顶替。
// 没带请求方（旧构造器）解不出决定方，交回零值，由 Authorization.Decider 报为「未指名」。
//
// 命中多条委派时只看委派方：委派方相同即同一个实际决定方（同一委派方在换版未收尾的两版合同上各声明
// 一次），不算冲突；委派方不同答 ErrAuthorityApplicabilityConflict，不取首个（ADR-0261 决定三）。
//
// 客户账户请求只能由运营角色形成的动作（授权处置、受控关闭、重开）在这里拒，不靠「客户不持等级、命不中 grant」
// 兜——那样理由就落在数据形状上而不在领域里；拒绝放在命中之后，规则缺席时照旧先答未配置。
func resolveDecider(delegations []ContractDelegation, request AuthorizationRequest) (Decider, error) {
	if !request.requester.valid() {
		return Decider{}, nil
	}
	if request.requester.kind == CustomerAccountRequester && request.action.formedOnlyByOperatorRole() {
		return Decider{}, ErrCustomerAccountCannotDecide
	}
	// 仓配代办只接受货主客户账户自己作请求方。运营角色提出时不走合同委派，直接不成立。
	if request.action == WarehouseFulfillmentAgencyAction && request.requester.kind != CustomerAccountRequester {
		return Decider{}, ErrNotAuthorized
	}
	if request.requester.kind == CustomerAccountRequester || !request.action.decidedByCustomer() {
		return request.requester.decider(), nil
	}
	resolved := false
	var decider Decider
	for _, delegation := range delegations {
		if !delegation.resolves(request) {
			continue
		}
		candidate := delegation.delegator.decider()
		if resolved && candidate != decider {
			return Decider{}, ErrAuthorityApplicabilityConflict
		}
		resolved, decider = true, candidate
	}
	if !resolved {
		return Decider{}, ErrDelegationAbsent
	}
	return decider, nil
}
