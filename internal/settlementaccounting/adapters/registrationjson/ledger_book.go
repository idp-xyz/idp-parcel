package registrationjson

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/ledgerbookjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type ledgerBookDocument struct {
	TenantID     string `json:"tenantId"`
	LegalEntity  string `json:"legalEntity"`
	SeenRevision *int   `json:"seenRevision,omitempty"`
	ledgerbookjson.Document
}

// LedgerBookFromJSON 译一份账套设置。某一格不成形时错误是 *domain.LedgerBookFieldError，点名哪一格。seenRevision 是照着哪一版登的，见
// domain.SeenRevision。
func LedgerBookFromJSON(raw []byte) (domain.TenantID, domain.LedgerBook, error) {
	var document ledgerBookDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, domain.LedgerBook{}, fmt.Errorf("账套设置输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, domain.LedgerBook{}, fmt.Errorf("tenantId：%w", err)
	}
	entity, err := domain.NewLegalEntityReference(document.LegalEntity)
	if err != nil {
		return domain.TenantID{}, domain.LedgerBook{}, fmt.Errorf("legalEntity：%w", err)
	}
	book, err := document.Book(entity)
	if err != nil {
		return domain.TenantID{}, domain.LedgerBook{}, err
	}
	seen, err := seenRevision(document.SeenRevision)
	if err != nil {
		return domain.TenantID{}, domain.LedgerBook{}, err
	}
	return tenant, book.Seeing(seen), nil
}
