package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件是结算与核算四张管理台页的伴生列表读端口（ADR-0077，票
// admin-skeleton-closure-batch/04）。读口不与既有写口共接口——扩写侧接口会拆全部写侧
// 测试替身，伴生读端口另立（ADR-0077 Decision 五）。
//
// 上列的是**登记册的照实转写**：目录上列不重建领域对象、不形成判断、不下推任何处置
// 参数。派生只到求和与计数为止，且只在同一族登记册内求（判据同 collectionremittance
// CodSubledgerCatalogueRead：派生是求和不是判断）。
//
// 租户在方法签名上（ADR-0077 Decision 五）；Limit 必须为正，每页多大由接入面按渠道
// 契约裁决，读口只拒绝无意义的取值；空登记册如实交回空列表（Decision 四：空册本身
// 就是内容，续办是登记责任方去登记口登记，不折成未配置）。
//
// **可选值两种词形，分别对应两种缺席**：可选引用用空串——库上每个引用列都带
// btrim(...) <> '' 的非空白门，非空即真值，空串因此只可能是「这一格没有登记」；可选
// 时刻用 *time.Time——零时刻是一个合法时间值，用它兼表「没发生过」会让两态在类型上
// 分不开，而这两态要人做的事相反（未确认要人去确认，确认于零时要人去查数据）。

// ChargeConfirmationBasisEntry 是一笔客户费用已到达的一种确认依据：依据种类、依据
// 引用与登记时刻，照 charge_confirmation_basis 转写。
//
// 「到了哪几种依据」与「这类费用要哪一种」是两张表两个答案，核对是两者的交集——迁移
// 0009 分两张表正是为了让`确认条件已满足`没有第三条成立路径，读面照此分两格上列，
// 不代算交集。
type ChargeConfirmationBasisEntry struct {
	BasisKind  string
	Basis      string
	RecordedAt time.Time
}

// CustomerChargeCatalogueRow 是客户费用册上列的一行：费用身份、费用项目、采用的
// 评价引用、阶段、币种三件组、确认留痕，外加该费用已到达的确认依据与目录对该费用
// 项目要求的依据种类。
//
// 币种三件组（原币、合同结算币、换算依据）整组上列不拆散：CONTEXT 明写三件是一条
// 费用从同一个评价采用来的一组，拆开呈现会让读者以为可以各自停在不同评价上。同币种
// 时 ConversionStep 为空是库上 customer_charge_conversion_present 的正面结果，不是缺
// 数据。
//
// RequiredBasisKind 为空表示该费用项目在确认条件目录里没有行——目录内容属实例半边，
// 没有租户时整张表是空的。它与「配了但依据没到」（RequiredBasisKind 有值而
// ConfirmationBases 里没有那一种）是两个不同的答案，读面分两格摆开，由读的人判，
// 不共用一格。
// 确认时固定的七项（责任法人、结算相对方、收付方向、结算账户、合同或责任依据、主要
// 计费范围、来源事实）随 ADR-0087 决定一入册，读面照册转写。它们在非确认行上一律为空，
// 那是库上 customer_charge_confirmation_facts_coupled 的正面结果——「这一行还没确认」，
// 不是缺数据；票 admin-skeleton-closure-batch/04 当初按「册级缺席即撤栏」撤掉的那几栏
// 因此可以照册加回，缺席从册级降成了行级。
type CustomerChargeCatalogueRow struct {
	Charge               string
	FeeItem              string
	Evaluation           string
	Stage                string
	OriginalCurrency     string
	OriginalMinor        int64
	SettlementCurrency   string
	SettlementMinor      int64
	ConversionStep       string
	ConfirmationBasis    string
	ResponsibleEntity    string
	Counterparty         string
	ChargeDirection      string
	SettlementAccount    string
	ContractBasis        string
	PrimaryChargingScope string
	SourceFact           string
	FormedAt             time.Time
	ConfirmedAt          *time.Time
	RequiredBasisKind    string
	ConfirmationBases    []ChargeConfirmationBasisEntry
	// AttributionDate 是已形成的结算归属日（YYYY-MM-DD），没形成为空。BilledOn 是这笔费用所在的未作废对账单号，没出账为空。
	AttributionDate string
	BilledOn        string
	// Superseded 为真表示这一笔预估已被替代、不再确认。SupersededBy 是替代了它的后一代费用；新一代评价合计为零时没有新预估，
	// 这一笔照样被替代，只有 Superseded 为真、SupersededBy 为空串。两格都空表示没有被替代。
	Superseded   bool
	SupersededBy string
	// Adjustments 是挂在这一笔上的调整，按形成时点。空切片表示没有。
	Adjustments []CustomerChargeAdjustmentEntry
	// Parcels 是形成这笔费用的计价请求指名的包裹（委托级请求是当时的各件），按包裹号。确认前上面的来源事实还空着，财务要
	// 靠它认出这是哪一票的费用；确认后它与来源事实指的是同一件。
	Parcels []string
	// PendingCounterparty 是费用形成时已登好、确认时才固定到这一行的结算相对方（确认事实册）。确认后为空串，以 Counterparty
	// 为准：两格不同时出现，页面不必判哪一格作数。
	PendingCounterparty string
	Progress            CustomerChargeProgress
}

// CustomerChargeAdjustmentEntry 是客户费用册上的一笔调整，照调整册转写。
// Evaluation 是造成这笔调整的销售评价。计价纠错必有；商业让利没有评价，这一格为空——重量与来源只在评价上有一份，
// 册上只带出引用，不在调整行上另抄重量。
type CustomerChargeAdjustmentEntry struct {
	Adjustment      string `json:"adjustment"`
	Kind            string `json:"kind"`
	Direction       string `json:"direction"`
	SettlementMinor int64  `json:"settlementMinor"`
	Evaluation      string `json:"evaluation"`
	// Authorization 是商业让利凭的那份授权；别的种类为空。
	Authorization string `json:"authorization"`
	// FinalOutcomeRateBps 只在按终局计收的那一种上有：按原费用的万分之几收。
	FinalOutcomeRateBps *int32    `json:"finalOutcomeRateBps"`
	FormedAt            time.Time `json:"formedAt"`
	// BilledOn 是带走它的那张未作废对账单；为空即还没出账。
	BilledOn string `json:"billedOn"`
}

// SupplierExpectedCostCatalogueRow 是供应商预期成本版本册上列的一行。
//
// 它与客户费用分成两个列表而不是并进一张`费用明细`表：CONTEXT 把「供应商预期成本」
// 与「费用明细」立为两个词条，并明禁「内部预期伪装成供应商主张」——合成一张，
// 两族行就会共用一套栏目，而那套栏目里没有任何东西还在说这一行是内部预期。
//
// 列上没有账单主张、审核应付或付款字段，与 0008 的表面一致：那道分界在表上与在
// 类型上同样是结构性的。PriorVersion 与 CorrectionReason 成对为空表示这是首版——
// 计价纠错换版本、原版本保留，一份成本的历史因此是多行而不是一行被改写。
//
// PurchaseRuleVersion 是评价命中的可执行价卡版本（GLOSSARY「可执行价卡版本」），不是 party-commercial
// 的价格规则版本；它随库列 purchase_rule_version 与报文字段 purchaseRuleVersion 同名，列名与字段名
// 是库表与管理台已读的契约，改名要一并迁移，所以沿用。
type SupplierExpectedCostCatalogueRow struct {
	Version             string
	Occurrence          string
	OccurrenceReason    string
	OccurrenceVersion   string
	OccurredAt          time.Time
	FeeItem             string
	PurchaseRuleVersion string
	Agreement           string
	// Supplier 是 Agreement 那一版协议的供应商（ADR-0358 决定一）；本记录之前形成、还没补记的旧行为空串，读作「未记供应商」。
	Supplier           string
	Evaluation         string
	OriginalCurrency   string
	OriginalMinor      int64
	SettlementCurrency string
	SettlementMinor    int64
	ConversionStep     string
	PriorVersion       string
	CorrectionReason   string
	// Withdrawn 为真：这一版是失效纠错版本，它依的发生项已失效、这份成本不再成立；金额是被撤下那一笔的原样（ADR-0232 决定七）。
	Withdrawn bool
	// ReplacedBy 是接着纠正这一版的那一版；空着是链头。
	ReplacedBy string
	RecordedAt time.Time
	// 这一版所依发生项在运输履约那边的范围、事实依据与成员（包裹或集装单元），给人认出是哪一票、哪一段用；发生项那一版
	// 读不到时三格都空。只供呈现，不参与任何判断。
	OccurrenceScope   string
	OccurrenceBasis   string
	OccurrenceMembers []string
}

// ChargeCatalogueRead 是费用与计费页的伴生列表读端口：客户费用册与供应商预期成本
// 版本册各上各的，两册不合流（理由见 SupplierExpectedCostCatalogueRow）。两册各按自己的
// 声明（CustomerChargePages、SupplierExpectedCostPages）取一页。
type ChargeCatalogueRead interface {
	ListCustomerCharges(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomerChargeCatalogueRow], error)

	ListSupplierExpectedCosts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SupplierExpectedCostCatalogueRow], error)
	// ListSupplierCosts 上列该付给供应商的成本的一页，按 SupplierCostPages 的声明取。
	ListSupplierCosts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SupplierCostRow], error)
	// ListUnbilledSuppliers 上列还有成本没上账单的供应商的一页，按 UnbilledSupplierPages 的声明取。
	ListUnbilledSuppliers(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[UnbilledSupplierRow], error)
}

// StatementDisputeEntry 是针对某张对账单某笔费用提出的一项异议，照 statement_dispute
// 转写。裁定三件（结论、依据、时刻）同在或同缺，库上 statement_dispute_resolution_coupled
// 守着这一条；未裁定时三件皆空，读面不代填`待处理`——那会把「还没人裁」写成一个看起来
// 已经有人处置过的结论。
//
// DocumentNumber 与 DocumentNumberAbsence 恰有其一：有争议号就没有无号原因；没号时原因是上线前开立或单据编号时区
// 未配置（domain.DocumentNumberAbsence 的词形），读面不拿内部标识顶争议号（ADR-0355 决定十一）。
type StatementDisputeEntry struct {
	Dispute               string
	DocumentNumber        string
	DocumentNumberAbsence string
	Charge                string
	DisputedMinor         int64
	Reason                string
	OpenedAt              time.Time
	Resolution            string
	ResolutionRef         string
	ResolvedAt            *time.Time
}

// SubsequentInclusionEntry 是一笔进入后续账期的纳入关系，照 subsequent_inclusion
// 转写。行上没有金额——金额永远在费用或调整本体上，纳入只拥有关系（CONTEXT
// 「后续对账纳入」词条：`UC-SA-003` 只拥有纳入关系，不创建任何调整）。
// Adjustment 为空是 LATE_CHARGE 的正面形状（迁移 0007：迟到费用不得指名调整），
// 不是漏登。
type SubsequentInclusionEntry struct {
	Inclusion        string
	Kind             string
	OriginalPeriod   string
	SubsequentPeriod string
	Charge           string
	Adjustment       string
	IncludedAt       time.Time
}

// CustomerStatementCatalogueRow 是已发布对账单册上列的一行：单号、结算账户、周期、
// 币种、总额快照、发布与作废留痕，外加挂在本单上的异议与后续账期纳入。
//
// LineCount、AdjustmentCount 与 CompensationCount 是费用行、调整行与赔付行的**行数**，不是金额：明细本身不上列
// （一张单的明细是详情面的内容，不是目录行的内容），但「这张单里有几行」与「一行都
// 没有」得分得开。总额不由行数派生，两者各自照实转写——CONTEXT 要求总额严格等于所含
// 明细之和，那是写口的不变量，读口重算一遍只会在两处各说一套。
//
// VoidBasis 与 VoidedAt 成对为空表示未作废。作废不删行不改总额，替代单用新单号，
// 所以`已作废`是这一行上的留痕而不是它的消失。
type CustomerStatementCatalogueRow struct {
	StatementNumber string
	Account         string
	// LegalEntity 与 Counterparty 照结算账户册上那一户转写；册上没有这个账户时两格为空。
	LegalEntity  string
	Counterparty string
	Period       string
	Currency     string
	TotalMinor   int64
	// ReceivedMinor 是没撤销的核销分到这张单上的净额，冲减为正、加回为负，与求作用域已核销同一口径。单上总额为负的（退给客户的）
	// 要在别的单收钱时加回来抵掉，抵完它也是负的。
	ReceivedMinor        int64
	Progress             CustomerStatementProgress
	LineCount            int64
	AdjustmentCount      int64
	CompensationCount    int64
	PublishedAt          time.Time
	VoidBasis            string
	VoidedAt             *time.Time
	Disputes             []StatementDisputeEntry
	SubsequentInclusions []SubsequentInclusionEntry
}

// SupplierBillReceptionCatalogueRow 是供应商账单接收册上列的一行：主张身份与版本、
// 供应商、责任法人、账期、币种、主张行数与匹配数，以及该范围的审核授权是否已配置。
//
// 逐行匹配与主张明细不在目录行上（同 CustomerStatementCatalogueRow 那句），各行归详情面（ports.SupplierBillLineRead）；
// 目录行只上计数与求和，先要能分开「这份主张有行」与「一行都没有」。
//
// AuditAuthorityConfigured 照实转写而不是折成`可审核`：授权未配置时审核停在未决，
// 不默认放行也不虚构授权人（UC-SA-004）；把它译成一个动作可用性，就是在读面上替
// 审核步骤做了那个判断。
//
// 它是接收那一刻的快照：接收编排在接收时问一次审核授权册、写进接收行，之后不再改。审核步骤却在审核那一刻重读审核授权册，
// 所以「现在点审核会不会停在授权未配置」要看 AuditAuthorityConfiguredNow——读这一行时审核授权册上有没有这家供应商与这个
// 责任法人那一组。两格分开上列：把快照当现状，租户补登了审核人页面仍说没登；拿现状改写快照，又抹掉了接收时的事实。
//
// 账单册（票 document-numbering/11）在目录行上加几样汇总，都只是求和与计数，不判这份账单「对上了没有」：
//   - TotalClaimedMinor 是各行主张金额之和；
//   - ClassificationCounts 按逐行匹配分类（domain.MatchClassification 的 String()）计行数，分类原样作键，不折成 UC 结果语义里
//     的已匹配 / 部分匹配 / 未匹配——领域里逐行的走向是 domain.MatchClassification 的各个取值，那一层归并只在 UC 的结果语义里，
//     读面替它归并就是替匹配门再判一次；
//   - PayableLineCount 与 PayableMinor 是这一版各行上已形成审核应付的行数与金额之和（应付按主张与行回指，不带主张版本，
//     所以同一主张各版本上同一行的应付是同一份）；
//   - MatchedWithoutPayableCount 是分类为已匹配、却还没有审核应付的行数。它说的是事实，不说这些行「可审核」：审核授权、
//     应付归集账户与越权上限都可能没登，那由审核步骤答。
//
// 审核按行按金额范围给结果（ADR-0357 决定二至四），目录行另带这一版各行上的三个和，同是求和、不判，求法与
// domain.TallyLineDecisions 一致：RejectedMinor 是已拒绝的金额，OpenDisputeMinor 是直接给的争议减去点名它们的再审、仍在争议中的
// 金额，UndecidedMinor 是各行主张金额减去直接给的各段、还没有任何结果的金额（逐行算、不小于零）。已通过的就是 PayableMinor。
//
// ReceivedAt 是账单到达的业务时刻（录入的人照来件写），RecordedAt 是接收落库时刻，两者不同。Supplements 为空即不是追加
// 主张。OperationEvidence 是经运营决定口接收这一份的操作者（ADR-0340 决定三），为空读作这一份不记提交方。SupplierBillNumber 是
// 这份主张在供应商账单号册上的号（ADR-0357 决定一，不论哪一版带来），为空读作未记——不从主张标识里拆。
type SupplierBillReceptionCatalogueRow struct {
	Claim                       string
	ClaimVersion                string
	Supplier                    string
	LegalEntity                 string
	Period                      string
	Currency                    string
	LineCount                   int64
	MatchCount                  int64
	TotalClaimedMinor           int64
	ClassificationCounts        map[string]int64
	PayableLineCount            int64
	PayableMinor                int64
	MatchedWithoutPayableCount  int64
	RejectedMinor               int64
	OpenDisputeMinor            int64
	UndecidedMinor              int64
	SupplierBillNumber          string
	AuditAuthorityConfigured    bool
	AuditAuthorityConfiguredNow bool
	// Auditor 是此刻审核授权册上登的那一位，没登为空；登的不是操作者时照册上原样。Progress 与它读的是同一刻。
	Auditor string
	// EscalationApprover 是此刻登的升级审批人，没登为空。WaitsFor 是这一版此刻等谁定：要审的看还没有结果的各行，要再审的看还有
	// 争议没解的各行；超过越权升级上限的行等升级审批人，没登就仍等审核人。没有要定的为空。
	EscalationApprover string
	WaitsFor           []string
	Progress           SupplierBillProgress
	// ReplacedBy 是同一份主张最新的那一版，这一版就是最新的时为空。
	ReplacedBy        string
	ReceivedAt        time.Time
	Supplements       string
	OperationEvidence string
	RecordedAt        time.Time
}

// StatementCatalogueRead 是对账页的伴生列表读端口：客户对账单册（UC-SA-003）与供应商
// 账单接收册（UC-SA-004）各上各的。
//
// 账单接收册缺省按到达的业务时刻倒序上列（同刻按主张身份与版本，同向）：最新收到的账单总在第一页上。要找的那一份按
// SupplierBillReceptionFilter 精确检索在全册里找，或往后翻页。两册各按自己的声明（CustomerStatementPages、
// SupplierBillReceptionPages）取一页。
type StatementCatalogueRead interface {
	ListCustomerStatements(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomerStatementCatalogueRow], error)

	ListSupplierBillReceptions(
		ctx context.Context,
		tenant domain.TenantID,
		filter SupplierBillReceptionFilter,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SupplierBillReceptionCatalogueRow], error)
	// ListUnbilledAccounts 上列还有钱没出账的应收账户的一页，按 UnbilledAccountPages 的声明取。
	ListUnbilledAccounts(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[UnbilledAccountRow], error)
}

// SupplierBillReceptionFilter 是账单接收册的检索维：主张身份、供应商、供应商账单号（取账单号册，ADR-0357 决定一），各自精确相等、
// 逐字比；空串即不按这一维筛，几维同给取交集。登记表单要找页外更早的原账单、新登的账单不在页上时右栏要读回它，都靠它在全册里
// 找——只在取回的那一页里筛，册一超过一页就会静默找不到。给了账单号时，Supplier 比的是号册上的分配方，不是接收行的供应商。
// 账单号检索只认账单号册：票 11 期间「供应商/账单号」形的旧主张没进
// 册，按主张身份检索才找得到。
type SupplierBillReceptionFilter struct {
	Claim              string
	Supplier           string
	SupplierBillNumber string
}

// DisputedCustomerStatements 是「待对账」那一问的答案：挂着未了结争议的已发布客户对账单——单上的费用争议至少
// 一项还没有终局结果（未处理，或处理为待复核，见 domain.DisputeResolutionKind.Final），即还在等人核实或处置。
// 已作废的单不排除：作废不了结争议。
//
// 这是按单上已记的争议事实筛，不是替单下对账状态。对账状态（待确认、部分确认、已确认、存在争议）要连相对方确认
// 一起判，而本产品今天不记相对方确认，所以也不数「待确认」：把未作废的单都当待确认，就是拿「没有记录」冒充
// 「客户还没确认」。
//
// Count 是这样的单的全部张数，不受页、q 与筛选维截断（票 catalogue-read-pagination-rollout spec「已带计数与 truncated 的待办队列保留
// 这两格」）；Statements 是其中一页，行形与对账单册同一份；Next 与 Total 是这一页的游标与同一组条件下的总数，与
// cataloguepage.Result 同义。
type DisputedCustomerStatements struct {
	Count      int
	Next       string
	Total      int64
	Statements []CustomerStatementCatalogueRow
}

// StatementLineEntry 是一张已发布对账单上的一行费用：费用与它入单时的结算金额（最小币单位），照单上快照转写。FeeItem、AttributionDate
// 与 Parcels 照费用本体；费用不在册上时为空。
type StatementLineEntry struct {
	Charge          string
	AmountMinor     int64
	FeeItem         string
	AttributionDate string
	Parcels         []string
}

// StatementAdjustmentEntry 是与一张对账单有关的一笔调整。Direction 与 AmountMinor 照单上那一行；单没带走它时照调整本体。
//
// OriginalStatement 只在这笔调整由这张单带走、而它那笔费用出在另一张单上时有。CarriedOn 是带走它的那张没作废的单，还没有单带走它时
// 为空。SubsequentPeriod 是没有单带走它、却由人登过后续纳入时归到的那一期：截单不再自己带它。
type StatementAdjustmentEntry struct {
	Adjustment        string
	Charge            string
	Kind              string
	Direction         string
	AmountMinor       int64
	FeeItem           string
	Parcels           []string
	OriginalStatement string
	CarriedOn         string
	SubsequentPeriod  string
	FormedAt          time.Time
}

// StatementCompensationEntry 是对账单上的一行赔付，Claim 是它赔的那一项索赔的称呼。AmountMinor 为正是抵给客户的、从总额里减，为负是改定之后收回的、加回总额。
type StatementCompensationEntry struct {
	Compensation string
	Claim        string
	Parcel       string
	AmountMinor  int64
}

// StatementLines 是一张已发布对账单自己的费用行与赔付行，连同币种、发布与作废时刻：登记争议要从单上选费用、核金额不越行、核提出时刻
// 落在发布与作废之间（ADR-0354 决定一、三）。行取自单上的不可覆盖快照，不从费用册反查——费用册按页上列、也不认作废单。
type StatementLines struct {
	StatementNumber string
	Currency        string
	PublishedAt     time.Time
	VoidedAt        *time.Time
	Lines           []StatementLineEntry
	Compensations   []StatementCompensationEntry
	// Adjustments 是这张单带走的调整行；LaterAdjustments 是单上各行费用在这张单之外的调整——出账以后才登的，由后面的单带走。
	Adjustments      []StatementAdjustmentEntry
	LaterAdjustments []StatementAdjustmentEntry
}

// StatementLineRead 按租户与单号读一张单的费用行；单不在册答 false。
type StatementLineRead interface {
	FindStatementLines(ctx context.Context, tenant domain.TenantID, visible domain.CustomerVisibility, number string) (StatementLines, bool, error)
}

// DisputedStatementRead 按租户上列挂着未了结争议的客户对账单的一页，按 DisputedCustomerStatementPages 的声明取，缺省按单号排。
type DisputedStatementRead interface {
	ListDisputedCustomerStatements(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (DisputedCustomerStatements, error)
}

// FundsMappingEntry 是一条真实收付映射：把某笔外部资金事实指向一个未结项，照
// funds_mapping 转写。目标种类是封闭集，词表即 domain.SettlementTargetKind 的 String()。
// 映射不是核销——事实接收、金额责任确认、真实到账与核销是不同结果（CONTEXT
// 「真实收付映射」词条），所以映射与核销分两个列上列，不合成一格。
type FundsMappingEntry struct {
	Mapping    string
	TargetKind string
	Target     string
	Basis      string
	MappedAt   time.Time
	// Party 是目标那一头的往来单位，Number 是目标给人看的号（应付单号、索赔单据号、包裹号）。对账单与账户的标识本身就是给人看的，
	// 没有 Number。目标读不到时两格为空。
	Party  string
	Number string
}

// SettlementAllocationEntry 是一次核销里分给一处目标的那一份。
type SettlementAllocationEntry struct {
	Mapping     string
	TargetKind  string
	Target      string
	Direction   string
	AmountMinor int64
}

// SettlementApplicationEntry 是一次核销，照 settlement_application 转写。Allocations 是它分到的各处，AllocationCount 是份数。
// ReversalBasis 与 ReversedAt 成对为空表示未撤销——撤销形成可追溯的反向关系，不删除原核销历史。
type SettlementApplicationEntry struct {
	Application     string
	AppliedMinor    int64
	Basis           string
	AppliedAt       time.Time
	AllocationCount int64
	Allocations     []SettlementAllocationEntry
	ReversalBasis   string
	ReversedAt      *time.Time
}

// ExternalFundsFactCatalogueRow 是已采用外部资金事实册上列的一行：事实身份、来源
// 登记引用、事实种类、金额、业务发生时刻与更正留痕，外加挂在本事实上的映射与核销。
//
// **AppliedMinor 与 ReversedMinor 是两笔各算各的和，不是一个净额。** 前者只加未撤销
// 的核销，后者只加已撤销的；UnappliedMinor = 事实金额 − AppliedMinor，外部更正把金额改到已核销合计以下时为负、
// 不截成 0（读面上超核就是这个负数）。三个数摆开
// 是因为「从未核销过」与「核销过又撤销了」在一个净额上长着同一张脸，而这两态的续办
// 相反：前者要人去分配，后者要人去看当初为什么撤。撤销不删历史，所以那一截金额必须
// 在某处仍然看得见。
//
// 事实种类照实转写不译成收付方向：kind 的封闭集是 domain.FundsFactKind，收到了钱与付出了钱各只有一格，折成收/付两向
// 会把「付款失败」与「资金退回」也压进去。
type ExternalFundsFactCatalogueRow struct {
	Fact   string
	Source string
	// Payer 是来源写明的付款人，照原样转写；来源没写的为空。
	Payer       string
	Kind        string
	Currency    string
	AmountMinor int64
	Version     string
	OccurredAt  time.Time
	Corrects    string
	CorrectedAt *time.Time
	// OperationEvidence 是采用当前链头那一版的操作证据（ADR-0236 决定三），空即那一路不记提交方。随行透出供审计读。
	OperationEvidence string
	AppliedMinor      int64
	ReversedMinor     int64
	UnappliedMinor    int64
	// CustomerScopeCount 是这条事实经对账单或账户映射落到的客户应收作用域个数：1 即除核到应付、贷项或金额本体的部分外
	// 都记入那一个作用域的入账余额，大于 1 即按核销记入——每个作用域只记指向它的分配（ADR-0283）。UnscopedUnappliedMinor
	// 是这时还没分到任何一个作用域头上的累计未分配：收款的这一截不计入任何作用域，退回的这一截在每个作用域都先扣；只落到
	// 一个或零个作用域时为 0（那一截要么记在那个作用域上，要么本来就不是客户收款这一支）。不并进 UnappliedMinor：「未分配」与「未分配
	// 而且哪个作用域都没记它」续办不同，后者要人先把钱分到作用域上，余额才放行。
	CustomerScopeCount     int64
	UnscopedUnappliedMinor int64
	// Settled 说这笔钱已经没有要再分的：全核完了，付款失败没有钱动过，整笔认作代收本金，或退给客户的已经记到它同币种的那一个账户上。
	// 核过头的、分到的对账单作废了的不算，那要人去撤；退款认到几个账户的也不算，没分清之前每个账户都按全额扣着。
	Settled bool
	// VoidedStatements 是没撤销的核销分到、而已经作废的那几张对账单：钱挂在作废的单上，替代单照旧显示一分没收。
	VoidedStatements []string
	ApplicationCount int64
	Mappings         []FundsMappingEntry
	Applications     []SettlementApplicationEntry
}

// FundsApplicationCatalogueRead 是收付款核销页的伴生列表读端口。行对象是已采用的
// 外部资金事实，映射与核销挂在它下面——页的行对象就是「已确认外部收付款及其分配
// 关系」，不是对账单（收付款事实与核销关系同对账单分别管理）。按 ExternalFundsFactPages 的声明取一页。
type FundsApplicationCatalogueRead interface {
	ListExternalFundsFacts(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ExternalFundsFactCatalogueRow], error)
}

// OperatingComponentEntry 是经营结果的一个组成项：来源金额身份、对指标的封闭二向
// （INCREASES / DECREASES）与金额。
//
// 组成逐项上列而不只给毛利：CONTEXT 硬要求审核应付与供应商费用贷项按各自借贷方向
// 分别计入一次，「当前有效审核应付」不得被解释为已经静默净含贷项——净额把这条要求
// 抹掉之后，页面上再也看不出它有没有被遵守。
// Role 照册上原样转写（ADR-0087 决定三补的角色维）。读面不按 Source 猜某一项是客户侧
// 还是审核应付还是贷项——那正是票 admin-skeleton-closure-batch/04 撤掉经营页四栏的理由：
// 由读面代贴标签，等于把那条硬要求重新藏起来。现在角色在册上，转写它就是如实。
//
// 也不在这里按角色合计成四栏：合计是页面按角色分组就能做的事，读面多做一层就多一处
// 定义，而两处一旦不一致，页面上看到的是没人验过的那个数（同 MarginMinor 那条理由）。
type OperatingComponentEntry struct {
	Source      string
	Role        string
	Effect      string
	AmountMinor int64
	// Conversion 只在按本位币换算过的那一项上有：原币金额与所用汇率序列版本。
	Conversion *domain.ComponentConversion
	// Allocation 只在从共享金额分来的那一项上有：分摊结果、来源金额、分法与这一件的权重。
	Allocation *domain.ComponentAllocation
	// 下面四格是读口对着来源查回来的、给人认这一项用的：哪家供应商、哪个费用项目、计的是哪一段或哪个报关批次。快照上只存来源
	// 标识，这几格不进快照、也不参与毛利；来源查不到的那一格是空串，页面照旧只显来源标识。
	Supplier    string
	FeeItem     string
	Segment     string
	Declaration string
}

// OperatingResultCatalogueRow 是经营结果快照册上列的一行：口径三件（分析范围、账期、
// 基准）、币种、组成、毛利、计算版本与截至时点。
//
// MarginMinor 照库上那一列转写，读面不重算：毛利只能派生不能直接修改，而派生它的门
// 在写口（重建时复验组成与毛利是否相符）。读口再算一遍就成了第二处定义，且两处一旦
// 不一致，页面上看到的会是读口那个没人验过的数。负毛利即经营损失，不另立一列——同一
// 个数按正负分两列会让「零」落进两列都不占的缝里。
type OperatingResultCatalogueRow struct {
	Scope       string
	Period      string
	Basis       string
	Currency    string
	MarginMinor int64
	Version     string
	AsOf        time.Time
	Corrects    string
	RecordedAt  time.Time
	Components  []OperatingComponentEntry
}

// AllocationPortionEntry 是一次成本分摊里归因到某个分析对象的一份份额。
type AllocationPortionEntry struct {
	Target      string
	AmountMinor int64
}

// CostAllocationCatalogueRow 是成本分摊册上列的一行：来源金额与身份、采用的规则版本、
// 份额、未分摊余额、版本与纠错回指。
//
// UnallocatedMinor 照实转写：已分摊与未分摊之和严格等于来源金额是写口的不变量，未分摊
// 余额是第一类结果不是尾差——没有合格对象或分母为零时来源金额整笔留在这里等新依据，
// 读面把它显式摆出来，不折进份额里凑平。
// Portions 为空数组即「全额未分摊」，库上 portions 允许空数组正是为这一格。
//
// Supplier、FeeItem、Segment 与 Declaration 是读面对着来源查回、给人认这笔钱用的，同 OperatingComponentEntry；查不到的空着。
type CostAllocationCatalogueRow struct {
	Allocation string
	Source     string
	// Side 是这笔金额在哪一侧：同一笔成本预估与应付各分一次，客户费用也有按票收的。不是照直接毛利的规则分的为空。
	Side             SharedSide
	Supplier         string
	FeeItem          string
	Segment          string
	Declaration      string
	SourceMinor      int64
	Currency         string
	Rule             string
	UnallocatedMinor int64
	Version          string
	AllocatedAt      time.Time
	Corrects         string
	RecordedAt       time.Time
	Portions         []AllocationPortionEntry
}

// OperatingCatalogueRead 是经营核算页的伴生列表读端口：经营结果快照册与成本分摊册。
// 两册同属 UC-SA-006（分摊与指标由同一个用例形成、经同一个 OperatingIntent 交下游），
// 因此同页上列；分摊只改变经营归因，不转移原债权债务责任，故它不出现在费用页。两册各按
// 自己的声明（OperatingParcelPages、CostAllocationPages）取一页。
type OperatingCatalogueRead interface {
	// ListOperatingParcels 一件包裹一行，已经派生的毛利与答不出的当前答案都在这一行上。判不出、成本不全、待判断与「还没有结果」
	// 不是同一句话。
	ListOperatingParcels(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[OperatingParcelRow], error)

	ListCostAllocations(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CostAllocationCatalogueRow], error)

	// OperatingBasisAdoption 答这户有没有登记采用。没登记不是空的结果列表。
	OperatingBasisAdoption(ctx context.Context, tenant domain.TenantID) (OperatingBasisAdoptionAnswer, error)

	// PendingDirectOperatingRederive 答这户有没有还没走完的重算请求：有，列出的毛利可能还是旧口径。
	PendingDirectOperatingRederive(ctx context.Context, tenant domain.TenantID) (DirectOperatingRederiveStanding, bool, error)
}
