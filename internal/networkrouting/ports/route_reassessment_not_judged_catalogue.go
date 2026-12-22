package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// ReassessmentNotJudgedPages 是「复核没判成」读面（GET /route-reassessments-not-judged）的声明。
//
// 只列至今没补上的：同一触发后来判成了，或同一判断键上有业务时间不早于它的复核判成了，登记行照留作出处，但包裹的路线已经
// 复核到更新的位置，不再列。缺省序是最近入账的在前；reason 的词表就是封闭的未判原因。
var ReassessmentNotJudgedPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "route-reassessments-not-judged",
	Sorts:       []cataloguepage.SortDimension{{Name: "settledAt", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "settledAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "reason", Vocabulary: notJudgedReasons()}},
})

func notJudgedReasons() []string {
	var words []string
	for reason := NotJudgedNoRoutingHistory; reason.String() != ""; reason++ {
		words = append(words, reason.String())
	}
	return words
}

// ReassessmentNotJudgedRow 是读面的一行：哪一件的哪一次触发没判成、停在哪一格。
type ReassessmentNotJudgedRow struct {
	CorrelationID      string
	CustomerAccountID  string
	ShipmentRequestID  string
	AcceptanceBaseline string
	DeclaredParcelID   string
	ServicePurpose     string
	Reason             string
	// EvidenceGap 与 ReassessCondition 成对，适用性看不清时必有。
	EvidenceGap       string
	ReassessCondition string
	TriggerOccurredAt time.Time
	SettledAt         time.Time
}

// ReassessmentNotJudgedCatalogueRead 是「复核没判成」的列表读端口。租户在签名上；limit 非正拒；空册如实答空页。
type ReassessmentNotJudgedCatalogueRead interface {
	ListReassessmentsNotJudged(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ReassessmentNotJudgedRow], error)
}
