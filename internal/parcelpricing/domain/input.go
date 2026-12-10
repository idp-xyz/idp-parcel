package domain

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// EvaluationSubjectKind 区分「针对已受理包裹的评价」与「包裹尚不存在时做的试算」。
// 多家供应商比价发生在客户下定之前，所以后一种不是前一种的变体——下游任何环节都不得
// 把一次试算变成钱。
type EvaluationSubjectKind string

const (
	SubjectAcceptedPackage EvaluationSubjectKind = "ACCEPTED_PACKAGE"
	SubjectEstimate        EvaluationSubjectKind = "ESTIMATE"
	// SubjectShipment（委托，票级）与 SubjectMasterDocument（承运总单，主单级）是多个包裹的集合：
	// 服务按票、按主单计费的项目，输入带成员清单与合计量；金额向包裹的归因归 settlement-accounting。
	SubjectShipment       EvaluationSubjectKind = "SHIPMENT"
	SubjectMasterDocument EvaluationSubjectKind = "MASTER_DOCUMENT"
	// SubjectTransportChargeOccurrence 是运输收费发生项本身。一张承运商运单下的多件不一定是整份客户委托，
	// 同一委托上也可以有多笔发生项，所以不借用委托或承运总单。身份是发生项引用，版本留在结算的来源引用上。
	SubjectTransportChargeOccurrence EvaluationSubjectKind = "TRANSPORT_CHARGE_OCCURRENCE"
	// SubjectConsolidationUnit 是按一件计的集运单元（袋子）：承运商按袋收费，逐包裹的卡把袋子当一件，重量与外廓取节点
	// 给袋子称的实测，邮编路线取袋里各件一致的那一套。它不是包裹的集合，不带成员清单；金额向各件的归因归
	// settlement-accounting 的分摊。身份由 node-operations 拥有，本上下文不铸。
	SubjectConsolidationUnit EvaluationSubjectKind = "CONSOLIDATION_UNIT"
)

func (kind EvaluationSubjectKind) String() string { return string(kind) }

func (kind EvaluationSubjectKind) valid() bool {
	switch kind {
	case SubjectAcceptedPackage, SubjectEstimate, SubjectShipment, SubjectMasterDocument, SubjectTransportChargeOccurrence,
		SubjectConsolidationUnit:
		return true
	default:
		return false
	}
}

// aggregate 报出该主体是不是多个包裹的集合——这些主体的输入带成员清单而不带尺寸。
func (kind EvaluationSubjectKind) aggregate() bool {
	return kind == SubjectShipment || kind == SubjectMasterDocument || kind == SubjectTransportChargeOccurrence
}

// NewShipmentSubject 指名一个已受理的委托（ADR-0111 Decision 四）：身份由 parcel-shipment 拥有，本上下文不铸。
// 按 parcel-shipment 的语言，委托身份是主体，某一提交版本随快照的事实引用带——同一委托换代后成员清单可能变，
// 主体不变（票 price-card-shape-gaps/03 记的默认读法，待 PS owner 确认）。
func NewShipmentSubject(reference string) (EvaluationSubject, error) {
	if !trimmed(reference) {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectShipment, id: reference}, nil
}

// NewMasterDocumentSubject 指名一份承运总单（ADR-0111 Decision 四）：身份与版本由 transport-fulfillment 拥有。
// TF 今天没有承运总单登记册——这里只是形状，不造替身、不拿包裹或集运单元引用顶替；生产上形成一次主单级评价
// 要等 TF 立册。
func NewMasterDocumentSubject(reference string) (EvaluationSubject, error) {
	if !trimmed(reference) {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectMasterDocument, id: reference}, nil
}

// NewTransportChargeOccurrenceSubject 指名一个运输收费发生项。身份由 transport-fulfillment 拥有，本上下文不铸。
// 不收有效性版本：同一发生项换代后成员可能变，主体不变，版本在结算那一侧的来源引用上。
func NewTransportChargeOccurrenceSubject(reference string) (EvaluationSubject, error) {
	if !trimmed(reference) {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectTransportChargeOccurrence, id: reference}, nil
}

// NewConsolidationUnitSubject 指名一只按一件计的集运单元。身份由 node-operations 拥有，本上下文不铸。
func NewConsolidationUnitSubject(reference string) (EvaluationSubject, error) {
	if !trimmed(reference) {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectConsolidationUnit, id: reference}, nil
}

// MemberManifest 是票级 / 主单级评价输入的成员清单（ADR-0111 Decision 二）：成员包裹引用、合计实重、可缺的合计
// 体积重。件数就是成员数；合计计价重量是评价内按重量策略派生的中间结果，不在这里。它进语义摘要——同一主单
// 成员变了就是另一次评价。
// pieces 只在逐件求和时用：逐件实重与可缺的尺寸。没带（nil）的清单字节与引入这一格之前相同；合计后派生不读它。
type MemberManifest struct {
	members         []PackageID
	totalActual     Weight
	totalVolumetric *Weight
	pieces          []MemberPiece
}

// PieceMeasurementOrigin 标明这一件的实重与尺寸取自实测还是申报。空串只留给还没写这一格的旧快照；
// 新造的票级输入必须写上，免得把两种来源加进同一个合计却说不出每一件用的是哪一种。
type PieceMeasurementOrigin string

const (
	PieceMeasurementMeasured PieceMeasurementOrigin = "MEASURED"
	PieceMeasurementDeclared PieceMeasurementOrigin = "DECLARED"
)

func (origin PieceMeasurementOrigin) String() string {
	switch origin {
	case PieceMeasurementMeasured, PieceMeasurementDeclared:
		return string(origin)
	default:
		return ""
	}
}

func (origin PieceMeasurementOrigin) valid() bool {
	return origin.String() != ""
}

// MemberPiece 是逐件求和的快照里的一件：实重必备，尺寸可缺。卡要体积重而尺寸缺了，评价待判断，不退回合计体积重。
type MemberPiece struct {
	id         PackageID
	actual     Weight
	dimensions *Dimensions
	origin     PieceMeasurementOrigin
}

// NewMemberPiece 立一件的实重与可缺的尺寸。尺寸按传入的值复制，调用方随后改自己的那份不影响这一件。
func NewMemberPiece(id PackageID, actual Weight, dimensions *Dimensions) (MemberPiece, error) {
	piece := MemberPiece{id: id, actual: actual}
	if dimensions != nil {
		sides := *dimensions
		piece.dimensions = &sides
	}
	if !piece.valid() {
		return MemberPiece{}, ErrPricingInputInvalid
	}
	return piece, nil
}

func (piece MemberPiece) valid() bool {
	if !piece.id.valid() || !piece.actual.valid() {
		return false
	}
	if piece.origin != "" && !piece.origin.valid() {
		return false
	}
	return piece.dimensions == nil || piece.dimensions.valid()
}

func (piece MemberPiece) ID() PackageID        { return piece.id }
func (piece MemberPiece) ActualWeight() Weight { return piece.actual }

// MeasurementOrigin 标明这一件取的是实测还是申报。旧快照没写时第二个返回值为假。
func (piece MemberPiece) MeasurementOrigin() (PieceMeasurementOrigin, bool) {
	return piece.origin, piece.origin.valid()
}

// WithMeasurementOrigin 交回标明了取源的副本。两种来源不能混在一件上：实测是整份取用，申报也是整份。
func (piece MemberPiece) WithMeasurementOrigin(origin PieceMeasurementOrigin) (MemberPiece, error) {
	if !piece.valid() || !origin.valid() {
		return MemberPiece{}, ErrPricingInputInvalid
	}
	piece.origin = origin
	return piece, nil
}

// Dimensions 只在这一件带了尺寸时给出。
func (piece MemberPiece) Dimensions() (Dimensions, bool) {
	if piece.dimensions == nil {
		return Dimensions{}, false
	}
	return *piece.dimensions, true
}

// NewMemberManifest 立一份成员清单：至少一个成员、不重复；合计体积重可缺——缺了而卡按 MAX 计价时评价待判断，
// 不退回实重（与逐包裹缺尺寸同一条 CONTEXT 规则）。
func NewMemberManifest(members []PackageID, totalActual Weight, totalVolumetric *Weight) (MemberManifest, error) {
	manifest := MemberManifest{members: append([]PackageID(nil), members...), totalActual: totalActual}
	if totalVolumetric != nil {
		declared := *totalVolumetric
		manifest.totalVolumetric = &declared
	}
	sort.SliceStable(manifest.members, func(left, right int) bool {
		return manifest.members[left].String() < manifest.members[right].String()
	})
	if !manifest.valid() {
		return MemberManifest{}, ErrPricingInputInvalid
	}
	return manifest, nil
}

func (manifest MemberManifest) Members() []PackageID {
	return append([]PackageID(nil), manifest.members...)
}
func (manifest MemberManifest) Count() int                { return len(manifest.members) }
func (manifest MemberManifest) TotalActualWeight() Weight { return manifest.totalActual }

// TotalVolumetricWeight 只在调用方声明了合计体积重时给出。
func (manifest MemberManifest) TotalVolumetricWeight() (Weight, bool) {
	if manifest.totalVolumetric == nil {
		return Weight{}, false
	}
	return *manifest.totalVolumetric, true
}

// Pieces 只在清单带了逐件实重时给出，次序与成员清单一致。
func (manifest MemberManifest) Pieces() ([]MemberPiece, bool) {
	if manifest.pieces == nil {
		return nil, false
	}
	copied := make([]MemberPiece, len(manifest.pieces))
	for index, piece := range manifest.pieces {
		copied[index] = piece
		if piece.dimensions != nil {
			sides := *piece.dimensions
			copied[index].dimensions = &sides
		}
	}
	return copied, true
}

// WithPieces 交回带上逐件实重与尺寸的清单。件数与成员一一对应，实重单位与合计实重相同；尺寸可缺，带了的各件长度单位相同。
// 逐件实重之和不必等于合计实重：合计后派生读合计，逐件求和读逐件，两格各记各的事实。
func (manifest MemberManifest) WithPieces(pieces []MemberPiece) (MemberManifest, error) {
	if len(pieces) == 0 {
		return MemberManifest{}, ErrPricingInputInvalid
	}
	copied := make([]MemberPiece, len(pieces))
	for index, piece := range pieces {
		if !piece.valid() {
			return MemberManifest{}, ErrPricingInputInvalid
		}
		copied[index] = piece
		if piece.dimensions != nil {
			sides := *piece.dimensions
			copied[index].dimensions = &sides
		}
	}
	sort.SliceStable(copied, func(left, right int) bool {
		return copied[left].id.String() < copied[right].id.String()
	})
	manifest.pieces = copied
	if !manifest.valid() {
		return MemberManifest{}, ErrPricingInputInvalid
	}
	return manifest, nil
}

func (manifest MemberManifest) valid() bool {
	if len(manifest.members) == 0 || !manifest.totalActual.valid() {
		return false
	}
	for index, member := range manifest.members {
		if !member.valid() || (index > 0 && manifest.members[index-1].String() >= member.String()) {
			return false
		}
	}
	if manifest.totalVolumetric != nil && (!manifest.totalVolumetric.valid() || manifest.totalVolumetric.unit != manifest.totalActual.unit) {
		return false
	}
	if manifest.pieces == nil {
		return true
	}
	if len(manifest.pieces) != len(manifest.members) {
		return false
	}
	var lengthUnit LengthUnit
	haveLength := false
	for index, piece := range manifest.pieces {
		if !piece.valid() || piece.id != manifest.members[index] || piece.actual.unit != manifest.totalActual.unit {
			return false
		}
		if piece.dimensions == nil {
			continue
		}
		if haveLength && piece.dimensions.unit != lengthUnit {
			return false
		}
		lengthUnit = piece.dimensions.unit
		haveLength = true
	}
	return true
}

type EvaluationSubject struct {
	kind EvaluationSubjectKind
	id   string
}

func NewAcceptedPackageSubject(packageID PackageID) (EvaluationSubject, error) {
	if !packageID.valid() {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectAcceptedPackage, id: packageID.String()}, nil
}

// NewEstimateSubject 指名一个只在该次试算内存在的试算对象。引用由发起试算的一方给出；
// 本上下文不为它铸造身份。
func NewEstimateSubject(reference string) (EvaluationSubject, error) {
	if strings.TrimSpace(reference) == "" || strings.TrimSpace(reference) != reference {
		return EvaluationSubject{}, ErrPricingInputInvalid
	}
	return EvaluationSubject{kind: SubjectEstimate, id: reference}, nil
}

func (subject EvaluationSubject) Kind() EvaluationSubjectKind { return subject.kind }
func (subject EvaluationSubject) Reference() string           { return subject.id }

func (subject EvaluationSubject) valid() bool {
	return subject.kind.valid() && strings.TrimSpace(subject.id) != "" && strings.TrimSpace(subject.id) == subject.id
}

// PricingInputSnapshot 携带包裹的尺寸三边，而不是别处算好的体积重。体积重在这里由卡
// 自己版本化声明的体积系数派生，所以同一组尺寸只可能有一个体积重，而系数变化必定进入
// 版本内容摘要。
type PricingInputSnapshot struct {
	tenantID TenantID
	scope    PricingScopeID
	subject  EvaluationSubject
	// zone 是调用方直接给的分区，可缺（ADR-0109 Decision 四）：绑了目录的卡从 postal 解分区，这一格留空；
	// 没绑的卡读这一格。两者至少一个在。
	zone   string
	postal *PostalRoute
	// memberRoutes 是各件的邮编路线，只在集运单元与运输收费发生项两种主体上、各件路线不重合（postal 缺席）时带：
	// 寄件人不同、收件邮编不同的几件常落在同一个分区里，逐字比邮编会把它们判成不一致。分区是否一致要按卡绑的在用
	// 目录逐件解了才知道，这一步在补齐读数时做；这里只如实带着去重排好的各条路线。
	memberRoutes      []PostalRoute
	catalogueReadings []ResolvedCatalogueValue
	// actualWeight 在逐包裹主体上是包裹实重，在票级 / 主单级主体上是成员清单的合计实重（ADR-0111 Decision 二）。
	actualWeight Weight
	dimensions   *Dimensions
	// members 只在票级 / 主单级主体上有；包裹与试算主体不得带它，构造门按主体种类拒错配。
	members        *MemberManifest
	businessAt     time.Time
	factReferences []VersionedFactReference
	seriesValues   []ReferenceSeriesValue
	settlement     *Currency
	// addressNature 是发起方声明的收件地址性质（ADR-0347 决定四），可缺：空串即未声明，评价里读它的规则答待判断，
	// 不套默认。它不进规范化文档——影响评价结果的方式只有「读它的规则是否命中」，那已落在费用行与状态上，与结算币种
	// 同一种放法；只进评价快照。
	addressNature AddressNature
	// serviceProduct 是选售价卡用的服务产品（ADR-0382 决定三），可缺：零值即委托没申报，或这次评价不按产品选卡。它记的是
	// 「这张卡是按哪个产品选的」，不进规范化文档——同一张卡、同一份输入算出的价不随它变，选卡已经落在方案引用上；与地址
	// 性质同一种放法，只进评价快照。产品取委托的申报，不是商业依据（ADR-0260 决定一）。
	serviceProduct ServiceProductReference
	// comparison 是本次评价的比较币种（ADR-0148 决定四）：路由策略版本的租户取值，只服务内部
	// 择优比较，不改结算。与 settlement 同路随快照进来，不另立来源。
	comparison *Currency
}

// NewAggregatePricingInputSnapshot 立一份聚合评价输入：主体是委托、承运总单或运输收费发生项，
// 重量来自成员清单的合计，尺寸不适用。分区走调用方给值这一格，绑了目录的卡再 WithPostalRoute 补邮编路线。
// 运输收费发生项可以不带调用方分区：分区由目录从邮编路线解出；各件路线不一致时分区与路线都空着，评价待判断。
func NewAggregatePricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	zone string,
	members MemberManifest,
	businessAt time.Time,
	factReferences ...VersionedFactReference,
) (PricingInputSnapshot, error) {
	if !subject.kind.aggregate() || !members.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	if strings.TrimSpace(zone) == "" && (zone != "" || subject.kind != SubjectTransportChargeOccurrence) {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	input, err := newPricingInputSnapshot(tenantID, scope, subject, zone, members.totalActual, nil, businessAt, factReferences)
	if err != nil {
		return PricingInputSnapshot{}, err
	}
	declared := members
	input.members = &declared
	return input, nil
}

// Members 只在票级 / 主单级主体上给出成员清单。
func (input PricingInputSnapshot) Members() (MemberManifest, bool) {
	if input.members == nil {
		return MemberManifest{}, false
	}
	return *input.members, true
}

// memberCount 是按件计收的乘数：聚合主体取成员数，单包裹主体恒为一。
func (input PricingInputSnapshot) memberCount() int {
	if input.members == nil {
		return 1
	}
	return len(input.members.members)
}

// NewPostalPricingInputSnapshot 立一份不带调用方分区、只带邮编路线的输入：分区与偏远档位由绑了目录的卡
// 从目录解出（ADR-0109 Decision 四）。给到一张没绑目录的卡，评价落待判断——没有任何一方能产出分区。
func NewPostalPricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	route PostalRoute,
	actualWeight Weight,
	dimensions *Dimensions,
	businessAt time.Time,
	factReferences ...VersionedFactReference,
) (PricingInputSnapshot, error) {
	if !route.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	input, err := newPricingInputSnapshot(tenantID, scope, subject, "", actualWeight, dimensions, businessAt, factReferences)
	if err != nil {
		return PricingInputSnapshot{}, err
	}
	declared := route
	input.postal = &declared
	return input, nil
}

// NewConsolidationUnitPricingInputSnapshot 立一份按一件计的集运单元输入：重量与外廓是袋子的实测，分区与邮编路线都还没有。
// 袋里各件路线一致时调用方再 WithPostalRoute 补上；不一致不挑一件，两样都空着，评价待判断。
func NewConsolidationUnitPricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	actualWeight Weight,
	dimensions *Dimensions,
	businessAt time.Time,
	factReferences ...VersionedFactReference,
) (PricingInputSnapshot, error) {
	if subject.kind != SubjectConsolidationUnit {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	return newPricingInputSnapshot(tenantID, scope, subject, "", actualWeight, dimensions, businessAt, factReferences)
}

// NewPostalAggregatePricingInputSnapshot 立一份不带调用方分区的票级或主单级输入。分区由绑了目录的卡从邮编路线解出；
// 路线必须是委托上已经有的那一套，这里不另造。成员清单带逐件实重，合计实重取清单上的。
func NewPostalAggregatePricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	route PostalRoute,
	members MemberManifest,
	businessAt time.Time,
	factReferences ...VersionedFactReference,
) (PricingInputSnapshot, error) {
	if !subject.kind.aggregate() || !members.valid() || !route.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	input, err := newPricingInputSnapshot(tenantID, scope, subject, "", members.totalActual, nil, businessAt, factReferences)
	if err != nil {
		return PricingInputSnapshot{}, err
	}
	declaredMembers := members
	declaredRoute := route
	input.members = &declaredMembers
	input.postal = &declaredRoute
	return input, nil
}

// WithCallerZone 把调用方已经定下的分区记进快照。有序列表上的逐委托试算与逐件那一路读的是同一份分区；
// 没绑分区目录的卡否则整票这一格上看不到它。绑了目录的卡不走这里：分区以目录读数为准，多写一格会改摘要。
func (input PricingInputSnapshot) WithCallerZone(zone string) (PricingInputSnapshot, error) {
	if !input.valid() || zone == "" || strings.TrimSpace(zone) != zone {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	updated.zone = zone
	return updated, nil
}

// WithPostalRoute 给一份带调用方分区的输入补上邮编路线：绑了档位目录而分区仍由调用方给的卡要两者都有。
func (input PricingInputSnapshot) WithPostalRoute(route PostalRoute) (PricingInputSnapshot, error) {
	if !input.valid() || !route.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	declared := route
	updated.postal = &declared
	// 一条确定的路线取代各件路线：两样同在就说不清分区按哪一样解。
	updated.memberRoutes = nil
	return updated, nil
}

// WithMemberRoutes 记下各件不重合的邮编路线（见 memberRoutes）。去重后不足两条说明各件其实重合，调用方该用
// WithPostalRoute；已带一条路线、或主体不是集运单元与发生项，都不收。
func (input PricingInputSnapshot) WithMemberRoutes(routes ...PostalRoute) (PricingInputSnapshot, error) {
	if !input.valid() || input.postal != nil || !memberRoutesAllowed(input.subject.kind) {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	distinct := distinctRoutes(routes)
	if len(distinct) < 2 {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	for _, route := range distinct {
		if !route.valid() {
			return PricingInputSnapshot{}, ErrPricingInputInvalid
		}
	}
	updated := copyInputSnapshot(input)
	updated.memberRoutes = distinct
	return updated, nil
}

// MemberRoutes 报出各件不重合的邮编路线；只带一条路线或没有路线的输入答空。
func (input PricingInputSnapshot) MemberRoutes() []PostalRoute {
	return append([]PostalRoute(nil), input.memberRoutes...)
}

func memberRoutesAllowed(kind EvaluationSubjectKind) bool {
	return kind == SubjectConsolidationUnit || kind == SubjectTransportChargeOccurrence
}

// distinctRoutes 去重并按（始发、目的）排好，使同一组路线不论各件先后都落成同一份快照与摘要。
func distinctRoutes(routes []PostalRoute) []PostalRoute {
	seen := make(map[PostalRoute]struct{}, len(routes))
	distinct := make([]PostalRoute, 0, len(routes))
	for _, route := range routes {
		if _, exists := seen[route]; exists {
			continue
		}
		seen[route] = struct{}{}
		distinct = append(distinct, route)
	}
	sort.Slice(distinct, func(i, j int) bool {
		if distinct[i].origin != distinct[j].origin {
			return distinct[i].origin < distinct[j].origin
		}
		return distinct[i].destination < distinct[j].destination
	})
	return distinct
}

// PostalRoute 报出输入携带的邮编路线；只给了分区的输入第二个返回值为假。
func (input PricingInputSnapshot) PostalRoute() (PostalRoute, bool) {
	if input.postal == nil {
		return PostalRoute{}, false
	}
	return *input.postal, true
}

// WithSettlementCurrency 记录合同的结算币种。ADR-0013 指出计价必须知道它，而
// party-commercial 已随商业依据一并提供，所以它随快照进来，不另立一个新的来源。
func (input PricingInputSnapshot) WithSettlementCurrency(settlement Currency) (PricingInputSnapshot, error) {
	if !input.valid() || !settlement.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	updated.settlement = &settlement
	return updated, nil
}

// SettlementCurrency 报出本次评价必须以哪个币种输出。
func (input PricingInputSnapshot) SettlementCurrency() (Currency, bool) {
	if input.settlement == nil {
		return Currency{}, false
	}
	return *input.settlement, true
}

// WithComparisonCurrency 记录本次评价的比较币种（ADR-0148 决定四）。它只服务网络路由侧的内部
// 择优比较；结算照样按 SettlementCurrency 输出，比较币种不改变结算侧的金额与取整。
func (input PricingInputSnapshot) WithComparisonCurrency(comparison Currency) (PricingInputSnapshot, error) {
	if !input.valid() || !comparison.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	declared := comparison
	updated.comparison = &declared
	return updated, nil
}

// WithAddressNature 记录发起方声明的收件地址性质。地址性质不是计价能推断的事实：偏远档位由邮编分类事实解出，
// 商业 / 住宅却没有目录可查，只能由持有地址的一方声明（ADR-0347 决定四）。
func (input PricingInputSnapshot) WithAddressNature(nature AddressNature) (PricingInputSnapshot, error) {
	if !input.valid() || !nature.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	updated.addressNature = nature
	return updated, nil
}

// AddressNature 报出输入声明的收件地址性质；未声明时第二个返回值为假。
func (input PricingInputSnapshot) AddressNature() (AddressNature, bool) {
	return input.addressNature, input.addressNature != ""
}

// WithServiceProduct 记下选售价卡用的服务产品（ADR-0382 决定三）。零值不收：没申报就不调用，快照缺这一格即没按产品选。
func (input PricingInputSnapshot) WithServiceProduct(product ServiceProductReference) (PricingInputSnapshot, error) {
	if !input.valid() || !product.Declared() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	updated := copyInputSnapshot(input)
	updated.serviceProduct = product
	return updated, nil
}

// ServiceProduct 报出选售价卡用的服务产品；没按产品选时第二个返回值为假。
func (input PricingInputSnapshot) ServiceProduct() (ServiceProductReference, bool) {
	return input.serviceProduct, input.serviceProduct.Declared()
}

// ComparisonCurrency 报出本次评价声明的比较币种；未声明即只按卡币种计价，不多算一笔比较换算。
func (input PricingInputSnapshot) ComparisonCurrency() (Currency, bool) {
	if input.comparison == nil {
		return Currency{}, false
	}
	return *input.comparison, true
}

// WithReferenceSeries 返回一份携带本次评价已解析序列取值的副本。它与构造函数分开，
// 因为取值是按计价基准时点解析的，那时快照的其余部分已经固定。
func (input PricingInputSnapshot) WithReferenceSeries(values ...ReferenceSeriesValue) (PricingInputSnapshot, error) {
	if !input.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	seen := make(map[string]struct{}, len(values))
	copyOfValues := make([]ReferenceSeriesValue, 0, len(values))
	for _, value := range values {
		if !value.valid() {
			return PricingInputSnapshot{}, ErrInvalidReferenceSeries
		}
		// 同一序列有两期取值，会把选哪一个交给遍历顺序决定。
		if _, exists := seen[value.ReadingKey()]; exists {
			return PricingInputSnapshot{}, fmt.Errorf("%w: duplicate reading for %s", ErrInvalidReferenceSeries, value.ReadingKey())
		}
		seen[value.ReadingKey()] = struct{}{}
		copyOfValues = append(copyOfValues, value)
	}
	sort.SliceStable(copyOfValues, func(left, right int) bool {
		return copyOfValues[left].ReadingKey() < copyOfValues[right].ReadingKey()
	})
	updated := copyInputSnapshot(input)
	updated.seriesValues = copyOfValues
	return updated, nil
}

// ReferenceSeriesValues 报出冻结进本快照的序列取值。
func (input PricingInputSnapshot) ReferenceSeriesValues() []ReferenceSeriesValue {
	return append([]ReferenceSeriesValue(nil), input.seriesValues...)
}

func NewPricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	zone string,
	actualWeight Weight,
	dimensions *Dimensions,
	businessAt time.Time,
	factReferences ...VersionedFactReference,
) (PricingInputSnapshot, error) {
	// 调用方给分区的路径：分区必备。不带分区的输入走 NewPostalPricingInputSnapshot。
	if strings.TrimSpace(zone) == "" {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	return newPricingInputSnapshot(tenantID, scope, subject, zone, actualWeight, dimensions, businessAt, factReferences)
}

func newPricingInputSnapshot(
	tenantID TenantID,
	scope PricingScopeID,
	subject EvaluationSubject,
	zone string,
	actualWeight Weight,
	dimensions *Dimensions,
	businessAt time.Time,
	factReferences []VersionedFactReference,
) (PricingInputSnapshot, error) {
	if !tenantID.valid() || !scope.valid() || !subject.valid() || strings.TrimSpace(zone) != zone || !actualWeight.valid() || !validBusinessTime(businessAt) {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	if dimensions != nil && !dimensions.valid() {
		return PricingInputSnapshot{}, ErrPricingInputInvalid
	}
	copyOfReferences := append([]VersionedFactReference(nil), factReferences...)
	for _, reference := range copyOfReferences {
		if !reference.valid() {
			return PricingInputSnapshot{}, ErrPricingInputInvalid
		}
	}
	var dimensionsCopy *Dimensions
	if dimensions != nil {
		copy := *dimensions
		dimensionsCopy = &copy
	}
	return PricingInputSnapshot{
		tenantID:       tenantID,
		scope:          scope,
		subject:        subject,
		zone:           zone,
		actualWeight:   actualWeight,
		dimensions:     dimensionsCopy,
		businessAt:     businessAt,
		factReferences: copyOfReferences,
	}, nil
}

func (input PricingInputSnapshot) TenantID() TenantID    { return input.tenantID }
func (input PricingInputSnapshot) Scope() PricingScopeID { return input.scope }
func (input PricingInputSnapshot) Zone() string          { return input.zone }

func (input PricingInputSnapshot) Subject() (EvaluationSubject, bool) {
	return input.subject, input.subject.valid()
}

// PackageID 报出本次评价针对的已受理包裹。试算对象没有包裹，所以要把评价变成钱的
// 调用方必须检查第二个返回值，不能假定它一定存在。
func (input PricingInputSnapshot) PackageID() (PackageID, bool) {
	if input.subject.kind != SubjectAcceptedPackage {
		return PackageID{}, false
	}
	packageID, err := NewPackageID(input.subject.id)
	if err != nil {
		return PackageID{}, false
	}
	return packageID, true
}
func (input PricingInputSnapshot) ActualWeight() Weight  { return input.actualWeight }
func (input PricingInputSnapshot) BusinessAt() time.Time { return input.businessAt }
func (input PricingInputSnapshot) FactReferences() []VersionedFactReference {
	return append([]VersionedFactReference(nil), input.factReferences...)
}

// WeightAndDimensionsOrigin 是评价用的实重与尺寸，以及这两样出自实测还是申报。它装的不是计价重量——计价
// 重量是卡的重量策略从实重与体积重里取出、再进位的那一个，在评价的 PricingWeight 上；取较大者的卡上实重没变、
// 尺寸变了，计价重量照样会变，所以来源要连尺寸一起答。实测整份取用：一条实测同时带重量与尺寸，快照带着实测事实时
// 两样都出自那一条；只带申报测量事实时都出自申报，申报没报尺寸时 HasDimensions 为假。两类事实都没有时第二个
// 返回值为假。
//
// MeasurementSource 是恰好一条实际测量事实引用时，那条引用的版本，即这次计价采用的那次实际测量的来源身份。
// 一条都没有时为空（出自申报，或根本没有测量事实）。多于一条时也为空：聚合主体上每条实测各是一个成员的，
// 挑其中一条会把计价重量说成出自没被采用的那次测量。不取触发这一代的变化号——作废造成的那一代，触发号是作废
// 自己的来源身份，而这里要的是评价实际用了哪条测量。
type WeightAndDimensionsOrigin struct {
	Kind              ArtifactKind
	ActualWeight      Weight
	Dimensions        Dimensions
	HasDimensions     bool
	MeasurementSource string
}

func WeightAndDimensionsOriginOf(input PricingInputSnapshot) (WeightAndDimensionsOrigin, bool) {
	var actuals []VersionedFactReference
	var declared bool
	for _, fact := range input.FactReferences() {
		switch fact.Reference().Kind() {
		case ArtifactActualMeasurement:
			actuals = append(actuals, fact)
		case ArtifactDeclaredMeasurement:
			declared = true
		}
	}
	origin := WeightAndDimensionsOrigin{ActualWeight: input.ActualWeight()}
	origin.Dimensions, origin.HasDimensions = input.Dimensions()
	switch {
	case len(actuals) > 0:
		origin.Kind = ArtifactActualMeasurement
		if len(actuals) == 1 {
			origin.MeasurementSource = actuals[0].Reference().Version()
		}
		return origin, true
	case declared:
		origin.Kind = ArtifactDeclaredMeasurement
		return origin, true
	default:
		return WeightAndDimensionsOrigin{}, false
	}
}

func (input PricingInputSnapshot) Dimensions() (Dimensions, bool) {
	if input.dimensions == nil {
		return Dimensions{}, false
	}
	return *input.dimensions, true
}

// Features 把可判定量一次性派生出来，使同一次评价里的每条规则读到相同的值，
// 而不是各自重新派生一遍。
func (input PricingInputSnapshot) Features() (PackageFeatures, error) {
	if !input.valid() {
		return PackageFeatures{}, ErrPricingInputInvalid
	}
	// 聚合主体的特征只有重量与类别：几何量在多个包裹的集合上没有定义，读它们的条件报特征不可用。
	if input.members != nil {
		return PackageFeatures{actualWeight: input.actualWeight}, nil
	}
	sides, declared := input.Dimensions()
	if !declared {
		return PackageFeatures{}, ErrMissingDimensions
	}
	return NewPackageFeatures(sides, input.actualWeight)
}

// weightOnlyFeatures 派生只带重量的特征，形状与聚合主体的相同：几何量缺席，读它们的条件报特征不可用。
// 只给「方案不读任何按尺寸派生的量」的评价用（RequiresDeclaredDimensions 为假，与试算分流同一判据）——
// 单件输入没申报尺寸时，一张只按实重判的卡不该停在特征不可用上（票 declared-goods-lines/28）。
func (input PricingInputSnapshot) weightOnlyFeatures() (PackageFeatures, error) {
	if !input.valid() {
		return PackageFeatures{}, ErrPricingInputInvalid
	}
	return PackageFeatures{actualWeight: input.actualWeight}, nil
}

func (input PricingInputSnapshot) valid() bool {
	if !input.tenantID.valid() || !input.scope.valid() || !input.subject.valid() || strings.TrimSpace(input.zone) != input.zone || !input.actualWeight.valid() || !validBusinessTime(input.businessAt) {
		return false
	}
	// 分区与邮编路线至少一个在：两个都没有，没有任何一条路径能得出分区。
	// 运输收费发生项与集运单元可以两样都没有：各件邮编路线不一致时不挑一条，评价待判断。
	if input.zone == "" && input.postal == nil && input.subject.kind != SubjectTransportChargeOccurrence &&
		input.subject.kind != SubjectConsolidationUnit {
		return false
	}
	if input.postal != nil && !input.postal.valid() {
		return false
	}
	if len(input.memberRoutes) > 0 && (input.postal != nil || len(input.memberRoutes) < 2 || !memberRoutesAllowed(input.subject.kind)) {
		return false
	}
	for _, route := range input.memberRoutes {
		if !route.valid() {
			return false
		}
	}
	for _, reading := range input.catalogueReadings {
		if !reading.valid() {
			return false
		}
	}
	if input.dimensions != nil && !input.dimensions.valid() {
		return false
	}
	if input.addressNature != "" && !input.addressNature.valid() {
		return false
	}
	if input.serviceProduct.value != "" && !input.serviceProduct.valid() {
		return false
	}
	// 成员清单与主体种类成对：聚合主体必有且合计实重就是快照的实重，单包裹主体必无。
	if input.subject.kind.aggregate() != (input.members != nil) {
		return false
	}
	if input.members != nil && (!input.members.valid() || input.dimensions != nil || !input.members.totalActual.Equal(input.actualWeight)) {
		return false
	}
	for _, reference := range input.factReferences {
		if !reference.valid() {
			return false
		}
	}
	return true
}

type PricingWeightResult struct {
	method       PricingWeightMethod
	actual       Weight
	volumetric   *Weight
	raw          Weight
	rounded      Weight
	roundingMode RoundingMode
	increment    Weight
	explanation  string
}

// CalculatePricingWeight 先派生重量，再抬高到方案的条件最低计价重量所施加的下限，
// 最后才进位。CONTEXT 固定了这个顺序——派生、抬高、再进位——而且它是可观察的：整千克
// 向上进位下的 1.2 KG 下限得出 2 KG，而先进位后抬高会得出 1.2，那根本不是一个整进位
// 单位。
//
// 这里不换算单位：输入实重或尺寸的单位与方案声明的不同，照旧答单位不一致。换算是评价这一层的事
// （EvaluatePricing 带着换算器调 calculatePricingWeight，ADR-0346）。
func CalculatePricingWeight(input PricingInputSnapshot, policy PricingWeightPolicy, expectedUnit WeightUnit, floors ...Weight) (PricingWeightResult, error) {
	return calculatePricingWeight(input, policy, expectedUnit, nil, floors...)
}

// calculatePricingWeight 是 CalculatePricingWeight 的本体。converter 为空即不换算；非空时输入实重、
// 合计体积重与尺寸的单位对不上方案声明的单位，改按目录系数（或重放时记下的系数）换算，
// 换算后走与单位一致时完全相同的派生、抬高、进位（取整规则一字不改）。
func calculatePricingWeight(input PricingInputSnapshot, policy PricingWeightPolicy, expectedUnit WeightUnit, converter *unitConverter, floors ...Weight) (PricingWeightResult, error) {
	if !input.valid() || !policy.valid() {
		return PricingWeightResult{}, ErrPricingInputInvalid
	}
	if policy.rounding.unit() != expectedUnit {
		return PricingWeightResult{}, ErrWeightUnitMismatch
	}
	actual := input.actualWeight
	boundaryScale := uint32(0)
	if converter != nil {
		boundaryScale = conversionBoundaryScale(input, policy, floors)
		if converter.conditionScale > boundaryScale {
			boundaryScale = converter.conditionScale
		}
	}
	if actual.unit != expectedUnit {
		if converter == nil {
			return PricingWeightResult{}, ErrWeightUnitMismatch
		}
		converted, err := converter.convertWeight(ConvertedActualWeight, actual, expectedUnit, boundaryScale, policy.rounding.allowsTruncation())
		if err != nil {
			return PricingWeightResult{}, err
		}
		actual = converted
	}
	var raw Weight
	var volumetric Weight
	hasVolumetric := false
	switch policy.method {
	case PricingWeightActualOnly:
		raw = actual
	case PricingWeightMax:
		derived, err := deriveVolumetricWeight(input, policy, converter)
		if err != nil {
			return PricingWeightResult{}, err
		}
		if derived.unit != expectedUnit && converter != nil && input.members != nil {
			// 只有调用方声明的合计体积重才会落到另一个重量单位。按体积系数从尺寸派生的结果
			// 单位就是系数进位的单位，与价表一致，不在这里再记一条合计体积重换算。
			converted, err := converter.convertWeight(ConvertedTotalVolumetricWeight, derived, expectedUnit, boundaryScale, policy.rounding.allowsTruncation())
			if err != nil {
				return PricingWeightResult{}, err
			}
			derived = converted
		}
		volumetric, hasVolumetric = derived, true
		if volumetric.unit != expectedUnit {
			return PricingWeightResult{}, ErrWeightUnitMismatch
		}
		comparison := actual.value.Cmp(volumetric.value)
		if comparison >= 0 {
			raw = actual
		} else {
			raw = volumetric
		}
	default:
		return PricingWeightResult{}, ErrPricingInputInvalid
	}
	derived := raw
	raised := false
	for _, floor := range floors {
		if !floor.valid() || floor.unit != raw.unit {
			return PricingWeightResult{}, ErrWeightUnitMismatch
		}
		if floor.value.Cmp(raw.value) > 0 {
			raw, raised = floor, true
		}
	}
	rounded, segment, err := policy.rounding.Apply(raw)
	if err != nil {
		return PricingWeightResult{}, err
	}
	// CONTEXT 要求解释里同时呈现抬高前后两个值，读的人才能看出最终的计价重量并非
	// 包裹自身的重量。
	raiseText := ""
	if raised {
		raiseText = fmt.Sprintf("（条件最低计价重量从 %s %s 抬到 %s %s）", derived.value.String(), derived.unit, raw.value.String(), raw.unit)
	}
	explanation := fmt.Sprintf("计价重量%s：进位前 %s %s%s；%s，进位单位 %s %s%s；进位后 %s %s",
		wordFor(pricingWeightMethodWords, string(policy.method)), raw.value.String(), raw.unit, raiseText,
		wordFor(roundingModeWords, string(segment.mode)), segment.increment.value.String(), segment.increment.unit, roundingSegmentScope(segment),
		rounded.value.String(), rounded.unit)
	return PricingWeightResult{
		method:       policy.method,
		actual:       actual,
		volumetric:   optionalWeightCopy(volumetric, hasVolumetric),
		raw:          raw,
		rounded:      rounded,
		roundingMode: segment.mode,
		increment:    segment.increment,
		explanation:  explanation,
	}, nil
}

func (result PricingWeightResult) Method() PricingWeightMethod { return result.method }
func (result PricingWeightResult) ActualWeight() Weight        { return result.actual }
func (result PricingWeightResult) RawWeight() Weight           { return result.raw }
func (result PricingWeightResult) RoundedWeight() Weight       { return result.rounded }
func (result PricingWeightResult) RoundingMode() RoundingMode  { return result.roundingMode }
func (result PricingWeightResult) RoundingIncrement() Weight   { return result.increment }
func (result PricingWeightResult) Explanation() string         { return result.explanation }

func (result PricingWeightResult) VolumetricWeight() (Weight, bool) {
	if result.volumetric == nil {
		return Weight{}, false
	}
	return *result.volumetric, true
}

func (result PricingWeightResult) valid() bool {
	if !result.method.valid() || !result.actual.valid() || !result.raw.valid() || !result.rounded.valid() || !result.roundingMode.valid() || !result.increment.valid() || result.increment.value.Sign() <= 0 || result.increment.unit != result.actual.unit || strings.TrimSpace(result.explanation) == "" {
		return false
	}
	if result.volumetric != nil && (!result.volumetric.valid() || result.volumetric.unit != result.actual.unit) {
		return false
	}
	return true
}

// deriveVolumetricWeight 把卡声明的体积系数施加到包裹尺寸上。尺寸没到是一个之后还可能
// 补上的事实缺失，所以调用方让评价保持`待判断`，而不是退回实重、悄悄给另一件包裹计价。
// 尺寸的长度单位与系数声明的不同时：没有换算器照旧答长度单位不一致，有换算器则把三边换算到系数声明的
// 单位再算（除数只对它声明的那个单位成立，所以换的是尺寸，不是除数）。
//
// 聚合主体优先用调用方声明的合计体积重（ADR-0111）。没声明时，若清单带了逐件尺寸，按合计后派生
// 把各件体积加总再除一次体积系数——输入层不知道除数，除数在卡上，不能在造清单时写死。
func deriveVolumetricWeight(input PricingInputSnapshot, policy PricingWeightPolicy, converter *unitConverter) (Weight, error) {
	factor, declared := policy.VolumetricFactor()
	if !declared {
		return Weight{}, ErrInvalidRoundingPolicy
	}
	if input.members != nil {
		if total, declared := input.members.TotalVolumetricWeight(); declared {
			return total, nil
		}
		pieces, hasPieces := input.members.Pieces()
		if !hasPieces {
			return Weight{}, ErrMissingDimensions
		}
		return volumetricWeightFromMemberPieces(pieces, factor, converter)
	}
	sides, measured := input.Dimensions()
	if !measured {
		return Weight{}, ErrMissingDimensions
	}
	if converter != nil && sides.unit != factor.lengthUnit {
		return converter.volumetricWeightFromDimensions(sides, factor)
	}
	volume, err := sides.Volume()
	if err != nil {
		return Weight{}, err
	}
	return factor.Apply(volume)
}

// volumetricWeightFromMemberPieces 在没声明合计体积重时，用各件尺寸按合计后派生算体积重。
// 任一件没有尺寸就整票待判断：跳过它再把其余件的体积重相加，会把缺尺寸说成「这一件没有体积」。
// 各件长度单位一致是 WithPieces 的门；对不上系数声明的单位时，没有换算器照旧答不一致，让评价先不换算再换算。
func volumetricWeightFromMemberPieces(pieces []MemberPiece, factor VolumetricFactor, converter *unitConverter) (Weight, error) {
	var unit LengthUnit
	for index, piece := range pieces {
		sides, measured := piece.Dimensions()
		if !measured {
			return Weight{}, ErrMissingDimensions
		}
		if index == 0 {
			unit = sides.unit
			continue
		}
		if sides.unit != unit {
			return Weight{}, ErrLengthUnitMismatch
		}
	}
	if len(pieces) == 0 {
		return Weight{}, ErrMissingDimensions
	}
	if unit == factor.lengthUnit {
		var total Decimal
		for index, piece := range pieces {
			sides, _ := piece.Dimensions()
			volume, err := sides.Volume()
			if err != nil {
				return Weight{}, err
			}
			if index == 0 {
				total = volume.value
				continue
			}
			summed, err := total.Add(volume.value)
			if err != nil {
				return Weight{}, err
			}
			total = summed
		}
		combined, err := newVolume(total, unit)
		if err != nil {
			return Weight{}, err
		}
		return factor.Apply(combined)
	}
	if converter == nil {
		return Weight{}, ErrLengthUnitMismatch
	}
	return converter.totalVolumetricWeightFromPieceDimensions(pieces, factor)
}

func optionalWeightCopy(value Weight, present bool) *Weight {
	if !present {
		return nil
	}
	copy := value
	return &copy
}
