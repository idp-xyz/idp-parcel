package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// LabelDocumentBodies 实现 ports.LabelDocumentStore：面单文件本体落 parcel_shipment.label_document_body。
//
// 定位符的形是 `pg:label_document_body/<摘要>`——它只要能让读的人认出「本体在本产品自己的库里、按摘要取」就够，
// 不编码任何别处的地址；日后换对象存储，新件的定位符换前缀，旧件照旧按这个前缀取。
type LabelDocumentBodies struct {
	db *bentopg.DB
}

func NewLabelDocumentBodies(db *bentopg.DB) (*LabelDocumentBodies, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &LabelDocumentBodies{db: db}, nil
}

var _ ports.LabelDocumentStore = (*LabelDocumentBodies)(nil)

const labelDocumentLocatorPrefix = "pg:label_document_body/"

// StoreLabelDocument 落一份本体。摘要在这里算：存放方对收到的字节自己作证，不采信调用方报来的摘要。
// 同租户同摘要撞键即同一份件，答既有定位符；撞键用 DO NOTHING 而不是捕 23505，理由同择优决定册——撞键的 INSERT
// 会把整个事务打进中止态，而调用方还要在同一事务里写载荷记录。
func (store *LabelDocumentBodies) StoreLabelDocument(
	ctx context.Context,
	tenant domain.TenantID,
	body ports.LabelDocumentBody,
	provenance ports.LabelDocumentProvenance,
) (ports.StoredLabelDocument, error) {
	none := ports.StoredLabelDocument{}
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return none, fmt.Errorf("store label document: %w", err)
	}
	digest, err := domain.DigestLabelDocumentBody(body.Bytes)
	if err != nil {
		return none, fmt.Errorf("store label document: %w", err)
	}
	if body.MediaType == "" || provenance.StoredAt.IsZero() {
		return none, fmt.Errorf("store label document: media type and stored-at are required")
	}
	var enteredBy, original sql.NullString
	if provenance.EnteredBy != "" || provenance.Original != "" {
		if provenance.EnteredBy == "" || provenance.Original == "" {
			return none, fmt.Errorf("store label document: provenance names both the operator and the original, or neither")
		}
		enteredBy = sql.NullString{String: provenance.EnteredBy, Valid: true}
		original = sql.NullString{String: provenance.Original, Valid: true}
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.label_document_body
		     (tenant_id, digest, format, media_type, body, entered_by, original_ref, stored_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), digest.String(), body.Format.String(), body.MediaType, body.Bytes, enteredBy, original, provenance.StoredAt.UTC(),
	); err != nil {
		return none, fmt.Errorf("store label document: %w", err)
	}
	locator, err := domain.NewLabelDocumentLocator(labelDocumentLocatorPrefix + digest.String())
	if err != nil {
		return none, fmt.Errorf("store label document: %w", err)
	}
	return ports.StoredLabelDocument{Digest: digest, Locator: locator}, nil
}

// FindLabelDocument 按摘要取回本体；不在即 found 为假。
func (store *LabelDocumentBodies) FindLabelDocument(
	ctx context.Context,
	tenant domain.TenantID,
	digest domain.LabelDocumentDigest,
) (ports.LabelDocumentBody, bool, error) {
	none := ports.LabelDocumentBody{}
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("find label document: %w", err)
	}
	var format, mediaType string
	var bytes []byte
	err = querier.QueryRow(ctx,
		`SELECT format, media_type, body
		   FROM parcel_shipment.label_document_body
		  WHERE tenant_id = $1 AND digest = $2`,
		tenant.String(), digest.String(),
	).Scan(&format, &mediaType, &bytes)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("find label document: %w", err)
	}
	formatValue, err := domain.NewLabelDocumentFormat(format)
	if err != nil {
		return none, false, fmt.Errorf("find label document: %w", err)
	}
	return ports.LabelDocumentBody{Format: formatValue, MediaType: mediaType, Bytes: bytes}, true, nil
}
