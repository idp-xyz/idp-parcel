package application

import (
	"context"
	"fmt"
	"slices"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 待建清关单一次最多扫多少件跨境包裹、每页问多少件。扫到上限还没扫完就答截断，不把一次查阅变成全表扫描；限量生产的量级下
// 已接受未建案的跨境包裹远在上限之内。
const (
	pendingCaseScanPage  = 200
	pendingCaseScanLimit = 5000
)

// PendingCaseCandidate 是一条可用来建这张清关单的规则：辖区与监管程序，取自答要建案的建案要求规则。
type PendingCaseCandidate struct {
	Jurisdiction string
	Procedure    string
	Basis        string
}

// PendingCaseParcel 是待建清关单的一行：一件跨境包裹在一个方向上还没有清关单，而那个方向有答要建案的规则。
//
// 规则按辖区立键，而辖区与国家之间没有登记册，这一侧该用哪条规则只能由人对着国家选：Candidates 是这个方向上全部答要建案的
// 规则，只有一条时就是它。按辖区名猜国家是替租户拟对照表。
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
}

// PendingCaseParcels 是一次待建清关单查阅的答案。RequiredRules 为零即租户没声明任何方向要建案，按定义没有待建的——页面据此
// 说清是「没登规则」而不是「都建了」。Truncated 为真即还有没列出的（行数到了上限，或扫到扫描上限还没扫完）。
type PendingCaseParcels struct {
	Rows          []PendingCaseParcel
	RequiredRules int
	Truncated     bool
}

type ListPendingCaseParcelsDeps struct {
	Rules   ports.RequiredCaseRuleView
	Parcels ports.CrossBorderParcelSource
	Cases   ports.ParcelCaseDirectionView
}

// ListPendingCaseParcelsHandler 列待建清关单（UC-CC-001 的前一步）：当前已接受、寄收两国不同、有一侧的建案要求规则答要建案、
// 而这一侧还不在任何清关单里的包裹。只读，不建案——建案仍走运营决定「建立清关单」，那一只自己再判一遍要不要建、幂等与范围冲突。
type ListPendingCaseParcelsHandler struct {
	deps ListPendingCaseParcelsDeps
}

func NewListPendingCaseParcelsHandler(deps ListPendingCaseParcelsDeps) (*ListPendingCaseParcelsHandler, error) {
	if deps.Rules == nil || deps.Parcels == nil || deps.Cases == nil {
		return nil, fmt.Errorf("%w: list pending case parcels", ErrNilDependency)
	}
	return &ListPendingCaseParcelsHandler{deps: deps}, nil
}

// ListPendingCaseParcels 按建单先后（等得最久的在前）列至多 limit 行。任一口读不动整次报错，不交半份清单：漏掉的那几件正是
// 会没立案就出境的。
func (handler *ListPendingCaseParcelsHandler) ListPendingCaseParcels(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
) (PendingCaseParcels, error) {
	if limit <= 0 {
		return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: limit must be positive, got %d", limit)
	}
	rules, err := handler.deps.Rules.ListRequiredCaseRules(ctx, tenant)
	if err != nil {
		return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: required rules: %w", err)
	}
	candidates := map[domain.ManifestDirection][]PendingCaseCandidate{}
	for _, rule := range rules {
		candidates[rule.Direction] = append(candidates[rule.Direction], PendingCaseCandidate{
			Jurisdiction: rule.Jurisdiction.String(),
			Procedure:    rule.Procedure.String(),
			Basis:        rule.Judgment.Basis,
		})
	}
	result := PendingCaseParcels{Rows: []PendingCaseParcel{}, RequiredRules: len(rules)}
	if len(rules) == 0 {
		return result, nil
	}

	var after *ports.CrossBorderParcelCursor
	for scanned := 0; ; {
		page, err := handler.deps.Parcels.ListCrossBorderAcceptedParcels(ctx, tenant, after, pendingCaseScanPage)
		if err != nil {
			return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: cross-border parcels: %w", err)
		}
		if len(page) == 0 {
			return result, nil
		}
		identities := make([]string, 0, len(page))
		for _, parcel := range page {
			identities = append(identities, parcel.Parcel)
		}
		inCases, err := handler.deps.Cases.CaseDirectionsOfParcels(ctx, tenant, identities)
		if err != nil {
			return PendingCaseParcels{}, fmt.Errorf("list pending case parcels: case directions: %w", err)
		}
		for _, parcel := range page {
			for _, side := range []struct {
				direction domain.ManifestDirection
				country   string
			}{
				{domain.ExportManifest, parcel.SenderCountry},
				{domain.ImportManifest, parcel.DeliveryCountry},
			} {
				// 出口、进口各自建案：一侧已在某张清关单里，那一侧就不再待建，另一侧照列。
				if len(candidates[side.direction]) == 0 || slices.Contains(inCases[parcel.Parcel], side.direction) {
					continue
				}
				if len(result.Rows) == limit {
					result.Truncated = true
					return result, nil
				}
				result.Rows = append(result.Rows, PendingCaseParcel{
					ShipmentRequest: parcel.ShipmentRequest,
					DocumentNumber:  parcel.DocumentNumber,
					Customer:        parcel.Customer,
					Parcel:          parcel.Parcel,
					Direction:       side.direction,
					Country:         side.country,
					SenderCountry:   parcel.SenderCountry,
					DeliveryCountry: parcel.DeliveryCountry,
					SubmittedAt:     parcel.SubmittedAt,
					Candidates:      slices.Clone(candidates[side.direction]),
				})
			}
		}
		scanned += len(page)
		if len(page) < pendingCaseScanPage {
			return result, nil
		}
		if scanned >= pendingCaseScanLimit {
			result.Truncated = true
			return result, nil
		}
		last := page[len(page)-1]
		after = &ports.CrossBorderParcelCursor{SubmittedAt: last.SubmittedAt, ShipmentRequest: last.ShipmentRequest, Parcel: last.Parcel}
	}
}
