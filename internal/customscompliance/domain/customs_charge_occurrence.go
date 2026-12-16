package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// 报关收费发生项：报关行因一个申报单元的放行而可以收的一笔钱，是供应商预期成本的来源事实。它与运输履约的「运输收费发生项」
// 同一种东西、分属两个上下文——哪个上下文拥有那件事实，就由哪个上下文形成发生项；结算与计价只认「发生项标识、版本、成员、
// 协议」，不问是运输还是报关。
//
// 只在全部放行时形成。部分放行与附条件放行说不清哪几件清完了，按件计的协议会多算；没放行就不形成——申报发没发出去要看人工
// 登记与回执，重发、退单都不代表报关行又做了一票。没放行却照收的费用不从这里来，由结算按凭证登记。

var (
	// ErrInvalidCustomsCharge 说明一条报关收费发生项缺格、形不成。
	ErrInvalidCustomsCharge = errors.New("customs compliance: invalid customs charge occurrence")
	// ErrCustomsChargeAlreadyInvalidated：链头已失效，再失效一次说不出新东西。
	ErrCustomsChargeAlreadyInvalidated = errors.New("customs compliance: the customs charge occurrence is already invalidated")
)

// CustomsClearanceChargeReason 是报关收费发生项的发生原因，与供应商协议「收费发生条件」里指名报关的那个词逐字相同；结算的
// 采购评价触发册按同一个词登记费用项目。
const CustomsClearanceChargeReason = "CUSTOMS_CLEARANCE"

// CustomsChargeForm 是协议约定的计数办法，封闭两值，与供应商协议的数量形逐字相同。
type CustomsChargeForm uint8

const (
	CustomsChargeFormInvalid CustomsChargeForm = iota
	// CustomsChargePerDeclaration 一个申报单元计一次，成员是单元的全部包裹。
	CustomsChargePerDeclaration
	// CustomsChargePerPiece 一件包裹计一次，各成一条发生项：报关行按件报价的价卡按每件的重量与分区取价，合成一条就没有
	// 哪一件的重量可取。
	CustomsChargePerPiece
)

func (form CustomsChargeForm) String() string {
	switch form {
	case CustomsChargePerDeclaration:
		return "PER_DECLARATION"
	case CustomsChargePerPiece:
		return "PER_PIECE"
	default:
		return ""
	}
}

// CustomsChargeFormNamed 按原词反查；集外与空串答 (零值, false)。
func CustomsChargeFormNamed(name string) (CustomsChargeForm, bool) {
	for _, form := range []CustomsChargeForm{CustomsChargePerDeclaration, CustomsChargePerPiece} {
		if form.String() == name {
			return form, true
		}
	}
	return CustomsChargeFormInvalid, false
}

// CustomsChargeReference 指名一条报关收费发生项；CustomsChargeVersion 指名它的一个有效性版本。
type CustomsChargeReference struct{ requiredValue }

func NewCustomsChargeReference(value string) (CustomsChargeReference, error) {
	required, err := newRequiredValue("customs charge occurrence", value)
	return CustomsChargeReference{required}, err
}

type CustomsChargeVersion struct{ requiredValue }

func NewCustomsChargeVersion(value string) (CustomsChargeVersion, error) {
	required, err := newRequiredValue("customs charge version", value)
	if err != nil {
		return CustomsChargeVersion{}, err
	}
	if _, err := customsChargeOrdinal(value); err != nil {
		return CustomsChargeVersion{}, err
	}
	return CustomsChargeVersion{required}, nil
}

// customsChargeOrdinal 读出「V 加正整数」里的序号。版本号由前一版派生、不签发：两笔并发修订同一版要落在同一个主键上，后到的
// 撞键读回，链才不会分叉（与运输履约的有效性版本同一写法）。
func customsChargeOrdinal(version string) (int, error) {
	digits, found := strings.CutPrefix(version, "V")
	if !found {
		return 0, ErrInvalidCustomsCharge
	}
	ordinal, err := strconv.Atoi(digits)
	if err != nil || ordinal < 1 || strconv.Itoa(ordinal) != digits {
		return 0, ErrInvalidCustomsCharge
	}
	return ordinal, nil
}

// FirstCustomsChargeVersion 是一条发生项的首版。
func FirstCustomsChargeVersion() CustomsChargeVersion {
	return CustomsChargeVersion{requiredValue{value: "V1"}}
}

// Next 交回链上紧接着的那一版。
func (version CustomsChargeVersion) Next() (CustomsChargeVersion, error) {
	ordinal, err := customsChargeOrdinal(version.String())
	if err != nil {
		return CustomsChargeVersion{}, err
	}
	return NewCustomsChargeVersion("V" + strconv.Itoa(ordinal+1))
}

// CustomsChargeRevisionKind 是一版修订的走向：失效，或失效之后凭同一件放行重新成立。
type CustomsChargeRevisionKind uint8

const (
	CustomsChargeRevisionKindNone CustomsChargeRevisionKind = iota
	CustomsChargeInvalidated
	CustomsChargeSuperseded
)

func (kind CustomsChargeRevisionKind) String() string {
	switch kind {
	case CustomsChargeInvalidated:
		return "INVALIDATED"
	case CustomsChargeSuperseded:
		return "SUPERSEDED"
	default:
		return ""
	}
}

// customsChargeReferencePrefix 是派生的发生项引用的类别段。
const customsChargeReferencePrefix = "CCO"

// DeriveCustomsChargeReference 由租户、原因、申报单元与成员集合派生发生项引用：同一单元、同一批成员的同一件收费恒为同一条，
// 再判多少次都落在同一条链上。协议不进身份——换了报关行，说的仍是这一票的报关费，先前那一版失效、由新的一版替上。
func DeriveCustomsChargeReference(tenant TenantID, unit DeclarationUnitID, members []DeclaredParcelReference) (CustomsChargeReference, error) {
	if !tenant.valid() || !unit.valid() || len(members) == 0 {
		return CustomsChargeReference{}, ErrInvalidCustomsCharge
	}
	names := make([]string, 0, len(members))
	for _, member := range members {
		if !member.valid() {
			return CustomsChargeReference{}, ErrInvalidCustomsCharge
		}
		names = append(names, member.String())
	}
	slices.Sort(names)
	dimensions := append([]string{tenant.String(), CustomsClearanceChargeReason, unit.String()}, names...)
	digest := sha256.Sum256([]byte(strings.Join(dimensions, "\x00")))
	return NewCustomsChargeReference(customsChargeReferencePrefix + "-" + hex.EncodeToString(digest[:16]))
}

// CustomsChargeSpec 是一条发生项的内容：哪个单元的哪几件、凭哪一份放行、按哪一版协议、怎么计数。
type CustomsChargeSpec struct {
	TenantID TenantID
	Unit     DeclarationUnitID
	Members  []DeclaredParcelReference
	// Release 是放行结果的来源标识；OccurredAt 是它的业务发生时间，采购评价按这一刻取价。
	Release    string
	OccurredAt time.Time
	// Agreement 是「协议对象/版本」的快照指称，Supplier 与 LegalEntity 是那一版协议的供应商与采购责任法人。
	Agreement   string
	Supplier    string
	LegalEntity string
	Form        CustomsChargeForm
}

// CustomsChargeOccurrence 是一条报关收费发生项的一个有效性版本。
type CustomsChargeOccurrence struct {
	reference     CustomsChargeReference
	version       CustomsChargeVersion
	content       CustomsChargeSpec
	corrects      CustomsChargeVersion
	revisionKind  CustomsChargeRevisionKind
	revisionBasis string
	revisedAt     time.Time
}

// FormCustomsCharges 按计数办法从一份放行形成发生项的首版：按批次一条、成员是全部包裹；按件一件一条。
func FormCustomsCharges(spec CustomsChargeSpec) ([]CustomsChargeOccurrence, error) {
	if spec.Form == CustomsChargePerPiece {
		occurrences := make([]CustomsChargeOccurrence, 0, len(spec.Members))
		for _, member := range spec.Members {
			single := spec
			single.Members = []DeclaredParcelReference{member}
			occurrence, err := formCustomsCharge(single)
			if err != nil {
				return nil, err
			}
			occurrences = append(occurrences, occurrence)
		}
		if len(occurrences) == 0 {
			return nil, ErrInvalidCustomsCharge
		}
		return occurrences, nil
	}
	occurrence, err := formCustomsCharge(spec)
	if err != nil {
		return nil, err
	}
	return []CustomsChargeOccurrence{occurrence}, nil
}

func formCustomsCharge(spec CustomsChargeSpec) (CustomsChargeOccurrence, error) {
	content, err := spec.checked()
	if err != nil {
		return CustomsChargeOccurrence{}, err
	}
	reference, err := DeriveCustomsChargeReference(content.TenantID, content.Unit, content.Members)
	if err != nil {
		return CustomsChargeOccurrence{}, err
	}
	return CustomsChargeOccurrence{reference: reference, version: FirstCustomsChargeVersion(), content: content}, nil
}

// checked 核内容齐全，成员按引用字面排好、不重：读回与结算造计价输入都认这个次序，序不定同一条就有两个样子。
func (spec CustomsChargeSpec) checked() (CustomsChargeSpec, error) {
	if !spec.TenantID.valid() || !spec.Unit.valid() || spec.Form.String() == "" || spec.OccurredAt.IsZero() || len(spec.Members) == 0 {
		return CustomsChargeSpec{}, ErrInvalidCustomsCharge
	}
	for _, text := range []string{spec.Release, spec.Agreement, spec.Supplier, spec.LegalEntity} {
		if strings.TrimSpace(text) == "" {
			return CustomsChargeSpec{}, ErrInvalidCustomsCharge
		}
	}
	members := slices.Clone(spec.Members)
	slices.SortFunc(members, func(left, right DeclaredParcelReference) int { return strings.Compare(left.String(), right.String()) })
	for index, member := range members {
		if !member.valid() || (index > 0 && members[index-1] == member) {
			return CustomsChargeSpec{}, ErrInvalidCustomsCharge
		}
	}
	if spec.Form == CustomsChargePerPiece && len(members) != 1 {
		return CustomsChargeSpec{}, ErrInvalidCustomsCharge
	}
	spec.Members = members
	spec.OccurredAt = spec.OccurredAt.UTC()
	return spec, nil
}

// CustomsChargeRevision 是册上一版修订的四格，首版全空。
type CustomsChargeRevision struct {
	Corrects  CustomsChargeVersion
	Kind      CustomsChargeRevisionKind
	Basis     string
	RevisedAt time.Time
}

// RebuildCustomsCharge 从册上读回一版。引用按内容重算核对：行上的引用与内容对不上就是行坏了。
func RebuildCustomsCharge(
	reference CustomsChargeReference, version CustomsChargeVersion, spec CustomsChargeSpec, revision CustomsChargeRevision,
) (CustomsChargeOccurrence, error) {
	occurrence, err := formCustomsCharge(spec)
	if err != nil {
		return CustomsChargeOccurrence{}, err
	}
	if occurrence.reference != reference {
		return CustomsChargeOccurrence{}, fmt.Errorf("%w: %s does not name its content", ErrInvalidCustomsCharge, reference)
	}
	if version == FirstCustomsChargeVersion() {
		if revision != (CustomsChargeRevision{}) {
			return CustomsChargeOccurrence{}, ErrInvalidCustomsCharge
		}
		return occurrence, nil
	}
	next, err := revision.Corrects.Next()
	if err != nil || next != version || revision.Kind.String() == "" || strings.TrimSpace(revision.Basis) == "" || revision.RevisedAt.IsZero() {
		return CustomsChargeOccurrence{}, ErrInvalidCustomsCharge
	}
	occurrence.version, occurrence.corrects, occurrence.revisionKind = version, revision.Corrects, revision.Kind
	occurrence.revisionBasis, occurrence.revisedAt = revision.Basis, revision.RevisedAt.UTC()
	return occurrence, nil
}

// Invalidate 让链头失效：下一版回指它，内容原样带过去。
func (occurrence CustomsChargeOccurrence) Invalidate(basis string, at time.Time) (CustomsChargeOccurrence, error) {
	if occurrence.Invalidated() {
		return CustomsChargeOccurrence{}, ErrCustomsChargeAlreadyInvalidated
	}
	return occurrence.revise(occurrence, CustomsChargeInvalidated, basis, at)
}

// Reestablish 让一条已失效的发生项按新判出的内容重新成立。formed 必须是同一条（同一引用）；先失效再成立，不在仍有效的一版上
// 直接换内容——结算要先撤下依旧那一版形成的成本，再依新的一版重述。
func (occurrence CustomsChargeOccurrence) Reestablish(formed CustomsChargeOccurrence, basis string, at time.Time) (CustomsChargeOccurrence, error) {
	if !occurrence.Invalidated() || formed.reference != occurrence.reference {
		return CustomsChargeOccurrence{}, ErrInvalidCustomsCharge
	}
	return occurrence.revise(formed, CustomsChargeSuperseded, basis, at)
}

func (occurrence CustomsChargeOccurrence) revise(
	content CustomsChargeOccurrence, kind CustomsChargeRevisionKind, basis string, at time.Time,
) (CustomsChargeOccurrence, error) {
	if strings.TrimSpace(basis) == "" || at.IsZero() {
		return CustomsChargeOccurrence{}, ErrInvalidCustomsCharge
	}
	next, err := occurrence.version.Next()
	if err != nil {
		return CustomsChargeOccurrence{}, err
	}
	return CustomsChargeOccurrence{
		reference: occurrence.reference, version: next, content: content.content,
		corrects: occurrence.version, revisionKind: kind, revisionBasis: basis, revisedAt: at.UTC(),
	}, nil
}

// SaysTheSameAs 判两版说的是不是同一笔：同一条、同一份放行与时刻、同一版协议、同一种计数。版本与修订四格不算。
func (occurrence CustomsChargeOccurrence) SaysTheSameAs(other CustomsChargeOccurrence) bool {
	left, right := occurrence.content, other.content
	return occurrence.reference == other.reference && left.Release == right.Release && left.OccurredAt.Equal(right.OccurredAt) &&
		left.Agreement == right.Agreement && left.Supplier == right.Supplier && left.LegalEntity == right.LegalEntity &&
		left.Form == right.Form
}

func (occurrence CustomsChargeOccurrence) Reference() CustomsChargeReference {
	return occurrence.reference
}
func (occurrence CustomsChargeOccurrence) Version() CustomsChargeVersion { return occurrence.version }
func (occurrence CustomsChargeOccurrence) TenantID() TenantID            { return occurrence.content.TenantID }
func (occurrence CustomsChargeOccurrence) Unit() DeclarationUnitID       { return occurrence.content.Unit }
func (occurrence CustomsChargeOccurrence) Release() string               { return occurrence.content.Release }
func (occurrence CustomsChargeOccurrence) OccurredAt() time.Time {
	return occurrence.content.OccurredAt
}
func (occurrence CustomsChargeOccurrence) Agreement() string       { return occurrence.content.Agreement }
func (occurrence CustomsChargeOccurrence) Supplier() string        { return occurrence.content.Supplier }
func (occurrence CustomsChargeOccurrence) LegalEntity() string     { return occurrence.content.LegalEntity }
func (occurrence CustomsChargeOccurrence) Form() CustomsChargeForm { return occurrence.content.Form }
func (occurrence CustomsChargeOccurrence) Invalidated() bool {
	return occurrence.revisionKind == CustomsChargeInvalidated
}

func (occurrence CustomsChargeOccurrence) Members() []DeclaredParcelReference {
	return slices.Clone(occurrence.content.Members)
}

// Revision 交回修订四格；首版 revised 为假。
func (occurrence CustomsChargeOccurrence) Revision() (revision CustomsChargeRevision, revised bool) {
	if occurrence.revisionKind == CustomsChargeRevisionKindNone {
		return CustomsChargeRevision{}, false
	}
	return CustomsChargeRevision{
		Corrects: occurrence.corrects, Kind: occurrence.revisionKind, Basis: occurrence.revisionBasis, RevisedAt: occurrence.revisedAt,
	}, true
}

// FullReleaseAt 从一个范围的放行读数里取此刻算数的全部放行：被生效更正取代的不算，有几份时取业务发生最早的那一份——报关行的活
// 在第一次全部放行那一刻做完，后到的同义放行不另收一次。没有就答 false。
func FullReleaseAt(readings []ReleaseReading, at time.Time) (ReleaseReading, bool) {
	var chosen ReleaseReading
	found := false
	for _, reading := range readings {
		if reading.Release.Kind() != FullRelease || !reading.inForceAt(at) {
			continue
		}
		if !found || reading.OccurredAt.Before(chosen.OccurredAt) ||
			(reading.OccurredAt.Equal(chosen.OccurredAt) && reading.Source < chosen.Source) {
			chosen, found = reading, true
		}
	}
	return chosen, found
}

// CustomsChargeStanding 是判一个申报单元报关费的答复，封闭集合：有没有报关费、没有是因为哪一格。每一格对应的续办不同，所以不折
// 成一个布尔。
type CustomsChargeStanding uint8

const (
	CustomsChargeStandingInvalid CustomsChargeStanding = iota
	// CustomsChargeHandlerNotStated：还没写谁报关。
	CustomsChargeHandlerNotStated
	// CustomsChargeOwnHandled：本公司自己报，没有报关行的钱。
	CustomsChargeOwnHandled
	// CustomsChargeAwaitingRelease：委托了报关行，还没全部放行。
	CustomsChargeAwaitingRelease
	// CustomsChargeAgreementNotInForce：放行那一刻这份协议没有在用的版本。
	CustomsChargeAgreementNotInForce
	// CustomsChargeAgreementConflicting：放行那一刻两版协议同时在用。
	CustomsChargeAgreementConflicting
	// CustomsChargeNotConfigured：那一版协议没写报关怎么收费。
	CustomsChargeNotConfigured
	// CustomsChargeNotCharged：那一版协议写明报关不收费。
	CustomsChargeNotCharged
	// CustomsChargeFormed：已记下报关收费发生项。
	CustomsChargeFormed
)

func (standing CustomsChargeStanding) String() string {
	switch standing {
	case CustomsChargeHandlerNotStated:
		return "HANDLER_NOT_STATED"
	case CustomsChargeOwnHandled:
		return "OWN_HANDLED"
	case CustomsChargeAwaitingRelease:
		return "AWAITING_RELEASE"
	case CustomsChargeAgreementNotInForce:
		return "AGREEMENT_NOT_IN_FORCE"
	case CustomsChargeAgreementConflicting:
		return "AGREEMENT_CONFLICTING"
	case CustomsChargeNotConfigured:
		return "CHARGE_NOT_DECLARED"
	case CustomsChargeNotCharged:
		return "NOT_CHARGED"
	case CustomsChargeFormed:
		return "CHARGE_FORMED"
	default:
		return ""
	}
}

// CustomsChargeStandingNamed 按字面找答复，封闭集合之外答 false。
func CustomsChargeStandingNamed(name string) (CustomsChargeStanding, bool) {
	for standing := CustomsChargeHandlerNotStated; standing <= CustomsChargeFormed; standing++ {
		if standing.String() == name {
			return standing, true
		}
	}
	return CustomsChargeStandingInvalid, false
}
