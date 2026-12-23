package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"
)

// ClosureResolutionKey 一次请求多项必需商业依据。合同并不独立成立：它引用接单
// 规则包、结算政策以及形成接受判断所需的其他对象，而用例把不完整的引用闭包视为
// 整体失败，不是部分成功。
type ClosureResolutionKey struct {
	TenantID             TenantID
	CustomerAccountID    CustomerAccountID
	LegalEntityCandidate LegalEntityReference
	Scope                CommercialScopeReference
	Purpose              ResolutionPurpose
	PriceDirection       PriceDirection
	// Settlement 只在必需依据含结算政策时有意义（ADR-0044）：含则必填、不含则必缺，
	// 纪律与 PriceDirection 相同。
	//
	// 与单依据键的差别只有一处：闭包键上它**只带三维，合同维必须缺席**。合同在闭包里是
	// 结论不是输入，由本闭包解出后填（ADR-0080）。
	Settlement SettlementSelector
	// Credit 只在必需依据含信用政策时有意义（ADR-0127）：含则两维必填、不含则必缺。它与
	// 单依据键上的形状相同——信用政策没有由本闭包解出的那一维。
	Credit CreditSelector
	// ServiceProduct 是委托声明请求的服务产品（对象身份，不是版本）。只在必需依据含服务产品时可在场：收窄一个本次
	// 不解的产品无从谈起。在场时它随 singleBasisKey 带给每一项成员，收窄规则见 ResolutionKey 同名字段。
	ServiceProduct CommercialObjectID
	Anchor         SelectionAnchor
	RequiredBases  []CommercialObjectKind
}

func (key ClosureResolutionKey) requires(kind CommercialObjectKind) bool {
	for _, required := range key.RequiredBases {
		if required == kind {
			return true
		}
	}
	return false
}

func (key ClosureResolutionKey) requiresSettlementBasis() bool {
	return key.requires(SettlementPolicyObject)
}

func (key ClosureResolutionKey) requiresCreditBasis() bool {
	return key.requires(CreditPolicyObject)
}

func (key ClosureResolutionKey) minimumIdentityEstablished() bool {
	if !key.TenantID.valid() ||
		!key.CustomerAccountID.valid() ||
		!key.LegalEntityCandidate.valid() ||
		!key.Scope.valid() ||
		!key.Purpose.valid() ||
		len(key.RequiredBases) == 0 {
		return false
	}
	if key.Purpose == PricingPurpose {
		if !key.PriceDirection.valid() {
			return false
		}
	} else if key.PriceDirection.valid() {
		return false
	}
	if key.requiresSettlementBasis() {
		// 三维在场、合同维缺席、且客户合同本身也在必需依据里（ADR-0080）。第三条不是
		// 附赠的严格：合同维要由本闭包解出的合同来填，不请求合同就永远没人填得上，那是
		// 一个立不起来的键——放它进来只会在后面变成一句像是「没有适用结算政策」的话。
		if !key.Settlement.declaredWithoutContract() ||
			key.Settlement.carriesContract() ||
			!key.requires(CustomerContractObject) {
			return false
		}
	} else if !key.Settlement.empty() {
		return false
	}
	if key.requiresCreditBasis() {
		if !key.Credit.declared() {
			return false
		}
	} else if !key.Credit.empty() {
		return false
	}
	if key.ServiceProduct.valid() && !key.requires(ServiceProductObject) {
		return false
	}

	seen := make(map[CommercialObjectKind]struct{}, len(key.RequiredBases))
	for _, kind := range key.RequiredBases {
		if !kind.valid() {
			return false
		}
		if _, exists := seen[kind]; exists {
			return false
		}
		seen[kind] = struct{}{}
	}
	return true
}

// MinimumIdentityEstablished 让应用层在读取权威视图之前就能判断该不该查。用例明写最小
// 身份不成立时「不得查询候选」——先查再拒，这次查询本身就已经泄露了该范围里有没有对象。
func (key ClosureResolutionKey) MinimumIdentityEstablished() bool {
	return key.minimumIdentityEstablished()
}

// fingerprint 在单依据指纹之外补上必需依据集合。少了它，同一范围下要一份合同与要合同
// 加结算政策会得到同一个指纹，于是两次不同的解析共用续办引用，调用方续办时接回的是另
// 一次尝试。集合先排序，因为声明顺序不构成不同的请求。
func (key ClosureResolutionKey) fingerprint() string {
	bases := make([]string, 0, len(key.RequiredBases))
	for _, kind := range key.RequiredBases {
		bases = append(bases, kind.String())
	}
	sort.Strings(bases)
	return strings.Join(append([]string{
		key.singleBasisKey(CommercialObjectKindInvalid).fingerprint(),
		key.Settlement.fingerprint(),
		key.Credit.fingerprint(),
	}, bases...), "\x00")
}

// singleBasisKey 不携带结算与信用选择器：单依据键要求结算与信用之外的成员选择器缺席，无差别透传
// 会让整个闭包被误判输入未受理。结算政策那一项走 settlementBasisKey，它要等合同解出来才形
// 得成——本方法给不出那一维，因此这里不为它开口子（ADR-0080）；信用政策那一项走
// creditBasisKey（ADR-0127）。
//
// 声明的服务产品照带：它没有「只对某一种依据在场」的纪律，指名了别的产品的规则包也要随之落选。
func (key ClosureResolutionKey) singleBasisKey(kind CommercialObjectKind) ResolutionKey {
	return ResolutionKey{
		TenantID:             key.TenantID,
		CustomerAccountID:    key.CustomerAccountID,
		LegalEntityCandidate: key.LegalEntityCandidate,
		Scope:                key.Scope,
		RequiredBasis:        kind,
		Purpose:              key.Purpose,
		PriceDirection:       key.PriceDirection,
		ServiceProduct:       key.ServiceProduct,
		Anchor:               key.Anchor,
	}
}

// settlementBasisKey 形成结算政策那一项的单依据键：闭包键上的三维，加上本次闭包解出的
// 那一版客户合同。合同由调用方给不得，理由见 SettlementSelector.declaredWithoutContract。
func (key ClosureResolutionKey) settlementBasisKey(contract CommercialVersionLabel) ResolutionKey {
	single := key.singleBasisKey(SettlementPolicyObject)
	single.Settlement = key.Settlement.WithContract(contract)
	return single
}

// creditBasisKey 形成信用政策那一项的单依据键：闭包键上的两维原样带过去（ADR-0127）。信用
// 政策不引用同一闭包正在解的别的成员，所以这里没有结算那样要等前提解出来才能补的一维。
func (key ClosureResolutionKey) creditBasisKey() ResolutionKey {
	single := key.singleBasisKey(CreditPolicyObject)
	single.Credit = key.Credit
	return single
}

// AdoptedBasis 把一项必需依据与其采用的版本配成一对。闭包保存这样的成对结构而不是
// 具名字段，是为了让并非由商业版本支撑的依据——比如参与方关系——能够加入，而不必
// 改造闭包的形状。
//
// 计价目的下采用的价格规则还会带上商业价格政策，这样方向与定价方案绑定可被观察
// （ADR-0034），而不是只剩一份 `CommercialVersion`。服务产品同理（ADR-0050）：形态
// 随整个 `ServiceProduct` 可观察，而不是只剩一份版本身份。
type AdoptedBasis struct {
	kind                CommercialObjectKind
	version             CommercialVersion
	pricePolicy         CommercialPricePolicy
	hasPricePolicy      bool
	settlementPolicy    SettlementPolicy
	hasSettlementPolicy bool
	creditBasis         CreditBasis
	hasCreditBasis      bool
	serviceProduct      ServiceProduct
	hasServiceProduct   bool
	productBase         CommercialVersion
	hasProductBase      bool
	productBaseFixed    bool
}

func (adopted AdoptedBasis) Kind() CommercialObjectKind {
	return adopted.kind
}

func (adopted AdoptedBasis) Version() CommercialVersion {
	return adopted.version
}

// PricePolicy 在采用了商业价格政策时交回；其他依据缺席。
func (adopted AdoptedBasis) PricePolicy() (CommercialPricePolicy, bool) {
	return adopted.pricePolicy, adopted.hasPricePolicy
}

// SettlementPolicy 在采用了结算政策时交回——预付/账期方式与六维适用范围随闭包可观察
// （ADR-0044）；其他依据缺席。
func (adopted AdoptedBasis) SettlementPolicy() (SettlementPolicy, bool) {
	return adopted.settlementPolicy, adopted.hasSettlementPolicy
}

// CreditBasis 在采用了信用政策时交回——出自哪一版、授权多少额度随闭包可观察（ADR-0127），
// settlement-accounting 的账期分支从这里取授信额度；其他依据缺席。
func (adopted AdoptedBasis) CreditBasis() (CreditBasis, bool) {
	return adopted.creditBasis, adopted.hasCreditBasis
}

// ServiceProduct 在采用了服务产品时交回整个产品（ADR-0050），形态因此可观察；其他
// 依据缺席。只登了版本而没登产品时交回 false——缺席是不可观察，不是某种默认形态。
func (adopted AdoptedBasis) ServiceProduct() (ServiceProduct, bool) {
	return adopted.serviceProduct, adopted.hasServiceProduct
}

// InheritedProductBase 交回采纳挂合同那一版客户服务规则时随闭包固定的继承底座（ADR-0268 决定一）。fixed 说这一项
// 有没有固定过底座：为真时 hasBase 为假是「固定了、没有」，合同版没写的行如实未登记；为假是采纳的不是合同版，或
// 快照形成于 ADR-0268 之前、没有这一格——那时没有可读的底座，不等于没有底座，读的人要自己按决定三处置。
func (adopted AdoptedBasis) InheritedProductBase() (base CommercialVersion, hasBase bool, fixed bool) {
	return adopted.productBase, adopted.hasProductBase, adopted.productBaseFixed
}

// namingVersions 是这一项里正文指名引用要受核对的版本：采用的那一版，加上随它固定的继承底座。底座的条款要拼进
// 这一户的索赔资格，它指名了别的服务产品就与采用的成员指名错了同一格（ADR-0268 决定一）。
func (adopted AdoptedBasis) namingVersions() []CommercialVersion {
	if adopted.hasProductBase {
		return []CommercialVersion{adopted.version, adopted.productBase}
	}
	return []CommercialVersion{adopted.version}
}

// CommercialClosure 是解析引用闭包的全有或全无结果。只要不是唯一解析成功，它就
// 一项都不采用：把已经解出的成员交回去，等于引诱调用方在用例判定为不成立的依据上
// 继续往下走。
type CommercialClosure struct {
	outcome      ResolutionOutcome
	resolutionID ResolutionID
	// key 是形成这份结果的那次查询。它随结果走而不是由调用方在提交前另给一份：重校验按原
	// 查询重解，键一旦可以替换，一次「校验」就能拿另一个范围的视图去证明这份解析仍然成立。
	key          ClosureResolutionKey
	anchor       SelectionAnchor
	viewRevision AuthorityViewRevision
	adopted      []AdoptedBasis
	unresolved   []CommercialObjectKind
	conflicting  []CommercialObjectKind
	// premiseUnresolved 是「前提没解出来，因此根本没问」的那一格（ADR-0080）。它与
	// unresolved 分开，是因为两句话说的不是同一件事：`无适用依据`是权威说了这个范围里没有
	// 这类对象，可以拿去跟商业责任方说「去登一份」；而这里连问都没问过——去登一份结算政策
	// 也不会让闭包解开，要先有那一版合同。压进同一格，运维会照着一句假话去修。
	premiseUnresolved []CommercialObjectKind
	continuation      ContinuationReference
	reason            ResolutionReason
}

// ResolutionKey 交回形成这份结果的那次查询，供调用方按原键读取权威视图。
// PriorResolutionUnavailable 形成一份「没能取回原解析」的结果，供第二、三阶段在按标识取回
// 失败时交回。
//
// 它刻意不是`无适用依据`：那是权威说了这个范围没有适用对象，可以拿去拒单；而这里说的是本
// 上下文找不到调用方指名的那次解析，两者混起来会让一次查不到变成一个客户的拒绝理由。
//
// 它也不带解析标识与键。没取回来就没有键，凭空造一个正是本阶段要挡的事——键必须随结果走。
func PriorResolutionUnavailable(outcome ResolutionOutcome, reason ResolutionReason) CommercialClosure {
	return CommercialClosure{outcome: outcome, reason: reason}
}

func (closure CommercialClosure) ResolutionKey() ClosureResolutionKey {
	return closure.key
}

func (closure CommercialClosure) Outcome() ResolutionOutcome {
	return closure.outcome
}

func (closure CommercialClosure) ResolutionID() ResolutionID {
	return closure.resolutionID
}

func (closure CommercialClosure) Anchor() SelectionAnchor {
	return closure.anchor
}

func (closure CommercialClosure) ViewRevision() (AuthorityViewRevision, bool) {
	if !closure.viewRevision.valid() {
		return AuthorityViewRevision{}, false
	}
	return closure.viewRevision, true
}

func (closure CommercialClosure) Adopted() []AdoptedBasis {
	return append([]AdoptedBasis(nil), closure.adopted...)
}

func (closure CommercialClosure) AdoptedFor(kind CommercialObjectKind) (AdoptedBasis, bool) {
	for _, adopted := range closure.adopted {
		if adopted.kind == kind {
			return adopted, true
		}
	}
	return AdoptedBasis{}, false
}

// UnresolvedBases 与 ConflictingBases 两者都报出，即便结果只由其中一个决定——
// 去修`适用冲突`的商业依据所有方，同样需要知道还缺了什么。
func (closure CommercialClosure) UnresolvedBases() []CommercialObjectKind {
	return append([]CommercialObjectKind(nil), closure.unresolved...)
}

func (closure CommercialClosure) ConflictingBases() []CommercialObjectKind {
	return append([]CommercialObjectKind(nil), closure.conflicting...)
}

// PremiseUnresolvedBases 报出因前提未解析而未被问过的那些依据。它永远伴随 unresolved 或
// conflicting 非空出现——前提解开了就会真的去问，前提以未决收场则整份闭包已经未决——
// 所以它自己不决定结局，只说明「这一项的空缺不是权威给的答案」。
func (closure CommercialClosure) PremiseUnresolvedBases() []CommercialObjectKind {
	return append([]CommercialObjectKind(nil), closure.premiseUnresolved...)
}

func (closure CommercialClosure) ContinuationReference() ContinuationReference {
	return closure.continuation
}

func (closure CommercialClosure) Reason() ResolutionReason {
	return closure.reason
}

// ResolveCommercialClosure 在同一个商业选择锚点和同一份权威视图下解析每一项必需
// 依据。只有全部唯一解出才算成功。
//
// 解析分两段而不是一遍扫过（ADR-0080）：结算政策要按「哪一版客户合同」选，而那一版正是
// 同一个闭包在解的另一项依据。第一段解其余成员，第二段拿解出的合同版本去解依合同的那几类
// （resolvesAfterContract）。顺序只在这一处，且只朝一个方向——合同的选择不依赖第二段的任何
// 一类，两段之间不会再折回来。
//
// standingOf 传给计价目的下的价格规则路径（ADR-0034）；其他依据忽略它。
//
// 两者同时发生时，`适用冲突` 压过 `无适用依据`。它们要求的动作不同：冲突是商业依据
// 所有方必须更正的区间重叠，而缺依据只是说这个范围里没有这类对象。报出较轻的那个，
// 会让真正需要修的问题看起来无需处理。
func ResolveCommercialClosure(
	registry *CommercialRegistry,
	key ClosureResolutionKey,
	standingOf PricingPlanStandingLookup,
) CommercialClosure {
	if !key.minimumIdentityEstablished() {
		return CommercialClosure{outcome: InputNotAccepted}
	}
	// 锚点策略缺失与权威读不到都是未决，但要采取的行动不同：前者等实例参数落地，后者等
	// 重试。原因压平，调用方就只能靠猜。
	if !key.Anchor.valid() {
		return closurePending(key, AnchorPolicyNotConfigured, SelectionAnchor{}, AuthorityViewRevision{})
	}
	if registry == nil {
		return closurePending(key, AuthorityUnreadable, key.Anchor, AuthorityViewRevision{})
	}

	closure := CommercialClosure{
		key:          key,
		anchor:       key.Anchor,
		viewRevision: registry.ViewRevision(key.TenantID, key.Scope),
	}
	adopted := make([]AdoptedBasis, 0, len(key.RequiredBases))
	waived := false
	for _, kind := range resolutionOrder(key.RequiredBases) {
		var contract CommercialVersion
		if resolvesAfterContract(kind) && key.requires(CustomerContractObject) {
			// 合同没解出来就不去问依合同的那几类：还不知道该按哪一版合同去问。结算政策问了也
			// 只能得到零候选，而零候选在这条路径上会被读成`无适用依据`——那句话的意思是权威说
			// 这个范围没有结算约定，与实情不是同一件事。客户服务规则问了会回落到产品版，而这一户
			// 有没有挂合同的那一版此刻无从知道，回落可能静默套上更宽的条款。
			//
			// 闭包根本没请求合同时没有这个前提：结算政策立不起那样的键（见 minimumIdentityEstablished），
			// 客户服务规则只看产品层。
			resolvedContract, premiseResolved := adoptedContractVersion(adopted)
			if !premiseResolved {
				closure.premiseUnresolved = append(closure.premiseUnresolved, kind)
				continue
			}
			contract = resolvedContract
		}
		if kind == PreAcceptanceFinancialControlPolicyObject &&
			registry.contractWaivesControl(contract, key.Settlement.ChargeScope) {
			// 合同说了不做，就没有策略可找：照旧去找，同范围有两份策略的租户会答`适用冲突`，一份都没有的答`无适用
			// 依据`，合同明说不用控制的委托反而接不下来。凭什么不做由结算从合同上点读。
			waived = true
			continue
		}
		var result Resolution
		switch kind {
		case SettlementPolicyObject:
			result = ResolveCommercialBasis(registry, key.settlementBasisKey(contract.QualifiedLabel()), standingOf)
		case CustomerServiceRuleObject:
			// 合同不进客户服务规则的解析键，由这里把已采用的那一份交给解析；没请求合同时它是
			// 零值，解析只看产品层。
			result = resolveCustomerServiceRuleBasis(registry, key.singleBasisKey(kind), contract.ObjectID())
		case CreditPolicyObject:
			result = ResolveCommercialBasis(registry, key.creditBasisKey(), standingOf)
		case AcceptanceRulePackageObject:
			// 与客户服务规则同一形状：合同层是正文绑在这份合同上的，零候选才回落到没绑合同的产品默认。
			result = resolveRulePackageBasis(registry, key.singleBasisKey(kind), contract.ObjectID())
		case PreAcceptanceFinancialControlPolicyObject:
			// 管的是这一户的钱，按合同为这个费用范围指名的那一份取（ADR-0376 决定三）；合同没约定才按范围选。
			result = resolveFinancialControlBasis(registry, key.singleBasisKey(kind), contract, key.Settlement.ChargeScope)
		default:
			result = ResolveCommercialBasis(registry, key.singleBasisKey(kind), standingOf)
		}
		switch result.Outcome() {
		case UniquelyResolved:
			version, _ := result.AdoptedVersion()
			basis := AdoptedBasis{kind: kind, version: version}
			if policy, ok := result.AdoptedPricePolicy(); ok {
				basis.pricePolicy = policy
				basis.hasPricePolicy = true
			}
			if policy, ok := result.AdoptedSettlementPolicy(); ok {
				basis.settlementPolicy = policy
				basis.hasSettlementPolicy = true
			}
			if credit, ok := result.AdoptedCreditBasis(); ok {
				basis.creditBasis = credit
				basis.hasCreditBasis = true
			}
			if product, ok := registry.serviceProductOf(version); ok {
				basis.serviceProduct = product
				basis.hasServiceProduct = true
			}
			basis.productBase, basis.hasProductBase, basis.productBaseFixed =
				result.productBase, result.hasProductBase, result.productBaseFixed
			adopted = append(adopted, basis)
		case ApplicabilityConflict:
			closure.conflicting = append(closure.conflicting, kind)
		case NoApplicableBasis:
			closure.unresolved = append(closure.unresolved, kind)
			if kind == CustomerContractObject && registry.contractOmitsServiceProduct(key.singleBasisKey(kind)) {
				closure.reason = ContractExcludesServiceProduct
			}
		default:
			// 成员自己已经指名了停在哪一步，闭包照搬而不另起一个原因：整体未决的根据
			// 就是那一项未决。
			return closurePending(key, result.Reason(), key.Anchor, closure.viewRevision)
		}
	}

	// 委托没说要哪个产品时，合同是先于产品选出来的，这里拿解出的产品回头核一遍合同；说了产品的在选合同时已经收窄过。
	if excluded(registry, adopted) {
		closure.unresolved = append(closure.unresolved, CustomerContractObject)
		closure.reason = ContractExcludesServiceProduct
	}
	// 闭包没要服务产品，合同写明的可用产品就没有东西可对照；放行等于这份合同没写。缺的点名服务产品，要补的是接单依据。
	if contract, found := adoptedContractVersion(adopted); found && !key.requires(ServiceProductObject) && registry.contractLimitsServiceProducts(contract) {
		closure.unresolved = append(closure.unresolved, ServiceProductObject)
		closure.reason = ServiceProductBasisRequired
	}

	switch {
	case len(closure.conflicting) > 0:
		closure.outcome = ApplicabilityConflict
	// 没问过的那一项一并算进「解不出来」。按今天的解析顺序，前提塌了必然已经落在上面两格
	// 之一，第二个析取项永远不会单独成立；留着它，是因为它守的是「全有或全无」——少一项就
	// 不是唯一解析，而这条不该依赖 resolutionOrder 恰好把前提排在前面。分格只在报出的那两
	// 个清单上，结局仍是一个。
	case len(closure.unresolved) > 0 || len(closure.premiseUnresolved) > 0:
		closure.outcome = NoApplicableBasis
	default:
		// 采用之前先确认指名引用。这一步放在这里而不是逐项解析之中：「采用错了对象」只在
		// 真要采用时才成立，已经冲突或缺项的闭包一项都不采用，没有可确认的对象。
		if !namedReferencesConfirmed(adopted) {
			return closurePending(key, NamedReferenceNotConfirmed, key.Anchor, closure.viewRevision)
		}
		if waived {
			// 合同免掉的那一项从键上拿走，标识也按拿走之后的键算。快照按已采用的成员还原键（见快照的重建），留着它，
			// 提交前按还原的键重解就算出另一个标识，一份仍然成立的解析被判成已失效。拿走不会让重解看漏：免不免写在
			// 合同那一版上，发布后不改，换了合同版本采用的成员就变，标识随之变。
			key.RequiredBases = without(key.RequiredBases, PreAcceptanceFinancialControlPolicyObject)
			closure.key = key
		}
		closure.outcome = UniquelyResolved
		closure.adopted = inMemberOrder(adopted, key.RequiredBases)
		closure.resolutionID = closureIdentity(key, closure.viewRevision, closure.adopted)
	}
	return closure
}

// excluded 答解出的那份合同是不是写明了可用产品、而解出的服务产品不在其中。缺哪一样都答 false：没有可对照的一对。
func excluded(registry *CommercialRegistry, adopted []AdoptedBasis) bool {
	contract, found := adoptedContractVersion(adopted)
	if !found {
		return false
	}
	for _, basis := range adopted {
		if basis.kind == ServiceProductObject {
			return !registry.contractAdmitsServiceProduct(contract, basis.version.objectID)
		}
	}
	return false
}

// without 交回去掉一类之后的必需依据，不动调用方那一份。
func without(bases []CommercialObjectKind, dropped CommercialObjectKind) []CommercialObjectKind {
	kept := make([]CommercialObjectKind, 0, len(bases))
	for _, kind := range bases {
		if kind != dropped {
			kept = append(kept, kind)
		}
	}
	return kept
}

// resolutionOrder 把依合同解析的那几类（resolvesAfterContract）排到最后，其余成员保持调用方
// 声明的次序。它只管解析先后；Adopted() 交出与快照写下的成员次序由 memberOrder 定。
//
// 这是本上下文里唯一一条成员间的解析先后（ADR-0080）：那几类按「哪一版客户合同」选，
// 而那一版是同一个闭包在解的另一项。写成一处排序而不是散在解析里的几个 if，是因为「谁在
// 谁之后」本身就是要被读到的规则。
//
// 只分两段，不做通用拓扑排序：正文指名引用之间的相互约束由 namedReferencesConfirmed 事后
// 核对，那条路径不需要顺序。真出现不指向合同的第二条依赖时再谈通用解法——现在写一个只有
// 一条边的图算法，读的人得先证明它没有环才敢信。
func resolutionOrder(bases []CommercialObjectKind) []CommercialObjectKind {
	ordered := make([]CommercialObjectKind, 0, len(bases))
	deferred := make([]CommercialObjectKind, 0, 1)
	for _, kind := range bases {
		if resolvesAfterContract(kind) {
			deferred = append(deferred, kind)
			continue
		}
		ordered = append(ordered, kind)
	}
	return append(ordered, deferred...)
}

// memberOrder 是成员次序：调用方声明的次序，只把结算政策排到最后。
//
// 它不跟解析先后（resolutionOrder）走。快照按成员次序写下，解析库撞键时比内容摘要，次序一变，已固定的
// 解析重解一次就答`内容冲突`；解析标识先排序再散列，看不出这一变化。所以第二段（resolvesAfterContract）
// 再加一类只改解析先后，成员次序仍是结算政策独占第二段时的样子。
func memberOrder(bases []CommercialObjectKind) []CommercialObjectKind {
	ordered := make([]CommercialObjectKind, 0, len(bases))
	settlement := false
	for _, kind := range bases {
		if kind == SettlementPolicyObject {
			settlement = true
			continue
		}
		ordered = append(ordered, kind)
	}
	if settlement {
		ordered = append(ordered, SettlementPolicyObject)
	}
	return ordered
}

// inMemberOrder 把按解析先后采用的成员排回成员次序。必需依据不重复（minimumIdentityEstablished 拒重复），
// 唯一解析时每一类恰好采用一项，排完不多不少。
func inMemberOrder(adopted []AdoptedBasis, bases []CommercialObjectKind) []AdoptedBasis {
	ordered := make([]AdoptedBasis, 0, len(adopted))
	for _, kind := range memberOrder(bases) {
		for _, basis := range adopted {
			if basis.kind == kind {
				ordered = append(ordered, basis)
			}
		}
	}
	return ordered
}

// resolvesAfterContract 声明依合同解析的第二段由哪几类组成：它们要按本闭包解出的那一版
// 客户合同去选——结算政策按它的版本（ADR-0080），客户服务规则先看壳上指名了它的那一版
// （ADR-0176）。排序与解析循环里「前提未解」那一格都读这一处——两处各列一份的话，加一类
// 时很容易只改到其中一处。
func resolvesAfterContract(kind CommercialObjectKind) bool {
	return kind == SettlementPolicyObject || kind == CustomerServiceRuleObject ||
		kind == AcceptanceRulePackageObject || kind == PreAcceptanceFinancialControlPolicyObject
}

// adoptedContractVersion 交回本次已采用的那一版客户合同，供依合同解析的那几类据以选择。
// 合同不在已采用之列时交回 false——它要么冲突、要么无适用依据，两种都不构成一个可以拿去
// 提问的前提。
func adoptedContractVersion(adopted []AdoptedBasis) (CommercialVersion, bool) {
	for _, basis := range adopted {
		if basis.kind != CustomerContractObject {
			continue
		}
		return basis.version, basis.version.QualifiedLabel().valid()
	}
	return CommercialVersion{}, false
}

// namedReferencesConfirmed 核对每个采用版本在正文里指名的对外引用：凡是本次闭包也在解的
// 那类对象，采用的必须就是被指名的那一个。
//
// 按「范围 + 对象类型」各自独立解析时，同范围里另一个已发布的同类对象每一项都对——唯一、
// 已生效、在范围内——只是不是这份正文约定的那一个，于是它会被静静采用（`AT-PC-022`）。
//
// 只核本次要采用的那些类别。正文指名了一个调用方没有请求的对象时不在此确认：那类对象本次
// 一个都不采用，不存在采用错的风险，而一并要求就等于闭包替调用方扩大了请求范围。
//
// 随某一项固定的继承底座同受这道核（namingVersions），但它不进 adoptedByKind：底座不是已采用依据，别的成员
// 指名客户服务规则时比的仍是采纳的那一版。
func namedReferencesConfirmed(adopted []AdoptedBasis) bool {
	adoptedByKind := make(map[CommercialObjectKind]CommercialObjectID, len(adopted))
	for _, basis := range adopted {
		adoptedByKind[basis.kind] = basis.version.objectID
	}
	for _, basis := range adopted {
		for _, version := range basis.namingVersions() {
			for _, reference := range version.references {
				adoptedID, alsoResolvedHere := adoptedByKind[reference.kind]
				if !alsoResolvedHere {
					continue
				}
				if adoptedID != reference.objectID {
					return false
				}
			}
		}
	}
	return true
}

// closurePending 构造闭包所有未决答案共用的那一种形状。理由与单依据侧的 pending 相同：
// 一个结果能不能续办，不该取决于它由哪条路径产生。
func closurePending(
	key ClosureResolutionKey,
	reason ResolutionReason,
	anchor SelectionAnchor,
	view AuthorityViewRevision,
) CommercialClosure {
	return CommercialClosure{
		outcome:      ResolutionPending,
		key:          key,
		anchor:       anchor,
		viewRevision: view,
		reason:       reason,
		continuation: continuationFor(key.fingerprint(), ResolutionID{}, reason),
	}
}

// ValidateClosureBeforeDecision 在调用方提交决定之前重跑整个引用闭包的第一阶段。
//
// 它是 UC-PC-002 应用流程里「业务决定提交前校验解析和关键结果仍相容」一步的生产形态：按原查询重解，
// 而不是逐个检查已采用对象自身。同范围新增一个竞争候选时，那些对象一个字节都没变，解析却已经
// 不再唯一。单依据**解析**（ResolveCommercialBasis）是逐项解析的入口，本函数逐项解析时调它。
//
// 原本就不是唯一解析的结果原样返回——不存在「采用依据是否仍有效」这个问题。
func ValidateClosureBeforeDecision(
	registry *CommercialRegistry,
	prior CommercialClosure,
	standingOf PricingPlanStandingLookup,
) CommercialClosure {
	if prior.outcome != UniquelyResolved {
		return prior
	}
	// 权威读不到时，原结果既不能被确认也不能被断言失效，因此保持`解析未决`且可续办。判成
	// 失效会让调用方去重解一份其实还好好的解析，判成仍然成立则会让它在一份可能已被推翻的
	// 依据上提交决定；两个方向都是拿一次读取失败冒充一个商业事实。
	if registry == nil {
		stalled := prior
		stalled.outcome = ResolutionPending
		stalled.adopted = nil
		stalled.reason = AuthorityUnreadable
		stalled.continuation = continuationFor(prior.key.fingerprint(), prior.resolutionID, AuthorityUnreadable)
		return stalled
	}

	current := ResolveCommercialClosure(registry, prior.key, standingOf)
	if current.outcome == UniquelyResolved && current.resolutionID == prior.resolutionID {
		return prior
	}

	return CommercialClosure{
		outcome:      ResolutionStale,
		resolutionID: prior.resolutionID,
		key:          prior.key,
		anchor:       prior.anchor,
		viewRevision: current.viewRevision,
		unresolved:   current.unresolved,
		conflicting:  current.conflicting,
		// 前提未解析的那些一并带上，理由与 unresolved/conflicting 同：去修的人需要知道
		// 「这一项没答案」是因为没人登，还是因为它的前提先塌了。
		premiseUnresolved: current.premiseUnresolved,
		reason:            CurrentResolutionChanged,
		continuation:      continuationFor(prior.key.fingerprint(), prior.resolutionID, CurrentResolutionChanged),
	}
}

// closureIdentity 覆盖解析键、权威视图和每一个采用版本，因此同一请求在同一视图下
// 得到同一个标识，而任何一个成员发生变化都会产生不同的标识。
func closureIdentity(key ClosureResolutionKey, view AuthorityViewRevision, adopted []AdoptedBasis) ResolutionID {
	parts := make([]string, 0, len(adopted))
	for _, basis := range adopted {
		parts = append(parts, strings.Join([]string{
			basis.kind.String(),
			basis.version.objectID.String(),
			basis.version.version.String(),
			basis.version.contentDigest.String(),
		}, "\x1f"))
	}
	sort.Strings(parts)

	digest := sha256.Sum256([]byte(strings.Join(append([]string{
		key.fingerprint(),
		view.String(),
	}, parts...), "\x00")))
	return ResolutionID{requiredValue{value: "CLO-" + hex.EncodeToString(digest[:8])}}
}
