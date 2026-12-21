package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// QuotationVoids 是报价作废册。一条发出至多一条，只插入。
type QuotationVoids struct {
	db *bentopg.DB
}

func NewQuotationVoids(db *bentopg.DB) (*QuotationVoids, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &QuotationVoids{db: db}, nil
}

var _ ports.QuotationVoidStore = (*QuotationVoids)(nil)

func (repository *QuotationVoids) AppendQuotationVoid(ctx context.Context, void domain.QuotationVoid) (ports.QuotationVoidAppendOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.QuotationVoidAppendOutcomeInvalid, fmt.Errorf("append quotation void: %w", err)
	}
	if err := lockQuotationSend(ctx, executor, void.Tenant(), void.QuotationID()); err != nil {
		return ports.QuotationVoidAppendOutcomeInvalid, fmt.Errorf("append quotation void: %w", err)
	}
	var replied bool
	if err := executor.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM party_commercial.quotation_reply WHERE tenant_id = $1 AND quotation_id = $2)`,
		void.Tenant().String(), void.QuotationID().String(),
	).Scan(&replied); err != nil {
		return ports.QuotationVoidAppendOutcomeInvalid, fmt.Errorf("append quotation void: %w", err)
	}
	if replied {
		return ports.QuotationVoidAppendReplied, nil
	}
	existing, found, err := loadQuotationVoid(ctx, executor, void.Tenant(), void.QuotationID())
	if err != nil {
		return ports.QuotationVoidAppendOutcomeInvalid, err
	}
	if found {
		if existing.SameFact(void) {
			return ports.QuotationVoidAppendReplay, nil
		}
		return ports.QuotationVoidAppendConflict, nil
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO party_commercial.quotation_void (tenant_id, quotation_id, reason, voided_by, voided_at)
		 VALUES ($1,$2,$3,$4,$5)`,
		void.Tenant().String(), void.QuotationID().String(), void.Reason().Text(), void.VoidedBy().String(), void.VoidedAt(),
	); err != nil {
		return ports.QuotationVoidAppendOutcomeInvalid, fmt.Errorf("append quotation void: %w", err)
	}
	return ports.QuotationVoidAppended, nil
}

func (repository *QuotationVoids) GetQuotationVoid(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.QuotationID,
) (domain.QuotationVoid, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.QuotationVoid{}, false, fmt.Errorf("get quotation void: %w", err)
	}
	return loadQuotationVoid(ctx, querier, tenant, id)
}

// lockQuotationSend 锁住发出那一行，直到本笔事务结束。答复与作废各在一张表里，唯一键管不到「有了这个就不能有那个」；
// 两个写口都先锁这一行再看对方，后来的那一笔等先手提交，随后的读才看得见先手落的行（事务是 READ COMMITTED）。
// 锁的强度不挡外键检查要的 KEY SHARE。
func lockQuotationSend(ctx context.Context, querier quotationQuerier, tenant domain.TenantID, id domain.QuotationID) error {
	var locked int
	err := querier.QueryRow(ctx,
		`SELECT 1 FROM party_commercial.quotation_send WHERE tenant_id = $1 AND quotation_id = $2 FOR NO KEY UPDATE`,
		tenant.String(), id.String(),
	).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("lock quotation send: no such quotation")
	}
	return err
}

func loadQuotationVoid(
	ctx context.Context,
	querier quotationQuerier,
	tenant domain.TenantID,
	id domain.QuotationID,
) (domain.QuotationVoid, bool, error) {
	var (
		reason, voidedBy string
		voidedAt         time.Time
	)
	err := querier.QueryRow(ctx,
		`SELECT reason, voided_by, voided_at FROM party_commercial.quotation_void WHERE tenant_id = $1 AND quotation_id = $2`,
		tenant.String(), id.String(),
	).Scan(&reason, &voidedBy, &voidedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.QuotationVoid{}, false, nil
	}
	if err != nil {
		return domain.QuotationVoid{}, false, fmt.Errorf("load quotation void: %w", err)
	}
	void, err := rebuildQuotationVoid(tenant, id, reason, voidedBy, voidedAt)
	return void, err == nil, err
}

func rebuildQuotationVoid(tenant domain.TenantID, id domain.QuotationID, reason, voidedBy string, voidedAt time.Time) (domain.QuotationVoid, error) {
	operator, err := domain.NewOperatorSubjectReference(voidedBy)
	if err != nil {
		return domain.QuotationVoid{}, err
	}
	return domain.NewQuotationVoid(domain.QuotationVoidSpec{
		QuotationID: id, Tenant: tenant, Reason: reason, VoidedBy: operator, VoidedAt: voidedAt,
	})
}
