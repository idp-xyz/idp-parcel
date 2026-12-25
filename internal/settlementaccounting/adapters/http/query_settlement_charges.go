package settlementhttp

import (
	"context"
	"net/http"
	"net/url"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ChargeCatalogueReader 是本端点消费的读口：客户费用册与供应商预期成本版本册两本
// 册子的列表读面（票 admin-skeleton-closure-batch/04），连同从成本与账单合出来的两份：该付给供应商的成本、等账单的供应商。
type ChargeCatalogueReader interface {
	ListCustomerCharges(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CustomerChargeCatalogueRow], error)
	ListSupplierExpectedCosts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SupplierExpectedCostCatalogueRow], error)
	ListSupplierCosts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.SupplierCostRow], error)
	ListUnbilledSuppliers(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.UnbilledSupplierRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ ChargeCatalogueReader = ports.ChargeCatalogueRead(nil)

// 业务结果的封闭集合：两本册子各占一格。空册如实答空列表走 2xx 成格，不折成未配置
// （ADR-0077 Decision 四：空册的续办是登记责任方去登记口登记，未配置的续办是接入方
// 去配置渠道）。
const (
	outcomeCustomerChargesListed       = "CUSTOMER_CHARGES_LISTED"
	outcomeSupplierExpectedCostsListed = "SUPPLIER_EXPECTED_COSTS_LISTED"
)

// registry 查询参数的封闭集（未知值坏请求），判据同 /customs-ports-paths。
const (
	registryCustomerCharge       = "customer-charge"
	registrySupplierExpectedCost = "supplier-expected-cost"
)

// MustTranslateEvaluationRefs 是费用行自己的评价引用：计价一侧造不出标识，读口整批报错。
type MustTranslateEvaluationRefs []string

// AbsentIfUntranslatableEvaluationRefs 是调整上的评价引用：造不出标识的那一个缺席，其余照常交回。
type AbsentIfUntranslatableEvaluationRefs []string

// PricedWeightAndOriginReader 按评价标识回答计价重量，连同评价用的实重、尺寸与它们的来源。费用行与调整共用这一口，
// 一页只问一次：费用行那组必须译得出，调整那组读不出就缺席。缺席时费用册仍列出，这几格空着；读口本身报错时整份答未形成。
type PricedWeightAndOriginReader interface {
	PricedWeightsAndOrigins(
		ctx context.Context,
		tenant domain.TenantID,
		mustTranslate MustTranslateEvaluationRefs,
		absentIfUntranslatable AbsentIfUntranslatableEvaluationRefs,
	) (map[string]PricedWeightAndOrigin, error)
}

// PricedWeightAndOrigin 是费用册上计价重量与来源的几格，两样分开印。PricedWeight 是评价进位之后的计价重量；ActualWeight 与
// DimensionSides（三边由长到短）是评价用的实重与尺寸，Kind 用评价事实的种类词说它们出自实测还是申报。实重不印在计价
// 重量的键上：取较大者的卡上复测只把尺寸量大时，实重不变而计价重量变了。MeasurementSource 是恰好一条实际测量事实引用时
// 那次测量的来源身份，没有或多于一条时为空。
//
// 字段与提供方那一份逐一相同，装配处靠类型转换交过来：哪一边加了格另一边没加，编译就过不去，不会悄悄丢一格。
type PricedWeightAndOrigin struct {
	Kind              string
	PricedWeight      string
	PricedWeightUnit  string
	ActualWeight      string
	ActualWeightUnit  string
	DimensionSides    []string
	DimensionUnit     string
	MeasurementSource string
}

// NewQuerySettlementChargesEndpoint 交回费用与计费页两本册子的 HTTP 入口
// （GET /settlement-charges，票 admin-skeleton-closure-batch/04）。
//
// 两册共用一个端点按 `registry` 分派，各自成形：客户费用与供应商预期成本的行形状
// 互不相同（前者有阶段与确认依据、无价卡版本，后者有版本链与纠错原因、无阶段），
// 共享壳要么空出半数字段、要么把强类型折成 any（判据逐字同 visibilityhttp 的六种
// 目录行）。CONTEXT 另把两者立为两个词条并明禁「内部预期伪装成供应商主张」——合成
// 一张表，栏目里就再没有东西说得出这一行是内部预期。
//
// 全部行原样上列，**不下推确认条件、账期或口径参数**：哪笔该确认、该进哪个账期、
// 按哪个口径采用是各自唯一创建用例伺候的判断输入，查阅面收下判断参数就等于让目录
// 读口长出第二种「处置」语义（裁决同 /customs-ports-paths 不收评估时点那条）。翻页、
// 排序、阶段筛选与 q 由端点按各册的声明（ports.CustomerChargePages、ports.SupplierExpectedCostPages）
// 解码（ADR-0144 决定六）；按 registry 分派与解码都排在 Intake 之后（catalogue-read-pagination-rollout spec「端点先
// Intake、后解码查询参数」）。
func NewQuerySettlementChargesEndpoint(
	intake CatalogueQueryIntake,
	reader ChargeCatalogueReader,
	weights PricedWeightAndOriginReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		tenant := query.Scope.Tenant()
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}

		switch values.Get("registry") {
		case registryCustomerCharge:
			serveCustomerCharges(response, request, values, reader, weights, tenant, query.Scope.Customers(), query.Limit)
		case registrySupplierExpectedCost:
			serveSupplierExpectedCosts(response, request, values, reader, tenant, query.Limit)
		case registrySupplierCost:
			serveSupplierCosts(response, request, values, reader, tenant, query.Limit)
		case registryUnbilledSupplier:
			serveUnbilledSuppliers(response, request, values, reader, tenant, query.Limit)
		default:
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		}
	})
}

func serveCustomerCharges(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader ChargeCatalogueReader,
	weights PricedWeightAndOriginReader,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
) {
	pageQuery, err := ports.CustomerChargePages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListCustomerCharges(request.Context(), tenant, visible, limit, pageQuery)
	if err != nil {
		// 读不回是答案未形成，不是「空册」——伪装成后者会让一次该重试的故障变成终局。
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	origins := map[string]PricedWeightAndOrigin{}
	if weights != nil {
		mustTranslate := make(MustTranslateEvaluationRefs, 0, len(page.Rows))
		var absentIfUntranslatable AbsentIfUntranslatableEvaluationRefs
		for _, row := range page.Rows {
			mustTranslate = append(mustTranslate, row.Evaluation)
			for _, adjustment := range row.Adjustments {
				if adjustment.Evaluation != "" {
					absentIfUntranslatable = append(absentIfUntranslatable, adjustment.Evaluation)
				}
			}
		}
		loaded, err := weights.PricedWeightsAndOrigins(request.Context(), tenant, mustTranslate, absentIfUntranslatable)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		origins = loaded
	}
	// 空列表交回空数组而不是 null：调用方判「没有行」不该先判「有没有字段」。
	bodies := make([]customerChargeBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bases := make([]chargeConfirmationBasisBody, 0, len(row.ConfirmationBases))
		for _, basis := range row.ConfirmationBases {
			bases = append(bases, chargeConfirmationBasisBody{
				BasisKind:  basis.BasisKind,
				Basis:      basis.Basis,
				RecordedAt: rfc3339(basis.RecordedAt),
			})
		}
		adjustments := make([]chargeAdjustmentBody, 0, len(row.Adjustments))
		for _, adjustment := range row.Adjustments {
			body := chargeAdjustmentBody{
				Adjustment: adjustment.Adjustment, Kind: adjustment.Kind, Direction: adjustment.Direction,
				SettlementAmount: minorAmount(adjustment.SettlementMinor),
				Evaluation:       adjustment.Evaluation, Authorization: adjustment.Authorization,
				FinalOutcomeRateBps: adjustment.FinalOutcomeRateBps, FormedAt: rfc3339(adjustment.FormedAt), BilledOn: adjustment.BilledOn,
			}
			// 调整的重量取它自己的评价，不取费用行那一份：两代评价的计价重量可以不同，借项正是这个差。
			if adjustment.Evaluation != "" {
				body.pricedWeightBody = pricedWeightBodyOf(origins[adjustment.Evaluation])
			}
			adjustments = append(adjustments, body)
		}
		bodies = append(bodies, customerChargeBody{
			Charge:               row.Charge,
			FeeItem:              row.FeeItem,
			Evaluation:           row.Evaluation,
			Stage:                row.Stage,
			OriginalCurrency:     row.OriginalCurrency,
			OriginalAmount:       minorAmount(row.OriginalMinor),
			SettlementCurrency:   row.SettlementCurrency,
			SettlementAmount:     minorAmount(row.SettlementMinor),
			ConversionStep:       row.ConversionStep,
			ConfirmationBasis:    row.ConfirmationBasis,
			ResponsibleEntity:    row.ResponsibleEntity,
			Counterparty:         row.Counterparty,
			ChargeDirection:      row.ChargeDirection,
			SettlementAccount:    row.SettlementAccount,
			ContractBasis:        row.ContractBasis,
			PrimaryChargingScope: row.PrimaryChargingScope,
			Parcels:              row.Parcels,
			PendingCounterparty:  row.PendingCounterparty,
			Progress:             string(row.Progress),
			SourceFact:           row.SourceFact,
			FormedAt:             rfc3339(row.FormedAt),
			ConfirmedAt:          optionalInstant(row.ConfirmedAt),
			RequiredBasisKind:    row.RequiredBasisKind,
			ConfirmationBases:    bases,
			AttributionDate:      row.AttributionDate,
			BilledOn:             row.BilledOn,
			Superseded:           row.Superseded,
			SupersededBy:         row.SupersededBy,
			Adjustments:          adjustments,
			pricedWeightBody:     pricedWeightBodyOf(origins[row.Evaluation]),
		})
	}
	writeJSON(response, http.StatusOK, customerChargeListResponse{
		Outcome: outcomeCustomerChargesListed,
		Charges: bodies,
		Page:    page.Page(limit),
		Facets:  page.Facets,
	})
}

func serveSupplierExpectedCosts(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader ChargeCatalogueReader,
	tenant domain.TenantID,
	limit int,
) {
	pageQuery, err := ports.SupplierExpectedCostPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListSupplierExpectedCosts(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]supplierExpectedCostBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, supplierExpectedCostBody{
			Version:             row.Version,
			Occurrence:          row.Occurrence,
			OccurrenceReason:    row.OccurrenceReason,
			OccurrenceVersion:   row.OccurrenceVersion,
			OccurredAt:          rfc3339(row.OccurredAt),
			FeeItem:             row.FeeItem,
			PurchaseRuleVersion: row.PurchaseRuleVersion,
			Agreement:           row.Agreement,
			Supplier:            row.Supplier,
			Evaluation:          row.Evaluation,
			OriginalCurrency:    row.OriginalCurrency,
			OriginalAmount:      minorAmount(row.OriginalMinor),
			SettlementCurrency:  row.SettlementCurrency,
			SettlementAmount:    minorAmount(row.SettlementMinor),
			ConversionStep:      row.ConversionStep,
			PriorVersion:        row.PriorVersion,
			CorrectionReason:    row.CorrectionReason,
			Withdrawn:           row.Withdrawn,
			ReplacedBy:          row.ReplacedBy,
			RecordedAt:          rfc3339(row.RecordedAt),
			OccurrenceScope:     row.OccurrenceScope,
			OccurrenceBasis:     row.OccurrenceBasis,
			OccurrenceMembers:   row.OccurrenceMembers,
		})
	}
	writeJSON(response, http.StatusOK, supplierExpectedCostListResponse{
		Outcome: outcomeSupplierExpectedCostsListed,
		Costs:   bodies,
		Page:    page.Page(limit),
	})
}

type customerChargeListResponse struct {
	Outcome string               `json:"outcome"`
	Charges []customerChargeBody `json:"charges"`
	Page    cataloguepage.Page   `json:"page"`
	// Facets 给出走到每一步的各有几笔（progress）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// customerChargeBody 逐字段透出一条客户费用。
//
// 币种三件组（原币、合同结算币、换算依据）整组透出不拆散：CONTEXT 明写三件是一条
// 费用从同一个评价采用来的一组。同币种时 conversionStep 整键不出现，那是「这一步
// 不存在」的正面形状，不是缺数据。
//
// confirmedAt 未确认时整键不出现（不为它编造零时刻）；requiredBasisKind 为空表示该
// 费用项目在确认条件目录里没有行，与「配了但依据没到」（有 requiredBasisKind 而
// confirmationBases 里没有那一种）分成两格摆开，由读的人判——两者的续办不同：前者
// 要人去配条件，后者要人去催依据。
// 确认时固定的七项（ADR-0087 决定一）随 `omitempty` 透出：未确认行整键不出现，那是
// 「这一行还没确认」的正面形状，与 confirmedAt 同一处置。它们不合并成一个对象——七项
// 在册上是七列，报文里拆成一层嵌套会多出一个册上没有的层次。
type customerChargeBody struct {
	Charge               string                        `json:"charge"`
	FeeItem              string                        `json:"feeItem"`
	Evaluation           string                        `json:"evaluation"`
	Stage                string                        `json:"stage"`
	OriginalCurrency     string                        `json:"originalCurrency"`
	OriginalAmount       string                        `json:"originalAmount"`
	SettlementCurrency   string                        `json:"settlementCurrency"`
	SettlementAmount     string                        `json:"settlementAmount"`
	ConversionStep       string                        `json:"conversionStep,omitempty"`
	ConfirmationBasis    string                        `json:"confirmationBasis,omitempty"`
	ResponsibleEntity    string                        `json:"responsibleEntity,omitempty"`
	Counterparty         string                        `json:"counterparty,omitempty"`
	ChargeDirection      string                        `json:"chargeDirection,omitempty"`
	SettlementAccount    string                        `json:"settlementAccount,omitempty"`
	ContractBasis        string                        `json:"contractBasis,omitempty"`
	PrimaryChargingScope string                        `json:"primaryChargingScope,omitempty"`
	SourceFact           string                        `json:"sourceFact,omitempty"`
	FormedAt             string                        `json:"formedAt"`
	ConfirmedAt          string                        `json:"confirmedAt,omitempty"`
	RequiredBasisKind    string                        `json:"requiredBasisKind,omitempty"`
	ConfirmationBases    []chargeConfirmationBasisBody `json:"confirmationBases"`
	AttributionDate      string                        `json:"attributionDate,omitempty"`
	BilledOn             string                        `json:"billedOn,omitempty"`
	// superseded 为真表示这笔预估已被替代、不再确认，为假时整键不出现；supersededBy 只在有后继时给。新评价合计为零时没有
	// 后继，那笔预估照样被替代——只有 superseded 在场，页面据此分得清「被后一代接替」与「重估为零额」。
	Superseded   bool                   `json:"superseded,omitempty"`
	SupersededBy string                 `json:"supersededBy,omitempty"`
	Adjustments  []chargeAdjustmentBody `json:"adjustments"`
	// parcels 是形成这笔费用的计价请求指名的包裹；pendingCounterparty 是确认时才固定的相对方，确认后整键不出现。
	Parcels             []string `json:"parcels"`
	PendingCounterparty string   `json:"pendingCounterparty,omitempty"`
	// Progress 是走到哪、差什么（ports.CustomerChargeProgress）。
	Progress string `json:"progress"`
	// 计价重量与它的来源。读口没答的评价这几键整个不出现。键名写在 pricedWeightBody 一处，调整行嵌同一份。
	pricedWeightBody
}

// pricedWeightBody 是费用行与调整共用的计价重量与来源。键名只在这里写一次：调整上的同一组格必须与费用行逐字相同，
// 各写一遍会在加一格时只改到其中一边。
type pricedWeightBody struct {
	PricedWeight      string   `json:"pricedWeight,omitempty"`
	PricedWeightUnit  string   `json:"pricedWeightUnit,omitempty"`
	WeightSource      string   `json:"weightSource,omitempty"`
	ActualWeight      string   `json:"actualWeight,omitempty"`
	ActualWeightUnit  string   `json:"actualWeightUnit,omitempty"`
	DimensionSides    []string `json:"dimensionSides,omitempty"`
	DimensionUnit     string   `json:"dimensionUnit,omitempty"`
	MeasurementSource string   `json:"measurementSource,omitempty"`
}

func pricedWeightBodyOf(origin PricedWeightAndOrigin) pricedWeightBody {
	return pricedWeightBody{
		PricedWeight:      origin.PricedWeight,
		PricedWeightUnit:  origin.PricedWeightUnit,
		WeightSource:      origin.Kind,
		ActualWeight:      origin.ActualWeight,
		ActualWeightUnit:  origin.ActualWeightUnit,
		DimensionSides:    origin.DimensionSides,
		DimensionUnit:     origin.DimensionUnit,
		MeasurementSource: origin.MeasurementSource,
	}
}

type chargeAdjustmentBody struct {
	Adjustment       string `json:"adjustment"`
	Kind             string `json:"kind"`
	Direction        string `json:"direction"`
	SettlementAmount string `json:"settlementAmount"`
	// 造成这笔调整的销售评价。商业让利没有评价，整键不出现；重量与来源读不出时也不出现。
	Evaluation string `json:"evaluation,omitempty"`
	// Authorization 只在商业让利上有，FinalOutcomeRateBps 只在按终局计收的那一种上有；BilledOn 缺席即还没出账。
	Authorization       string `json:"authorization,omitempty"`
	FinalOutcomeRateBps *int32 `json:"finalOutcomeRateBps,omitempty"`
	FormedAt            string `json:"formedAt"`
	BilledOn            string `json:"billedOn,omitempty"`
	pricedWeightBody
}

// chargeConfirmationBasisBody 逐字段透出一种已到达的确认依据。「到了哪几种」与
// 「这类费用要哪一种」是两张表两个答案，本端点分两格上列，不代算交集——迁移 0009
// 分两张表正是为了让「确认条件已满足」没有第三条成立路径。
type chargeConfirmationBasisBody struct {
	BasisKind  string `json:"basisKind"`
	Basis      string `json:"basis"`
	RecordedAt string `json:"recordedAt"`
}

type supplierExpectedCostListResponse struct {
	Outcome string                     `json:"outcome"`
	Costs   []supplierExpectedCostBody `json:"costs"`
	Page    cataloguepage.Page         `json:"page"`
}

// supplierExpectedCostBody 逐字段透出一版供应商预期成本。
//
// 没有账单主张、审核应付或付款字段，与迁移 0008 的表面一致：预期成本属预估口径，
// 那道分界在表上与在报文上同样是结构性的。priorVersion 与 correctionReason 成对
// 缺席表示这是首版——计价纠错换版本、原版本保留，一份成本的历史因此是多行而不是
// 一行被改写。
//
// purchaseRuleVersion 是评价命中的可执行价卡版本（GLOSSARY「可执行价卡版本」），不是
// party-commercial 的价格规则版本；字段名是管理台已读的报文契约，改名属契约变更，所以沿用。
type supplierExpectedCostBody struct {
	Version             string `json:"version"`
	Occurrence          string `json:"occurrence"`
	OccurrenceReason    string `json:"occurrenceReason"`
	OccurrenceVersion   string `json:"occurrenceVersion"`
	OccurredAt          string `json:"occurredAt"`
	FeeItem             string `json:"feeItem"`
	PurchaseRuleVersion string `json:"purchaseRuleVersion"`
	Agreement           string `json:"agreement"`
	// supplier 是 agreement 那一版协议的供应商；本记录之前形成、还没补记的旧行整键不出现，读作未记——不填空串或「未知」，
	// 登记表单凭它按供应商筛（ADR-0358 决定四）。
	Supplier           string `json:"supplier,omitempty"`
	Evaluation         string `json:"evaluation"`
	OriginalCurrency   string `json:"originalCurrency"`
	OriginalAmount     string `json:"originalAmount"`
	SettlementCurrency string `json:"settlementCurrency"`
	SettlementAmount   string `json:"settlementAmount"`
	ConversionStep     string `json:"conversionStep,omitempty"`
	PriorVersion       string `json:"priorVersion,omitempty"`
	CorrectionReason   string `json:"correctionReason,omitempty"`
	// withdrawn 只随失效纠错版本出现：它依的发生项已失效，这一版说的是那份成本不再成立，金额是被撤下那一笔的原样。
	Withdrawn bool `json:"withdrawn,omitempty"`
	// replacedBy 是接着纠正这一版的那一版，链头上缺席：旧版连同它说清已经不作数。
	ReplacedBy string `json:"replacedBy,omitempty"`
	RecordedAt string `json:"recordedAt"`
	// 所依发生项的范围、事实依据与成员，给选预期成本的人认出是哪一票、哪一段；发生项那一版读不到时整键不出现。
	OccurrenceScope   string   `json:"occurrenceScope,omitempty"`
	OccurrenceBasis   string   `json:"occurrenceBasis,omitempty"`
	OccurrenceMembers []string `json:"occurrenceMembers,omitempty"`
}
