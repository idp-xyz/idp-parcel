package partycommercial

import (
	"context"
	"fmt"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// ResolutionKeyRow 是登记面在持久化层的行形状：全是字符串与时刻，不带任何 party-commercial
// 领域类型。
//
// 这条缝是两条架构门禁的交集逼出来的，不是分层洁癖：跨上下文翻译只能落在
// adapters/partycommercial（TestBusinessModulesDoNotReachIntoEachOther），而数据库驱动只能
// 在持久化适配器里碰（TestBusinessPackagesDoNotTouchTheDriverDirectly）。一个既拼 SQL 又造
// `ClosureResolutionKey` 的类型两头都违规，只能把行搬运与词汇翻译分开：SQL 归
// adapters/postgres，翻译归这里，中间过这个只有基本类型的行。
type ResolutionKeyRow struct {
	TenantID          string
	CustomerAccountID string
	Scope             string
	LegalEntity       string
	AnchorPolicy      string
	RequiredBases     []string
	// 结算三维只在必需依据含结算政策时在场，空串表示缺席（ADR-0080）。合同维不在其中，
	// 它是闭包解出来的结论——理由见 ResolutionKeyRegistration。
	SettlementCounterparty string
	SettlementChargeScope  string
	SettlementCurrency     string
	// 信用二维只在必需依据含信用政策时在场，空串表示缺席（ADR-0127）。
	CreditLevel      string
	CreditChargeType string
}

// SubmissionOccurrenceAnchorPolicy 是登记行写下的锚点策略版本：选商业版本的时刻取该次提交的来源发生时间。这件事由产品定、
// 不由租户登（dox/decisions.md「对客报价」），所以登记面没有这一格。此前登的行各有自己的值，照行上的用：它进解析标识的
// 指纹，换掉会让正在判断的委托解出另一份标识。
const SubmissionOccurrenceAnchorPolicy = "SUBMISSION_OCCURRED_AT@1"

// ResolutionKeyRevision 是登一版口径时，口径之外的三件事。
type ResolutionKeyRevision struct {
	// BaseVersion 是在哪一版上改的；0 是给账户登第一版。与库里最新一版对不上答`内容冲突`。
	BaseVersion int
	// EffectiveFrom 是从什么时刻提交的委托起用这一版，零值是从登记这一刻起。第一版没有这一格。
	EffectiveFrom time.Time
	// RegisteredBy 是认证出的操作者引用；受控 CLI 登的没有，留空。
	RegisteredBy string
}

// ResolutionKeyAsOf 说要哪一刻作数的一版。
type ResolutionKeyAsOf struct {
	// SubmittedAt 是提交的来源发生时间，各版按它找起用了的。
	SubmittedAt time.Time
	// AcceptedAt 是委托的接受决定时刻，零值是还没接受。已接受的委托只看那一刻已登记的版本：后来登的新版即使起用时刻
	// 排得更早，也不改已接受委托的口径。
	AcceptedAt time.Time
}

// ResolutionKeyAsOfShipment 取一票委托该按哪一刻找口径。按委托问授权、问范围的各处都用它，不取现行的那一版：货主换了签约
// 公司之后，换之前接受的委托仍归原来那家公司办。
func ResolutionKeyAsOfShipment(request psdomain.ShipmentRequest) ResolutionKeyAsOf {
	asOf := ResolutionKeyAsOf{SubmittedAt: request.CurrentSubmissionVersion().SourceSubmission().OccurredAt()}
	if decision, decided := request.AcceptanceDecision(); decided && decision.Accepted() {
		asOf.AcceptedAt = decision.DecidedAt()
	}
	return asOf
}

// findShipmentResolutionKey 按一票委托的来源身份读回它那一版口径。委托读不到、提交没有发生时间或账户没登过都交回 false。
func findShipmentResolutionKey(
	ctx context.Context,
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	identity psdomain.SourceIdentity,
) (ResolutionKeyRow, bool, error) {
	request, found, err := requests.FindBySourceIdentity(ctx, identity)
	if err != nil {
		return ResolutionKeyRow{}, false, err
	}
	if !found {
		return ResolutionKeyRow{}, false, nil
	}
	asOf := ResolutionKeyAsOfShipment(request)
	if asOf.SubmittedAt.IsZero() {
		return ResolutionKeyRow{}, false, nil
	}
	return keys.FindResolutionKey(ctx, identity.TenantID().String(), identity.CustomerAccountID().String(), asOf)
}

// ResolutionKeySaveOutcome 是一次登记在持久化面的落点（ADR-0031 同款）：`已登记`是最新一版已经就是这一套，没有多登一版；
// `内容冲突`是调用方改的那一版不是库里最新的一版，照写会盖掉别人的改动，一行不动。
type ResolutionKeySaveOutcome uint8

const (
	ResolutionKeySaveOutcomeInvalid ResolutionKeySaveOutcome = iota
	ResolutionKeySaved
	ResolutionKeyAlreadyRegistered
	ResolutionKeyContentConflict
)

func (outcome ResolutionKeySaveOutcome) String() string {
	switch outcome {
	case ResolutionKeySaved:
		return "SAVED"
	case ResolutionKeyAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case ResolutionKeyContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ResolutionKeyStore 是登记行的持久化半边，由 adapters/postgres 实现。查无行交回
// (zero, false, nil)——显式未配置，与读取失败（error）分格。
type ResolutionKeyStore interface {
	RegisterResolutionKey(ctx context.Context, row ResolutionKeyRow, revision ResolutionKeyRevision) (ResolutionKeySaveOutcome, error)
	FindResolutionKey(ctx context.Context, tenant, customer string, asOf ResolutionKeyAsOf) (ResolutionKeyRow, bool, error)
}

// CommercialResolutionKeys 实现本包 ResolutionKeySource 的登记面半边
// （syn-wall-door-audit 票 03 件 2）：把（租户+货主客户账户）映射到形成闭包解析键的
// 实例参数——商业范围、责任法人候选与必需依据种类，按版本登记。
//
// 无行即显式未配置：FormResolutionKey 交回 formed=false，商业依据适配器据以停在
// `COMMERCIAL_RESOLUTION_KEY_NOT_CONFIGURED`。本适配器不代拟任何一项，尤其不拿系统
// 当前时间顶锚点（AT-PC-018）：锚点时刻是调用方交来的那次提交的来源发生时间。
type CommercialResolutionKeys struct {
	store ResolutionKeyStore
}

func NewCommercialResolutionKeys(store ResolutionKeyStore) (*CommercialResolutionKeys, error) {
	if store == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: resolution key store is nil")
	}
	return &CommercialResolutionKeys{store: store}, nil
}

var _ ResolutionKeySource = (*CommercialResolutionKeys)(nil)

// ResolutionKeyRegistration 是一版登记的输入。口径各格都是显式实例参数，必需依据种类由登记方逐项指名。
//
// 结算三维逐维列出，而不是收一个 `pcdomain.SettlementSelector`：那个类型带合同维，而本
// 登记面**不得承载合同维**（ADR-0080——合同是闭包解出的结论，登记它就是消费方在指定该
// 选中哪个商业版本）。拆成三个字段之后，那一维在这一层根本无从表达，而不是靠一句校验
// 拦着。
type ResolutionKeyRegistration struct {
	TenantID          psdomain.TenantID
	CustomerAccountID psdomain.CustomerAccountID
	Scope             pcdomain.CommercialScopeReference
	LegalEntity       pcdomain.LegalEntityReference
	RequiredBases     []pcdomain.CommercialObjectKind
	// 三维只在必需依据含结算政策时给出，否则必须全缺（ADR-0044 的「含则必填、不含则必缺」）。
	SettlementCounterparty pcdomain.CounterpartyReference
	SettlementChargeScope  pcdomain.ChargeScopeReference
	SettlementCurrency     pcdomain.CurrencyCode
	// 信用二维只在必需依据含信用政策时给出，否则必须全缺（ADR-0127 决定二：请求信用依据必填、
	// 其余请求必缺）。逐维列出而不收一个 `pcdomain.CreditSelector`，只是与上面结算三维同形：
	// 信用政策没有合同那样由闭包解出的一维，两维都是租户登记的实例参数，这里不是被迫拆的。
	// 法人与时点不在其中——键上已有法人候选与锚点，重复携带就允许两者不一致。
	CreditLevel      pcdomain.AuthorityLevel
	CreditChargeType pcdomain.ChargeTypeReference

	Revision ResolutionKeyRevision
}

// Register 登记一版解析键参数。集合与默认值的判读全在触库前做完——库内 CHECK 是同一
// 判据的第二道镜像，不是唯一一道。
func (adapter *CommercialResolutionKeys) Register(
	ctx context.Context,
	registration ResolutionKeyRegistration,
) (ResolutionKeySaveOutcome, error) {
	if err := registration.Validate(); err != nil {
		return ResolutionKeySaveOutcomeInvalid, fmt.Errorf("register resolution key: %w", err)
	}
	bases := make([]string, 0, len(registration.RequiredBases))
	for _, kind := range registration.RequiredBases {
		bases = append(bases, kind.String())
	}
	return adapter.store.RegisterResolutionKey(ctx, ResolutionKeyRow{
		TenantID:               registration.TenantID.String(),
		CustomerAccountID:      registration.CustomerAccountID.String(),
		Scope:                  registration.Scope.String(),
		LegalEntity:            registration.LegalEntity.String(),
		AnchorPolicy:           SubmissionOccurrenceAnchorPolicy,
		RequiredBases:          bases,
		SettlementCounterparty: registration.SettlementCounterparty.String(),
		SettlementChargeScope:  registration.SettlementChargeScope.String(),
		SettlementCurrency:     registration.SettlementCurrency.String(),
		CreditLevel:            registration.CreditLevel.String(),
		CreditChargeType:       registration.CreditChargeType.String(),
	}, registration.Revision)
}

// Validate 是 Register 落库之前那一道判。单独露出来，是为了让在线口在开事务之前就把「改载荷才会好」的拒绝与依赖故障分开答；
// 它交回的句子是给登记方看的理由。
func (registration ResolutionKeyRegistration) Validate() error {
	if registration.TenantID.String() == "" ||
		registration.CustomerAccountID.String() == "" ||
		registration.Scope.String() == "" ||
		registration.LegalEntity.String() == "" {
		return fmt.Errorf("每一项键参数都必须显式给出")
	}
	if registration.Revision.BaseVersion < 0 {
		return fmt.Errorf("在哪一版上改要给正整数，给账户登第一版时留空")
	}
	if registration.Revision.BaseVersion == 0 && !registration.Revision.EffectiveFrom.IsZero() {
		return fmt.Errorf("第一版从来都作数，不填起用时刻；起用时刻只随改版给")
	}
	if len(registration.RequiredBases) == 0 {
		return fmt.Errorf("必需依据种类至少一项")
	}
	seen := make(map[pcdomain.CommercialObjectKind]bool, len(registration.RequiredBases))
	for _, kind := range registration.RequiredBases {
		if kind.String() == "" {
			return fmt.Errorf("必需依据种类含集合外取值")
		}
		// 价格规则要求键携带价格方向（ADR-0034 含则必填），本登记面没有那一维——放行
		// 等于登记一个永远立不起来的键。结算政策已随 ADR-0080 放行（见下方三维校验），
		// 信用政策随 ADR-0127 承载两维（见 validateCredit）。库内 CHECK 同拦。
		if kind == pcdomain.PriceRuleObject {
			return fmt.Errorf("%s 需要键携带额外选择维度，本登记面不承载", kind)
		}
		if seen[kind] {
			return fmt.Errorf("必需依据种类重复：%s", kind)
		}
		seen[kind] = true
	}
	if err := registration.validateSettlement(seen[pcdomain.SettlementPolicyObject],
		seen[pcdomain.CustomerContractObject]); err != nil {
		return err
	}
	return registration.validateCredit(seen[pcdomain.CreditPolicyObject])
}

// validateSettlement 是 ADR-0044「含则必填、不含则必缺」加 ADR-0080「要结算就要合同」在
// 登记面的一道。库内 `..._settlement_paired` 是同一判据的第二道镜像，不是唯一一道。
func (registration ResolutionKeyRegistration) validateSettlement(needsSettlement, needsContract bool) error {
	given := 0
	for _, dimension := range []string{
		registration.SettlementCounterparty.String(),
		registration.SettlementChargeScope.String(),
		registration.SettlementCurrency.String(),
	} {
		if dimension != "" {
			given++
		}
	}
	if !needsSettlement {
		if given > 0 {
			return fmt.Errorf("不要结算依据的登记不得携带结算维度")
		}
		return nil
	}
	if given < 3 {
		return fmt.Errorf("要结算依据就必须登记结算相对方、费用范围与币种三维")
	}
	// 合同维由闭包解出的合同来填；不请求合同就永远没人填得上（ADR-0080）。
	if !needsContract {
		return fmt.Errorf("要结算依据就必须一并要客户合同——结算政策按哪一版合同选，由本闭包解出")
	}
	return nil
}

// validateCredit 是 ADR-0127 决定二「请求信用依据必填、其余请求必缺」在登记面的一道。库内
// `..._credit_paired` 是同一判据的第二道镜像，不是唯一一道。
//
// 与 validateSettlement 只差一条：这里没有「要信用就要合同」。信用政策不引用同一闭包正在解的
// 别的成员，两维都由登记方给全，没有要等闭包填的一格——所以两维齐了就是齐了。
func (registration ResolutionKeyRegistration) validateCredit(needsCredit bool) error {
	given := 0
	for _, dimension := range []string{
		registration.CreditLevel.String(),
		registration.CreditChargeType.String(),
	} {
		if dimension != "" {
			given++
		}
	}
	if !needsCredit {
		if given > 0 {
			return fmt.Errorf("不要信用依据的登记不得携带信用维度")
		}
		return nil
	}
	if given < 2 {
		return fmt.Errorf("要信用依据就必须登记商业权限等级与费用类型两维")
	}
	return nil
}

// FormResolutionKey 把一次消费方查询折成闭包解析键。
//
// 目的钉死在`接受控制`：商业依据适配器只服务接受流（其 adoptedResolution 注释），
// 计价目的的键要求价格方向等另一套维度，届时按新决定另开登记面。
//
// submittedAt 是这一版提交的来源发生时间，口径的版本与选择锚点都按它。
//
// 查无行交回 (zero, false, nil)——显式未配置，与读取失败（error）分格：前者等租户
// 登记，后者等依赖恢复，压成一格调用方就不知道该催人还是该重试。
func (adapter *CommercialResolutionKeys) FormResolutionKey(
	ctx context.Context,
	query psports.CommercialBasisQuery,
	submittedAt time.Time,
) (pcdomain.ClosureResolutionKey, bool, error) {
	none := pcdomain.ClosureResolutionKey{}
	tenant := query.Identity.TenantID().String()
	customer := query.Identity.CustomerAccountID().String()
	if tenant == "" || customer == "" {
		return none, false, fmt.Errorf("form resolution key: tenant and customer account are required")
	}

	row, found, err := adapter.store.FindResolutionKey(ctx, tenant, customer, ResolutionKeyAsOf{SubmittedAt: submittedAt})
	if err != nil {
		return none, false, fmt.Errorf("form resolution key: %w", err)
	}
	if !found {
		return none, false, nil
	}

	key, err := ClosureKeyOfRow(row, submittedAt)
	if err != nil {
		return none, false, fmt.Errorf("form resolution key: %w", err)
	}
	return key, true, nil
}

// ClosureKeyOfRow 把一版登记折成在 submittedAt 提交的委托所用的闭包解析键。接受流与登记面上的核对都走这一处：各折各的，页面上说
// 齐了的依据，接单时可能按另一套键去找。
func ClosureKeyOfRow(row ResolutionKeyRow, submittedAt time.Time) (pcdomain.ClosureResolutionKey, error) {
	none := pcdomain.ClosureResolutionKey{}
	var err error
	key := pcdomain.ClosureResolutionKey{Purpose: pcdomain.AcceptanceControlPurpose}
	if key.TenantID, err = pcdomain.NewTenantID(row.TenantID); err != nil {
		return none, err
	}
	if key.CustomerAccountID, err = pcdomain.NewCustomerAccountID(row.CustomerAccountID); err != nil {
		return none, err
	}
	if key.Scope, err = pcdomain.NewCommercialScopeReference(row.Scope); err != nil {
		return none, err
	}
	if key.LegalEntityCandidate, err = pcdomain.NewLegalEntityReference(row.LegalEntity); err != nil {
		return none, err
	}
	anchorPolicy, err := pcdomain.NewAnchorPolicyVersion(row.AnchorPolicy)
	if err != nil {
		return none, err
	}
	if key.Anchor, err = pcdomain.NewSelectionAnchor(submittedAt, anchorPolicy); err != nil {
		return none, err
	}
	key.RequiredBases = make([]pcdomain.CommercialObjectKind, 0, len(row.RequiredBases))
	for _, name := range row.RequiredBases {
		kind, err := commercialKindFrom(name)
		if err != nil {
			// 库内 CHECK 放行的名字都在领域封闭集里（它只比封闭集少 PRICE_RULE，见 commercialKindFrom
			// 头注），读到一个译不回去的名字说明库与领域已经分叉，那要人来看，不能就地当成没登记。
			return none, err
		}
		key.RequiredBases = append(key.RequiredBases, kind)
	}
	if key.Settlement, err = settlementSelectorFromRow(row); err != nil {
		return none, err
	}
	if key.Credit, err = creditSelectorFromRow(row); err != nil {
		return none, err
	}
	return key, nil
}

// settlementSelectorFromRow 把登记行上的三维折成闭包键上的选择器。三维全缺时交回零值，
// 那是「本次不要结算依据」的正常形状。
//
// 合同维一律不填：它由 ResolveCommercialClosure 解出客户合同之后补上（ADR-0080）。这里
// 若顺手塞一个，闭包键的最小身份当场就不成立——那道校验挡的正是本函数这一手。
func settlementSelectorFromRow(row ResolutionKeyRow) (pcdomain.SettlementSelector, error) {
	none := pcdomain.SettlementSelector{}
	if row.SettlementCounterparty == "" && row.SettlementChargeScope == "" && row.SettlementCurrency == "" {
		return none, nil
	}
	var selector pcdomain.SettlementSelector
	var err error
	if selector.Counterparty, err = pcdomain.NewCounterpartyReference(row.SettlementCounterparty); err != nil {
		return none, err
	}
	if selector.ChargeScope, err = pcdomain.NewChargeScopeReference(row.SettlementChargeScope); err != nil {
		return none, err
	}
	if selector.Currency, err = pcdomain.NewCurrencyCode(row.SettlementCurrency); err != nil {
		return none, err
	}
	return selector, nil
}

// creditSelectorFromRow 把登记行上的两维折成闭包键上的信用选择器。两维全缺时交回零值，那是
// 「本次不要信用依据」的正常形状（ADR-0127 决定二）。
//
// 两维都走非空引用值的构造门，没有 commercialKindFrom 那样的集外判读：商业权限等级是租户的
// 版本化业务授权，party-commercial 不预设它有哪几档，费用类型同理——库内 `..._credit_not_blank`
// 与这里各拦一道「空串冒充在场」，别的它们无从判。与结算不同，这里没有一维要留给闭包填。
func creditSelectorFromRow(row ResolutionKeyRow) (pcdomain.CreditSelector, error) {
	none := pcdomain.CreditSelector{}
	if row.CreditLevel == "" && row.CreditChargeType == "" {
		return none, nil
	}
	var selector pcdomain.CreditSelector
	var err error
	if selector.Level, err = pcdomain.NewAuthorityLevel(row.CreditLevel); err != nil {
		return none, err
	}
	if selector.ChargeType, err = pcdomain.NewChargeTypeReference(row.CreditChargeType); err != nil {
		return none, err
	}
	return selector, nil
}

// commercialKindFrom 把登记行上的名字译回 party-commercial 的类别。名集是 pcdomain.CommercialObjectKind.String()
// 的反向，全集都译；库内 `..._bases_closed` 白名单比它少 PRICE_RULE——价格方向那一维本登记面不承载（迁移 0008
// 头注的理由），那格由 ResolutionKeyRegistration.validate「需要键携带额外选择维度，本登记面不承载」与库内 CHECK
// 拦在写入之前，不靠这里的名集；所以两边不是镜像，读口译得回 PRICE_RULE 不等于登记面收它。客户服务规则那一格
// 随 ADR-0136 决定三进来（迁移 0022 同笔）——索赔资格两维要按接受时闭包采用的客户服务规则版本选用，租户把它
// 列进必需依据时，这里得译得回去，接受流才成得了键。
func commercialKindFrom(name string) (pcdomain.CommercialObjectKind, error) {
	for _, kind := range []pcdomain.CommercialObjectKind{
		pcdomain.ServiceProductObject,
		pcdomain.CustomerContractObject,
		pcdomain.SupplierAgreementObject,
		pcdomain.AcceptanceRulePackageObject,
		pcdomain.PreAcceptanceFinancialControlPolicyObject,
		pcdomain.PriceRuleObject,
		pcdomain.SettlementPolicyObject,
		pcdomain.CreditPolicyObject,
		pcdomain.AuthorizationRuleObject,
		pcdomain.CustomerServiceRuleObject,
	} {
		if kind.String() == name {
			return kind, nil
		}
	}
	return pcdomain.CommercialObjectKindInvalid, fmt.Errorf("unknown commercial object kind %q", name)
}
