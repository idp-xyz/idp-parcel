package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 供应商商业协议册的持久化面（票 party-commercial-context-gaps/03，0021 迁移）。写口挂在
// CommercialPublications 上与其余正文册同笔登记；读口是独立的 SupplierAgreementContents——
// 正文不进整册装载，理由见 ports.SupplierAgreementContentView。

// SaveSupplierAgreement 登记一份供应商商业协议版本的正文。撞键不覆盖：同内容是重放，异内容是
// 需要商业责任方修正的冲突。方向不入列——领域把它钉死为 BUY。
func (repository *CommercialPublications) SaveSupplierAgreement(
	ctx context.Context,
	agreement domain.SupplierAgreement,
) (ports.SupplierAgreementSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: %w", err)
	}

	version := agreement.Version()
	startsAt, endsAt := intervalColumns(agreement.Effective())
	additionalPlans := planStrings(agreement.AdditionalPurchasePlans())

	tag, err := executor.Exec(ctx,
		`INSERT INTO party_commercial.supplier_agreement
			(tenant_id, object_kind, object_id, version_label,
			 supplier_party_id, legal_entity_ref, agreement_scope_ref, purchase_plan_ref,
			 effective_starts_at, effective_ends_at, additional_purchase_plan_refs, profile)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,$12)
		 ON CONFLICT DO NOTHING`,
		version.Tenant().String(),
		uint8(version.Kind()),
		version.ObjectID().String(),
		version.Version().String(),
		agreement.Supplier().String(),
		agreement.LegalEntity().String(),
		agreement.Scope().String(),
		agreement.PurchasePricingPlan().String(),
		startsAt,
		endsAt,
		additionalPlans, agreement.Profile(),
	)
	if err != nil {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: %w", err)
	}
	if tag.RowsAffected() > 0 {
		// 条件与正文同一笔落：正文行刚由本事务插入，条件行不可能撞键。
		if conditions, declared := agreement.ChargeConditions(); declared {
			for _, condition := range conditions.All() {
				var form *string
				if quantityForm, charged := condition.QuantityForm(); charged {
					word := quantityForm.String()
					form = &word
				}
				if _, err := executor.Exec(ctx,
					`INSERT INTO party_commercial.supplier_agreement_charge_condition
						(tenant_id, object_kind, object_id, version_label, reason, charged, quantity_form)
					 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
					version.Tenant().String(),
					uint8(version.Kind()),
					version.ObjectID().String(),
					version.Version().String(),
					condition.Reason().String(),
					condition.Charged(),
					form,
				); err != nil {
					return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement charge condition: %w", err)
				}
			}
		}
		if liability, agreed := agreement.Liability(); agreed {
			if err := insertSupplierLiability(ctx, executor, version, liability); err != nil {
				return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement liability: %w", err)
			}
		}
		return ports.SupplierAgreementSaved, nil
	}

	var existing scannedSupplierAgreement
	var profileMatches bool
	err = executor.QueryRow(ctx,
		`SELECT supplier_party_id, legal_entity_ref, agreement_scope_ref, purchase_plan_ref,
		        effective_starts_at, effective_ends_at, `+supplierAgreementChargeConditionsColumn("supplier_agreement")+`,
		        additional_purchase_plan_refs, `+supplierLiabilityColumns("supplier_agreement")+`, COALESCE(profile,'null'::jsonb)=COALESCE($5::jsonb,'null'::jsonb)
           FROM party_commercial.supplier_agreement
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3 AND version_label = $4`,
		version.Tenant().String(),
		uint8(version.Kind()),
		version.ObjectID().String(),
		version.Version().String(), agreement.Profile(),
	).Scan(&existing.supplier, &existing.legalEntity, &existing.scope, &existing.purchasePlan,
		&existing.startsAt, &existing.endsAt, &existing.conditions, &existing.additionalPlans,
		&existing.claimLimits, &existing.compensations, &profileMatches)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: 撞键后读不回既有行")
	}
	if err != nil {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: %w", err)
	}
	existingConditions, existingDeclared, err := chargeConditionsFromColumn(existing.conditions)
	if err != nil {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: %w", err)
	}
	conditions, declared := agreement.ChargeConditions()
	existingLiability, existingAgreed, err := supplierLiabilityFromColumns(existing.claimLimits, existing.compensations)
	if err != nil {
		return ports.SupplierAgreementSaveOutcomeInvalid, fmt.Errorf("save supplier agreement: %w", err)
	}
	liability, agreed := agreement.Liability()
	if profileMatches && existing.supplier == agreement.Supplier().String() &&
		existing.legalEntity == agreement.LegalEntity().String() &&
		existing.scope == agreement.Scope().String() &&
		existing.purchasePlan == agreement.PurchasePricingPlan().String() &&
		existing.startsAt.Equal(startsAt) &&
		sameOptionalTime(existing.endsAt, endsAt) &&
		existingDeclared == declared &&
		existingConditions.Equal(conditions) &&
		slices.Equal(existing.additionalPlans, additionalPlans) &&
		existingAgreed == agreed && existingLiability.Equal(liability) {
		return ports.SupplierAgreementAlreadyRegistered, nil
	}
	return ports.SupplierAgreementContentConflict, nil
}

type scannedSupplierAgreement struct {
	supplier     string
	legalEntity  string
	scope        string
	purchasePlan string
	startsAt     time.Time
	endsAt       *time.Time
	// conditions 是收费发生条件一节聚合成的 JSON 数组（0038）；没有行时为 nil。
	conditions []byte
	// additionalPlans 是另约定的采购价卡（0057），按声明顺序；没约定是空数组。
	additionalPlans []string
	// claimLimits 与 compensations 是责任条款两张表（0063）聚合成的 JSON 数组，没有行是空数组。
	claimLimits   []byte
	compensations []byte
}

func planStrings(plans []domain.PricingPlanReference) []string {
	values := make([]string, 0, len(plans))
	for _, plan := range plans {
		values = append(values, plan.String())
	}
	return values
}

// supplierAgreementChargeConditionsColumn 是把一版协议的条件行聚成一列的标量子查询：与正文同一条语句取回，理由同
// LoadSupplierAgreementVersion 头注（分两次读，中间若有一次发布落地，交回的正文与条件会对应一个从未同时存在过的
// 状态）。alias 是外层查询里正文表的别名。没有行时 jsonb_agg 答 NULL，即整节没声明。
func supplierAgreementChargeConditionsColumn(alias string) string {
	return `(SELECT jsonb_agg(jsonb_build_object(
	                    'reason', condition.reason,
	                    'charged', condition.charged,
	                    'quantityForm', condition.quantity_form)
	                ORDER BY condition.reason)
	           FROM party_commercial.supplier_agreement_charge_condition AS condition
	          WHERE condition.tenant_id     = ` + alias + `.tenant_id
	            AND condition.object_kind   = ` + alias + `.object_kind
	            AND condition.object_id     = ` + alias + `.object_id
	            AND condition.version_label = ` + alias + `.version_label)`
}

type scannedChargeCondition struct {
	Reason       string  `json:"reason"`
	Charged      bool    `json:"charged"`
	QuantityForm *string `json:"quantityForm"`
}

// chargeConditionsFromColumn 把聚合列逐条过领域构造门折回。列为 NULL 答「没声明」；有行却折不回是坏数据，响亮报错，
// 不把那一条当没声明——那会把一份明说「不计费」的协议读成`未配置`。
func chargeConditionsFromColumn(raw []byte) (domain.ChargeOccurrenceConditions, bool, error) {
	if raw == nil {
		return domain.ChargeOccurrenceConditions{}, false, nil
	}
	var rows []scannedChargeCondition
	if err := json.Unmarshal(raw, &rows); err != nil {
		return domain.ChargeOccurrenceConditions{}, false, fmt.Errorf("收费发生条件聚合列不是本适配器写下的形状：%w", err)
	}
	conditions := make([]domain.ChargeOccurrenceCondition, 0, len(rows))
	for _, row := range rows {
		form := ""
		if row.QuantityForm != nil {
			form = *row.QuantityForm
		}
		condition, err := domain.ChargeOccurrenceConditionOf(row.Reason, row.Charged, form)
		if err != nil {
			return domain.ChargeOccurrenceConditions{}, false, err
		}
		conditions = append(conditions, condition)
	}
	declared, err := domain.NewChargeOccurrenceConditions(conditions...)
	if err != nil {
		return domain.ChargeOccurrenceConditions{}, false, err
	}
	return declared, true, nil
}

// SupplierAgreementContents 实现 ports.SupplierAgreementContentView：按已唯一选出的协议版本取回
// 正文。只读，判据同 CreditPolicyContents。
type SupplierAgreementContents struct {
	db *bentopg.DB
}

func NewSupplierAgreementContents(db *bentopg.DB) (*SupplierAgreementContents, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &SupplierAgreementContents{db: db}, nil
}

var _ ports.SupplierAgreementContentView = (*SupplierAgreementContents)(nil)

// LoadSupplierAgreement 取回协议正文。
//
// found=false = 正文未登记（无行）。显式租户与版本必须同一身份，否则 error 且不交内容。读回
// 的每一行都过 NewSupplierAgreement 重建，不按列直接拼结构体。交回的协议不带协议层的终止（本表
// 不登终止，见 0021 头注）；版本层的收尾照折（foldVersionClosure）。
func (repository *SupplierAgreementContents) LoadSupplierAgreement(
	ctx context.Context,
	tenant domain.TenantID,
	agreement domain.CommercialVersion,
) (domain.SupplierAgreement, bool, error) {
	none := domain.SupplierAgreement{}
	if tenant.String() == "" ||
		agreement.ObjectID().String() == "" || agreement.Version().String() == "" {
		return none, false, fmt.Errorf("load supplier agreement: tenant and agreement identity are required")
	}
	if tenant != agreement.Tenant() {
		return none, false, fmt.Errorf("load supplier agreement: tenant does not own this agreement")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load supplier agreement: %w", err)
	}

	var row scannedSupplierAgreement
	var closure scannedVersionClosure
	err = querier.QueryRow(ctx,
		`SELECT supplier_agreement.supplier_party_id, supplier_agreement.legal_entity_ref,
		        supplier_agreement.agreement_scope_ref, supplier_agreement.purchase_plan_ref,
		        supplier_agreement.effective_starts_at, supplier_agreement.effective_ends_at,
		        `+supplierAgreementChargeConditionsColumn("supplier_agreement")+`,
		        supplier_agreement.additional_purchase_plan_refs,
		        `+supplierLiabilityColumns("supplier_agreement")+`,
		        `+versionClosureColumns+`
		   FROM party_commercial.supplier_agreement
		   `+versionClosureJoins("supplier_agreement")+`
		  WHERE supplier_agreement.tenant_id = $1 AND supplier_agreement.object_kind = $2
		    AND supplier_agreement.object_id = $3 AND supplier_agreement.version_label = $4`,
		tenant.String(),
		uint8(domain.SupplierAgreementObject),
		agreement.ObjectID().String(),
		agreement.Version().String(),
	).Scan(append([]any{&row.supplier, &row.legalEntity, &row.scope, &row.purchasePlan, &row.startsAt, &row.endsAt, &row.conditions,
		&row.additionalPlans, &row.claimLimits, &row.compensations}, closure.targets()...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load supplier agreement: %w", err)
	}

	content, err := supplierAgreementFrom(agreement, row)
	if err != nil {
		return none, false, fmt.Errorf("load supplier agreement: %w", err)
	}
	if content, err = foldVersionClosure(content, agreement, closure); err != nil {
		return none, false, fmt.Errorf("load supplier agreement: %w", err)
	}
	content, err = repository.standing(ctx, content)
	return content, err == nil, err
}

// foldVersionClosure 把版本层的收尾折进一版协议正文（ADR-0233 决定五）：最新一条区间更正收窄判用区间，退役让它不再
// 支持新的采购决定。shell 是快照重建出来、尚未施加退役的那一版——退役的构造门要的就是它。
func foldVersionClosure(
	content domain.SupplierAgreement,
	shell domain.CommercialVersion,
	closure scannedVersionClosure,
) (domain.SupplierAgreement, error) {
	correction, corrected, err := closure.correctionFor(shell)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	if corrected {
		if content, err = content.NarrowedBy(correction); err != nil {
			return domain.SupplierAgreement{}, err
		}
	}
	retirement, retired, err := closure.retirementFor(shell)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	if retired {
		if content, err = content.EndedBy(retirement); err != nil {
			return domain.SupplierAgreement{}, err
		}
	}
	return content, nil
}

var _ ports.SupplierAgreementVersionView = (*SupplierAgreementContents)(nil)

// LoadSupplierAgreementVersion 按（租户、协议对象、版本标签）点读壳与正文（票 demo-chain-gaps/22）。
//
// 壳与正文由**一条语句**取回，判据同 LoadForScope：分两次读，中间若有一次发布落地，交回的壳与正文会对应一个
// 从未同时存在过的状态。壳只信快照列（列是查询投影，重建只信文档，同 versionDocument 的约定），读回后再核它
// 与所问的键是同一版——WHERE 已按键取，快照却说是另一版，那是写坏的行，不是答案。
//
// 正文只在壳已生效时交。已收尾的壳上若有正文行，那是生效期间登下的历史，照只交壳；已计划生效的壳上有正文行
// 是坏数据——发布用例对挂在已计划生效版本上的声明整项拒绝，这一行不可能经它写下。
func (repository *SupplierAgreementContents) LoadSupplierAgreementVersion(
	ctx context.Context,
	tenant domain.TenantID,
	agreement domain.CommercialObjectID,
	version domain.CommercialVersionLabel,
) (ports.SupplierAgreementVersionRead, error) {
	none := ports.SupplierAgreementVersionRead{}
	if tenant.String() == "" || agreement.String() == "" || version.String() == "" {
		return none, fmt.Errorf("load supplier agreement version: tenant, agreement and version label are required")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}

	var raw, conditions []byte
	var supplier, legalEntity, scope, purchasePlan *string
	var startsAt, endsAt *time.Time
	var additionalPlans []string
	var claimLimits, compensations []byte
	var closure scannedVersionClosure
	err = querier.QueryRow(ctx,
		`SELECT version.snapshot,
		        content.supplier_party_id, content.legal_entity_ref, content.agreement_scope_ref,
		        content.purchase_plan_ref, content.effective_starts_at, content.effective_ends_at,
		        `+supplierAgreementChargeConditionsColumn("content")+`,
		        content.additional_purchase_plan_refs,
		        `+supplierLiabilityColumns("content")+`,
		        `+versionClosureColumns+`
		   FROM party_commercial.commercial_version AS version
		   LEFT JOIN party_commercial.supplier_agreement AS content
		          ON content.tenant_id     = version.tenant_id
		         AND content.object_kind   = version.object_kind
		         AND content.object_id     = version.object_id
		         AND content.version_label = version.version_label
		   `+versionClosureJoins("version")+`
		  WHERE version.tenant_id     = $1
		    AND version.object_kind   = $2
		    AND version.object_id     = $3
		    AND version.version_label = $4`,
		tenant.String(),
		uint8(domain.SupplierAgreementObject),
		agreement.String(),
		version.String(),
	).Scan(append([]any{&raw, &supplier, &legalEntity, &scope, &purchasePlan, &startsAt, &endsAt, &conditions, &additionalPlans,
		&claimLimits, &compensations}, closure.targets()...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, nil
	}
	if err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}

	var document versionDocument
	if err := json.Unmarshal(raw, &document); err != nil {
		return none, fmt.Errorf("load supplier agreement version: 快照不是本适配器写下的形状：%w", err)
	}
	snapshot, err := document.version()
	if err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}
	if snapshot.Tenant() != tenant || snapshot.Kind() != domain.SupplierAgreementObject ||
		snapshot.ObjectID() != agreement || snapshot.Version() != version {
		return none, fmt.Errorf("load supplier agreement version: %s/%s 的快照记的是另一版", agreement, version)
	}
	// 退役施加在壳上（ADR-0233 决定五）：交回`已退役`的壳，下面的生命周期分格就只交壳，核对方按已收尾答。
	shell, err := closure.retiredShell(snapshot)
	if err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}
	read := ports.SupplierAgreementVersionRead{Version: shell, HasVersion: true}

	// supplier_party_id 在正文表上 NOT NULL，它的在场即正文行的在场；其余正文列除区间终点外同为 NOT NULL，
	// 到这里缺一列即坏数据（判据同 ListSupplierAgreements）。
	if supplier == nil {
		if conditions != nil {
			return none, fmt.Errorf("load supplier agreement version: %s/%s 没有正文行却有收费发生条件", agreement, version)
		}
		return read, nil
	}
	if legalEntity == nil || scope == nil || purchasePlan == nil || startsAt == nil {
		return none, fmt.Errorf("load supplier agreement version: %s/%s 的正文行不完整", agreement, version)
	}
	switch shell.Status() {
	case domain.CommercialVersionEffective:
	case domain.CommercialVersionExpired, domain.CommercialVersionRetired, domain.CommercialVersionSuperseded:
		return read, nil
	default:
		return none, fmt.Errorf("load supplier agreement version: %s/%s 的正文挂在 %s 的壳上", agreement, version, shell.Status())
	}
	content, err := supplierAgreementFrom(shell, scannedSupplierAgreement{
		supplier:        *supplier,
		legalEntity:     *legalEntity,
		scope:           *scope,
		purchasePlan:    *purchasePlan,
		startsAt:        *startsAt,
		endsAt:          endsAt,
		conditions:      conditions,
		additionalPlans: additionalPlans,
		claimLimits:     claimLimits,
		compensations:   compensations,
	})
	if err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}
	if content, err = foldVersionClosure(content, snapshot, closure); err != nil {
		return none, fmt.Errorf("load supplier agreement version: %w", err)
	}
	read.Agreement, err = repository.standing(ctx, content)
	if err != nil {
		return none, err
	}
	read.HasAgreement = true
	return read, nil
}

var _ ports.SupplierAgreementInForceView = (*SupplierAgreementContents)(nil)

// LoadSupplierAgreementInForce 逐版读回这份协议，留下 at 这一刻支持新采购决定的那几版（ports.SupplierAgreementInForceView）。
// 逐版借 LoadSupplierAgreementVersion：收尾与区间更正怎样折到一版上只在那一处，这里另写一条 SQL 判有效就有两处口径。
// 先把版本标签读完再逐版取：同一事务里游标没关就发下一条查询，连接会拒。
func (repository *SupplierAgreementContents) LoadSupplierAgreementInForce(
	ctx context.Context,
	tenant domain.TenantID,
	agreement domain.CommercialObjectID,
	at time.Time,
) (ports.SupplierAgreementInForceRead, error) {
	none := ports.SupplierAgreementInForceRead{}
	if tenant.String() == "" || agreement.String() == "" || at.IsZero() {
		return none, fmt.Errorf("load supplier agreement in force: tenant, agreement and at are required")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, fmt.Errorf("load supplier agreement in force: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT version_label
		   FROM party_commercial.commercial_version
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3
		  ORDER BY version_label`,
		tenant.String(), uint8(domain.SupplierAgreementObject), agreement.String())
	if err != nil {
		return none, fmt.Errorf("load supplier agreement in force: %w", err)
	}
	var labels []string
	for rows.Next() {
		var label string
		if err := rows.Scan(&label); err != nil {
			rows.Close()
			return none, fmt.Errorf("load supplier agreement in force: %w", err)
		}
		labels = append(labels, label)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return none, fmt.Errorf("load supplier agreement in force: %w", err)
	}

	var inForce []ports.SupplierAgreementVersionRead
	for _, text := range labels {
		label, err := domain.NewCommercialVersionLabel(text)
		if err != nil {
			return none, fmt.Errorf("load supplier agreement in force: %s/%s: %w", agreement, text, err)
		}
		read, err := repository.LoadSupplierAgreementVersion(ctx, tenant, agreement, label)
		if err != nil {
			return none, fmt.Errorf("load supplier agreement in force: %w", err)
		}
		if read.HasAgreement && read.Agreement.SupportsProcurementAt(at) {
			inForce = append(inForce, read)
		}
	}
	switch len(inForce) {
	case 0:
		return ports.SupplierAgreementInForceRead{Outcome: ports.SupplierAgreementNoneInForce}, nil
	case 1:
		return ports.SupplierAgreementInForceRead{Outcome: ports.SupplierAgreementVersionInForce, Read: inForce[0]}, nil
	default:
		candidates := make([]domain.CommercialVersionLabel, 0, len(inForce))
		for _, read := range inForce {
			candidates = append(candidates, read.Version.Version())
		}
		return ports.SupplierAgreementInForceRead{Outcome: ports.SupplierAgreementInForceConflict, Candidates: candidates}, nil
	}
}

func supplierAgreementFrom(version domain.CommercialVersion, row scannedSupplierAgreement) (domain.SupplierAgreement, error) {
	supplier, err := domain.NewPartyID(row.supplier)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	legalEntity, err := domain.NewLegalEntityReference(row.legalEntity)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	scope, err := domain.NewCommercialScopeReference(row.scope)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	purchasePlan, err := domain.NewPricingPlanReference(row.purchasePlan)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	interval, err := intervalFrom(row.startsAt, row.endsAt)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	agreement, err := domain.NewSupplierAgreement(version, supplier, legalEntity, scope, purchasePlan, interval)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	conditions, declared, err := chargeConditionsFromColumn(row.conditions)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	if declared {
		if agreement, err = agreement.WithChargeConditions(conditions); err != nil {
			return domain.SupplierAgreement{}, err
		}
	}
	liability, agreed, err := supplierLiabilityFromColumns(row.claimLimits, row.compensations)
	if err != nil {
		return domain.SupplierAgreement{}, err
	}
	if agreed {
		if agreement, err = agreement.WithLiability(liability); err != nil {
			return domain.SupplierAgreement{}, err
		}
	}
	if len(row.additionalPlans) == 0 {
		return agreement, nil
	}
	plans := make([]domain.PricingPlanReference, 0, len(row.additionalPlans))
	for _, raw := range row.additionalPlans {
		plan, err := domain.NewPricingPlanReference(raw)
		if err != nil {
			return domain.SupplierAgreement{}, err
		}
		plans = append(plans, plan)
	}
	return agreement.WithAdditionalPurchasePlans(plans)
}

// TerminateSupplierAgreement 与版本更正锁同一行。终止只追加历史，原签约区间可回查。
func (r *CommercialPublications) TerminateSupplierAgreement(ctx context.Context, c ports.SupplierTermination, at time.Time) (bool, error) {
	exec, err := r.db.RequireExecutor(ctx)
	if err != nil {
		return false, err
	}
	var locked string
	err = exec.QueryRow(ctx, `SELECT version_label FROM party_commercial.commercial_version WHERE tenant_id=$1 AND object_kind=3 AND object_id=$2 AND version_label=$3 FOR UPDATE`, c.Tenant.String(), c.ObjectID, c.Version).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	tag, err := exec.Exec(ctx, `INSERT INTO party_commercial.supplier_agreement_event(tenant_id,object_id,version_label,action,actor,occurred_at,reason)
 SELECT $1,$2,$3,'TERMINATED',$4,$5,$6 FROM party_commercial.commercial_version version
 JOIN party_commercial.supplier_agreement a USING(tenant_id,object_kind,object_id,version_label)
 `+versionClosureJoins("version")+`
 WHERE version.tenant_id=$1 AND version.object_kind=3 AND version.object_id=$2 AND version.version_label=$3
 AND version.status=$7 AND retirement.retired_at IS NULL
 AND greatest(version.effective_starts_at,a.effective_starts_at,latest_correction.corrected_starts_at)<=$5
 AND coalesce(least(latest_correction.corrected_ends_at,version.effective_ends_at,a.effective_ends_at),'infinity')>$5
 ON CONFLICT DO NOTHING`, c.Tenant.String(), c.ObjectID, c.Version, c.Actor, at, c.Reason, uint8(domain.CommercialVersionEffective))
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (r *SupplierAgreementContents) standing(ctx context.Context, content domain.SupplierAgreement) (domain.SupplierAgreement, error) {
	v := content.Version()
	eligibility, err := (SupplyQualifications{DB: r.db}).SupplierEligibility(ctx, v.Tenant(), content.LegalEntity(), content.Supplier())
	if err != nil {
		return content, err
	}
	q, err := r.db.ReadExecutor(ctx)
	if err != nil {
		return content, err
	}
	var at *time.Time
	var reason *string
	var profile *domain.AgreementProfile
	err = q.QueryRow(ctx, `SELECT a.profile,e.occurred_at,e.reason FROM party_commercial.supplier_agreement a
 LEFT JOIN party_commercial.supplier_agreement_event e ON e.tenant_id=a.tenant_id AND e.object_id=a.object_id AND e.version_label=a.version_label AND e.action='TERMINATED'
 WHERE a.tenant_id=$1 AND a.object_kind=3 AND a.object_id=$2 AND a.version_label=$3`, v.Tenant().String(), v.ObjectID().String(), v.Version().String()).Scan(&profile, &at, &reason)
	if err != nil {
		return content, err
	}
	content, err = content.WithEligibility(eligibility).WithProfile(profile)
	if err != nil {
		return content, err
	}
	if _, already := content.TerminatedAt(); !already && at != nil && reason != nil {
		basis, err := domain.NewRelationshipBasisReference(*reason)
		if err != nil {
			return content, err
		}
		return content.Terminate(basis, *at)
	}
	return content, nil
}
