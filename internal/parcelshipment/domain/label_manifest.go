package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// 本文件是「渠道交接清单」：把一批已经买到、没有作废、同一个渠道账号下的面单汇成一张，交给渠道服务方换回一个清单号与
// 一份清单文件（USPS 叫 SCAN form）。把货交给承运方的人带着这份文件，对方扫一次就认下整批。
//
// 它不是交接事实。列进清单只说明「打算在这一天、这个地点交这些件」，承运方收没收由 transport-fulfillment 的实际承运商
// 首次有效收寄判断，清单号可以作那一判断的证据引用。
//
// 清单的内容在建立时固定：哪几张面单、交接日期、交接地点邮编、发件地址。要改就另建一张——渠道那一侧一张面单只进一张
// 有效的清单，改内容等于让两边对不上。

// ErrInvalidLabelManifest 说明清单的内容立不起来。
var ErrInvalidLabelManifest = errors.New("parcel shipment: invalid label manifest")

// ErrLabelManifestStepNotAdmitted 说明清单此刻的状态不收这一步。
var ErrLabelManifestStepNotAdmitted = errors.New("parcel shipment: label manifest does not admit this step in its current state")

// labelManifestDateLayout 是交接日期的写法：一个日历日，不带时刻与时区——它是交接那个地点的当地日期，由填的人给。
const labelManifestDateLayout = "2006-01-02"

// LabelManifestID 是清单的标识，由建立它的人给；同一标识再建即已建立。
type LabelManifestID struct{ requiredValue }

func NewLabelManifestID(value string) (LabelManifestID, error) {
	required, err := newRequiredValue("label manifest id", value)
	return LabelManifestID{required}, err
}

// LabelManifestChannelReference 是渠道给这张清单的号。
type LabelManifestChannelReference struct{ requiredValue }

func NewLabelManifestChannelReference(value string) (LabelManifestChannelReference, error) {
	required, err := newRequiredValue("label manifest channel reference", value)
	return LabelManifestChannelReference{required}, err
}

// LabelManifestState 是清单的状态。`已受理`与`已拒绝`是定局；`已拒绝`的清单不再占着它列的面单。
type LabelManifestState uint8

const (
	LabelManifestStateInvalid LabelManifestState = iota
	LabelManifestEstablished
	LabelManifestSubmittedToChannel
	LabelManifestResultUncertain
	LabelManifestAccepted
	LabelManifestRejected
)

func (state LabelManifestState) String() string {
	switch state {
	case LabelManifestEstablished:
		return "ESTABLISHED"
	case LabelManifestSubmittedToChannel:
		return "SUBMITTED_TO_CHANNEL"
	case LabelManifestResultUncertain:
		return "RESULT_UNCERTAIN"
	case LabelManifestAccepted:
		return "ACCEPTED"
	case LabelManifestRejected:
		return "REJECTED"
	default:
		return ""
	}
}

// ParseLabelManifestState 把库里与线上的词译回状态；集合之外即零值与假。
func ParseLabelManifestState(value string) (LabelManifestState, bool) {
	for state := LabelManifestEstablished; state <= LabelManifestRejected; state++ {
		if state.String() == value {
			return state, true
		}
	}
	return LabelManifestStateInvalid, false
}

// Settled 报告清单是否已定局。
func (state LabelManifestState) Settled() bool {
	return state == LabelManifestAccepted || state == LabelManifestRejected
}

// LabelManifestEntry 是清单上的一张面单：哪一笔面单交易、其中哪一件、渠道给它的面单号。面单号是建立那一刻从交易上
// 抄下来的——清单交给渠道的就是这些号。
type LabelManifestEntry struct {
	transaction LabelTransactionID
	parcel      DeclaredParcelID
	identifier  ChannelParcelIdentifier
}

func NewLabelManifestEntry(transaction LabelTransactionID, parcel DeclaredParcelID, identifier ChannelParcelIdentifier) (LabelManifestEntry, error) {
	if transaction.String() == "" || parcel.String() == "" || identifier.String() == "" {
		return LabelManifestEntry{}, fmt.Errorf("%w: an entry needs a transaction, a parcel and the channel's label number", ErrInvalidLabelManifest)
	}
	return LabelManifestEntry{transaction: transaction, parcel: parcel, identifier: identifier}, nil
}

func (entry LabelManifestEntry) Transaction() LabelTransactionID     { return entry.transaction }
func (entry LabelManifestEntry) Parcel() DeclaredParcelID            { return entry.parcel }
func (entry LabelManifestEntry) Identifier() ChannelParcelIdentifier { return entry.identifier }

// LabelManifestOrigin 是清单上的发件地址：这批件从哪里交出去。街道、城市、邮编必给；州省一格有的渠道不要，可空，
// 要它的渠道由它的适配器拒。
type LabelManifestOrigin struct {
	Street     string
	City       string
	Region     string
	PostalCode string
}

// LabelManifestSettlement 是清单定局时记下的东西。受理带渠道给的清单号，文件可缺（渠道没交回，或人还没上传）；拒绝带
// 原因。EnteredBy 与 Original 两格只在人照渠道回执录入时有，连接器来的为空。
type LabelManifestSettlement struct {
	Reference      LabelManifestChannelReference
	Reason         string
	DocumentDigest LabelDocumentDigest
	DocumentFormat LabelDocumentFormat
	EnteredBy      string
	Original       string
	SettledAt      time.Time
}

// EstablishLabelManifestSpec 是建立一张清单的全部输入。
type EstablishLabelManifestSpec struct {
	Tenant          TenantID
	ID              LabelManifestID
	ChannelAccount  ChannelAccountReference
	ServiceProvider ChannelServiceProviderReference
	Entries         []LabelManifestEntry
	HandoverDate    string
	EntryPostalCode string
	Origin          LabelManifestOrigin
	EstablishedAt   time.Time
}

// LabelManifest 是一张渠道交接清单。
type LabelManifest struct {
	tenant          TenantID
	id              LabelManifestID
	channelAccount  ChannelAccountReference
	serviceProvider ChannelServiceProviderReference
	entries         []LabelManifestEntry
	handoverDate    string
	entryPostalCode string
	origin          LabelManifestOrigin
	state           LabelManifestState
	establishedAt   time.Time
	submittedAt     time.Time
	settlement      LabelManifestSettlement
}

// EstablishLabelManifest 建立一张清单。至少一张面单；同一张面单、同一个面单号不列两次；交接日期是一个成形的日历日；
// 交接地点邮编与发件地址的街道、城市、邮编必给——这几样没有默认，哪一天在哪里交是租户每一次自己定的。
func EstablishLabelManifest(spec EstablishLabelManifestSpec) (LabelManifest, error) {
	if spec.Tenant.String() == "" || spec.ID.String() == "" || spec.ChannelAccount.String() == "" || spec.ServiceProvider.String() == "" {
		return LabelManifest{}, fmt.Errorf("%w: tenant, id, channel account and service provider are required", ErrInvalidLabelManifest)
	}
	if spec.EstablishedAt.IsZero() {
		return LabelManifest{}, fmt.Errorf("%w: established-at is required", ErrInvalidLabelManifest)
	}
	if len(spec.Entries) == 0 {
		return LabelManifest{}, fmt.Errorf("%w: a manifest lists at least one label", ErrInvalidLabelManifest)
	}
	labels := map[string]struct{}{}
	numbers := map[string]struct{}{}
	for _, entry := range spec.Entries {
		if entry.transaction.String() == "" || entry.parcel.String() == "" || entry.identifier.String() == "" {
			return LabelManifest{}, fmt.Errorf("%w: an entry needs a transaction, a parcel and the channel's label number", ErrInvalidLabelManifest)
		}
		label := entry.transaction.String() + "\x00" + entry.parcel.String()
		if _, twice := labels[label]; twice {
			return LabelManifest{}, fmt.Errorf("%w: parcel %s of transaction %s is listed twice", ErrInvalidLabelManifest, entry.parcel, entry.transaction)
		}
		labels[label] = struct{}{}
		if _, twice := numbers[entry.identifier.String()]; twice {
			return LabelManifest{}, fmt.Errorf("%w: label number %s is listed twice", ErrInvalidLabelManifest, entry.identifier)
		}
		numbers[entry.identifier.String()] = struct{}{}
	}
	date := strings.TrimSpace(spec.HandoverDate)
	if parsed, err := time.Parse(labelManifestDateLayout, date); err != nil || parsed.Format(labelManifestDateLayout) != date {
		return LabelManifest{}, fmt.Errorf("%w: handover date must be a calendar day written YYYY-MM-DD", ErrInvalidLabelManifest)
	}
	origin := LabelManifestOrigin{
		Street: strings.TrimSpace(spec.Origin.Street), City: strings.TrimSpace(spec.Origin.City),
		Region: strings.TrimSpace(spec.Origin.Region), PostalCode: strings.TrimSpace(spec.Origin.PostalCode),
	}
	entryPostalCode := strings.TrimSpace(spec.EntryPostalCode)
	if entryPostalCode == "" || origin.Street == "" || origin.City == "" || origin.PostalCode == "" {
		return LabelManifest{}, fmt.Errorf("%w: entry postal code and the origin's street, city and postal code are required", ErrInvalidLabelManifest)
	}
	return LabelManifest{
		tenant: spec.Tenant, id: spec.ID, channelAccount: spec.ChannelAccount, serviceProvider: spec.ServiceProvider,
		entries: append([]LabelManifestEntry(nil), spec.Entries...), handoverDate: date, entryPostalCode: entryPostalCode,
		origin: origin, state: LabelManifestEstablished, establishedAt: spec.EstablishedAt.UTC(),
	}, nil
}

// LabelManifestSnapshot 是仓储还原一张清单用的全部字段。只给仓储用：它不过建立那道门（门日后收紧，已在册的要读得回），
// 只核状态在封闭集合内。
type LabelManifestSnapshot struct {
	EstablishLabelManifestSpec
	State       LabelManifestState
	SubmittedAt time.Time
	Settlement  LabelManifestSettlement
}

func RehydrateLabelManifest(snapshot LabelManifestSnapshot) (LabelManifest, error) {
	if snapshot.State.String() == "" {
		return LabelManifest{}, fmt.Errorf("%w: state is outside the closed set", ErrInvalidLabelManifest)
	}
	return LabelManifest{
		tenant: snapshot.Tenant, id: snapshot.ID, channelAccount: snapshot.ChannelAccount, serviceProvider: snapshot.ServiceProvider,
		entries: append([]LabelManifestEntry(nil), snapshot.Entries...), handoverDate: snapshot.HandoverDate,
		entryPostalCode: snapshot.EntryPostalCode, origin: snapshot.Origin, state: snapshot.State,
		establishedAt: snapshot.EstablishedAt.UTC(), submittedAt: snapshot.SubmittedAt, settlement: snapshot.Settlement,
	}, nil
}

func (manifest LabelManifest) Tenant() TenantID    { return manifest.tenant }
func (manifest LabelManifest) ID() LabelManifestID { return manifest.id }
func (manifest LabelManifest) ChannelAccount() ChannelAccountReference {
	return manifest.channelAccount
}
func (manifest LabelManifest) ServiceProvider() ChannelServiceProviderReference {
	return manifest.serviceProvider
}
func (manifest LabelManifest) HandoverDate() string        { return manifest.handoverDate }
func (manifest LabelManifest) EntryPostalCode() string     { return manifest.entryPostalCode }
func (manifest LabelManifest) Origin() LabelManifestOrigin { return manifest.origin }
func (manifest LabelManifest) State() LabelManifestState   { return manifest.state }
func (manifest LabelManifest) EstablishedAt() time.Time    { return manifest.establishedAt }

func (manifest LabelManifest) Entries() []LabelManifestEntry {
	return append([]LabelManifestEntry(nil), manifest.entries...)
}

// SubmittedAt 只在发往过渠道之后在场。
func (manifest LabelManifest) SubmittedAt() (time.Time, bool) {
	return manifest.submittedAt, !manifest.submittedAt.IsZero()
}

// Settlement 只在定局之后在场。
func (manifest LabelManifest) Settlement() (LabelManifestSettlement, bool) {
	return manifest.settlement, manifest.state.Settled()
}

// SubmitToChannel 标成已发往渠道。只收`已建立`：发过一次的清单不再发第二次，渠道那一侧一张面单只进一张清单。
func (manifest LabelManifest) SubmitToChannel(at time.Time) (LabelManifest, error) {
	if manifest.state != LabelManifestEstablished || at.IsZero() {
		return LabelManifest{}, ErrLabelManifestStepNotAdmitted
	}
	manifest.state, manifest.submittedAt = LabelManifestSubmittedToChannel, at.UTC()
	return manifest, nil
}

// MarkResultUncertain 标成结果不确定：发出去了，渠道没答清楚。之后只能照渠道那一侧的实情录入结果，不重发。
func (manifest LabelManifest) MarkResultUncertain() (LabelManifest, error) {
	if manifest.state != LabelManifestSubmittedToChannel {
		return LabelManifest{}, ErrLabelManifestStepNotAdmitted
	}
	manifest.state = LabelManifestResultUncertain
	return manifest, nil
}

// Accept 记渠道受理。收`已建立`（人在渠道门户办完直接录入）、`已发往渠道`与`结果不确定`；定局之后不再改。
func (manifest LabelManifest) Accept(settlement LabelManifestSettlement) (LabelManifest, error) {
	if manifest.state.Settled() {
		return LabelManifest{}, ErrLabelManifestStepNotAdmitted
	}
	if settlement.Reference.String() == "" || settlement.SettledAt.IsZero() {
		return LabelManifest{}, fmt.Errorf("%w: an accepted manifest carries the channel's reference and the time it was observed", ErrInvalidLabelManifest)
	}
	if (settlement.DocumentDigest.String() == "") != (settlement.DocumentFormat.String() == "") {
		return LabelManifest{}, fmt.Errorf("%w: the document's digest and format come together", ErrInvalidLabelManifest)
	}
	settlement.Reason, settlement.SettledAt = "", settlement.SettledAt.UTC()
	manifest.state, manifest.settlement = LabelManifestAccepted, settlement
	return manifest, nil
}

// Reject 记渠道拒绝，或请求确证没到渠道。原因必带。拒绝之后清单列的面单可以进另一张清单。
func (manifest LabelManifest) Reject(reason, enteredBy, original string, at time.Time) (LabelManifest, error) {
	if manifest.state.Settled() {
		return LabelManifest{}, ErrLabelManifestStepNotAdmitted
	}
	if strings.TrimSpace(reason) == "" || at.IsZero() {
		return LabelManifest{}, fmt.Errorf("%w: a rejected manifest carries the reason and the time it was observed", ErrInvalidLabelManifest)
	}
	manifest.state = LabelManifestRejected
	manifest.settlement = LabelManifestSettlement{Reason: strings.TrimSpace(reason), EnteredBy: enteredBy, Original: original, SettledAt: at.UTC()}
	return manifest, nil
}
