package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件是外部标识关联册（ADR-0184，迁移 0024、0025）的真库面：写入随来源事实同笔发生，读面按号码答包裹。

// ExternalIdentifiers 是关联册的读面。写入不在这里：关联与适用变化随它的来源事实形成，写入方是那件事实的仓储
// （委托仓储保存已接受委托、面单交易仓储保存交易），见 insertExternalIdentifierRelations 与
// insertExternalIdentifierChanges。
type ExternalIdentifiers struct {
	db *bentopg.DB
}

var (
	_ ports.ParcelExternalIdentifierView = (*ExternalIdentifiers)(nil)
	_ ports.ParcelChannelNumberView      = (*ExternalIdentifiers)(nil)
)

func NewExternalIdentifiers(db *bentopg.DB) (*ExternalIdentifiers, error) {
	if db == nil {
		return nil, fmt.Errorf("new external identifiers: db is required")
	}
	return &ExternalIdentifiers{db: db}, nil
}

// FindParcelsByExternalIdentifier 逐字比对号码，交回此刻适用、标识包裹的关联所指的包裹，去重、逐件答范围相容。已有终态（已作废、
// 已被替代）的关联不算——它的号只留历史，不再标识谁。
//
// 号码不受入册的字节界约束（ExternalIdentifierLookupNumber）：这里只按号比较，不构造索引行，长号不会撞索引行上限；门立起来
// 之前进册的超长号照样查得到，册里没有的照常答空。
//
// 不按委托状态过滤：关联只随它的来源事实写下（客户包裹件号随委托接受，渠道包裹件号随面单交易包裹结果受理），接受
// 后的取消、终局也不改它的适用状态（PS CONTEXT Rules）——已取消的包裹到站仍要被认出来，节点才落得下`已取消`标记。ORDER BY 只为候选次序稳定，不表示谁优先。
//
// 范围不收窄候选（ADR-0212 决定四；ADR-0184 决定六不废）：候选照旧按号取全，范围只进两处——逐件的范围相容，与信号认哪些客户账户
// 的委托。范围相容比的是关联的适用范围（scope 列），不是分配方；同一件包裹经几条关联被这个号标识时，任一条相容即相容。哪些类型的
// 适用范围在客户账户编号空间里，取领域的 CustomerAccountSpaceKinds，SQL 只比较不拥有分类。
//
// 候选、范围相容与歧义信号在同一条语句里取：同一个快照里，一份委托要么还是`已提交`（算信号），要么已接受、关联已在册（是
// 候选），因为接受与关联同一笔事务写下。两个数组取自同一个 CTE、按同一个键定序，逐位对齐。信号只认`已提交`，取值由领域常量传参；
// 客户包裹件号一支与迁移 0026 的部分索引同形，平台箱标号一支与迁移 0037 的同形，两支各走各的索引。按客户账户收窄只加在客户
// 包裹件号那一支：平台箱标号在销售平台的编号空间里算数（ADR-0374 决定四），候选那一侧对它恒范围相容，信号这一侧也就不按客户
// 账户收——别的账户声明了同一个箱标号，同样是这个号此刻说不清指谁。两类号都只在快照里，按包含查，不展开数组。范围为空时两个数组参数都要是空数组而不是 NULL：NULL 会让「没带范围认全租户」那一支整个落空。
func (view *ExternalIdentifiers) FindParcelsByExternalIdentifier(
	ctx context.Context,
	tenant domain.TenantID,
	number domain.ExternalIdentifierLookupNumber,
	deliveryScope []domain.CustomerAccountID,
) (ports.ExternalIdentifierParcels, error) {
	if tenant.String() == "" || number.String() == "" {
		return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: tenant and number are required")
	}
	accounts := make([]string, 0, len(deliveryScope))
	for _, account := range deliveryScope {
		if account.String() == "" {
			return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: a delivery scope account is blank")
		}
		accounts = append(accounts, account.String())
	}
	accountSpaceKinds := make([]string, 0, 1)
	for _, kind := range domain.CustomerAccountSpaceKinds() {
		accountSpaceKinds = append(accountSpaceKinds, kind.String())
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: %w", err)
	}
	var raws []string
	var compatibles []bool
	var declared bool
	if err := querier.QueryRow(ctx,
		`WITH candidate AS (
		     SELECT relation.object_ref AS parcel,
		            bool_or(relation.identifier_kind <> ALL($4::text[]) OR relation.scope = ANY($5::text[])) AS compatible
		       FROM parcel_shipment.external_identifier_relation AS relation
		      WHERE relation.tenant_id = $1
		        AND relation.identifier_number = $2
		        AND relation.object_kind = 'PARCEL'
		        AND NOT EXISTS (
		            SELECT 1
		              FROM parcel_shipment.external_identifier_relation_change AS change
		             WHERE change.tenant_id = relation.tenant_id
		               AND change.identifier_kind = relation.identifier_kind
		               AND change.allocator = relation.allocator
		               AND change.identifier_number = relation.identifier_number
		               AND change.object_ref = relation.object_ref
		               AND change.basis = relation.basis)
		      GROUP BY relation.object_ref)
		 SELECT ARRAY(SELECT candidate.parcel FROM candidate ORDER BY candidate.parcel),
		        ARRAY(SELECT candidate.compatible FROM candidate ORDER BY candidate.parcel),
		        EXISTS (
		        SELECT 1
		          FROM parcel_shipment.shipment_request AS request
		         WHERE request.tenant_id = $1
		           AND request.state = $3
		           AND (((cardinality($5::text[]) = 0 OR request.customer_account_id = ANY($5::text[]))
		                 AND (request.snapshot -> 'customerParcelNumbers')
		                     @> jsonb_build_array(jsonb_build_object('number', $2::text)))
		                OR (request.snapshot -> 'platformBoxLabels')
		                     @> jsonb_build_array(jsonb_build_object('number', $2::text))))`,
		tenant.String(),
		number.String(),
		uint8(domain.ShipmentRequestSubmitted),
		accountSpaceKinds,
		accounts,
	).Scan(&raws, &compatibles, &declared); err != nil {
		return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: %w", err)
	}
	if len(raws) != len(compatibles) {
		return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: %d candidates but %d compatibility answers", len(raws), len(compatibles))
	}
	answer := ports.ExternalIdentifierParcels{DeclaredBySubmittedRequest: declared}
	for index, raw := range raws {
		parcel, err := domain.NewDeclaredParcelID(raw)
		if err != nil {
			return ports.ExternalIdentifierParcels{}, fmt.Errorf("find parcels by external identifier: %w", err)
		}
		answer.Candidates = append(answer.Candidates, ports.ExternalIdentifierCandidate{Parcel: parcel, ScopeCompatible: compatibles[index]})
	}
	return answer, nil
}

// insertExternalIdentifierRelations 在调用方的事务里写下一组关联，交回这一笔真插入的那几条。键含形成依据（ADR-0185）：别的来源
// 事实再签同一个号是另一条关联。ON CONFLICT DO NOTHING 是重放语义：来源事实每次经仓储保存都会把同一组关联再交来一次，同键即
// 同一条关联，不是冲突。真插入与重放要分得开：只有新形成的关联才响门铃（ADR-0199 决定三），RETURNING 只在真插入时带回一行。
func insertExternalIdentifierRelations(
	ctx context.Context,
	executor bentopg.Executor,
	relations []domain.ExternalIdentifierRelation,
) ([]formedExternalIdentifier, error) {
	var formed []formedExternalIdentifier
	for _, relation := range relations {
		var recordedAt time.Time
		err := executor.QueryRow(ctx,
			`INSERT INTO parcel_shipment.external_identifier_relation
			     (tenant_id, identifier_kind, allocator, identifier_number,
			      object_kind, object_ref, scope, basis, formed_at)
			 VALUES ($1, $2, $3, $4, 'PARCEL', $5, $6, $7, $8)
			 ON CONFLICT (tenant_id, identifier_kind, allocator, identifier_number, object_ref, basis) DO NOTHING
			 RETURNING recorded_at`,
			relation.Tenant().String(),
			relation.Kind().String(),
			relation.Allocator().String(),
			relation.Number().String(),
			relation.Parcel().String(),
			relation.Scope().String(),
			relation.Basis().String(),
			relation.FormedAt().UTC(),
		).Scan(&recordedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("insert external identifier relation: %w", err)
		}
		formed = append(formed, formedExternalIdentifier{relation: relation, recordedAt: recordedAt})
	}
	return formed, nil
}

// insertExternalIdentifierChanges 在调用方的事务里写下一组适用状态变化。每一格按（租户，类型，形成依据，包裹）选中
// 原关联再写变化行：替代那一笔手里没有原交易的号。选不中（原交易那件包裹没受理、没形成关联）就什么都不写。
// ON CONFLICT DO NOTHING 让终态一次：交易每次保存都把同一组变化再交来，同键即同一次变化；先作废、后又被替代的
// 那条关联，先到的终态立住。
func insertExternalIdentifierChanges(
	ctx context.Context,
	executor bentopg.Executor,
	changes []domain.ExternalIdentifierChange,
) error {
	for _, change := range changes {
		var successorAllocator, successorNumber, successorBasis *string
		if successor, present := change.Successor(); present {
			allocator, number, basis := successor.Allocator().String(), successor.Number().String(), successor.Basis().String()
			successorAllocator, successorNumber, successorBasis = &allocator, &number, &basis
		}
		if _, err := executor.Exec(ctx,
			`INSERT INTO parcel_shipment.external_identifier_relation_change
			     (tenant_id, identifier_kind, allocator, identifier_number, object_ref, basis,
			      change_kind, successor_allocator, successor_number, successor_basis, cause, changed_at)
			 SELECT relation.tenant_id, relation.identifier_kind, relation.allocator,
			        relation.identifier_number, relation.object_ref, relation.basis,
			        $5, $6, $7, $8, $9, $10
			   FROM parcel_shipment.external_identifier_relation AS relation
			  WHERE relation.tenant_id = $1
			    AND relation.identifier_kind = $2
			    AND relation.basis = $3
			    AND relation.object_ref = $4
			 ON CONFLICT (tenant_id, identifier_kind, allocator, identifier_number, object_ref, basis) DO NOTHING`,
			change.Tenant().String(),
			change.IdentifierKind().String(),
			change.FormedBy().String(),
			change.Parcel().String(),
			change.ChangeKind().String(),
			successorAllocator,
			successorNumber,
			successorBasis,
			change.Cause().String(),
			change.ChangedAt().UTC(),
		); err != nil {
			return fmt.Errorf("insert external identifier change: %w", err)
		}
	}
	return nil
}

// ListChannelParcelNumbers 交回渠道给这件包裹签发过的包裹件号，适用的与已有终态的都在，按形成时刻先后（同一时刻按形成依据，
// 只为次序稳定）。终态至多一行（终态一次、只插不改），所以左连不会把一条关联摊成两行。按（租户，包裹）走索引 external_identifier_relation_by_parcel。
func (view *ExternalIdentifiers) ListChannelParcelNumbers(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.DeclaredParcelID,
) ([]ports.ChannelParcelNumber, error) {
	if tenant.String() == "" || parcel.String() == "" {
		return nil, fmt.Errorf("list channel parcel numbers: tenant and parcel are required")
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel parcel numbers: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT relation.allocator, relation.identifier_number, relation.basis, relation.formed_at,
		        change.change_kind, change.changed_at, change.successor_number
		   FROM parcel_shipment.external_identifier_relation AS relation
		   LEFT JOIN parcel_shipment.external_identifier_relation_change AS change
		          ON change.tenant_id = relation.tenant_id
		         AND change.identifier_kind = relation.identifier_kind
		         AND change.allocator = relation.allocator
		         AND change.identifier_number = relation.identifier_number
		         AND change.object_ref = relation.object_ref
		         AND change.basis = relation.basis
		  WHERE relation.tenant_id = $1
		    AND relation.object_ref = $2
		    AND relation.object_kind = 'PARCEL'
		    AND relation.identifier_kind = $3
		  ORDER BY relation.formed_at, relation.basis`,
		tenant.String(), parcel.String(), domain.ChannelParcelNumber.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list channel parcel numbers: %w", err)
	}
	defer rows.Close()
	var numbers []ports.ChannelParcelNumber
	for rows.Next() {
		var number ports.ChannelParcelNumber
		var changeKind, successor *string
		var changedAt *time.Time
		if err := rows.Scan(&number.Allocator, &number.Number, &number.Basis, &number.FormedAt, &changeKind, &changedAt, &successor); err != nil {
			return nil, fmt.Errorf("list channel parcel numbers: %w", err)
		}
		number.FormedAt = number.FormedAt.UTC()
		if changeKind != nil {
			switch *changeKind {
			case domain.ExternalIdentifierVoided.String():
				number.Change = domain.ExternalIdentifierVoided
			case domain.ExternalIdentifierReplaced.String():
				number.Change = domain.ExternalIdentifierReplaced
			default:
				return nil, fmt.Errorf("list channel parcel numbers: change kind %q is outside the closed set", *changeKind)
			}
			if changedAt != nil {
				number.ChangedAt = changedAt.UTC()
			}
			if successor != nil {
				number.SuccessorNumber = *successor
			}
		}
		numbers = append(numbers, number)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel parcel numbers: %w", err)
	}
	return numbers, nil
}
