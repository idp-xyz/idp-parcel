package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/docnumber/docnumberpg"
)

// ChannelProducts 实现 ports.ChannelProductRegistry：渠道产品登记册的只增登记与最新修订装载（0056 迁移）。撞键不覆盖：
// 同内容重放，异内容冲突，判据同 ProductChannelMappings。
type ChannelProducts struct {
	db *bentopg.DB
}

func NewChannelProducts(db *bentopg.DB) (*ChannelProducts, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &ChannelProducts{db: db}, nil
}

var _ ports.ChannelProductRegistry = (*ChannelProducts)(nil)

// channelProductDocument 是登记快照的形状。Carrier 没声明时省略，读回时缺席即没声明。
type channelProductDocument struct {
	Tenant   string     `json:"tenant"`
	Channel  string     `json:"channelProductId"`
	Revision int        `json:"revision"`
	Name     string     `json:"name"`
	Provider string     `json:"provider"`
	Carrier  string     `json:"carrier,omitempty"`
	Basis    string     `json:"basis"`
	StartsAt time.Time  `json:"startsAt"`
	EndsAt   *time.Time `json:"endsAt,omitempty"`
}

func documentOfChannelProduct(registration domain.ChannelProductRegistration) channelProductDocument {
	document := channelProductDocument{
		Tenant:   registration.Tenant().String(),
		Channel:  registration.Channel().String(),
		Revision: registration.Revision(),
		Name:     registration.Name().String(),
		Provider: registration.Provider().String(),
		Basis:    registration.Basis().String(),
		StartsAt: registration.Effective().StartsAt().UTC(),
	}
	if carrier, declared := registration.Carrier(); declared {
		document.Carrier = carrier.String()
	}
	if endsAt, bounded := registration.Effective().EndsAt(); bounded {
		utc := endsAt.UTC()
		document.EndsAt = &utc
	}
	return document
}

func (repository *ChannelProducts) SaveChannelProduct(
	ctx context.Context,
	registration domain.ChannelProductRegistration,
) (ports.ChannelProductSaveOutcome, error) {
	const operation = "save channel product"
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.ChannelProductSaveOutcomeInvalid, fmt.Errorf("%s: %w", operation, err)
	}
	if err := docnumberpg.SetRegistrant(ctx, executor); err != nil {
		return ports.ChannelProductSaveOutcomeInvalid, err
	}
	document := documentOfChannelProduct(registration)
	raw, err := json.Marshal(document)
	if err != nil {
		return ports.ChannelProductSaveOutcomeInvalid, fmt.Errorf("%s: %w", operation, err)
	}
	digest := sha256.Sum256(raw)
	contentDigest := hex.EncodeToString(digest[:])
	var carrier *string
	if document.Carrier != "" {
		carrier = &document.Carrier
	}

	tag, err := executor.Exec(ctx,
		`INSERT INTO party_commercial.channel_product_registration
			(tenant_id, channel_product_id, revision, name, provider_party_id, carrier_party_id, basis_ref,
			 effective_starts_at, effective_ends_at, content_digest, snapshot)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		 ON CONFLICT DO NOTHING`,
		document.Tenant, document.Channel, document.Revision, document.Name, document.Provider, carrier, document.Basis,
		document.StartsAt, document.EndsAt, contentDigest, raw,
	)
	if err != nil {
		return ports.ChannelProductSaveOutcomeInvalid, fmt.Errorf("%s: %w", operation, err)
	}
	if tag.RowsAffected() > 0 {
		return ports.ChannelProductSaved, nil
	}

	var existingDigest string
	err = executor.QueryRow(ctx,
		`SELECT content_digest
		   FROM party_commercial.channel_product_registration
		  WHERE tenant_id = $1 AND channel_product_id = $2 AND revision = $3`,
		document.Tenant, document.Channel, document.Revision,
	).Scan(&existingDigest)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ChannelProductSaveOutcomeInvalid, fmt.Errorf("%s: 撞键后读不回既有行", operation)
	}
	if err != nil {
		return ports.ChannelProductSaveOutcomeInvalid, fmt.Errorf("%s: %w", operation, err)
	}
	if existingDigest == contentDigest {
		return ports.ChannelProductAlreadyRegistered, nil
	}
	return ports.ChannelProductContentConflict, nil
}

func (repository *ChannelProducts) LoadLatestChannelProduct(
	ctx context.Context,
	tenant domain.TenantID,
	channel domain.ChannelProductReference,
) (domain.ChannelProductRegistration, bool, error) {
	const operation = "load latest channel product"
	if tenant.String() == "" || channel.String() == "" {
		return domain.ChannelProductRegistration{}, false, fmt.Errorf("%s: tenant and identifier are required", operation)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.ChannelProductRegistration{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	var raw []byte
	err = querier.QueryRow(ctx,
		`SELECT snapshot
		   FROM party_commercial.channel_product_registration
		  WHERE tenant_id = $1 AND channel_product_id = $2
		  ORDER BY revision DESC
		  LIMIT 1`,
		tenant.String(), channel.String(),
	).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ChannelProductRegistration{}, false, nil
	}
	if err != nil {
		return domain.ChannelProductRegistration{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	registration, err := channelProductFromSnapshot(raw)
	if err != nil {
		return domain.ChannelProductRegistration{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	return registration, true, nil
}

func channelProductFromSnapshot(raw []byte) (domain.ChannelProductRegistration, error) {
	var document channelProductDocument
	if err := json.Unmarshal(raw, &document); err != nil {
		return domain.ChannelProductRegistration{}, fmt.Errorf("快照不是本适配器写下的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.Tenant)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	channel, err := domain.NewChannelProductReference(document.Channel)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	name, err := domain.NewChannelProductName(document.Name)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	provider, err := domain.NewPartyID(document.Provider)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	var carrier domain.PartyID
	if document.Carrier != "" {
		if carrier, err = domain.NewPartyID(document.Carrier); err != nil {
			return domain.ChannelProductRegistration{}, err
		}
	}
	basis, err := domain.NewChannelProductBasisReference(document.Basis)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	endsAt := time.Time{}
	if document.EndsAt != nil {
		endsAt = *document.EndsAt
	}
	effective, err := domain.NewEffectiveInterval(document.StartsAt, endsAt)
	if err != nil {
		return domain.ChannelProductRegistration{}, err
	}
	return domain.NewChannelProductRegistration(tenant, channel, document.Revision, domain.ChannelProductSpec{
		Name: name, Provider: provider, Carrier: carrier, Effective: effective, Basis: basis,
	})
}
