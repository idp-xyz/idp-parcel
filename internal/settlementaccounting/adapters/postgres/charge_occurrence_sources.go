package postgres

// 供应商预期成本指着的发生项登在两处：运输收费发生项在运输履约，报关收费发生项在关务。两处列同名同义，读发生项的查询都从这里取，
// 不各自拼一遍合并；哪一处登的不影响成本怎么分、怎么点名。

// chargeOccurrenceSource 是两处发生项各版的合并，用在 FROM 里要自己起别名。
const chargeOccurrenceSource = `(
    SELECT tenant_id, occurrence_ref, validity_version, scope_ref, fact_basis, occurred_at, reason,
           provider_ref, agreement_ref, legal_entity_ref, corrects_version, revision_kind
      FROM transport_fulfillment.transport_charge_occurrence
    UNION ALL
    SELECT tenant_id, occurrence_ref, validity_version, scope_ref, fact_basis, occurred_at, reason,
           provider_ref, agreement_ref, legal_entity_ref, corrects_version, revision_kind
      FROM customs_compliance.customs_charge_occurrence
)`

// chargeOccurrenceMemberSource 是两处成员的合并。
const chargeOccurrenceMemberSource = `(
    SELECT tenant_id, occurrence_ref, validity_version, object_ref
      FROM transport_fulfillment.transport_charge_occurrence_member
    UNION ALL
    SELECT tenant_id, occurrence_ref, validity_version, object_ref
      FROM customs_compliance.customs_charge_occurrence_member
)`
