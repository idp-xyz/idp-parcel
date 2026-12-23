package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	ErrCommercialVersionNotPublished = errors.New("party commercial: commercial version is not published")
	ErrCommercialVersionConflict     = errors.New("party commercial: commercial version conflicts with the registered content")
)

type RegistrationOutcome uint8

const (
	RegistrationOutcomeInvalid RegistrationOutcome = iota
	RegistrationCreated
	RegistrationReplay
	RegistrationConflict
)

func (outcome RegistrationOutcome) String() string {
	switch outcome {
	case RegistrationCreated:
		return "CREATED"
	case RegistrationReplay:
		return "REPLAY"
	case RegistrationConflict:
		return "CONFLICT"
	default:
		return ""
	}
}

// commercialVersionKey 决定两次登记是否指同一个对象版本。租户算在键内（ADR-0040）：
// 跨租户可以合法共用同一 objectID+version。对象类型也算在键内，因为服务产品与客户合同
// 完全可以合法地共用同一个标识而不是同一个对象。
type commercialVersionKey struct {
	tenant   TenantID
	kind     CommercialObjectKind
	objectID CommercialObjectID
	version  CommercialVersionLabel
}

// CommercialRegistry 是解析据以选择的受控发布集合。它只增不改：新版本与旧版本并存
// 而不是替换它们，已登记版本的内容也绝不被改写。
//
// 商业价格政策与版本分开登记：版本回答「有没有这份价格规则对象」，政策回答「哪个方向
// 绑了哪份定价方案」。计价闭包要的是后者（ADR-0034）。结算政策、服务产品、信用政策同一
// 分工（ADR-0044 / ADR-0050 / ADR-0127）。
//
// 有效性更正另册保存（ADR-0038）：改的是选用区间，不是版本键下的正文。同一版本可有多条
// 更正，按登记顺序只增；选用区间取最后一条。覆盖那一次是缺陷，已随这条纪律修掉。
type CommercialRegistry struct {
	// 提前终止只收窄新采购的选择时间，原版本仍可据历史时点解析。
	supplierEnds map[commercialVersionKey]time.Time
	versions     map[commercialVersionKey]CommercialVersion
	corrections  map[commercialVersionKey][]ValidityCorrection
	// retirements 是同起点退役（ADR-0233）：施加之后 versions 里那一版就是`已退役`，这里留着决定本身，供重放比对。
	retirements        map[commercialVersionKey]VersionRetirement
	policies           []CommercialPricePolicy
	settlementPolicies []SettlementPolicy
	creditPolicies     []CreditPolicy
	products           []ServiceProduct
	// contractAccounts 是客户合同正文指名的货主客户账户，按合同版本键存（ADR-0177 决定二）。只进选法、不进
	// ViewRevision：账户是合同规范化正文的一格，变了合同的内容摘要就变，修订已随版本那一段跟着变。
	contractAccounts map[commercialVersionKey]CustomerAccountID
	// contractProducts 是客户合同正文写明的可用产品，按合同版本键存；没写的不在表里，那份合同不限产品。只进选法、不进
	// ViewRevision，理由与 contractAccounts 相同。
	contractProducts map[commercialVersionKey][]CommercialObjectID
	// rulePackageContracts 是接单规则包正文适用性绑定的客户合同，按规则包版本键存；没绑的不在表里，那一份是产品
	// 默认。contractControls 是客户合同对接受前财务控制的约定，按合同版本键存。两者都只进选法、不进 ViewRevision，
	// 理由与 contractAccounts 相同：它们折在各自那一版的内容摘要里，变了摘要就变。
	rulePackageContracts map[commercialVersionKey]CommercialObjectID
	contractControls     map[commercialVersionKey]contractControl
}

// contractControl 是一版客户合同对接受前财务控制说的话：整份合同不做（合同级声明`不适用`），或按费用范围逐格
// 约定用哪一份策略、哪一格不做。
type contractControl struct {
	notRequired bool
	bindings    map[ChargeScopeReference]FinancialControlBinding
}

func NewCommercialRegistry() *CommercialRegistry {
	return &CommercialRegistry{
		versions:         make(map[commercialVersionKey]CommercialVersion),
		supplierEnds:     make(map[commercialVersionKey]time.Time),
		corrections:      make(map[commercialVersionKey][]ValidityCorrection),
		retirements:      make(map[commercialVersionKey]VersionRetirement),
		contractAccounts: make(map[commercialVersionKey]CustomerAccountID),
		contractProducts: make(map[commercialVersionKey][]CommercialObjectID),

		rulePackageContracts: make(map[commercialVersionKey]CommercialObjectID),
		contractControls:     make(map[commercialVersionKey]contractControl),
	}
}

func versionKeyOf(version CommercialVersion) commercialVersionKey {
	return commercialVersionKey{tenant: version.tenant, kind: version.kind, objectID: version.objectID, version: version.version}
}

// RegisterAcceptanceRulePackageContract 记下一版接单规则包正文适用性绑定的客户合同，供闭包把它放进那份合同的合同层。
// 没绑合同的规则包不调用它：不在表里就是产品默认。
func (registry *CommercialRegistry) RegisterAcceptanceRulePackageContract(version CommercialVersion, contract CommercialObjectID) error {
	if version.kind != AcceptanceRulePackageObject || !contract.valid() {
		return ErrInvalidRulePackageApplicability
	}
	registry.rulePackageContracts[versionKeyOf(version)] = contract
	return nil
}

// RegisterCustomerContractControlBindings 记下一版客户合同正文按费用范围对财务控制的约定，供闭包按委托的费用范围
// 取用哪一份策略。约定表过的是合同正文那同一道门：每格都声明过、同一范围只约定一次。
func (registry *CommercialRegistry) RegisterCustomerContractControlBindings(version CommercialVersion, bindings []FinancialControlBinding) error {
	if version.kind != CustomerContractObject {
		return ErrInvalidCustomerContract
	}
	declared, err := declaredBindingsByScope(bindings)
	if err != nil {
		return err
	}
	key := versionKeyOf(version)
	control := registry.contractControls[key]
	control.bindings = declared
	registry.contractControls[key] = control
	return nil
}

// RegisterCustomerContractWithoutControl 记下一版客户合同声明整份不做接受前财务控制（合同级声明`不适用`）。凭什么
// 不做留在声明上，由结算点读；选法只要知道这一户不必去找控制策略。
func (registry *CommercialRegistry) RegisterCustomerContractWithoutControl(version CommercialVersion) error {
	if version.kind != CustomerContractObject {
		return ErrInvalidCustomerContract
	}
	key := versionKeyOf(version)
	control := registry.contractControls[key]
	control.notRequired = true
	registry.contractControls[key] = control
	return nil
}

// contractWaivesControl 答一版客户合同是不是说了这个费用范围不做接受前财务控制：整份合同不做，或这个范围那一格
// 写着不做。没约定的范围答 false——「合同没说」不是「合同说了不做」。
func (registry *CommercialRegistry) contractWaivesControl(contract CommercialVersion, scope ChargeScopeReference) bool {
	if contract.kind != CustomerContractObject {
		return false
	}
	control := registry.contractControls[versionKeyOf(contract)]
	return control.notRequired || control.bindings[scope].ExplicitlyInapplicable()
}

// contractNamedControls 交回一版客户合同为这个费用范围指名的财务控制策略，与「合同有没有按费用范围约定过」。约定过
// 而没写到这个范围，交回空的一份与 true：没约定的范围不读作允许通过，也不拿别的范围那一份顶上。不给费用范围时
// （键上没有结算三维）交回合同指名过的全部。
func (registry *CommercialRegistry) contractNamedControls(contract CommercialVersion, scope ChargeScopeReference) ([]CommercialObjectID, bool) {
	if contract.kind != CustomerContractObject {
		return nil, false
	}
	bindings := registry.contractControls[versionKeyOf(contract)].bindings
	if scope.valid() {
		policy, applies := bindings[scope].Policy()
		if !applies {
			return nil, len(bindings) > 0
		}
		return []CommercialObjectID{policy}, true
	}
	var named []CommercialObjectID
	for _, binding := range bindings {
		if policy, applies := binding.Policy(); applies {
			named = append(named, policy)
		}
	}
	return named, len(named) > 0
}

// RegisterCustomerContractAccount 记下一版客户合同正文指名的客户账户，供闭包按键上的客户账户收窄客户合同候选。
// 只收这一格而不收整份合同：选法只看归属，约定表与规则包另由正文点读口交出，登记册里放一份不全的合同正文会让人
// 以为它就是那一份。
func (registry *CommercialRegistry) RegisterCustomerContractAccount(version CommercialVersion, account CustomerAccountID) error {
	if version.kind != CustomerContractObject || !account.valid() {
		return ErrInvalidCustomerContract
	}
	registry.contractAccounts[commercialVersionKey{
		tenant: version.tenant, kind: version.kind, objectID: version.objectID, version: version.version,
	}] = account
	return nil
}

// admitsCustomerAccount 答一版客户合同能不能对这一户参选：正文指名了另一个客户账户的落选；正文未登记的照旧参选，
// 与 admitsDeclaredServiceProduct 同一形状（ADR-0153）——壳单独发布的合同没有可比的一格，它的问题由正文点读答，
// 不在选法里折成「不属于任何人」。
func (registry *CommercialRegistry) admitsCustomerAccount(version CommercialVersion, account CustomerAccountID) bool {
	named, registered := registry.contractAccounts[commercialVersionKey{
		tenant: version.tenant, kind: version.kind, objectID: version.objectID, version: version.version,
	}]
	return !registered || named == account
}

// Register 接纳一个已发布版本。同内容重复登记是重放；同版本号携带不同内容是需要商业
// 责任方修正的冲突，绝不是静默覆盖。
func (registry *CommercialRegistry) Register(version CommercialVersion) (RegistrationOutcome, error) {
	if version.status == CommercialVersionStatusInvalid || version.status == CommercialVersionDraft {
		return RegistrationOutcomeInvalid, ErrCommercialVersionNotPublished
	}
	if !version.tenant.valid() {
		return RegistrationOutcomeInvalid, ErrInvalidCommercialVersion
	}

	key := commercialVersionKey{
		tenant:   version.tenant,
		kind:     version.kind,
		objectID: version.objectID,
		version:  version.version,
	}
	existing, found := registry.versions[key]
	if !found {
		registry.versions[key] = version
		return RegistrationCreated, nil
	}
	if sameReleasedContent(existing, version) {
		return RegistrationReplay, nil
	}
	return RegistrationConflict, ErrCommercialVersionConflict
}

// RegisterPricePolicy 接纳一份已构造的商业价格政策。它不代替 Register：政策引用的版本
// 仍须按版本通道进入登记册；这里只把「方向 + 方案绑定」放进计价选用集合。
func (registry *CommercialRegistry) RegisterPricePolicy(policy CommercialPricePolicy) {
	registry.policies = append(registry.policies, policy)
}

// PricePolicies 交回当前已登记的政策切片副本，供解析与测试观察。
func (registry *CommercialRegistry) PricePolicies() []CommercialPricePolicy {
	return append([]CommercialPricePolicy(nil), registry.policies...)
}

// RegisterSettlementPolicy 接纳一份已构造的结算政策（ADR-0044）。与价格政策同一分工：
// 版本回答「有没有这份结算政策对象」，政策回答「哪个精确范围适用哪种方式」。解析采用
// 要的是后者，光有版本产不出方式与范围。
func (registry *CommercialRegistry) RegisterSettlementPolicy(policy SettlementPolicy) {
	registry.settlementPolicies = append(registry.settlementPolicies, policy)
}

// SettlementPolicies 交回当前已登记的结算政策切片副本，供解析与测试观察。
func (registry *CommercialRegistry) SettlementPolicies() []SettlementPolicy {
	return append([]SettlementPolicy(nil), registry.settlementPolicies...)
}

// RegisterCreditPolicy 接纳一份已构造的信用政策正文（ADR-0127）。与结算政策同一分工：
// 版本回答「有没有这份信用政策对象」，正文回答「为哪个法人、等级、费用类型授权多少额度」。
// 解析采用要的是后者，光有版本产不出额度——而缺政策既不是无限信用也不是零额度。
func (registry *CommercialRegistry) RegisterCreditPolicy(policy CreditPolicy) {
	registry.creditPolicies = append(registry.creditPolicies, policy)
}

// CreditPolicies 交回当前已登记的信用政策切片副本，供解析与测试观察。
func (registry *CommercialRegistry) CreditPolicies() []CreditPolicy {
	return append([]CreditPolicy(nil), registry.creditPolicies...)
}

// RegisterServiceProduct 接纳一份已构造的服务产品（ADR-0050）。与价格/结算政策同一
// 分工：版本回答「有没有这份产品对象」，产品回答「它是哪种服务形态」。解析采用要的
// 是后者；光有版本产不出形态，但缺席不使解析退化（ADR-0050 第四条）。
func (registry *CommercialRegistry) RegisterServiceProduct(product ServiceProduct) {
	registry.products = append(registry.products, product)
}

// ServiceProducts 交回当前已登记的服务产品切片副本，供解析与测试观察。
func (registry *CommercialRegistry) ServiceProducts() []ServiceProduct {
	return append([]ServiceProduct(nil), registry.products...)
}

// serviceProductOf 按已采用版本的身份取回登记的产品。比对象标识，不比重放整份版本
// 值：生命周期位置不算身份，生效后的同一份发布仍应对上同一形态。
func (registry *CommercialRegistry) serviceProductOf(version CommercialVersion) (ServiceProduct, bool) {
	if registry == nil {
		return ServiceProduct{}, false
	}
	for _, product := range registry.products {
		registered := product.version
		if registered.tenant == version.tenant &&
			registered.kind == version.kind &&
			registered.objectID == version.objectID &&
			registered.version == version.version {
			return product, true
		}
	}
	return ServiceProduct{}, false
}

// sameReleasedContent 比较一次发布固定了什么。生命周期位置刻意不算在内：一个后来生效
// 或已退役的版本仍是同一次发布，重新登记它不该被读成内容冲突。
func sameReleasedContent(left, right CommercialVersion) bool {
	leftEnd, leftBounded := left.effective.EndsAt()
	rightEnd, rightBounded := right.effective.EndsAt()
	return left.contentDigest == right.contentDigest &&
		left.scope == right.scope &&
		left.effective.StartsAt().Equal(right.effective.StartsAt()) &&
		leftBounded == rightBounded &&
		(!leftBounded || leftEnd.Equal(rightEnd)) &&
		sameDeclaredReferences(left, right) &&
		left.approval.reference == right.approval.reference &&
		left.approval.source == right.approval.source &&
		left.approval.approvedAt.Equal(right.approval.approvedAt)
}

// sameDeclaredReferences 让指名引用参与「是不是同一次发布」的判定。少了它，同一版本号改
// 挂另一个规则包会被读成重放而静默通过，而那正是一次需要商业责任方修正的内容冲突。
func sameDeclaredReferences(left, right CommercialVersion) bool {
	if len(left.references) != len(right.references) {
		return false
	}
	for index, reference := range left.references {
		if reference != right.references[index] {
			return false
		}
	}
	return true
}

func (registry *CommercialRegistry) Lookup(
	tenant TenantID,
	kind CommercialObjectKind,
	objectID CommercialObjectID,
	version CommercialVersionLabel,
) (CommercialVersion, bool) {
	found, exists := registry.versions[commercialVersionKey{
		tenant: tenant, kind: kind, objectID: objectID, version: version,
	}]
	return found, exists
}

func (registry *CommercialRegistry) Count() int {
	return len(registry.versions)
}

// RegisterValidityCorrection 接纳一条区间更正。原版本必须已在册；原键下正文与原区间
// 不被改写。同更正重放不推进视图；不同内容的新更正追加到该版本的更正序列末尾，
// ViewRevision 必变（ADR-0038）。「更正一条更正」合法，覆盖是缺陷。
func (registry *CommercialRegistry) RegisterValidityCorrection(
	correction ValidityCorrection,
) (AuthorityViewRevision, error) {
	if registry == nil {
		return AuthorityViewRevision{}, ErrValidityCorrectionInvalid
	}
	key := commercialVersionKey{
		tenant:   correction.tenant,
		kind:     correction.kind,
		objectID: correction.objectID,
		version:  correction.version,
	}
	existing, found := registry.versions[key]
	if !found {
		return AuthorityViewRevision{}, ErrCommercialVersionNotPublished
	}
	for _, prior := range registry.corrections[key] {
		if sameValidityCorrection(prior, correction) {
			return registry.ViewRevision(existing.tenant, existing.scope), nil
		}
	}
	registry.corrections[key] = append(registry.corrections[key], correction)
	return registry.ViewRevision(existing.tenant, existing.scope), nil
}

// ValidityCorrectionOf 取回指向某对象版本的选用更正（若有）：登记顺序上的最后一条。
func (registry *CommercialRegistry) ValidityCorrectionOf(
	tenant TenantID,
	kind CommercialObjectKind,
	objectID CommercialObjectID,
	version CommercialVersionLabel,
) (ValidityCorrection, bool) {
	if registry == nil {
		return ValidityCorrection{}, false
	}
	found := registry.corrections[commercialVersionKey{
		tenant: tenant, kind: kind, objectID: objectID, version: version,
	}]
	if len(found) == 0 {
		return ValidityCorrection{}, false
	}
	return found[len(found)-1], true
}

// EffectiveVersionsAt 交回本册里指定租户、范围、类别的版本中，在 at 这一刻已生效的全部（状态是已生效，且选用区间含 at；
// 区间更正照解析选用的折法）。它不选唯一：解析要的唯一性由 Resolve 判，这里给的是「这一刻有哪几版在管事」，供消费方按正文里
// 某一族声明在不在来收窄（取消授权目录就是这一族，ADR-0313）。顺序按登记顺序无保证，调用方不依赖。
func (registry *CommercialRegistry) EffectiveVersionsAt(
	tenant TenantID,
	scope CommercialScopeReference,
	kind CommercialObjectKind,
	at time.Time,
) []CommercialVersion {
	if registry == nil || at.IsZero() {
		return nil
	}
	var effective []CommercialVersion
	for _, version := range registry.versions {
		if version.tenant != tenant || version.kind != kind || version.scope != scope ||
			version.status != CommercialVersionEffective || !registry.selectionInterval(version).Contains(at) {
			continue
		}
		effective = append(effective, version)
	}
	return effective
}

// selectionInterval 是解析选用时看到的有效区间：有更正则用登记顺序上最后一条的
// 更正后区间，否则用版本原区间。
func (registry *CommercialRegistry) selectionInterval(version CommercialVersion) EffectiveInterval {
	if registry == nil {
		return version.effective
	}
	key := commercialVersionKey{
		tenant: version.tenant, kind: version.kind, objectID: version.objectID, version: version.version,
	}
	interval := version.effective
	if list := registry.corrections[key]; len(list) > 0 {
		interval = list[len(list)-1].corrected
	}
	if end, ok := registry.supplierEnds[key]; ok && (interval.endsAt.IsZero() || end.Before(interval.endsAt)) {
		interval.endsAt = end
	}
	return interval
}

// bodyExcludedAt 答自带区间的正文（价格、结算、信用政策）选候选时，版本壳上的收尾有没有把 at 排除在这一版之外：壳已不在
// `已生效`（如同起点退役，ADR-0233），或 at 不早于壳上最新一条区间更正的终点（折法见 versionFold）。正文按自己的区间
// 参选，壳上的收尾只收窄它。
//
// 壳仍生效又没更正时不排除：正文自带的区间照旧是唯一判据，不拿壳上的原区间去收窄它——两者从未被要求相等，今天按
// 正文区间选中的版本不能因为多了这一道而落选。
func (registry *CommercialRegistry) bodyExcludedAt(version CommercialVersion, at time.Time) bool {
	if registry == nil {
		return false
	}
	key := keyOf(version)
	fold := versionFold{}
	if registered, found := registry.versions[key]; found && registered.status != CommercialVersionEffective {
		fold = fold.closedWhole()
	}
	if end, cut := registry.correctionEndOf(key); cut {
		fold = fold.cutAtEnd(end)
	}
	return fold.excludes(at)
}

// correctionEndOf 取一版壳上最新一条区间更正的终点；没有更正，或最新那条开放结束，cut 为假。
func (registry *CommercialRegistry) correctionEndOf(key commercialVersionKey) (end time.Time, cut bool) {
	list := registry.corrections[key]
	if len(list) == 0 {
		return time.Time{}, false
	}
	return list[len(list)-1].corrected.EndsAt()
}

// ViewRevision 是租户+范围级的权威视图修订：一个按内容单调变化的引用，用于证明某范围
// 解析当时的商业视图是否仍是同一个。它由该租户该范围内所有版本派生，而不是手工递增——
// 手工递增总会有人忘记，派生值不可能与登记册实际内容脱节。
//
// 它刻意是范围级而非对象级。同范围新增一个竞争候选时，先前采用的那个对象一个字节都
// 没变；只检查该对象，就会让一次新的重叠溜过去，而解析其实已经不再唯一。租户轴保证
// 另一租户的写入推不动本租户的修订（ADR-0040）。
func (registry *CommercialRegistry) ViewRevision(tenant TenantID, scope CommercialScopeReference) AuthorityViewRevision {
	parts := make([]string, 0, len(registry.versions)+len(registry.policies)+len(registry.corrections)+len(registry.products))
	for key, version := range registry.versions {
		if key.tenant != tenant || version.scope != scope {
			continue
		}
		parts = append(parts, strings.Join([]string{
			key.kind.String(),
			key.objectID.String(),
			key.version.String(),
			version.contentDigest.String(),
			version.status.String(),
		}, "\x1f"))
	}
	for key, end := range registry.supplierEnds {
		if version, ok := registry.versions[key]; ok && key.tenant == tenant && version.scope == scope {
			parts = append(parts, strings.Join([]string{"SUPPLIER_TERMINATION", key.objectID.String(), key.version.String(), end.UTC().Format(time.RFC3339Nano)}, "\x1f"))
		}
	}
	for key, list := range registry.corrections {
		version, ok := registry.versions[key]
		if !ok || key.tenant != tenant || version.scope != scope {
			continue
		}
		for _, correction := range list {
			end, bounded := correction.corrected.EndsAt()
			endPart := ""
			if bounded {
				endPart = end.UTC().Format(time.RFC3339Nano)
			}
			parts = append(parts, strings.Join([]string{
				"VALIDITY_CORRECTION",
				key.kind.String(),
				key.objectID.String(),
				key.version.String(),
				correction.reference.String(),
				correction.corrected.StartsAt().UTC().Format(time.RFC3339Nano),
				endPart,
				correction.at.UTC().Format(time.RFC3339Nano),
			}, "\x1f"))
		}
	}
	for _, policy := range registry.policies {
		// 租户与范围两轴都要判。范围取政策自己的 scope（与 covers 选用同一轴），租户取
		// 承载它的版本——政策值上没有租户轴，而少了这一判，同范围的他租政策会推动本租户
		// 的修订，把一次与本租户无关的写入读成「你的视图变了」（ADR-0040 / ADR-0003）。
		if policy.version.tenant != tenant || policy.scope != scope {
			continue
		}
		// 政策参与视图修订：只改绑定、不动版本正文时，解析身份仍须跟着变。
		parts = append(parts, strings.Join([]string{
			"PRICE_POLICY",
			policy.version.objectID.String(),
			policy.version.version.String(),
			policy.direction.String(),
			policy.plan.String(),
		}, "\x1f"))
	}
	for _, policy := range registry.settlementPolicies {
		if policy.version.tenant != tenant || policy.version.scope != scope {
			continue
		}
		// 与价格政策同理（ADR-0044）：只改方式或适用范围、不动版本正文时，解析身份仍须变。
		end, bounded := policy.applicability.effective.EndsAt()
		endPart := ""
		if bounded {
			endPart = end.UTC().Format(time.RFC3339Nano)
		}
		parts = append(parts, strings.Join([]string{
			"SETTLEMENT_POLICY",
			policy.version.objectID.String(),
			policy.version.version.String(),
			policy.method.String(),
			policy.applicability.legalEntity.String(),
			policy.applicability.counterparty.String(),
			policy.applicability.contract.String(),
			policy.applicability.chargeScope.String(),
			policy.applicability.currency.String(),
			policy.applicability.effective.StartsAt().UTC().Format(time.RFC3339Nano),
			endPart,
		}, "\x1f"))
	}
	for _, policy := range registry.creditPolicies {
		if policy.version.tenant != tenant || policy.version.scope != scope {
			continue
		}
		// 与结算政策同理（ADR-0127）：只改额度或四维、不动版本正文时，解析身份仍须变。额度按
		// 两格分别写入——金额 100 与比例 100 是两份不同的正文，摘要里不能长成同一个数。比例格连
		// 基数一起写（ADR-0129）：同一个 30% 相对入账余额与相对上期费用是两份不同的授权；金额格
		// 那一段一字不变，登记了金额额度的范围解析身份不因本记录换值。
		end, bounded := policy.effective.EndsAt()
		endPart := ""
		if bounded {
			endPart = end.UTC().Format(time.RFC3339Nano)
		}
		amountMinor, isAmount := policy.limit.AmountMinor()
		ratioBps, isRatio := policy.limit.RatioBasisPoints()
		ratioPart := creditLimitPart("RATIO", ratioBps, isRatio)
		if base, declared := policy.limit.RatioBase(); declared {
			ratioPart += "@" + base.String()
		}
		parts = append(parts, strings.Join([]string{
			"CREDIT_POLICY",
			policy.version.objectID.String(),
			policy.version.version.String(),
			policy.legalEntity.String(),
			policy.level.String(),
			policy.chargeType.String(),
			creditLimitPart("AMOUNT", amountMinor, isAmount),
			ratioPart,
			policy.effective.StartsAt().UTC().Format(time.RFC3339Nano),
			endPart,
		}, "\x1f"))
	}
	for _, product := range registry.products {
		if product.version.tenant != tenant || product.version.scope != scope {
			continue
		}
		// 与结算政策同理（ADR-0050）：只改形态、不动版本正文时，解析身份仍须变，否则
		// 形态从缺席变成在场时 AT-PC-024 会把带产品的重解认成原解析。
		parts = append(parts, strings.Join([]string{
			"SERVICE_PRODUCT",
			product.version.objectID.String(),
			product.version.version.String(),
			product.form.String(),
		}, "\x1f"))
	}
	sort.Strings(parts)

	digest := sha256.Sum256([]byte(strings.Join(parts, "\x1e")))
	return AuthorityViewRevision{requiredValue{value: "VIEW-" + hex.EncodeToString(digest[:8])}}
}

// creditLimitPart 把额度的一格写进视图修订：不在场的那格写空，在场的那格带值——两格各占一位，
// 「金额 0」与「比例缺席」才不会在摘要里撞成同一串。
func creditLimitPart(label string, value int64, present bool) string {
	if !present {
		return ""
	}
	return label + ":" + strconv.FormatInt(value, 10)
}

// RegisterSupplierEnd 从已登记的终止事件恢复选用边界，不改原文或发布状态。
func (registry *CommercialRegistry) RegisterSupplierEnd(version CommercialVersion, at time.Time) error {
	key := keyOf(version)
	if _, found := registry.versions[key]; !found || version.kind != SupplierAgreementObject || at.IsZero() {
		return ErrInvalidSupplierAgreement
	}
	registry.supplierEnds[key] = at.UTC()
	return nil
}
