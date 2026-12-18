package postgres

import (
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	domain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
	versions "go.idp.xyz/idp-parcel/internal/platform/ruleversion/postgres"
)

func PriceCardRuleVersions(db *bentopg.DB) ruleversion.Book {
	return versions.NewBook(db, "parcel_pricing", "price_card_approval_duty_rule", "required_grant", domain.PlanPriceCardApproval)
}

func ReferenceRuleVersions(db *bentopg.DB) ruleversion.Book {
	return versions.NewBook(db, "parcel_pricing", "reference_review_duty_rule", "required_grant", domain.PlanReferenceReview)
}
