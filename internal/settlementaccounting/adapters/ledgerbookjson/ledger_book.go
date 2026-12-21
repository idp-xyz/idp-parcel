// Package ledgerbookjson 是账套设置的 JSON 写法。登记收的、册里存的与答给页面的是同一份：页面把读到的改几格再交回来，三处各写一遍
// 迟早有一格对不上。
package ledgerbookjson

import (
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Document 是账套设置除法人之外的全部格。
type Document struct {
	BookCurrency   string                      `json:"bookCurrency"`
	Timezone       string                      `json:"timezone"`
	Kinds          []domain.VoucherCoverage    `json:"kinds"`
	VoucherWord    string                      `json:"voucherWord"`
	ExternalSystem string                      `json:"externalSystem,omitempty"`
	Postings       []domain.PostingAccount     `json:"postings"`
	FeeItemCosts   []domain.FeeItemCostAccount `json:"feeItemCosts"`
	Rates          []domain.BookRate           `json:"rates"`
	Layouts        []domain.VoucherLayout      `json:"layouts"`
}

func From(book domain.LedgerBook) Document {
	spec := book.Spec()
	return Document{
		BookCurrency: spec.Currency, Timezone: spec.Timezone, Kinds: spec.Kinds, VoucherWord: spec.Word, ExternalSystem: spec.ExternalSystem,
		Postings: spec.Postings, FeeItemCosts: spec.FeeItemCosts, Rates: spec.Rates, Layouts: spec.Layouts,
	}
}

func (document Document) Book(entity domain.LegalEntityReference) (domain.LedgerBook, error) {
	return domain.NewLedgerBook(domain.LedgerBookSpec{
		LegalEntity: entity, Currency: document.BookCurrency, Timezone: document.Timezone, Kinds: document.Kinds, Word: document.VoucherWord,
		ExternalSystem: document.ExternalSystem, Postings: document.Postings, FeeItemCosts: document.FeeItemCosts, Rates: document.Rates,
		Layouts: document.Layouts,
	})
}
