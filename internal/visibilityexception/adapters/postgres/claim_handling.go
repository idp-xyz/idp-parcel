package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// ClaimHandling 实现 ports.ClaimHandlingLog：索赔办理记录（0043 的 claim_handling_record）。只有插入与按项读回，没有改写路径。
type ClaimHandling struct {
	db *bentopg.DB
}

func NewClaimHandling(db *bentopg.DB) (*ClaimHandling, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &ClaimHandling{db: db}, nil
}

var _ ports.ClaimHandlingLog = (*ClaimHandling)(nil)

// storedClaimReference 与 storedClaimCheck 是两个 jsonb 列的形状，只在本文件写、读。核对的一件存成词，不存领域枚举的数值：数值随
// 领域里的次序走，次序一动旧记录就读成另一件事。
type storedClaimReference struct {
	Batch string `json:"batch"`
	Item  string `json:"item"`
}

type storedClaimCheck struct {
	Dimension   string                 `json:"dimension"`
	Outcome     string                 `json:"outcome"`
	Finding     string                 `json:"finding"`
	RuleVersion string                 `json:"ruleVersion,omitempty"`
	StartEvent  string                 `json:"startEvent,omitempty"`
	StartedAt   *time.Time             `json:"startedAt,omitempty"`
	Deadline    *time.Time             `json:"deadline,omitempty"`
	Required    []string               `json:"required,omitempty"`
	Missing     []string               `json:"missing,omitempty"`
	Others      []storedClaimReference `json:"others,omitempty"`
	RuledBy     string                 `json:"ruledBy,omitempty"`
}

func storedReferences(references []domain.ClaimReference) []storedClaimReference {
	stored := make([]storedClaimReference, 0, len(references))
	for _, reference := range references {
		stored = append(stored, storedClaimReference{Batch: reference.Batch.String(), Item: reference.Item.String()})
	}
	return stored
}

func referencesFrom(stored []storedClaimReference) ([]domain.ClaimReference, error) {
	var references []domain.ClaimReference
	for _, value := range stored {
		reference, err := claimReferenceFrom(value.Batch, value.Item)
		if err != nil {
			return nil, err
		}
		references = append(references, reference)
	}
	return references, nil
}

func (log *ClaimHandling) Append(
	ctx context.Context,
	tenant domain.TenantID,
	claim domain.ClaimReference,
	record domain.ClaimHandlingRecord,
) error {
	executor, err := log.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("append claim handling: %w", err)
	}
	var checks, against []byte
	if len(record.Checks) > 0 {
		stored := make([]storedClaimCheck, 0, len(record.Checks))
		for _, check := range record.Checks {
			stored = append(stored, storedClaimCheck{
				Dimension:   check.Dimension.String(),
				Outcome:     check.Outcome.String(),
				Finding:     check.Finding,
				RuleVersion: check.RuleVersion,
				StartEvent:  check.StartEvent,
				StartedAt:   nullIfZeroTime(check.StartedAt),
				Deadline:    nullIfZeroTime(check.Deadline),
				Required:    check.Required,
				Missing:     check.Missing,
				Others:      storedReferences(check.Others),
				RuledBy:     check.RuledBy,
			})
		}
		if checks, err = json.Marshal(stored); err != nil {
			return fmt.Errorf("append claim handling: %w", err)
		}
	}
	if len(record.Against) > 0 {
		if against, err = json.Marshal(storedReferences(record.Against)); err != nil {
			return fmt.Errorf("append claim handling: %w", err)
		}
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.claim_handling_record
			(tenant_id, batch_ref, item_id, action, note, screen, checks, ruling, against,
			 conclusion, deadline, rule_version, recorded_by, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12, $13, $14)`,
		tenant.String(), claim.Batch.String(), claim.Item.String(),
		record.Action.String(), nullIfBlank(record.Note), nullIfBlank(record.Screen.String()),
		nullIfEmptyJSON(checks), nullIfBlank(record.Ruling.String()), nullIfEmptyJSON(against),
		nullIfBlank(record.Conclusion.String()), nullIfZeroTime(record.Deadline), nullIfBlank(record.RuleVersion),
		record.RecordedBy, record.RecordedAt,
	); err != nil {
		return fmt.Errorf("append claim handling: %w", err)
	}
	return nil
}

func nullIfEmptyJSON(value []byte) *string {
	if len(value) == 0 {
		return nil
	}
	text := string(value)
	return &text
}

// List 按办的先后读回，逐笔经 NewClaimHandlingRecord 重核形状。
func (log *ClaimHandling) List(
	ctx context.Context,
	tenant domain.TenantID,
	claim domain.ClaimReference,
) ([]domain.ClaimHandlingRecord, error) {
	querier, err := log.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list claim handling: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT action, COALESCE(note, ''), COALESCE(screen, ''), checks, COALESCE(ruling, ''), against,
		        COALESCE(conclusion, ''), deadline, COALESCE(rule_version, ''), recorded_by, recorded_at
		   FROM visibility_exception.claim_handling_record
		  WHERE tenant_id = $1 AND batch_ref = $2 AND item_id = $3
		  ORDER BY seq`,
		tenant.String(), claim.Batch.String(), claim.Item.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list claim handling: %w", err)
	}
	defer rows.Close()
	var records []domain.ClaimHandlingRecord
	for rows.Next() {
		record, err := scanClaimHandling(rows)
		if err != nil {
			return nil, fmt.Errorf("list claim handling: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list claim handling: %w", err)
	}
	return records, nil
}

func scanClaimHandling(rows pgx.Rows) (domain.ClaimHandlingRecord, error) {
	var (
		record                             domain.ClaimHandlingRecord
		action, screen, ruling, conclusion string
		checks, against                    []byte
		deadline                           *time.Time
	)
	if err := rows.Scan(&action, &record.Note, &screen, &checks, &ruling, &against,
		&conclusion, &deadline, &record.RuleVersion, &record.RecordedBy, &record.RecordedAt); err != nil {
		return domain.ClaimHandlingRecord{}, err
	}
	var known bool
	if record.Action, known = domain.ParseClaimHandlingAction(action); !known {
		return domain.ClaimHandlingRecord{}, fmt.Errorf("未知办理动作 %q", action)
	}
	var err error
	if screen != "" {
		if record.Screen, err = eligibilityScreenFrom(screen); err != nil {
			return domain.ClaimHandlingRecord{}, err
		}
	}
	if conclusion != "" {
		if record.Conclusion, err = liabilityConclusionFrom(conclusion); err != nil {
			return domain.ClaimHandlingRecord{}, err
		}
	}
	if ruling != "" {
		if record.Ruling, known = domain.ParseClaimRuling(ruling); !known {
			return domain.ClaimHandlingRecord{}, fmt.Errorf("未知裁定 %q", ruling)
		}
	}
	if deadline != nil {
		record.Deadline = deadline.UTC()
	}
	if len(checks) > 0 {
		if record.Checks, err = claimChecksFrom(checks); err != nil {
			return domain.ClaimHandlingRecord{}, err
		}
	}
	if len(against) > 0 {
		var stored []storedClaimReference
		if err := json.Unmarshal(against, &stored); err != nil {
			return domain.ClaimHandlingRecord{}, err
		}
		if record.Against, err = referencesFrom(stored); err != nil {
			return domain.ClaimHandlingRecord{}, err
		}
	}
	return domain.NewClaimHandlingRecord(record)
}

func claimChecksFrom(raw []byte) ([]domain.ClaimCheck, error) {
	var stored []storedClaimCheck
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, err
	}
	checks := make([]domain.ClaimCheck, 0, len(stored))
	for _, value := range stored {
		dimension, known := domain.ParseClaimDimension(value.Dimension)
		if !known {
			return nil, fmt.Errorf("未知核对项 %q", value.Dimension)
		}
		outcome, known := domain.ParseClaimCheckOutcome(value.Outcome)
		if !known {
			return nil, fmt.Errorf("未知核对结果 %q", value.Outcome)
		}
		others, err := referencesFrom(value.Others)
		if err != nil {
			return nil, err
		}
		check := domain.ClaimCheck{
			Dimension:   dimension,
			Outcome:     outcome,
			Finding:     value.Finding,
			RuleVersion: value.RuleVersion,
			StartEvent:  value.StartEvent,
			Required:    value.Required,
			Missing:     value.Missing,
			Others:      others,
			RuledBy:     value.RuledBy,
		}
		if value.StartedAt != nil {
			check.StartedAt = value.StartedAt.UTC()
		}
		if value.Deadline != nil {
			check.Deadline = value.Deadline.UTC()
		}
		checks = append(checks, check)
	}
	return checks, nil
}

var _ ports.ClaimReceiptLedger = (*ClaimMaterialReceipts)(nil)

// ListReceipts 交出一项索赔名下的全部收讫行，撤销并在同一行上，按收到的先后。
func (view *ClaimMaterialReceipts) ListReceipts(
	ctx context.Context,
	tenant domain.TenantID,
	claim domain.ClaimReference,
) ([]ports.ClaimReceiptEntry, error) {
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list claim receipts: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT receipt.material_ref, receipt.received_at, receipt.received_by,
		        COALESCE(revocation.revoked_by, ''), revocation.revoked_at
		   FROM visibility_exception.claim_material_receipt AS receipt
		   LEFT JOIN visibility_exception.claim_material_receipt_revocation AS revocation
		     ON revocation.tenant_id = receipt.tenant_id
		    AND revocation.claim_batch_ref = receipt.claim_batch_ref
		    AND revocation.claim_item_id = receipt.claim_item_id
		    AND revocation.material_ref = receipt.material_ref
		    AND revocation.received_at = receipt.received_at
		  WHERE receipt.tenant_id = $1 AND receipt.claim_batch_ref = $2 AND receipt.claim_item_id = $3
		  ORDER BY receipt.received_at, receipt.material_ref`,
		tenant.String(), claim.Batch.String(), claim.Item.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list claim receipts: %w", err)
	}
	defer rows.Close()
	var entries []ports.ClaimReceiptEntry
	for rows.Next() {
		var entry ports.ClaimReceiptEntry
		var revokedAt *time.Time
		if err := rows.Scan(&entry.Material, &entry.ReceivedAt, &entry.ReceivedBy, &entry.RevokedBy, &revokedAt); err != nil {
			return nil, fmt.Errorf("list claim receipts: %w", err)
		}
		entry.ReceivedAt = entry.ReceivedAt.UTC()
		if revokedAt != nil {
			entry.RevokedAt = revokedAt.UTC()
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list claim receipts: %w", err)
	}
	return entries, nil
}
