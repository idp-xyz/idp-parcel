package application

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 待建清关单一次只扫最近受理的这么多件跨境包裹，每页问这么多件。会没立案就出境的是新受理的那几件，所以扫最近的一段而不是最早的
// 一段：从最早扫起，早年的包裹都建了案也照样占满上限，新受理的反而一件扫不到。更早的没扫到就照实答，不把一次查阅变成全表扫描，
// 也不跨上下文连表去掉已建案的。
const (
	pendingCaseScanPage  = 200
	pendingCaseScanLimit = 5000
)

// PendingCaseCandidate 是一条可用来建这张清关单的规则：辖区与监管程序，取自答要建案的建案要求规则。
// CoverageRegistered 为真即这个辖区登了覆盖、且此刻生效的那一版覆盖这一侧的国家；为假即辖区没登覆盖，这条规则管不管
// 这个国家要人自己核对。
type PendingCaseCandidate struct {
	Jurisdiction       string
	Procedure          string
	Basis              string
	CoverageRegistered bool
}

// PendingCaseParcel 是待建清关单的一行：一件跨境包裹在一个方向上还没有清关单，而那个方向有管得到这一侧国家的答要建案的规则。
//
// 规则按辖区立键，辖区管哪些国家由辖区覆盖册答：登了覆盖的辖区只对它覆盖的国家作候选；没登覆盖的辖区无从排除，照旧作候选、
// 由人对着国家选。按辖区名猜国家是替租户拟对照表。一侧的候选全被覆盖排除了，这一侧就不待建。
type PendingCaseParcel struct {
	ShipmentRequest string
	DocumentNumber  string
	Customer        string
	Parcel          string
	Direction       domain.ManifestDirection
	// Country 是这一侧的国家：出口取寄件国，进口取收件国。
	Country         string
	SenderCountry   string
	DeliveryCountry string
	SubmittedAt     time.Time
	Candidates      []PendingCaseCandidate
	// FinalOutcome 与 FinalAt 只在这件已经走完时在场（PendingCaseParcels.Ended 的行）。
	FinalOutcome string
	FinalAt      time.Time
}

// PendingCaseParcels 是一次待建清关单查阅的答案。RequiredRules 为零即租户没声明任何方向要建案，按定义没有待建的——页面据此
// 说清是「没登规则」而不是「都建了」。Truncated 为真即这份清单不是全貌：扫到的待建行多于上限，或 OlderUnscanned。
// OlderUnscanned 为真即扫满了最近受理的那一段、更早受理的没有查——那些里有没有待建的，这份答案说不出。
//
// Rows 只收还在途的：建了单还赶得上报关。Ended 收已经走完（送达、退回等）而那一侧一直没建过单的——货已经走了，那是漏报要不要
// 补的问题，混进待建里会让人以为还来得及，不列又会让漏掉的那几件再没人看见。已取消的两边都不收。EndedTotal 是 Ended 截到
// limit 之前的行数。
type PendingCaseParcels struct {
	Rows           []PendingCaseParcel
	Ended          []PendingCaseParcel
	EndedTotal     int
	RequiredRules  int
	Truncated      bool
	OlderUnscanned bool
}

type ListPendingCaseParcelsDeps struct {
	Rules     ports.RequiredCaseRuleView
	Parcels   ports.CrossBorderParcelSource
	Cases     ports.ParcelCaseDirectionView
	Coverages ports.JurisdictionCoverageInForce
	Clock     ports.Clock
}

// ListPendingCaseParcelsHandler 列待建清关单（UC-CC-001 的前一步）：当前已接受、寄收两国不同、有一侧的建案要求规则答要建案、
// 而这一侧还不在任何清关单里的包裹；已取消的不列，已经走完的另归一组。「有一侧的规则」按辖区覆盖册此刻生效的各版收窄到管得到那一侧国家的规则。只读，不建案——建案仍走运营决定「建立清关单」，那一只自己再判一遍要不要建、幂等与范围冲突。
type ListPendingCaseParcelsHandler struct {
	deps ListPendingCaseParcelsDeps
}

func NewListPendingCaseParcelsHandler(deps ListPendingCaseParcelsDeps) (*ListPendingCaseParcelsHandler, error) {
	if deps.Rules == nil || deps.Parcels == nil || deps.Cases == nil || deps.Coverages == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: list pending case parcels", ErrNilDependency)
	}
	return &ListPendingCaseParcelsHandler{deps: deps}, nil
}

// ListPendingCaseParcels 扫最近受理的一段跨境包裹，把其中的待建行按建单先后（等得最久的在前）列至多 limit 行。任一口读不动
// 整次报错，不交半份清单：漏掉的那几件正是会没立案就出境的。
func (handler *ListPendingCaseParcelsHandler) ListPendingCaseParcels(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
) (PendingCaseParcels, error) {
	if limit <= 0 {
		return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: limit must be positive, got %d", limit)
	}
	rules, err := handler.deps.Rules.ListRequiredCaseRules(ctx, tenant)
	if err != nil {
		return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: required rules: %w", err)
	}
	result := PendingCaseParcels{Rows: []PendingCaseParcel{}, Ended: []PendingCaseParcel{}, RequiredRules: len(rules)}
	if len(rules) == 0 {
		return result, nil
	}
	// 覆盖读不动整次报错：照没登覆盖列出来，会把本该排除的规则当候选交给人。
	coverages, err := handler.deps.Coverages.JurisdictionCoveragesInForce(ctx, tenant, handler.deps.Clock.Now())
	if err != nil {
		return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: jurisdiction coverages: %w", err)
	}
	candidates := pendingCaseCandidates{byDirection: map[domain.ManifestDirection][]ports.CaseRequirementRuleEntry{}, coverages: coverages}
	for _, rule := range rules {
		candidates.byDirection[rule.Direction] = append(candidates.byDirection[rule.Direction], rule)
	}

	scanned, olderUnscanned, err := handler.scanNewestWindow(ctx, tenant, customers, candidates)
	if err != nil {
		return PendingCaseParcels{}, err
	}
	// 扫的是最近的一段，列的仍是等得最久的在前：方向按名字排，同一件包裹出口在进口前。
	slices.SortFunc(scanned, func(left, right PendingCaseParcel) int {
		return cmp.Or(
			left.SubmittedAt.Compare(right.SubmittedAt),
			cmp.Compare(left.ShipmentRequest, right.ShipmentRequest),
			cmp.Compare(left.Parcel, right.Parcel),
			cmp.Compare(left.Direction.String(), right.Direction.String()),
		)
	})
	for _, row := range scanned {
		if row.FinalOutcome == "" {
			result.Rows = append(result.Rows, row)
		} else {
			result.Ended = append(result.Ended, row)
		}
	}
	result.OlderUnscanned = olderUnscanned
	result.Truncated = olderUnscanned || len(result.Rows) > limit
	result.Rows = result.Rows[:min(limit, len(result.Rows))]
	// 走完的那一组最近走完的在前：要不要补报，近的先看。
	slices.SortStableFunc(result.Ended, func(left, right PendingCaseParcel) int { return right.FinalAt.Compare(left.FinalAt) })
	result.EndedTotal = len(result.Ended)
	result.Ended = result.Ended[:min(limit, len(result.Ended))]
	return result, nil
}

// scanNewestWindow 从最近受理的往前扫，至多 pendingCaseScanLimit 件，交回其中那一侧没建过单的全部行，在途的与走完的都在内。每页多问一件：扫满上限时据此分得清
// 「恰好扫完」与「更早的还有」，不必为此再空问一次。
func (handler *ListPendingCaseParcelsHandler) scanNewestWindow(
	ctx context.Context,
	tenant domain.TenantID,
	customers customerscope.Visibility,
	candidates pendingCaseCandidates,
) ([]PendingCaseParcel, bool, error) {
	pending := []PendingCaseParcel{}
	var olderThan *ports.CrossBorderParcelCursor
	for scanned := 0; ; {
		size := min(pendingCaseScanPage, pendingCaseScanLimit-scanned)
		page, err := handler.deps.Parcels.ListCrossBorderAcceptedParcelsNewestFirst(ctx, tenant, olderThan, size+1)
		if err != nil {
			return nil, false, fmt.Errorf("list pending case parcels: cross-border parcels: %w", err)
		}
		more := len(page) > size
		page = page[:min(size, len(page))]
		if len(page) == 0 {
			return pending, false, nil
		}
		identities := make([]string, 0, len(page))
		for _, parcel := range page {
			identities = append(identities, parcel.Parcel)
		}
		inCases, err := handler.deps.Cases.CaseDirectionsOfParcels(ctx, tenant, identities)
		if err != nil {
			return nil, false, fmt.Errorf("list pending case parcels: case directions: %w", err)
		}
		for _, parcel := range page {
			// 已取消的不会再走，建了单也没有货可报；别家客户的不给看。
			if parcel.Cancelled || !customers.Sees(parcel.Customer) {
				continue
			}
			for _, side := range []struct {
				direction domain.ManifestDirection
				country   string
			}{
				{domain.ExportManifest, parcel.SenderCountry},
				{domain.ImportManifest, parcel.DeliveryCountry},
			} {
				// 出口、进口各自建案：一侧已在某张清关单里，那一侧就不再待建，另一侧照列。
				if slices.Contains(inCases[parcel.Parcel], side.direction) {
					continue
				}
				applicable := candidates.forSide(side.direction, side.country)
				if len(applicable) == 0 {
					continue
				}
				pending = append(pending, PendingCaseParcel{
					ShipmentRequest: parcel.ShipmentRequest,
					DocumentNumber:  parcel.DocumentNumber,
					Customer:        parcel.Customer,
					Parcel:          parcel.Parcel,
					Direction:       side.direction,
					Country:         side.country,
					SenderCountry:   parcel.SenderCountry,
					DeliveryCountry: parcel.DeliveryCountry,
					SubmittedAt:     parcel.SubmittedAt,
					Candidates:      applicable,
					FinalOutcome:    parcel.FinalOutcome,
					FinalAt:         parcel.FinalAt,
				})
			}
		}
		scanned += len(page)
		if !more {
			return pending, false, nil
		}
		if scanned >= pendingCaseScanLimit {
			return pending, true, nil
		}
		last := page[len(page)-1]
		olderThan = &ports.CrossBorderParcelCursor{SubmittedAt: last.SubmittedAt, ShipmentRequest: last.ShipmentRequest, Parcel: last.Parcel}
	}
}

// pendingCaseCandidates 是一次查阅里用来挑候选的两样：各方向答要建案的规则，与各辖区此刻生效的覆盖。
type pendingCaseCandidates struct {
	byDirection map[domain.ManifestDirection][]ports.CaseRequirementRuleEntry
	coverages   map[string]domain.JurisdictionCoverage
}

// forSide 挑出一个方向上管得到某国的规则：辖区登了覆盖的，覆盖到这个国家才算；没登覆盖的无从排除，照旧算。
func (candidates pendingCaseCandidates) forSide(direction domain.ManifestDirection, country string) []PendingCaseCandidate {
	var applicable []PendingCaseCandidate
	for _, rule := range candidates.byDirection[direction] {
		coverage, registered := candidates.coverages[rule.Jurisdiction.String()]
		if registered && !coverage.Covers(country) {
			continue
		}
		applicable = append(applicable, PendingCaseCandidate{
			Jurisdiction:       rule.Jurisdiction.String(),
			Procedure:          rule.Procedure.String(),
			Basis:              rule.Judgment.Basis,
			CoverageRegistered: registered,
		})
	}
	return applicable
}
