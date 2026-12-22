package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// TransportHandovers 实现 ports.TransportHandoverRegistry：一行一个交接判断版本。
//
// 更正不换写原行，而是以新版本键落新行——版本在主键里，两代因此天然共存，
// corrects_version 回指前身。这正是「更正形成新版本使原结果失效或被替代，不删除原
// 交接」在库面的样子；用 DO UPDATE 换写会让原判断消失，审计再也答不出改判前是什么。
type TransportHandovers struct {
	db *bentopg.DB
}

func NewTransportHandovers(db *bentopg.DB) (*TransportHandovers, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &TransportHandovers{db: db}, nil
}

var (
	_ ports.TransportHandoverRegistry = (*TransportHandovers)(nil)
	_ ports.HandoverScopeView         = (*TransportHandovers)(nil)
)

// FindByKey 按（租户+对象+范围+版本）取回交接判断。否定结果只回 false。读回经
// RehydrateTransportHandover 复验逐格完备性与版本链，坏行在这里暴露。
func (repository *TransportHandovers) FindByKey(
	ctx context.Context,
	key ports.TransportHandoverKey,
) (ports.TransportHandoverRecord, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover: %w", err)
	}

	var releasedBy, receivedBy, verdictName, digest string
	var releasing, receiving, rule, basis, corrects *string
	var releasingNode, receivingNode, onwardNode, gateReading *string
	var declaredSegment, declaredPlanned, declaredAction *string
	var gateReadingDetail []byte
	var correctedAt *time.Time
	var judgedAt, recordedAt time.Time
	err = querier.QueryRow(ctx,
		`SELECT released_by, received_by, verdict,
		        releasing_evidence, receiving_evidence, rule_ref, basis_ref,
		        corrects_version, corrected_at, judged_at, content_digest, recorded_at,
		        releasing_node, receiving_node, onward_node, gate_reading, gate_reading_detail,
		        declared_segment, declared_planned_segment, declared_segment_service_action
		   FROM transport_fulfillment.transport_handover
		  WHERE tenant_id = $1
		    AND object_ref = $2
		    AND scope_ref = $3
		    AND handover_version = $4`,
		key.TenantID.String(),
		key.Object.String(),
		key.Scope.String(),
		key.Version.String(),
	).Scan(&releasedBy, &receivedBy, &verdictName,
		&releasing, &receiving, &rule, &basis,
		&corrects, &correctedAt, &judgedAt, &digest, &recordedAt,
		&releasingNode, &receivingNode, &onwardNode, &gateReading, &gateReadingDetail,
		&declaredSegment, &declaredPlanned, &declaredAction)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.TransportHandoverRecord{}, false, nil
	}
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover: %w", err)
	}

	handover, err := rebuildHandover(key, handoverRow{
		releasedBy:    releasedBy,
		receivedBy:    receivedBy,
		verdictName:   verdictName,
		releasing:     releasing,
		receiving:     receiving,
		rule:          rule,
		basis:         basis,
		corrects:      corrects,
		correctedAt:   correctedAt,
		judgedAt:      judgedAt,
		releasingNode: releasingNode,
		receivingNode: receivingNode,
		onwardNode:    onwardNode,
		gateReading:   gateReading,
		gateDetail:    gateReadingDetail,
	})
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover: %w", err)
	}
	return ports.TransportHandoverRecord{
		Key:                key,
		ContentDigest:      digest,
		Handover:           handover,
		RecordedAt:         recordedAt.UTC(),
		SegmentDeclaration: segmentDeclarationFrom(declaredSegment, declaredPlanned, declaredAction),
	}, true, nil
}

// FindSuccessor 按前版的键交回回指它的那一版（票 tf-face-algebra/07）。部分唯一索引 transport_handover_corrects_once
// 保证至多一行；Save 撞上它时按新键读回是空的，编排靠这里找到先到的那一次。
func (repository *TransportHandovers) FindSuccessor(
	ctx context.Context,
	predecessor ports.TransportHandoverKey,
) (ports.TransportHandoverRecord, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover successor: %w", err)
	}

	var versionRaw, releasedBy, receivedBy, verdictName, digest string
	var releasing, receiving, rule, basis, corrects *string
	var releasingNode, receivingNode, onwardNode, gateReading *string
	var declaredSegment, declaredPlanned, declaredAction *string
	var gateReadingDetail []byte
	var correctedAt *time.Time
	var judgedAt, recordedAt time.Time
	err = querier.QueryRow(ctx,
		`SELECT handover_version, released_by, received_by, verdict,
		        releasing_evidence, receiving_evidence, rule_ref, basis_ref,
		        corrects_version, corrected_at, judged_at, content_digest, recorded_at,
		        releasing_node, receiving_node, onward_node, gate_reading, gate_reading_detail,
		        declared_segment, declared_planned_segment, declared_segment_service_action
		   FROM transport_fulfillment.transport_handover
		  WHERE tenant_id = $1
		    AND object_ref = $2
		    AND scope_ref = $3
		    AND corrects_version = $4`,
		predecessor.TenantID.String(),
		predecessor.Object.String(),
		predecessor.Scope.String(),
		predecessor.Version.String(),
	).Scan(&versionRaw, &releasedBy, &receivedBy, &verdictName,
		&releasing, &receiving, &rule, &basis,
		&corrects, &correctedAt, &judgedAt, &digest, &recordedAt,
		&releasingNode, &receivingNode, &onwardNode, &gateReading, &gateReadingDetail,
		&declaredSegment, &declaredPlanned, &declaredAction)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.TransportHandoverRecord{}, false, nil
	}
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover successor: %w", err)
	}

	key := predecessor
	if key.Version, err = domain.NewHandoverResultVersion(versionRaw); err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover successor: %w", err)
	}
	handover, err := rebuildHandover(key, handoverRow{
		releasedBy:    releasedBy,
		receivedBy:    receivedBy,
		verdictName:   verdictName,
		releasing:     releasing,
		receiving:     receiving,
		rule:          rule,
		basis:         basis,
		corrects:      corrects,
		correctedAt:   correctedAt,
		judgedAt:      judgedAt,
		releasingNode: releasingNode,
		receivingNode: receivingNode,
		onwardNode:    onwardNode,
		gateReading:   gateReading,
		gateDetail:    gateReadingDetail,
	})
	if err != nil {
		return ports.TransportHandoverRecord{}, false, fmt.Errorf("find transport handover successor: %w", err)
	}
	return ports.TransportHandoverRecord{
		Key:                key,
		ContentDigest:      digest,
		Handover:           handover,
		RecordedAt:         recordedAt.UTC(),
		SegmentDeclaration: segmentDeclarationFrom(declaredSegment, declaredPlanned, declaredAction),
	}, true, nil
}

// ListByScope 交回一个交接范围内**全部已登记的版本**，供 domain.SummarizeHandovers 派生汇总
// （ports.HandoverScopeView）。
//
// 这里刻意不判「哪一版是当前有效的」——被更正的原版本照样入列。原行不删是 CONTEXT 的话，
// 而「后续更正通过新的判断版本使原结果失效或被替代」是领域的判断：SummarizeHandovers 自己按版本链折掉被替代的那一代。
// 在 SQL 里先筛一遍等于为同一条规则立第二个口径，领域改一次判据、这里那份会悄悄漂移
// ——与本票不在 SQL 里 COUNT 的理由是同一条。
//
// 空范围答空切片且不报错：「这个范围还没有交接」与「读不回来」的恢复动作不同。
func (repository *TransportHandovers) ListByScope(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	scope domain.HandoverScopeReference,
) ([]ports.TransportHandoverRecord, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list transport handovers by scope: %w", err)
	}

	visible, args := customers.Condition([]any{tenant.String(), scope.String()}, `(SELECT bool_and(COALESCE(`+
		customerscope.Object("inside.object_ref")+`, false))
		   FROM transport_fulfillment.transport_handover AS inside
		  WHERE inside.tenant_id = $1 AND inside.scope_ref = $2)`)
	rows, err := querier.Query(ctx,
		`SELECT object_ref, handover_version,
		        released_by, received_by, verdict,
		        releasing_evidence, receiving_evidence, rule_ref, basis_ref,
		        corrects_version, corrected_at, judged_at, content_digest, recorded_at,
		        releasing_node, receiving_node, onward_node, gate_reading, gate_reading_detail,
		        declared_segment, declared_planned_segment, declared_segment_service_action
		   FROM transport_fulfillment.transport_handover
		  WHERE tenant_id = $1
		    AND scope_ref = $2
		    AND `+visible+`
		  ORDER BY object_ref, judged_at, handover_version`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list transport handovers by scope: %w", err)
	}
	defer rows.Close()

	records := make([]ports.TransportHandoverRecord, 0)
	for rows.Next() {
		var objectRaw, versionRaw, releasedBy, receivedBy, verdictName, digest string
		var releasing, receiving, rule, basis, corrects *string
		var releasingNode, receivingNode, onwardNode, gateReading *string
		var declaredSegment, declaredPlanned, declaredAction *string
		var gateReadingDetail []byte
		var correctedAt *time.Time
		var judgedAt, recordedAt time.Time
		if err := rows.Scan(&objectRaw, &versionRaw, &releasedBy, &receivedBy, &verdictName,
			&releasing, &receiving, &rule, &basis,
			&corrects, &correctedAt, &judgedAt, &digest, &recordedAt,
			&releasingNode, &receivingNode, &onwardNode, &gateReading, &gateReadingDetail,
			&declaredSegment, &declaredPlanned, &declaredAction); err != nil {
			return nil, fmt.Errorf("list transport handovers by scope: %w", err)
		}

		key := ports.TransportHandoverKey{TenantID: tenant, Scope: scope}
		if key.Object, err = domain.NewCarriedObjectReference(objectRaw); err != nil {
			return nil, fmt.Errorf("list transport handovers by scope: %w", err)
		}
		if key.Version, err = domain.NewHandoverResultVersion(versionRaw); err != nil {
			return nil, fmt.Errorf("list transport handovers by scope: %w", err)
		}
		handover, err := rebuildHandover(key, handoverRow{
			releasedBy:    releasedBy,
			receivedBy:    receivedBy,
			verdictName:   verdictName,
			releasing:     releasing,
			receiving:     receiving,
			rule:          rule,
			basis:         basis,
			corrects:      corrects,
			correctedAt:   correctedAt,
			judgedAt:      judgedAt,
			releasingNode: releasingNode,
			receivingNode: receivingNode,
			onwardNode:    onwardNode,
			gateReading:   gateReading,
			gateDetail:    gateReadingDetail,
		})
		if err != nil {
			return nil, fmt.Errorf("list transport handovers by scope: %w", err)
		}
		records = append(records, ports.TransportHandoverRecord{
			Key:                key,
			ContentDigest:      digest,
			Handover:           handover,
			RecordedAt:         recordedAt.UTC(),
			SegmentDeclaration: segmentDeclarationFrom(declaredSegment, declaredPlanned, declaredAction),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list transport handovers by scope: %w", err)
	}
	return records, nil
}

// Save 落一个交接判断版本。撞主键或撞「前版已有后继」都答`已登记`（ADR-0031），编排据此读回赢家。
func (repository *TransportHandovers) Save(
	ctx context.Context,
	record ports.TransportHandoverRecord,
) (ports.HandoverSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.HandoverSaveOutcomeInvalid, fmt.Errorf("save transport handover: %w", err)
	}
	if err := assertHandoverKeyAgrees(record); err != nil {
		return ports.HandoverSaveOutcomeInvalid, fmt.Errorf("save transport handover: %w", err)
	}

	handover := record.Handover
	gateReading, gateReadingDetail, err := handoverGateReadingColumns(handover)
	if err != nil {
		return ports.HandoverSaveOutcomeInvalid, fmt.Errorf("save transport handover: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO transport_fulfillment.transport_handover
			(tenant_id, object_ref, scope_ref, handover_version,
			 released_by, received_by, verdict,
			 releasing_evidence, receiving_evidence, rule_ref, basis_ref,
			 corrects_version, corrected_at, judged_at, content_digest, recorded_at,
			 releasing_node, receiving_node, onward_node, gate_reading, gate_reading_detail,
			 declared_segment, declared_planned_segment, declared_segment_service_action)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
		 ON CONFLICT DO NOTHING`,
		record.Key.TenantID.String(),
		record.Key.Object.String(),
		record.Key.Scope.String(),
		record.Key.Version.String(),
		handover.ReleasedBy().String(),
		handover.ReceivedBy().String(),
		handover.Verdict().String(),
		optionalHandoverText(handover.ReleasingEvidence()),
		optionalHandoverText(handover.ReceivingEvidence()),
		optionalHandoverText(handover.Rule()),
		optionalHandoverText(handover.Basis()),
		optionalHandoverText(handover.Corrects()),
		optionalHandoverTime(handover.CorrectedAt()),
		handover.JudgedAt().UTC(),
		record.ContentDigest,
		record.RecordedAt.UTC(),
		optionalHandoverText(handover.ReleasingNode()),
		optionalHandoverText(handover.ReceivingNode()),
		optionalHandoverText(handover.OnwardNode()),
		gateReading,
		gateReadingDetail,
		optionalDeclared(record.SegmentDeclaration.Segment),
		optionalDeclared(record.SegmentDeclaration.PlannedSegment),
		optionalDeclared(record.SegmentDeclaration.ServiceAction),
	)
	if err != nil {
		return ports.HandoverSaveOutcomeInvalid, fmt.Errorf("save transport handover: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.HandoverAlreadyRegistered, nil
	}
	return ports.HandoverSaved, nil
}

// handoverRow 收拢一行的可空列，只为让 FindByKey 的重建调用不长成十四个位置参数
// ——位置一多，两个相邻的 *string 调换了顺序编译器不会说话。
type handoverRow struct {
	releasedBy  string
	receivedBy  string
	verdictName string
	releasing   *string
	receiving   *string
	rule        *string
	basis       *string
	corrects    *string
	correctedAt *time.Time
	judgedAt    time.Time
	// 三格节点声明：迁移 0039 之前登下的行三格都是 NULL，读回即「没有声明」，与此后不声明节点的首登同形。
	releasingNode *string
	receivingNode *string
	onwardNode    *string
	// 交出门禁读数两列：只有`已交接`有，迁移 0041 之前登下的`已交接`回填为未决「登记于门禁读数之前」。
	gateReading *string
	gateDetail  []byte
}

func rebuildHandover(
	key ports.TransportHandoverKey,
	row handoverRow,
) (domain.TransportHandover, error) {
	verdict, err := handoverVerdictFrom(row.verdictName)
	if err != nil {
		return domain.TransportHandover{}, err
	}
	spec := domain.RehydrateTransportHandoverSpec{
		TenantID: key.TenantID,
		Object:   key.Object,
		Scope:    key.Scope,
		Version:  key.Version,
		Verdict:  verdict,
		JudgedAt: row.judgedAt,
	}
	if spec.ReleasedBy, err = domain.NewHandoverPartyReference(row.releasedBy); err != nil {
		return domain.TransportHandover{}, err
	}
	if spec.ReceivedBy, err = domain.NewHandoverPartyReference(row.receivedBy); err != nil {
		return domain.TransportHandover{}, err
	}
	if row.releasing != nil {
		if spec.ReleasingEvidence, err = domain.NewHandoverEvidenceReference(*row.releasing); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if row.receiving != nil {
		if spec.ReceivingEvidence, err = domain.NewHandoverEvidenceReference(*row.receiving); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if row.rule != nil {
		if spec.Rule, err = domain.NewHandoverRuleReference(*row.rule); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if row.basis != nil {
		if spec.Basis, err = domain.NewHandoverBasisReference(*row.basis); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if row.corrects != nil {
		if spec.Corrects, err = domain.NewHandoverResultVersion(*row.corrects); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if row.correctedAt != nil {
		spec.CorrectedAt = *row.correctedAt
	}
	for _, column := range []struct {
		raw  *string
		node *domain.NetworkNodeReference
	}{
		{row.releasingNode, &spec.Nodes.Releasing},
		{row.receivingNode, &spec.Nodes.Receiving},
		{row.onwardNode, &spec.Nodes.Onward},
	} {
		if column.raw == nil {
			continue
		}
		if *column.node, err = domain.NewNetworkNodeReference(*column.raw); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if spec.GateReading, err = handoverGateReadingFrom(row.gateReading, row.gateDetail); err != nil {
		return domain.TransportHandover{}, err
	}
	return domain.RehydrateTransportHandover(spec)
}

func assertHandoverKeyAgrees(record ports.TransportHandoverRecord) error {
	handover := record.Handover
	if handover.TenantID() != record.Key.TenantID ||
		handover.Object() != record.Key.Object ||
		handover.Scope() != record.Key.Scope ||
		handover.Version() != record.Key.Version {
		return errors.New("record key disagrees with the handover's own identity")
	}
	return nil
}

// optionalHandoverText 把领域那套 (值, 在场) 折成可空列。缺席写 NULL 而不是空串：
// 库里的逐格完备性 CHECK 用 IS NULL 分形态，空串会绕过它。
func optionalHandoverText[T interface{ String() string }](value T, present bool) *string {
	if !present {
		return nil
	}
	raw := value.String()
	return &raw
}

// optionalDeclared 把段声明的一格折成可空列：空白即没有声明，写 NULL，与库面「不得空白」那条 CHECK 同一个判据（迁移 0053）。
// 非空的原样写，不修剪——进段那道门拿到的要与首登那一刻的命令逐字相同。
func optionalDeclared(raw string) *string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	return &raw
}

// segmentDeclarationFrom 把三列读回段声明；NULL 读作没有声明。迁移 0053 之前登下的行三列都是 NULL。
func segmentDeclarationFrom(segment, planned, action *string) ports.HandoverSegmentDeclaration {
	declared := func(column *string) string {
		if column == nil {
			return ""
		}
		return *column
	}
	return ports.HandoverSegmentDeclaration{
		Segment:        declared(segment),
		PlannedSegment: declared(planned),
		ServiceAction:  declared(action),
	}
}

func optionalHandoverTime(value time.Time, present bool) *time.Time {
	if !present {
		return nil
	}
	utc := value.UTC()
	return &utc
}

func handoverVerdictFrom(raw string) (domain.HandoverVerdict, error) {
	switch raw {
	case domain.ObjectHandedOver.String():
		return domain.ObjectHandedOver, nil
	case domain.HandoverRefused.String():
		return domain.HandoverRefused, nil
	case domain.HandoverPendingConfirmation.String():
		return domain.HandoverPendingConfirmation, nil
	default:
		return 0, fmt.Errorf("unknown handover verdict %q", raw)
	}
}
