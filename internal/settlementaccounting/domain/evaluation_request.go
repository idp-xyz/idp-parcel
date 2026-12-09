package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

var (
	ErrInvalidEvaluationRequest  = errors.New("settlement accounting: invalid evaluation request")
	ErrUnknownCalculationPurpose = errors.New("settlement accounting: unknown calculation purpose")
)

// EvaluationRequestID 是评价请求的铸造身份（票 sa-cc/08 裁决 2）。后续信封与预期成本形成的消费者
// 引的都是它，不引自然键——自然键的成分一变引用就断，铸造出来的 ID 不随成分变。
type EvaluationRequestID struct{ requiredValue }

func NewEvaluationRequestID(value string) (EvaluationRequestID, error) {
	required, err := newRequiredValue("evaluation request ID", value)
	return EvaluationRequestID{required}, err
}

// PrimaryScopeReference 指名结算提交主要范围（UC-SA-002 步 2「结算提交主要范围、计算目的和合格来源
// 引用」）。领域只登记它、不推它；它从哪来按发起路径分：由调用方交齐的那条触发面（ADR-0164）由调用方
// 交进来，本上下文不从任何登记册推；发生项已形成信封那一路取发生项固定的那一版协议的商业范围（ADR-0208
// 决定四）。与 SettlementScope 不是一回事：那是资金维（责任法人 / 结算账户 / 币种），这里是一次结算提交
// 所针对的业务范围。
type PrimaryScopeReference struct{ requiredValue }

func NewPrimaryScopeReference(value string) (PrimaryScopeReference, error) {
	required, err := newRequiredValue("primary scope reference", value)
	return PrimaryScopeReference{required}, err
}

// RequesterReference 指名发起请求的一方——结算作业或上游编排。
type RequesterReference struct{ requiredValue }

func NewRequesterReference(value string) (RequesterReference, error) {
	required, err := newRequiredValue("requester reference", value)
	return RequesterReference{required}, err
}

// CalculationPurpose 是评价请求的计算目的，封闭词表。首发只有一格：BUY 方向的供应商成本，与
// parcel-pricing 的 SUPPLIER_COST 目的成对（票面写作 BUY·SUPPLIER_COST）。词表封闭是有意的：
// 目的与价格方向在提供方那边成对声明，本上下文能请求的目的只能是提供方认下的那几对。
type CalculationPurpose uint8

const (
	CalculationPurposeInvalid CalculationPurpose = iota
	BuySupplierCost
)

func (purpose CalculationPurpose) String() string {
	switch purpose {
	case BuySupplierCost:
		return "BUY_SUPPLIER_COST"
	default:
		return ""
	}
}

func (purpose CalculationPurpose) valid() bool {
	return purpose.String() != ""
}

// ParseCalculationPurpose 把登记册里的文本折回词表。词表外的值拒：库里出现一个本上下文不认识的
// 目的，只可能是适配器或迁移的 bug，读成某一格会让一份请求换了目的还看不出来。
func ParseCalculationPurpose(value string) (CalculationPurpose, error) {
	for _, candidate := range []CalculationPurpose{BuySupplierCost} {
		if candidate.String() == value {
			return candidate, nil
		}
	}
	return CalculationPurposeInvalid, fmt.Errorf("%w: %q", ErrUnknownCalculationPurpose, value)
}

// EligibleSourceReferences 是一次 BUY 评价请求携带的合格来源引用三件：TF 运输收费发生项、费用项目、
// 供应商协议版本。领域只登记引用，不读 TF / PC 的内容。由调用方交齐的那条触发面（ADR-0164）三件都由
// 调用方交进来；发生项已形成信封那一路按引用回读那一份发生项，发生项与协议取它自身固定的事实，费用项目
// 取 BUY 触发册（ADR-0208 决定二、三）。两路都不许的是按当前伙伴、线路或报表分组去 TF 登记册里配——
// 配出来的匹配不是「合格来源引用」（票 sa-cc/08 红线）。
type EligibleSourceReferences struct {
	Occurrence TransportChargeOccurrence
	FeeItem    FeeItemReference
	Agreement  SupplierAgreementReference
}

func (sources EligibleSourceReferences) valid() bool {
	return sources.Occurrence.ID().valid() &&
		sources.Occurrence.Version().valid() &&
		sources.FeeItem.valid() &&
		sources.Agreement.valid()
}

// sourceReferenceCanonicalization 标识合格来源引用摘要所依据的规范化形状。已保存的摘要必须携带产生它的
// 规范化版本（ADR-0014，先例 `PCC-1:<hex>`）：改了摘要成分就换号，旧串与新串在库上不可比、不会被
// 误当成同一自然键。
const sourceReferenceCanonicalization = "ESRC-1"

// EvaluationRequestNaturalKey 是评价请求的自然键（裁决 2）：主要范围 + 计算目的 + 合格来源引用集合的
// 稳定摘要；租户在登记册键上另带。同自然键的第二次提交是重放，答`已存在`并交回原 ID；成分不同就是
// 另一份请求、另一个 ID。
type EvaluationRequestNaturalKey struct {
	Scope        PrimaryScopeReference
	Purpose      CalculationPurpose
	SourceDigest string
}

// EvaluationRequestNaturalKeyOf 由成分算自然键。
//
// 摘要**排序后**再算（照 PCC-1 集合稳定序的先例）：每件引用写成「种类=值」再按字典序排，同一组引用
// 不论以什么顺序交进来都只有一种字节；种类标签让排序不会把两种引用的同一个值当成一件。发生项以
// 「身份@版本」入摘要——发生项有效性更正换版本，指向另一版本的就是另一份请求；原因与业务时间是
// TF 在该版本上钉死的属性，随引用带出供形成用，不构成第二个身份维。
func EvaluationRequestNaturalKeyOf(
	scope PrimaryScopeReference,
	purpose CalculationPurpose,
	sources EligibleSourceReferences,
) (EvaluationRequestNaturalKey, error) {
	if !scope.valid() || !purpose.valid() || !sources.valid() {
		return EvaluationRequestNaturalKey{}, ErrInvalidEvaluationRequest
	}
	entries := []string{
		"occurrence=" + sources.Occurrence.ID().String() + "@" + sources.Occurrence.Version().String(),
		"fee-item=" + sources.FeeItem.String(),
		"supplier-agreement=" + sources.Agreement.String(),
	}
	sort.Strings(entries)
	sum := sha256.Sum256([]byte(strings.Join(entries, "\x00")))
	return EvaluationRequestNaturalKey{
		Scope:        scope,
		Purpose:      purpose,
		SourceDigest: sourceReferenceCanonicalization + ":" + hex.EncodeToString(sum[:]),
	}, nil
}

// EvaluationRequestSpec 是提交一份评价请求所需的全部输入。Generation、Previous 与 ResumeBasis 是代次三格，口径与 SELL
// 那一份相同（ADR-0229 决定一）：同一自然键上的请求按代次排成一条链，零值的 Generation 当首代读。
type EvaluationRequestSpec struct {
	ID          EvaluationRequestID
	Scope       PrimaryScopeReference
	Purpose     CalculationPurpose
	Sources     EligibleSourceReferences
	RequestedAt time.Time
	RequestedBy RequesterReference
	Generation  int
	Previous    EvaluationRequestID
	ResumeBasis ResumeBasis
	// AgreedCards 是 BUY 请求所依那一版供应商协议约定的采购价卡，照协议正文原样（「方案」或「方案@版本」），计价只在这几张里
	// 选。它由协议指称确定、不另成一问，所以不进自然键；发起时钉下，续办照抄。SELL 请求与没取到的旧请求为空，计价照范围选。
	AgreedCards []string
}

// EvaluationRequest 是 UC-SA-002 步 2「请求评价」留在本上下文的登记：本上下文向 parcel-pricing 提交了
// 什么主要范围、什么计算目的、哪三件合格来源引用。类型上没有金额、币种、换算或评价结果——它们整组
// 归评价（ADR-0107 / ADR-0013），请求只记「问了什么」，不记「答了什么」。
type EvaluationRequest struct {
	id          EvaluationRequestID
	naturalKey  EvaluationRequestNaturalKey
	sources     EligibleSourceReferences
	requestedAt time.Time
	requestedBy RequesterReference
	generation  int
	previous    EvaluationRequestID
	resumeBasis ResumeBasis
	agreedCards []string
}

// SubmitEvaluationRequest 形成一份评价请求。每一件都必备：缺任何一件 parcel-pricing 都形成不了计价
// 输入快照，而一份缺件的请求登进册，只会让按 ID 回查三件引用的消费者落空。
func SubmitEvaluationRequest(spec EvaluationRequestSpec) (EvaluationRequest, error) {
	if !spec.ID.valid() || !spec.RequestedBy.valid() || spec.RequestedAt.IsZero() {
		return EvaluationRequest{}, ErrInvalidEvaluationRequest
	}
	naturalKey, err := EvaluationRequestNaturalKeyOf(spec.Scope, spec.Purpose, spec.Sources)
	if err != nil {
		return EvaluationRequest{}, err
	}
	generation, err := normalizeLineage(spec.Generation, spec.Previous.valid(), spec.ResumeBasis)
	if err != nil {
		return EvaluationRequest{}, fmt.Errorf("%w: %w", ErrInvalidEvaluationRequest, err)
	}
	if spec.Previous.valid() && spec.Previous == spec.ID {
		return EvaluationRequest{}, fmt.Errorf("%w: a request cannot follow itself", ErrInvalidEvaluationRequest)
	}
	agreed := map[string]bool{}
	for _, card := range spec.AgreedCards {
		if strings.TrimSpace(card) != card || card == "" || agreed[card] {
			return EvaluationRequest{}, fmt.Errorf("%w: agreed card %q is blank, padded or repeated", ErrInvalidEvaluationRequest, card)
		}
		agreed[card] = true
	}
	return EvaluationRequest{
		agreedCards: append([]string(nil), spec.AgreedCards...),
		id:          spec.ID,
		naturalKey:  naturalKey,
		sources:     spec.Sources,
		requestedAt: spec.RequestedAt.UTC(),
		requestedBy: spec.RequestedBy,
		generation:  generation,
		previous:    spec.Previous,
		resumeBasis: spec.ResumeBasis,
	}, nil
}

// Resume 由这一份停下的请求起下一代（ADR-0229 决定二）：主要范围、计算目的与三件合格来源引用原样不动——问的还是
// 同一个问题——只换标识、代次加一、指名本份为前一代、记下凭的依据与这一次请求的时刻和请求方。本份不被改写。
func (request EvaluationRequest) Resume(
	id EvaluationRequestID,
	basis ResumeBasis,
	requestedAt time.Time,
	requestedBy RequesterReference,
) (EvaluationRequest, error) {
	return SubmitEvaluationRequest(EvaluationRequestSpec{
		ID:          id,
		Scope:       request.naturalKey.Scope,
		Purpose:     request.naturalKey.Purpose,
		Sources:     request.sources,
		RequestedAt: requestedAt,
		RequestedBy: requestedBy,
		Generation:  request.generation + 1,
		Previous:    request.id,
		ResumeBasis: basis,
		AgreedCards: request.agreedCards,
	})
}

// WithAgreedCards 交回钉上协议约定的卡的同一份请求。续办在上一代没钉卡时补钉：协议版本发布后正文不改，补读到的就是发起
// 那一刻会读到的，问的仍是同一个问题。
func (request EvaluationRequest) WithAgreedCards(cards []string) (EvaluationRequest, error) {
	return SubmitEvaluationRequest(EvaluationRequestSpec{
		ID:          request.id,
		Scope:       request.naturalKey.Scope,
		Purpose:     request.naturalKey.Purpose,
		Sources:     request.sources,
		RequestedAt: request.requestedAt,
		RequestedBy: request.requestedBy,
		Generation:  request.generation,
		Previous:    request.previous,
		ResumeBasis: request.resumeBasis,
		AgreedCards: cards,
	})
}

// AgreedCards 交回钉在请求上的协议约定的卡（副本），没钉答空。
func (request EvaluationRequest) AgreedCards() []string {
	return append([]string(nil), request.agreedCards...)
}

// Generation 是这份请求在它自然键上的代次，从一起数。
func (request EvaluationRequest) Generation() int { return request.generation }

// Previous 交回前一代的标识；首代第二个返回值为假。
func (request EvaluationRequest) Previous() (EvaluationRequestID, bool) {
	return request.previous, request.previous.valid()
}

// ResumeBasis 交回这一代凭的续办依据；原始那一拍发起的首代没有。
func (request EvaluationRequest) ResumeBasis() ResumeBasis { return request.resumeBasis }

func (request EvaluationRequest) ID() EvaluationRequestID {
	return request.id
}

func (request EvaluationRequest) Scope() PrimaryScopeReference {
	return request.naturalKey.Scope
}

func (request EvaluationRequest) Purpose() CalculationPurpose {
	return request.naturalKey.Purpose
}

func (request EvaluationRequest) Sources() EligibleSourceReferences {
	return request.sources
}

func (request EvaluationRequest) NaturalKey() EvaluationRequestNaturalKey {
	return request.naturalKey
}

func (request EvaluationRequest) RequestedAt() time.Time {
	return request.requestedAt
}

func (request EvaluationRequest) RequestedBy() RequesterReference {
	return request.requestedBy
}

// supplierExpectedCostVersionPrefix 是由 BUY 评价请求派生的供应商预期成本版本标识的类别段。它不是铸造前缀，但照样以
// Prefix 结尾，让全仓标识前缀门禁替它守唯一：版本标识与各上下文铸造的标识在日志与工单里混看，撞名的代价一样。
const supplierExpectedCostVersionPrefix = "BUYSC"

// SupplierExpectedCostVersionID 是这份请求至多形成的那一份供应商预期成本首版的版本标识：类别段 `BUYSC`、一道横线、
// 请求标识原文（ADR-0200 决定二，与 SELL 请求派生预估客户费用标识同一做法）。
//
// 派生成立靠的是计价按回指至多为一份请求形成一份评价：评价已记录信封重投、或两拍并发，算出的都是同一个标识，预期
// 成本库主键（租户、版本）当场挡住第二份。派生的只是首版——计价纠错换评价也换版本，那一版的标识由纠错那条路给，
// 不经这里。拼接而不取指纹：请求标识由本上下文铸造、长度有界，读的人从版本标识一眼看得出它出自哪份请求。
func (request EvaluationRequest) SupplierExpectedCostVersionID() SupplierCostVersionID {
	return SupplierCostVersionID{requiredValue{value: supplierExpectedCostVersionPrefix + "-" + request.id.String()}}
}
