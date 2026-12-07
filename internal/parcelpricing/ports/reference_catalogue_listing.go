package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// ReferenceCatalogueListingRow 是目录登记册里的一版，连同它的复核计数与最近一次复核：复核的人要逐条核对转录，所以带整版
// 映射；HasReview 为假时最近一次复核四格无意义。
type ReferenceCatalogueListingRow struct {
	Registration        domain.ReferenceCatalogueRegistration
	RegisteredAt        time.Time
	ReviewCount         int
	ApprovedReviewCount int
	HasReview           bool
	LastReviewedAt      time.Time
	LastReviewDecision  string
	LastReviewer        string
	LastReviewBasis     string
}

// ReferenceCatalogueListing 列本租户登过的各版目录，新登的在前，至多 limit 版。
type ReferenceCatalogueListing interface {
	ListReferenceCatalogues(ctx context.Context, tenant domain.TenantID, limit int) ([]ReferenceCatalogueListingRow, error)
}
