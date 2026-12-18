package postgres

import (
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
	versions "go.idp.xyz/idp-parcel/internal/platform/ruleversion/postgres"
)

func CommercialRuleVersions(db *bentopg.DB) ruleversion.Book {
	return versions.NewBook(db, "party_commercial", "publication_approval_duty_rule", "required_approver_level")
}
