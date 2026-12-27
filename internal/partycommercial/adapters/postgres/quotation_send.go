package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// QuotationSends 是报价发出记录册。只插入。同一标识再交来相同事实是重放，不同事实是冲突，都不改已有行。
type QuotationSends struct {
	db *bentopg.DB
}

func NewQuotationSends(db *bentopg.DB) (*QuotationSends, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &QuotationSends{db: db}, nil
}

var _ ports.QuotationSendStore = (*QuotationSends)(nil)

const quotationSendColumns = `quotation_id, price_lane, plan_id, plan_version, canonicalization_version, content_digest,
	counterparty_party_id, counterparty_name, legal_entity_id, legal_entity_name,
	valid_from, valid_until, terms, route, sent_by, sent_at, method`

func (repository *QuotationSends) AppendQuotationSend(ctx context.Context, send domain.QuotationSend) (ports.QuotationAppendOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.QuotationAppendOutcomeInvalid, fmt.Errorf("append quotation send: %w", err)
	}
	// 主键冲突会把当前事务标成失败。先落保存点，撞键后滚回这一点，同一笔事务才读得回既有行。
	// 别的库错误原样交回，不译成重放或冲突。
	if _, err := executor.Exec(ctx, "SAVEPOINT quotation_send_insert"); err != nil {
		return ports.QuotationAppendOutcomeInvalid, fmt.Errorf("append quotation send: %w", err)
	}
	_, err = executor.Exec(ctx,
		`INSERT INTO party_commercial.quotation_send (
		    tenant_id, quotation_id, price_lane, plan_id, plan_version, canonicalization_version, content_digest,
		    counterparty_party_id, counterparty_name, legal_entity_id, legal_entity_name,
		    valid_from, valid_until, terms, route, sent_by, sent_at, method)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
		send.Tenant().String(), send.ID().String(), send.Lane().String(), send.PlanID(), send.PlanVersion(),
		send.Canonicalization(), send.ContentDigest(), send.Counterparty().String(), send.CounterpartyName().String(),
		send.LegalEntity().String(), send.LegalEntityName().String(), send.Validity().StartsAt(), send.Validity().EndsAt(),
		send.Terms().Text(), send.Route().Text(), send.Sender().String(), send.SentAt(), send.Method().String(),
	)
	if err == nil {
		return ports.QuotationAppended, nil
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != pgUniqueViolation {
		return ports.QuotationAppendOutcomeInvalid, fmt.Errorf("append quotation send: %w", err)
	}
	if _, rollbackErr := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT quotation_send_insert"); rollbackErr != nil {
		return ports.QuotationAppendOutcomeInvalid, fmt.Errorf("append quotation send: %w", rollbackErr)
	}
	existing, found, loadErr := repository.load(ctx, executor, send.Tenant(), send.ID())
	if loadErr != nil {
		return ports.QuotationAppendOutcomeInvalid, loadErr
	}
	if !found {
		return ports.QuotationAppendOutcomeInvalid, fmt.Errorf("append quotation send: 撞键后读不回既有行")
	}
	if existing.SameFact(send) {
		return ports.QuotationAppendReplay, nil
	}
	return ports.QuotationAppendConflict, nil
}

func (repository *QuotationSends) GetQuotationSend(ctx context.Context, tenant domain.TenantID, id domain.QuotationID) (domain.QuotationSend, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.QuotationSend{}, false, fmt.Errorf("get quotation send: %w", err)
	}
	return repository.load(ctx, querier, tenant, id)
}

// quotationSendListed 是列表的前半句。$2 是服务端此刻，$3 与 $4 是计价那边此刻已撤下的草稿。
//
// status 是 domain.ReadQuotation 的镜像，只供筛选与分面用：行上交回去的读法仍由领域函数算。判据的先后一改，两边要一起改，
// TestQuotationListStatusAgreesWithTheDomain 逐格比对。
const quotationSendListed = `WITH withdrawn AS (
        SELECT plan_id, plan_version FROM unnest($3::text[], $4::text[]) AS draft(plan_id, plan_version)
     ), quoted AS (
        SELECT send.quotation_id, send.price_lane, send.plan_id, send.plan_version, send.canonicalization_version, send.content_digest,
               send.counterparty_party_id, send.counterparty_name, send.legal_entity_id, send.legal_entity_name,
               send.valid_from, send.valid_until, send.terms, send.route, send.sent_by, send.sent_at, send.method,
               reply.decision, reply.replied_at, reply.evidence_index, reply.rejection_reason, reply.recorded_by, reply.recorded_at,
               void.reason AS void_reason, void.voided_by, void.voided_at,
               send.price_lane = 'APPROVED_DRAFT'
                   AND (send.plan_id, send.plan_version) IN (SELECT plan_id, plan_version FROM withdrawn) AS draft_withdrawn
          FROM party_commercial.quotation_send AS send
          LEFT JOIN party_commercial.quotation_reply AS reply
            ON reply.tenant_id = send.tenant_id AND reply.quotation_id = send.quotation_id
          LEFT JOIN party_commercial.quotation_void AS void
            ON void.tenant_id = send.tenant_id AND void.quotation_id = send.quotation_id
         WHERE send.tenant_id = $1
     ), listed AS (
        SELECT quoted.*,
               CASE
                   WHEN decision IS NOT NULL THEN decision
                   WHEN voided_at IS NOT NULL THEN 'VOIDED'
                   WHEN draft_withdrawn THEN 'REFERENCED_PRICE_WITHDRAWN'
                   WHEN $2::timestamptz < valid_from THEN 'NOT_YET_VALID'
                   WHEN $2::timestamptz >= valid_until THEN 'EXPIRED'
                   ELSE 'PENDING'
               END AS status
          FROM quoted
     )`

var quotationSendPages = ports.QuotationSendPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"sentAt": "sent_at", "validUntil": "valid_until"},
	Identity: []string{"quotation_id"},
	Filters:  map[string]string{"status": "status", "counterpartyPartyId": "counterparty_party_id", "planId": "plan_id"},
	Keyword:  []string{"quotation_id", "counterparty_name", "counterparty_party_id", "plan_id"},
})

func (repository *QuotationSends) ListQuotationSends(
	ctx context.Context,
	tenant domain.TenantID,
	listing ports.QuotationSendListing,
) (cataloguepage.Result[ports.QuotationSendRow], error) {
	if tenant.String() == "" || listing.Now.IsZero() {
		return cataloguepage.Result[ports.QuotationSendRow]{}, fmt.Errorf("list quotation sends: tenant and the server time are required")
	}
	planIDs := make([]string, 0, len(listing.WithdrawnDrafts))
	planVersions := make([]string, 0, len(listing.WithdrawnDrafts))
	for _, draft := range listing.WithdrawnDrafts {
		planIDs = append(planIDs, draft.PlanID)
		planVersions = append(planVersions, draft.PlanVersion)
	}
	read := catalogueRead[ports.QuotationSendRow]{
		binding: quotationSendPages,
		listed:  quotationSendListed,
		selection: quotationSendColumns + `, draft_withdrawn,
			decision, replied_at, evidence_index, rejection_reason, recorded_by, recorded_at,
			void_reason, voided_by, voided_at`,
		scan: func(rows pgx.Rows) (ports.QuotationSendRow, error) {
			return scanQuotationSendRow(tenant, listing.Now, rows)
		},
		position: quotationSendPosition,
	}
	return read.page(ctx, repository.db, "list quotation sends", listing.Limit, listing.Page,
		tenant.String(), listing.Now, planIDs, planVersions)
}

// quotationSendPosition 的两个时刻是从 ORDER BY 那两列扫进来的；领域构造只截到微秒，列本来就只有微秒。
func quotationSendPosition(row ports.QuotationSendRow, sortField string) cataloguepage.Position {
	value := row.Send.SentAt()
	if sortField == "validUntil" {
		value = row.Send.Validity().EndsAt()
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(value), Identity: []string{row.Send.ID().String()}}
}

func scanQuotationSendRow(tenant domain.TenantID, now time.Time, rows pgx.Rows) (ports.QuotationSendRow, error) {
	var (
		row                                    ports.QuotationSendRow
		withdrawn                              bool
		decision, evidence, reason, recordedBy *string
		repliedAt, recordedAt                  *time.Time
		voidReason, voidedBy                   *string
		voidedAt                               *time.Time
	)
	send, err := scanQuotationSend(tenant, rows, &withdrawn, &decision, &repliedAt, &evidence, &reason, &recordedBy, &recordedAt,
		&voidReason, &voidedBy, &voidedAt)
	if err != nil {
		return row, err
	}
	row.Send = send
	if decision != nil {
		reply, replyErr := rebuildQuotationReply(tenant, send.ID().String(), *decision, *evidence, *reason, *recordedBy, *repliedAt, *recordedAt)
		if replyErr != nil {
			return row, replyErr
		}
		row.Reply, row.HasReply = reply, true
	}
	if voidedAt != nil {
		void, voidErr := rebuildQuotationVoid(tenant, send.ID(), *voidReason, *voidedBy, *voidedAt)
		if voidErr != nil {
			return row, voidErr
		}
		row.Void, row.HasVoid = void, true
	}
	row.Reading, err = domain.ReadQuotation(send, domain.QuotationReadingFacts{
		Reply: row.Reply, HasReply: row.HasReply, Void: row.Void, HasVoid: row.HasVoid, DraftWithdrawnNow: withdrawn,
	}, now)
	return row, err
}

type quotationQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func (repository *QuotationSends) load(ctx context.Context, querier quotationQuerier, tenant domain.TenantID, id domain.QuotationID) (domain.QuotationSend, bool, error) {
	row := querier.QueryRow(ctx,
		`SELECT `+quotationSendColumns+`
		   FROM party_commercial.quotation_send
		  WHERE tenant_id = $1 AND quotation_id = $2`,
		tenant.String(), id.String())
	send, err := scanQuotationSend(tenant, row)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.QuotationSend{}, false, nil
	}
	if err != nil {
		return domain.QuotationSend{}, false, err
	}
	return send, true, nil
}

type quotationScanner interface {
	Scan(dest ...any) error
}

// scanQuotationSend 扫 quotationSendColumns 那几列；trailing 接列表在它们之后多取的列。
func scanQuotationSend(tenant domain.TenantID, scanner quotationScanner, trailing ...any) (domain.QuotationSend, error) {
	var (
		id, lane, planID, planVersion, canonicalization, digest          string
		counterpartyID, counterpartyName, legalEntityID, legalEntityName string
		validFrom, validUntil, sentAt                                    time.Time
		terms, route, sentBy, method                                     string
	)
	if err := scanner.Scan(append([]any{
		&id, &lane, &planID, &planVersion, &canonicalization, &digest,
		&counterpartyID, &counterpartyName, &legalEntityID, &legalEntityName,
		&validFrom, &validUntil, &terms, &route, &sentBy, &sentAt, &method,
	}, trailing...)...); err != nil {
		return domain.QuotationSend{}, err
	}
	priceLane, known := domain.QuotationPriceLaneNamed(lane)
	if !known || method != domain.QuotationSendByWorkbookExport.String() {
		return domain.QuotationSend{}, fmt.Errorf("load quotation send: lane %s method %s", lane, method)
	}
	quotationID, err := domain.NewQuotationID(id)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	counterparty, err := domain.NewPartyID(counterpartyID)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	counterpartyLabel, err := domain.NewPartyName(counterpartyName)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	legalEntity, err := domain.NewLegalEntityReference(legalEntityID)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	legalEntityLabel, err := domain.NewPartyName(legalEntityName)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	sender, err := domain.NewOperatorSubjectReference(sentBy)
	if err != nil {
		return domain.QuotationSend{}, err
	}
	sendMethod := domain.QuotationSendByWorkbookExport
	return domain.NewQuotationSend(domain.QuotationSendSpec{
		ID: quotationID, Tenant: tenant, Lane: priceLane,
		PlanID: planID, PlanVersion: planVersion,
		Canonicalization: canonicalization, ContentDigest: digest,
		Counterparty: counterparty, CounterpartyName: counterpartyLabel,
		LegalEntity: legalEntity, LegalEntityName: legalEntityLabel,
		StartsAt: validFrom, EndsAt: validUntil, Terms: terms, Route: route,
		Sender: sender, SentAt: sentAt, Method: sendMethod,
	})
}
