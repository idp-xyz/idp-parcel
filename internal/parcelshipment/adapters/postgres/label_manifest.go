package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// LabelManifests 实现 ports.LabelManifestRepository：清单落 parcel_shipment.label_manifest，清单上的面单落
// parcel_shipment.label_manifest_entry。内容在建立时写一次；之后只改状态与定局那几格，条件带上读回时的状态——清单的每
// 一步都换状态，库里还停在那一格就是没有人抢先。
type LabelManifests struct {
	db *bentopg.DB
}

func NewLabelManifests(db *bentopg.DB) (*LabelManifests, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &LabelManifests{db: db}, nil
}

var _ ports.LabelManifestRepository = (*LabelManifests)(nil)

const labelManifestColumns = `tenant_id, manifest_id, channel_account, service_provider, handover_date::text, entry_postal_code,
	origin_street, origin_city, origin_region, origin_postal_code, state, established_at, submitted_at,
	channel_reference, rejection_reason, document_digest, document_format, entered_by, original, settled_at`

func (repository *LabelManifests) FindByID(ctx context.Context, tenant domain.TenantID, id domain.LabelManifestID) (domain.LabelManifest, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.LabelManifest{}, false, fmt.Errorf("find label manifest: %w", err)
	}
	snapshot, err := scanLabelManifest(querier.QueryRow(ctx,
		`SELECT `+labelManifestColumns+` FROM parcel_shipment.label_manifest WHERE tenant_id = $1 AND manifest_id = $2`,
		tenant.String(), id.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.LabelManifest{}, false, nil
	}
	if err != nil {
		return domain.LabelManifest{}, false, fmt.Errorf("find label manifest: %w", err)
	}
	manifest, err := repository.withEntries(ctx, querier, snapshot)
	if err != nil {
		return domain.LabelManifest{}, false, fmt.Errorf("find label manifest: %w", err)
	}
	return manifest, true, nil
}

// LockChannelAccount 取（租户，渠道账号）的事务级咨询锁。
func (repository *LabelManifests) LockChannelAccount(ctx context.Context, tenant domain.TenantID, account domain.ChannelAccountReference) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("lock label manifest channel account: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtext('parcel_shipment.label_manifest.channel_account'), hashtext($1 || chr(31) || $2))`,
		tenant.String(), account.String()); err != nil {
		return fmt.Errorf("lock label manifest channel account: %w", err)
	}
	return nil
}

// Insert 写清单与它的各行。同一标识已经建过即交回假：主键撞了不是错误。
func (repository *LabelManifests) Insert(ctx context.Context, manifest domain.LabelManifest) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("insert label manifest: %w", err)
	}
	origin := manifest.Origin()
	tag, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.label_manifest
		     (tenant_id, manifest_id, channel_account, service_provider, handover_date, entry_postal_code,
		      origin_street, origin_city, origin_region, origin_postal_code, state, established_at)
		 VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12)
		 ON CONFLICT (tenant_id, manifest_id) DO NOTHING`,
		manifest.Tenant().String(), manifest.ID().String(), manifest.ChannelAccount().String(), manifest.ServiceProvider().String(),
		manifest.HandoverDate(), manifest.EntryPostalCode(), origin.Street, origin.City, origin.Region, origin.PostalCode,
		manifest.State().String(), manifest.EstablishedAt())
	if err != nil {
		return false, fmt.Errorf("insert label manifest: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	for position, entry := range manifest.Entries() {
		if _, err := executor.Exec(ctx,
			`INSERT INTO parcel_shipment.label_manifest_entry
			     (tenant_id, manifest_id, position, transaction_id, parcel, channel_identifier)
			 VALUES ($1, $2, $3, $4, $5, $6)`,
			manifest.Tenant().String(), manifest.ID().String(), position,
			entry.Transaction().String(), entry.Parcel().String(), entry.Identifier().String()); err != nil {
			return false, fmt.Errorf("insert label manifest entry: %w", err)
		}
	}
	return true, nil
}

// Save 把清单从 from 那一格推到它此刻的状态。库里已不在 from 即交回假，什么也不写。
func (repository *LabelManifests) Save(ctx context.Context, manifest domain.LabelManifest, from domain.LabelManifestState) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("save label manifest: %w", err)
	}
	var submittedAt, settledAt *time.Time
	if at, submitted := manifest.SubmittedAt(); submitted {
		submittedAt = &at
	}
	var reference, reason, digest, format, enteredBy, original *string
	if settlement, settled := manifest.Settlement(); settled {
		settledAt = &settlement.SettledAt
		reference = nonBlank(settlement.Reference.String())
		reason = nonBlank(settlement.Reason)
		digest = nonBlank(settlement.DocumentDigest.String())
		format = nonBlank(settlement.DocumentFormat.String())
		enteredBy = nonBlank(settlement.EnteredBy)
		original = nonBlank(settlement.Original)
	}
	tag, err := executor.Exec(ctx,
		`UPDATE parcel_shipment.label_manifest
		    SET state = $4, submitted_at = $5, channel_reference = $6, rejection_reason = $7,
		        document_digest = $8, document_format = $9, entered_by = $10, original = $11, settled_at = $12
		  WHERE tenant_id = $1 AND manifest_id = $2 AND state = $3`,
		manifest.Tenant().String(), manifest.ID().String(), from.String(), manifest.State().String(),
		submittedAt, reference, reason, digest, format, enteredBy, original, settledAt)
	if err != nil {
		var constraint *pgconn.PgError
		if errors.As(err, &constraint) {
			return false, fmt.Errorf("save label manifest: %s: %w", constraint.ConstraintName, err)
		}
		return false, fmt.Errorf("save label manifest: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// ListOccupied 在给定的面单里挑出已经列在别的清单上的。`已拒绝`的清单不算：它列的面单已经放出来。
func (repository *LabelManifests) ListOccupied(ctx context.Context, tenant domain.TenantID, entries []domain.LabelManifestEntry) ([]ports.LabelManifestOccupation, error) {
	if len(entries) == 0 {
		return nil, nil
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list occupied manifest labels: %w", err)
	}
	transactions := make([]string, 0, len(entries))
	parcels := make([]string, 0, len(entries))
	for _, entry := range entries {
		transactions = append(transactions, entry.Transaction().String())
		parcels = append(parcels, entry.Parcel().String())
	}
	rows, err := querier.Query(ctx,
		`SELECT entry.transaction_id, entry.parcel, entry.manifest_id
		   FROM unnest($2::text[], $3::text[]) AS wanted(transaction_id, parcel)
		   JOIN parcel_shipment.label_manifest_entry AS entry
		     ON entry.tenant_id = $1 AND entry.transaction_id = wanted.transaction_id AND entry.parcel = wanted.parcel
		   JOIN parcel_shipment.label_manifest AS manifest
		     ON manifest.tenant_id = entry.tenant_id AND manifest.manifest_id = entry.manifest_id
		  WHERE manifest.state <> $4
		  ORDER BY entry.transaction_id, entry.parcel, entry.manifest_id`,
		tenant.String(), transactions, parcels, domain.LabelManifestRejected.String())
	if err != nil {
		return nil, fmt.Errorf("list occupied manifest labels: %w", err)
	}
	defer rows.Close()
	var occupied []ports.LabelManifestOccupation
	for rows.Next() {
		var transaction, parcel, manifest string
		if err := rows.Scan(&transaction, &parcel, &manifest); err != nil {
			return nil, fmt.Errorf("list occupied manifest labels: %w", err)
		}
		occupation := ports.LabelManifestOccupation{}
		if occupation.Transaction, err = domain.NewLabelTransactionID(transaction); err != nil {
			return nil, fmt.Errorf("list occupied manifest labels: %w", err)
		}
		if occupation.Parcel, err = domain.NewDeclaredParcelID(parcel); err != nil {
			return nil, fmt.Errorf("list occupied manifest labels: %w", err)
		}
		if occupation.Manifest, err = domain.NewLabelManifestID(manifest); err != nil {
			return nil, fmt.Errorf("list occupied manifest labels: %w", err)
		}
		occupied = append(occupied, occupation)
	}
	return occupied, rows.Err()
}

// List 按建立时刻从新到旧交回读作用域里的清单，至多 limit 张。作用域按客户账户收窄时按件切（ADR-0385）：清单上有看得见的
// 件才列出来，Visible 只带看得见的那些行，还有看不见的件时 Partial 为真。
func (repository *LabelManifests) List(ctx context.Context, scope domain.ShipmentReadScope, limit int) ([]ports.LabelManifestListing, error) {
	if limit <= 0 {
		return nil, fmt.Errorf("list label manifests: limit must be positive")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list label manifests: %w", err)
	}
	tenant := scope.TenantID()
	accounts, restricted := visibleAccountValues(scope)
	condition, args := "tenant_id = $1", []any{tenant.String(), limit}
	if restricted {
		condition += `
		    AND EXISTS (
		        SELECT 1
		          FROM parcel_shipment.label_manifest_entry entry
		         WHERE entry.tenant_id = $1
		           AND entry.manifest_id = label_manifest.manifest_id
		           AND ` + parcelExpressionOfVisibleCustomer("$1", "entry.parcel", "$3") + `)`
		args = append(args, accounts)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+labelManifestColumns+`
		   FROM parcel_shipment.label_manifest
		  WHERE `+condition+`
		  ORDER BY established_at DESC, manifest_id
		  LIMIT $2`,
		args...)
	if err != nil {
		return nil, fmt.Errorf("list label manifests: %w", err)
	}
	var snapshots []domain.LabelManifestSnapshot
	for rows.Next() {
		snapshot, err := scanLabelManifest(rows)
		if err != nil {
			rows.Close()
			return nil, fmt.Errorf("list label manifests: %w", err)
		}
		snapshots = append(snapshots, snapshot)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list label manifests: %w", err)
	}
	listings := make([]ports.LabelManifestListing, 0, len(snapshots))
	var parcels []string
	for _, snapshot := range snapshots {
		manifest, err := repository.withEntries(ctx, querier, snapshot)
		if err != nil {
			return nil, fmt.Errorf("list label manifests: %w", err)
		}
		listings = append(listings, ports.LabelManifestListing{Manifest: manifest, Visible: manifest.Entries()})
		for _, entry := range manifest.Entries() {
			parcels = append(parcels, entry.Parcel().String())
		}
	}
	if !restricted {
		return listings, nil
	}
	visible, err := visibleParcelsAmong(ctx, querier, tenant, parcels, accounts)
	if err != nil {
		return nil, fmt.Errorf("list label manifests: %w", err)
	}
	for index := range listings {
		entries := listings[index].Manifest.Entries()
		seen := make([]domain.LabelManifestEntry, 0, len(entries))
		for _, entry := range entries {
			if visible[entry.Parcel().String()] {
				seen = append(seen, entry)
			}
		}
		listings[index].Visible, listings[index].Partial = seen, len(seen) < len(entries)
	}
	return listings, nil
}

// withEntries 读回清单的各行并还原聚合。
func (repository *LabelManifests) withEntries(ctx context.Context, querier bentopg.Querier, snapshot domain.LabelManifestSnapshot) (domain.LabelManifest, error) {
	rows, err := querier.Query(ctx,
		`SELECT transaction_id, parcel, channel_identifier
		   FROM parcel_shipment.label_manifest_entry
		  WHERE tenant_id = $1 AND manifest_id = $2
		  ORDER BY position`,
		snapshot.Tenant.String(), snapshot.ID.String())
	if err != nil {
		return domain.LabelManifest{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var transactionValue, parcelValue, identifierValue string
		if err := rows.Scan(&transactionValue, &parcelValue, &identifierValue); err != nil {
			return domain.LabelManifest{}, err
		}
		transaction, err := domain.NewLabelTransactionID(transactionValue)
		if err != nil {
			return domain.LabelManifest{}, err
		}
		parcel, err := domain.NewDeclaredParcelID(parcelValue)
		if err != nil {
			return domain.LabelManifest{}, err
		}
		identifier, err := domain.NewChannelParcelIdentifier(identifierValue)
		if err != nil {
			return domain.LabelManifest{}, err
		}
		entry, err := domain.NewLabelManifestEntry(transaction, parcel, identifier)
		if err != nil {
			return domain.LabelManifest{}, err
		}
		snapshot.Entries = append(snapshot.Entries, entry)
	}
	if err := rows.Err(); err != nil {
		return domain.LabelManifest{}, err
	}
	return domain.RehydrateLabelManifest(snapshot)
}

func scanLabelManifest(row rowScanner) (domain.LabelManifestSnapshot, error) {
	var snapshot domain.LabelManifestSnapshot
	var tenant, id, account, provider, state string
	var submittedAt, settledAt *time.Time
	var reference, reason, digest, format, enteredBy, original *string
	if err := row.Scan(&tenant, &id, &account, &provider, &snapshot.HandoverDate, &snapshot.EntryPostalCode,
		&snapshot.Origin.Street, &snapshot.Origin.City, &snapshot.Origin.Region, &snapshot.Origin.PostalCode,
		&state, &snapshot.EstablishedAt, &submittedAt, &reference, &reason, &digest, &format, &enteredBy, &original, &settledAt); err != nil {
		return domain.LabelManifestSnapshot{}, err
	}
	var err error
	if snapshot.Tenant, err = domain.NewTenantID(tenant); err != nil {
		return domain.LabelManifestSnapshot{}, err
	}
	if snapshot.ID, err = domain.NewLabelManifestID(id); err != nil {
		return domain.LabelManifestSnapshot{}, err
	}
	if snapshot.ChannelAccount, err = domain.NewChannelAccountReference(account); err != nil {
		return domain.LabelManifestSnapshot{}, err
	}
	if snapshot.ServiceProvider, err = domain.NewChannelServiceProviderReference(provider); err != nil {
		return domain.LabelManifestSnapshot{}, err
	}
	parsed, known := domain.ParseLabelManifestState(state)
	if !known {
		return domain.LabelManifestSnapshot{}, fmt.Errorf("label manifest state %q is outside the closed set", state)
	}
	snapshot.State = parsed
	if submittedAt != nil {
		snapshot.SubmittedAt = submittedAt.UTC()
	}
	if settledAt != nil {
		snapshot.Settlement.SettledAt = settledAt.UTC()
	}
	if reference != nil {
		if snapshot.Settlement.Reference, err = domain.NewLabelManifestChannelReference(*reference); err != nil {
			return domain.LabelManifestSnapshot{}, err
		}
	}
	if reason != nil {
		snapshot.Settlement.Reason = *reason
	}
	if digest != nil && format != nil {
		if snapshot.Settlement.DocumentDigest, err = domain.NewLabelDocumentDigest(*digest); err != nil {
			return domain.LabelManifestSnapshot{}, err
		}
		if snapshot.Settlement.DocumentFormat, err = domain.NewLabelDocumentFormat(*format); err != nil {
			return domain.LabelManifestSnapshot{}, err
		}
	}
	if enteredBy != nil && original != nil {
		snapshot.Settlement.EnteredBy, snapshot.Settlement.Original = *enteredBy, *original
	}
	return snapshot, nil
}

// nonBlank 把空串译成库里的缺席。
func nonBlank(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
