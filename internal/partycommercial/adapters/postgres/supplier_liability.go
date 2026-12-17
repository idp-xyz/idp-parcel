package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 供应商协议责任条款两张表（0063）的写与读。与正文同一笔写、同一条语句读，理由同收费发生条件那一节。

type supplierLiabilityExecutor interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

// insertSupplierLiability 只在正文行刚由本事务插入之后调用，所以不可能撞键。
func insertSupplierLiability(
	ctx context.Context,
	executor supplierLiabilityExecutor,
	version domain.CommercialVersion,
	liability domain.SupplierLiability,
) error {
	key := []any{version.Tenant().String(), uint8(version.Kind()), version.ObjectID().String(), version.Version().String()}
	for _, limit := range liability.Limits() {
		claimKind, _ := limit.ClaimKind()
		terms := limit.Terms()
		if _, err := executor.Exec(ctx,
			`INSERT INTO party_commercial.supplier_agreement_claim_limit
				(tenant_id, object_kind, object_id, version_label, claim_kind_ref,
				 starts_from, notice_days, claim_days, calendar_ref, counts_when)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			append(key[:4:4], claimKind.String(), terms.Start.String(), terms.NoticeDays, terms.ClaimDays,
				terms.Calendar.String(), terms.CountsWhen.String())...); err != nil {
			return fmt.Errorf("claim limit: %w", err)
		}
	}
	for _, rule := range liability.Compensations() {
		claimKind, columns := claimCompensationColumnsOf(rule)
		if _, err := executor.Exec(ctx,
			`INSERT INTO party_commercial.supplier_agreement_claim_compensation
				(tenant_id, object_kind, object_id, version_label, claim_kind_ref,
				 basis, ratio_basis_points, currency, deductible_minor, parcel_cap_minor, kilogram_cap_minor,
				 freight_refund_basis_points)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, ''), $9, $10, $11, $12)`,
			append(key[:4:4], claimKind, columns.Basis, columns.RatioBasisPoints, columns.Currency, columns.DeductibleMinor,
				columns.ParcelCapMinor, columns.KilogramCapMinor, columns.FreightRefundBasisPoints)...); err != nil {
			return fmt.Errorf("claim compensation: %w", err)
		}
	}
	return nil
}

// supplierLiabilityColumns 是把一版协议的责任条款聚成两列的标量子查询：期限、赔付。alias 是外层查询里正文表（或版本表）的别名。
func supplierLiabilityColumns(alias string) string {
	same := func(row string) string {
		return row + `.tenant_id = ` + alias + `.tenant_id AND ` + row + `.object_kind = ` + alias + `.object_kind
		            AND ` + row + `.object_id = ` + alias + `.object_id AND ` + row + `.version_label = ` + alias + `.version_label`
	}
	return `(SELECT COALESCE(json_agg(json_build_object(
		                    'claimKind',  claim_limit.claim_kind_ref,
		                    'startsFrom', claim_limit.starts_from,
		                    'noticeDays', claim_limit.notice_days,
		                    'claimDays',  claim_limit.claim_days,
		                    'calendar',   claim_limit.calendar_ref,
		                    'countsWhen', claim_limit.counts_when)
		                ORDER BY claim_limit.claim_kind_ref), '[]'::json)
		           FROM party_commercial.supplier_agreement_claim_limit AS claim_limit
		          WHERE ` + same("claim_limit") + `) AS claim_limits,
		        (SELECT ` + claimCompensationJSON + `
		           FROM party_commercial.supplier_agreement_claim_compensation AS compensation
		          WHERE ` + same("compensation") + `) AS claim_compensations`
}

type supplierClaimLimitDocument struct {
	ClaimKind  string `json:"claimKind"`
	StartsFrom string `json:"startsFrom"`
	NoticeDays int    `json:"noticeDays"`
	ClaimDays  int    `json:"claimDays"`
	Calendar   string `json:"calendar"`
	CountsWhen string `json:"countsWhen"`
}

func supplierClaimLimitDocumentsFromJSON(raw []byte) ([]supplierClaimLimitDocument, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var documents []supplierClaimLimitDocument
	if err := json.Unmarshal(raw, &documents); err != nil {
		return nil, fmt.Errorf("supplier claim limits are not this adapter's shape: %w", err)
	}
	return documents, nil
}

// supplierLiabilityFromColumns 逐行过领域构造门折回；两列都没有行答「没约定」。有行却折不回是坏数据，报错。
func supplierLiabilityFromColumns(claimLimits, compensations []byte) (domain.SupplierLiability, bool, error) {
	none := domain.SupplierLiability{}
	documents, err := supplierClaimLimitDocumentsFromJSON(claimLimits)
	if err != nil {
		return none, false, err
	}
	limits := make([]domain.SupplierClaimLimit, 0, len(documents))
	for _, document := range documents {
		limit, err := domain.SupplierClaimLimitOf(document.ClaimKind, document.StartsFrom, document.NoticeDays,
			document.ClaimDays, document.Calendar, document.CountsWhen)
		if err != nil {
			return none, false, fmt.Errorf("supplier claim limit: %w", err)
		}
		limits = append(limits, limit)
	}
	rules, err := claimCompensationsFromJSON(compensations)
	if err != nil {
		return none, false, fmt.Errorf("supplier claim compensation: %w", err)
	}
	if len(limits) == 0 && len(rules) == 0 {
		return none, false, nil
	}
	liability, err := domain.NewSupplierLiability(limits, rules)
	if err != nil {
		return none, false, err
	}
	return liability, true, nil
}

// supplierLiabilityRowsFromColumns 只转写，给目录上列用。
func supplierLiabilityRowsFromColumns(claimLimits, compensations []byte) ([]ports.SupplierClaimLimitRow, []ports.ClaimCompensationRow, error) {
	documents, err := supplierClaimLimitDocumentsFromJSON(claimLimits)
	if err != nil {
		return nil, nil, err
	}
	limits := make([]ports.SupplierClaimLimitRow, 0, len(documents))
	for _, document := range documents {
		limits = append(limits, ports.SupplierClaimLimitRow(document))
	}
	rows, err := claimCompensationRowsFromJSON(compensations)
	if err != nil {
		return nil, nil, err
	}
	return limits, rows, nil
}
