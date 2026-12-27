package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// HandlingUnitNextStep 是一件收到的作业实物此刻轮到人做哪一件事。四格互斥，身份在前：不知道是哪件包裹的，称了也归不到谁头上。
// 前两格与 domain.JudgeIdentityBasis 在各条判断链的当前有效版本上判的缺口同一读法，测试拿它逐形状对。
type HandlingUnitNextStep string

const (
	// HandlingUnitDesignate：有一版记着身份冲突，或几条链关联到不同的包裹，等人指定是哪件。
	HandlingUnitDesignate HandlingUnitNextStep = "DESIGNATE"
	// HandlingUnitIdentify：一条链都没关联上包裹，也不冲突。
	HandlingUnitIdentify HandlingUnitNextStep = "IDENTIFY"
	// HandlingUnitWeigh：认得出、还在网点控制中、一条仍有效的实际测量都没有。到站时已取消或已终局的、后来本次服务了结了的不在这一格。
	HandlingUnitWeigh HandlingUnitNextStep = "WEIGH"
	// HandlingUnitNone：上面都不是。
	HandlingUnitNone HandlingUnitNextStep = "NONE"
)

// HandlingUnitStandingPages 是「网点收到的每件货」（GET /node-handling-units）的声明。
//
// 一件作业实物一行，有过收寄形成或待识别那两格的才在册。缺省序是最近一次收到它的时刻倒序；waitingSince 是轮到这一步起算的时刻。
// nextStep 答分面。node 是它此刻（转出以后是最近一次）在哪个网点控制中，inHand 是控制还在不在；parcel 是唯一关联上的那件包裹，
// unit、node、parcel 点名标识，是原词相等不是 q 的包含。q 覆盖作业实物、来源标识、原样扫到的与补录的号、交付方与节点。parcel 与 q
// 一起给时命中哪一个都算：同一个号认成了包裹的那件，和号码一样、还没认出来的那件，都要找得到。
var HandlingUnitStandingPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "node-handling-units",
	Sorts: []cataloguepage.SortDimension{
		{Name: "receivedAt", Kind: cataloguepage.Instant},
		{Name: "waitingSince", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "receivedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "nextStep", Facet: true, Vocabulary: []string{
			string(HandlingUnitDesignate), string(HandlingUnitIdentify), string(HandlingUnitWeigh), string(HandlingUnitNone),
		}},
		{Name: "inHand", Vocabulary: cataloguepage.BooleanVocabulary()},
		{Name: "node"},
		{Name: "parcel"},
		{Name: "unit"},
	},
})

// HandlingUnitStandingRow 是一件收到的作业实物。
type HandlingUnitStandingRow struct {
	Unit         string
	NextStep     HandlingUnitNextStep
	WaitingSince time.Time
	ReceivedAt   time.Time
	// Parcel 是各链唯一关联上的那件包裹；没关联上或关联到几件时为空。
	Parcel  string
	Control HandlingUnitControlRow
	// ServiceEnded 是托运此刻答的这件包裹本次服务了结了没有：FINAL 办完了，CANCELLED 取消了，没了结或认不出是哪件即空。
	ServiceEnded string
	// ContainedIn 是它此刻直接装在哪个集运单元里，没装着即空。
	ContainedIn string
	// Measurement 是仍有效的里头发生时间最近的一条，只供看：计价取哪一条由 domain.SelectCurrentMeasurement 按租户采用的形态定。
	Measurement *ActualMeasurementCatalogueRow
	// Measured 是仍有效的实际测量条数。
	Measured int64
	// Heads 是各条判断链的当前有效版本，最近收到的在前。
	Heads []HandlingUnitHead
}

// HandlingUnitControlRow 是最近成立的那一份控制；还有没转出的，取没转出的那一份。
type HandlingUnitControlRow struct {
	Node          string
	Kind          string
	EstablishedAt time.Time
	ReleasedAt    *time.Time
	ReleasedBy    string
}

// HandlingUnitHead 是一条判断链的当前有效版本：待识别册那一行的各格，另带收寄册与处置文档上的几格。
type HandlingUnitHead struct {
	UnidentifiedItemCatalogueRow
	Kind               string
	DeliveredBy        string
	ServiceMarkers     []string
	ServiceResultCheck ServiceResultCheck
	EnteredBy          string
	OriginalDocument   string
	// Disposition 的读法见 IdentityReviewHead 的同名一格。
	Disposition domain.IdentityDisposition
}

// HandlingUnitStandingRead 答网点收到的每件货此刻怎样。
type HandlingUnitStandingRead interface {
	ListHandlingUnitStandings(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[HandlingUnitStandingRow], error)
}
