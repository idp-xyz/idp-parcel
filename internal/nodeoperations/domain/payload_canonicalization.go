package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// 节点作业命令载荷的规范化形状（ADR-0149 决定四；ADR-0014）。版本进文档也进摘要前缀：
// 已保存摘要必须带着产生它的形状。NOC-1 之前入库的摘要不带前缀，比对时按那一版重算本次
// 命令再比，见 CompareStoredDigest。集合先排序再编码，提交顺序不是内容。不在 NOC-1 上就地扩列。

const payloadCanonicalizationVersion = "NOC-1"

func canonicalPayloadDigest(document []byte) string {
	sum := sha256.Sum256(document)
	return payloadCanonicalizationVersion + ":" + hex.EncodeToString(sum[:])
}

// StoredDigestComparison 是已存摘要与本次命令的比对结论。摘要只在同一形状版本内可比
// （ADR-0014），所以先按已存摘要的形状重算本次命令，再比。
type StoredDigestComparison int

const (
	// SamePayload：同一形状下同串，是重放。
	SamePayload StoredDigestComparison = iota + 1
	// DifferentPayload：同一形状下异串，是内容冲突。
	DifferentPayload
	// UnknownPayloadShape：已存摘要的版本前缀本口认不出，无从按它重算——不是冲突，也证明不了是重放。
	// 调用方按该处读失败的既有答复作答：读不懂这份记录与读不出来，同样是此刻判断不了。
	UnknownPayloadShape
)

// CompareStoredDigest 按已存摘要选形状：带 NOC-1 前缀的与 current（本次命令的 NOC-1 摘要）比；
// 不带前缀的是 NOC-1 之前写下的无版本摘要，与 unversioned（本次命令按无版本那一版算出的摘要）比；
// 其余前缀答 UnknownPayloadShape。存量不回写，所以无版本那一版要一直能算。
func CompareStoredDigest(stored, current, unversioned string) StoredDigestComparison {
	shape, _, versioned := strings.Cut(stored, ":")
	switch {
	case !versioned:
		return payloadComparison(stored == unversioned)
	case shape == payloadCanonicalizationVersion:
		return payloadComparison(stored == current)
	default:
		return UnknownPayloadShape
	}
}

func payloadComparison(same bool) StoredDigestComparison {
	if same {
		return SamePayload
	}
	return DifferentPayload
}

type acceptancePayloadDocument struct {
	Canonicalization string   `json:"canonicalization"`
	Face             string   `json:"face"`
	Decision         string   `json:"decision"`
	Node             string   `json:"node"`
	Authority        string   `json:"authority"`
	Basis            string   `json:"basis"`
	AcceptedUnits    []string `json:"accepted_units"`
	AcceptedActions  []string `json:"accepted_actions"`
	// Gaps 只在待补充时在场；omitempty 让其余三值的文档逐字节不变——NOC-1 不就地扩列，
	// 已存摘要不能因此失配。
	Gaps []string `json:"gaps,omitempty"`
}

// CanonicalizeAcceptancePayload 定承接决定口的 NOC-1 形状，交回文档与摘要。
func CanonicalizeAcceptancePayload(
	decision AcceptanceDecisionKind,
	node string,
	authority string,
	basis string,
	acceptedUnits []string,
	acceptedActions []CollaborationActionKind,
	gaps []SupplementGapKind,
) ([]byte, string, error) {
	gapNames := make([]string, len(gaps))
	for index, gap := range gaps {
		gapNames[index] = gap.String()
	}
	slices.Sort(gapNames)
	units := slices.Clone(acceptedUnits)
	slices.Sort(units)
	actions := make([]string, len(acceptedActions))
	for index, action := range acceptedActions {
		actions[index] = action.String()
	}
	slices.Sort(actions)
	encoded, err := json.Marshal(acceptancePayloadDocument{
		Canonicalization: payloadCanonicalizationVersion,
		Face:             "ACCEPT_COLLABORATION",
		Decision:         decision.String(),
		Node:             node,
		Authority:        authority,
		Basis:            basis,
		AcceptedUnits:    units,
		AcceptedActions:  actions,
		Gaps:             gapNames,
	})
	if err != nil {
		return nil, "", err
	}
	return encoded, canonicalPayloadDigest(encoded), nil
}

type executionPayloadDocument struct {
	Canonicalization string `json:"canonicalization"`
	Face             string `json:"face"`
	Evidence         string `json:"evidence"`
	PerformedAt      string `json:"performed_at"`
}

// CanonicalizeExecutionPayload 定执行事实登记口的 NOC-1 形状。事项、实物与动作是幂等键，不进摘要。
func CanonicalizeExecutionPayload(evidence string, performedAt time.Time) ([]byte, string, error) {
	encoded, err := json.Marshal(executionPayloadDocument{
		Canonicalization: payloadCanonicalizationVersion,
		Face:             "RECORD_EXECUTION",
		Evidence:         evidence,
		PerformedAt:      performedAt.UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		return nil, "", err
	}
	return encoded, canonicalPayloadDigest(encoded), nil
}

type consolidationPayloadHead struct {
	Canonicalization string `json:"canonicalization"`
	Face             string `json:"face"`
	Action           string `json:"action"`
	PerformedBy      string `json:"performed_by"`
	Evidence         string `json:"evidence"`
	OccurredAt       string `json:"occurred_at"`
	Unit             string `json:"unit"`
}

func consolidationHead(face string, action ConsolidationActionKind, source WorkFactSource, unit ConsolidationUnitID) consolidationPayloadHead {
	return consolidationPayloadHead{
		Canonicalization: payloadCanonicalizationVersion,
		Face:             face,
		Action:           action.String(),
		PerformedBy:      source.PerformedBy().String(),
		Evidence:         source.Evidence().String(),
		OccurredAt:       source.OccurredAt().UTC().Format(time.RFC3339Nano),
		Unit:             unit.String(),
	}
}

func marshalPayload(document any) ([]byte, string, error) {
	encoded, err := json.Marshal(document)
	if err != nil {
		return nil, "", err
	}
	return encoded, canonicalPayloadDigest(encoded), nil
}

// CanonicalizeOpenUnitPayload 定开集包单元口的 NOC-1 形状。来源身份是幂等键，不进摘要。
func CanonicalizeOpenUnitPayload(source WorkFactSource, unit ConsolidationUnitID, asset CarrierAssetReference) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Asset string `json:"asset"`
	}{consolidationHead("OPEN_UNIT", OpenUnitAction, source, unit), asset.String()})
}

// CanonicalizeAddMemberPayload 定加入承运资产口的 NOC-1 形状。
func CanonicalizeAddMemberPayload(source WorkFactSource, unit ConsolidationUnitID, member HandlingUnitID) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Member string `json:"member"`
	}{consolidationHead("ADD_MEMBER", AddMemberAction, source, unit), member.String()})
}

// CanonicalizeRemoveMemberPayload 定移出承运资产口的 NOC-1 形状。
func CanonicalizeRemoveMemberPayload(source WorkFactSource, unit ConsolidationUnitID, member HandlingUnitID) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Member string `json:"member"`
	}{consolidationHead("REMOVE_MEMBER", RemoveMemberAction, source, unit), member.String()})
}

// CanonicalizeSealUnitPayload 定封存集包单元口的 NOC-1 形状。依据在场与缺席必须是不同摘要。
func CanonicalizeSealUnitPayload(source WorkFactSource, unit ConsolidationUnitID, seal SealReference, basis WorkBasisReference) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Seal  string `json:"seal"`
		Basis string `json:"basis"`
	}{consolidationHead("SEAL_UNIT", SealUnitAction, source, unit), seal.String(), basis.String()})
}

// CanonicalizeUnsealUnitPayload 定解封集包单元口的 NOC-1 形状。
func CanonicalizeUnsealUnitPayload(source WorkFactSource, unit ConsolidationUnitID, basis WorkBasisReference) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Basis string `json:"basis"`
	}{consolidationHead("UNSEAL_UNIT", UnsealUnitAction, source, unit), basis.String()})
}

// CanonicalizeCloseUnitPayload 定关集包单元口的 NOC-1 形状。进摘要的是处置依据，不是处置种类。
func CanonicalizeCloseUnitPayload(source WorkFactSource, unit ConsolidationUnitID, disposition WorkBasisReference) ([]byte, string, error) {
	return marshalPayload(struct {
		consolidationPayloadHead
		Disposition string `json:"disposition"`
	}{consolidationHead("CLOSE_UNIT", CloseUnitAction, source, unit), disposition.String()})
}

type deliveryPayloadDocument struct {
	Canonicalization string `json:"canonicalization"`
	Face             string `json:"face"`
	Unit             string `json:"unit"`
	Mark             string `json:"mark"`
	Claim            string `json:"claim"`
	Node             string `json:"node"`
	OccurredAt       string `json:"occurred_at"`
}

// CanonicalizeDeliveryPayload 定交付实物事实口的 NOC-1 形状。来源身份是幂等键，不进摘要。
// claim 是接收观察的封闭码，领域不拥有那个枚举，按命令已经在比的那一格原样记。
func CanonicalizeDeliveryPayload(unit HandlingUnitID, mark string, claim uint8, node NodeReference, occurredAt time.Time) ([]byte, string, error) {
	return marshalPayload(deliveryPayloadDocument{
		Canonicalization: payloadCanonicalizationVersion,
		Face:             "RECEIVE_DELIVERED_UNIT",
		Unit:             unit.String(),
		Mark:             mark,
		Claim:            fmt.Sprintf("%d", claim),
		Node:             node.String(),
		OccurredAt:       occurredAt.UTC().Format(time.RFC3339Nano),
	})
}

// 收寄面来源文档的形状版本（ADR-0199 决定一；ADR-0014）。它与 NOC-1 是两份文档、各自换版：NOC-1 只收幂等与冲突分界的
// 那几格，来源文档另收证据、拒收原因、交付方与交付范围依据引用。把这几格并进指纹就得另起摘要形状并长期比对两版（ADR-0199
// 越权风险点；ADR-0212 决定七）。NRS-2 比 NRS-1 多交付范围依据引用两格，NRS-3 再多手工录入的录入人与原件两格，NRS-4 再多补录号码
// 的号码、补录人与所凭依据三格。带补录的写 NRS-4，不带的照写 NRS-3：补录只出在待识别链上追加的那几版，收寄首判与绝大多数行
// 不带它，照写 NRS-3 就不让每一行都多三格空串。NRS-1 照旧读得回、读作没有依据（决定七「既有行不回填」），NRS-1 与 NRS-2 都读作
// 不是手工录入，NRS-1 到 NRS-3 都读作没有补录。
const (
	deliverySourceShapeWithSupplement = "NRS-4"
	deliverySourceShapeVersion        = "NRS-3"
	deliverySourceShapeWithoutEntry   = "NRS-2"
	deliverySourceShapeWithoutBasis   = "NRS-1"
)

// ErrInvalidDeliverySource 说明一份来源文档缺了每种观察都有的格（作业实物、接收观察、节点、发生时间），依据引用只给了半格或种类
// 认不出，录入人与原件只给了一格，或形状版本认不出。
var ErrInvalidDeliverySource = errors.New("node operations: invalid delivery source")

// DeliverySource 是收寄面一次交付的来源文档（ADR-0199 决定一）：与判断同一行写下，此后的重投、追加版本与解析失败都不改写它
// （NO CONTEXT「待识别实物与身份关联」）。三种观察共用这一个形状，某格在这种观察里本就缺席——拒收没有接收证据、接收没有
// 拒收原因——就是空串。
//
// Mark 原样存：在线口是设备送来的那一格，受控批量口是去两端空白之后交给编排的那一格（UC-NO-002 输入语义契约）。重核拿的就是
// 它，改写一个字符就问的是另一个号。Claim 是接收观察的名字，领域不拥有那个枚举，由编排照两个入口共用的词表给出。
//
// ScopeBasis 是送站时上报的交付范围依据引用（ADR-0212 决定七），零值即没带。它与交付方同类，只进来源文档、不进内容指纹：同一来源
// 只在这一格上不同的重投照旧答已有结果，首次存下的不被覆盖；扫错了的补救走归入交接单，不走重投。重核按它与此刻的证据状态重算
// 范围（决定六），所以它原样存、不判它指的东西在不在册。
//
// EnteredBy 与 OriginalDocument 是手工登记收寄的录入人与所凭原件（node-operations「手工登记收寄」），成对：设备上报与受控批量口两格
// 都空，手工录入两格都在。录入人取出示的操作者，不取载荷。两格同交付方一样只进来源文档、不进内容指纹：同一来源换一个人照同一份
// 原件重录，答的是已有结果，不另起一条收寄。
//
// Supplement 是网点事后补录的货物上的号码（node-operations「补录货物上的号码」），零值即没补录过。它不是这次送站的观察，不改
// Mark：原样扫到的号照留，补录的号与补录人、所凭依据另记一格，读的人两样都看得见。重核与按号找待重核都按 EffectiveMark 问。
//
// 零值即「来源未保全」：来源保全（ADR-0199 决定一）之前落下的行没有来源文档，号码从未留存，补不回。
type DeliverySource struct {
	Unit        HandlingUnitID
	Mark        string
	Claim       string
	Evidence    ReceptionEvidenceReference
	Refusal     string
	DeliveredBy DeliveringPartyReference
	Node        NodeReference
	OccurredAt  time.Time
	ScopeBasis  DeliveryScopeBasisReference

	EnteredBy        string
	OriginalDocument string

	Supplement MarkSupplement
}

// ErrInvalidMarkSupplement 说明一份补录缺了号码、补录人或所凭依据。
var ErrInvalidMarkSupplement = errors.New("node operations: invalid mark supplement")

// MarkSupplement 是一次补录货物上的号码：网点照货物再看一遍、或与交货人核对之后写下的号，连同补录人与所凭依据。三格成套，
// 零值即没补录。号码去两端空白后原样存——身份核对逐字比对，补录是人照着写的，两端的空白只会是手误。
type MarkSupplement struct {
	Mark       string
	RecordedBy string
	Basis      string
}

// NewMarkSupplement 收一次补录：号码去两端空白，三格都要有非空白的内容。补录人取出示的操作者，由编排给出。
func NewMarkSupplement(mark, recordedBy, basis string) (MarkSupplement, error) {
	supplement := MarkSupplement{Mark: strings.TrimSpace(mark), RecordedBy: recordedBy, Basis: basis}
	if !supplement.complete() {
		return MarkSupplement{}, ErrInvalidMarkSupplement
	}
	return supplement, nil
}

// Present 报告这一份是不是补录过。
func (supplement MarkSupplement) Present() bool {
	return supplement != MarkSupplement{}
}

func (supplement MarkSupplement) complete() bool {
	return supplement.Mark != "" && strings.TrimSpace(supplement.RecordedBy) != "" && strings.TrimSpace(supplement.Basis) != ""
}

// EffectiveMark 是身份核对此刻该问的号：补录过就是补录的号，否则是原样扫到的号。
func (source DeliverySource) EffectiveMark() string {
	if source.Supplement.Present() {
		return source.Supplement.Mark
	}
	return source.Mark
}

// WithSupplement 交回带上这次补录的一份来源：原样扫到的号与这次送站的其余各格不动，补录一格换成这一次的。
func (source DeliverySource) WithSupplement(supplement MarkSupplement) (DeliverySource, error) {
	if !supplement.complete() {
		return DeliverySource{}, ErrInvalidMarkSupplement
	}
	source.Supplement = supplement
	return source, nil
}

// ManuallyEntered 报告这份来源是不是手工登记的。
func (source DeliverySource) ManuallyEntered() bool {
	return source.EnteredBy != ""
}

// Preserved 报告这份来源文档在不在。
func (source DeliverySource) Preserved() bool {
	return source != DeliverySource{}
}

// deliverySourceDocument 不带 omitempty：缺席格写空串、不省键，读的人分得清「这种观察没有这一格」与「这一版形状没有这一格」。
// 依据两格在 NRS-1 的文档里没有键、录入两格在 NRS-1 与 NRS-2 里没有键，读回时就是空串，与没带依据、不是手工录入同读。
type deliverySourceDocument struct {
	Shape          string `json:"shape"`
	Unit           string `json:"unit"`
	Mark           string `json:"mark"`
	Claim          string `json:"claim"`
	Evidence       string `json:"evidence"`
	Refusal        string `json:"refusal"`
	DeliveredBy    string `json:"delivered_by"`
	Node           string `json:"node"`
	OccurredAt     string `json:"occurred_at"`
	ScopeBasisKind string `json:"scope_basis_kind"`
	ScopeBasisID   string `json:"scope_basis_id"`
	EnteredBy      string `json:"entered_by"`
	Original       string `json:"original_document"`
}

// supplementedSourceDocument 是 NRS-4：NRS-3 各格之外多补录三格。只在带补录时写，读回时一律按它解，NRS-4 之外的形状里这三格
// 没有键、读回是空串。
type supplementedSourceDocument struct {
	deliverySourceDocument
	SupplementaryMark    string `json:"supplementary_mark"`
	SupplementRecordedBy string `json:"supplement_recorded_by"`
	SupplementBasis      string `json:"supplement_basis"`
}

// CanonicalizeDeliverySource 把来源文档写成 NRS-3 形状，带补录时写成 NRS-4，时刻按 UTC。
func CanonicalizeDeliverySource(source DeliverySource) ([]byte, error) {
	if !source.Unit.valid() || !source.Node.valid() || strings.TrimSpace(source.Claim) == "" || source.OccurredAt.IsZero() {
		return nil, ErrInvalidDeliverySource
	}
	if source.ScopeBasis != (DeliveryScopeBasisReference{}) && !source.ScopeBasis.Present() {
		return nil, fmt.Errorf("%w: half a delivery scope basis", ErrInvalidDeliverySource)
	}
	if !entryPaired(source.EnteredBy, source.OriginalDocument) {
		return nil, fmt.Errorf("%w: entered by and original document come in a pair", ErrInvalidDeliverySource)
	}
	if source.Supplement.Present() && !source.Supplement.complete() {
		return nil, fmt.Errorf("%w: half a mark supplement", ErrInvalidDeliverySource)
	}
	document := deliverySourceDocument{
		Shape:          deliverySourceShapeVersion,
		Unit:           source.Unit.String(),
		Mark:           source.Mark,
		Claim:          source.Claim,
		Evidence:       source.Evidence.String(),
		Refusal:        source.Refusal,
		DeliveredBy:    source.DeliveredBy.String(),
		Node:           source.Node.String(),
		OccurredAt:     source.OccurredAt.UTC().Format(time.RFC3339Nano),
		ScopeBasisKind: source.ScopeBasis.Kind().String(),
		ScopeBasisID:   source.ScopeBasis.Identifier(),
		EnteredBy:      source.EnteredBy,
		Original:       source.OriginalDocument,
	}
	if !source.Supplement.Present() {
		return json.Marshal(document)
	}
	document.Shape = deliverySourceShapeWithSupplement
	return json.Marshal(supplementedSourceDocument{
		deliverySourceDocument: document,
		SupplementaryMark:      source.Supplement.Mark,
		SupplementRecordedBy:   source.Supplement.RecordedBy,
		SupplementBasis:        source.Supplement.Basis,
	})
}

// entryPaired 判录入人与原件成对：两格同空，或两格都有非空白的内容。
func entryPaired(enteredBy, original string) bool {
	return (enteredBy == "" && original == "") ||
		(strings.TrimSpace(enteredBy) != "" && strings.TrimSpace(original) != "")
}

// ParseDeliverySource 读回一份来源文档。形状版本认不出就拒，不按已知的版本硬读：将来加格的一版被旧口读成已知版本，会静默丢掉
// 新格（ADR-0014「只在同一形状内可比」同一条理由）。NRS-1 读作没有依据；NRS-2 的依据两格要么同空、要么成对且种类在词表里——
// 半格读成「没有依据」，会把一次带了依据的送站说成没带。NRS-4 的补录三格要成套，缺一格就拒：读成「没补录」会让重核回头去问
// 那个已知认不出的原号。
func ParseDeliverySource(document []byte) (DeliverySource, error) {
	var parsed supplementedSourceDocument
	if err := json.Unmarshal(document, &parsed); err != nil {
		return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
	}
	stored := parsed.deliverySourceDocument
	supplement := MarkSupplement{Mark: parsed.SupplementaryMark, RecordedBy: parsed.SupplementRecordedBy, Basis: parsed.SupplementBasis}
	switch stored.Shape {
	case deliverySourceShapeWithSupplement:
		if !supplement.complete() || supplement.Mark != strings.TrimSpace(supplement.Mark) {
			return DeliverySource{}, fmt.Errorf("%w: half a mark supplement", ErrInvalidDeliverySource)
		}
	case deliverySourceShapeVersion:
		supplement = MarkSupplement{}
	case deliverySourceShapeWithoutEntry:
		supplement = MarkSupplement{}
		stored.EnteredBy, stored.Original = "", ""
	case deliverySourceShapeWithoutBasis:
		supplement = MarkSupplement{}
		stored.ScopeBasisKind, stored.ScopeBasisID = "", ""
		stored.EnteredBy, stored.Original = "", ""
	default:
		return DeliverySource{}, fmt.Errorf("%w: shape %q", ErrInvalidDeliverySource, stored.Shape)
	}
	unit, err := NewHandlingUnitID(stored.Unit)
	if err != nil {
		return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
	}
	node, err := NewNodeReference(stored.Node)
	if err != nil {
		return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
	}
	occurredAt, err := time.Parse(time.RFC3339Nano, stored.OccurredAt)
	if err != nil {
		return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
	}
	if !entryPaired(stored.EnteredBy, stored.Original) {
		return DeliverySource{}, fmt.Errorf("%w: half a manual entry", ErrInvalidDeliverySource)
	}
	source := DeliverySource{
		Unit:             unit,
		Mark:             stored.Mark,
		Claim:            stored.Claim,
		Refusal:          stored.Refusal,
		Node:             node,
		OccurredAt:       occurredAt.UTC(),
		EnteredBy:        stored.EnteredBy,
		OriginalDocument: stored.Original,
		Supplement:       supplement,
	}
	// 证据与交付方缺席时是零值：写下时就是零值，原样读回。
	if stored.Evidence != "" {
		if source.Evidence, err = NewReceptionEvidenceReference(stored.Evidence); err != nil {
			return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
		}
	}
	if stored.DeliveredBy != "" {
		if source.DeliveredBy, err = NewDeliveringPartyReference(stored.DeliveredBy); err != nil {
			return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
		}
	}
	if stored.ScopeBasisKind != "" || stored.ScopeBasisID != "" {
		kind, err := ParseDeliveryScopeBasisKind(stored.ScopeBasisKind)
		if err != nil {
			return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
		}
		if source.ScopeBasis, err = NewDeliveryScopeBasisReference(kind, stored.ScopeBasisID); err != nil {
			return DeliverySource{}, fmt.Errorf("%w: %v", ErrInvalidDeliverySource, err)
		}
	}
	if strings.TrimSpace(source.Claim) == "" {
		return DeliverySource{}, fmt.Errorf("%w: claim is blank", ErrInvalidDeliverySource)
	}
	return source, nil
}
