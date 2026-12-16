-- 谁报关，以及报关行因放行可以收的那笔钱。
--
-- 报关行的协议、价卡与收费约定都登得上，却没有一处记着「这一票是哪家报的」，放行之后也没有东西告诉结算「这家可以收钱了」：报关费
-- 于是没有预期成本，报关行的账单来了没有可对的。三张表补这一段：谁报关（按序号追加的陈述）、报关收费发生项（与运输履约的运输
-- 收费发生项同一种形状，各版与成员）、最近一次判断（给人看为什么有、为什么没有）。

CREATE TABLE customs_compliance.declaration_handling (
    tenant_id     text        NOT NULL,
    unit_id       text        NOT NULL,
    sequence      integer     NOT NULL,

    kind          text        NOT NULL,
    -- 供应商协议对象标识，不带版本：报关费按放行那一刻在用的那一版算。
    agreement_ref text,
    reason        text        NOT NULL DEFAULT '',
    -- 写下的操作者（发行方#sub）。
    stated_by     text        NOT NULL,
    stated_at     timestamptz NOT NULL,

    CONSTRAINT declaration_handling_pkey
        PRIMARY KEY (tenant_id, unit_id, sequence),
    CONSTRAINT declaration_handling_unit_exists
        FOREIGN KEY (tenant_id, unit_id)
        REFERENCES customs_compliance.declaration_unit (tenant_id, unit_id),
    CONSTRAINT declaration_handling_sequence_positive
        CHECK (sequence >= 1),
    CONSTRAINT declaration_handling_kind_closed
        CHECK (kind IN ('OWN', 'ENTRUSTED')),
    -- 委托必带协议、自己报必不带：委托而没有协议，报关费无从取价；自己报带着协议，读的人分不清哪一格算数。
    CONSTRAINT declaration_handling_agreement_iff_entrusted
        CHECK ((kind = 'ENTRUSTED') = (agreement_ref IS NOT NULL)),
    CONSTRAINT declaration_handling_not_blank
        CHECK (btrim(stated_by) <> '' AND (agreement_ref IS NULL OR btrim(agreement_ref) <> '')),
    -- 改写要有原因；第一条没有可改的，不要求。
    CONSTRAINT declaration_handling_restated_with_reason
        CHECK (sequence = 1 OR btrim(reason) <> '')
);

-- 报关收费发生项。列名与 transport_fulfillment.transport_charge_occurrence 取同一套：结算按引用与版本读发生项的范围、依据与
-- 成员时，两处是同一种东西的两个来源。
CREATE TABLE customs_compliance.customs_charge_occurrence (
    tenant_id        text        NOT NULL,
    occurrence_ref   text        NOT NULL,
    validity_version text        NOT NULL,

    -- 申报单元即主要业务范围。
    scope_ref        text        NOT NULL,
    -- 放行结果的来源标识即事实依据。
    fact_basis       text        NOT NULL,
    occurred_at      timestamptz NOT NULL,
    reason           text        NOT NULL,
    quantity_form    text        NOT NULL,
    legal_entity_ref text        NOT NULL,
    provider_ref     text        NOT NULL,
    agreement_ref    text        NOT NULL,

    corrects_version text,
    revision_kind    text,
    revision_basis   text,
    revised_at       timestamptz,

    recorded_at      timestamptz NOT NULL,

    CONSTRAINT customs_charge_occurrence_pkey
        PRIMARY KEY (tenant_id, occurrence_ref, validity_version),
    CONSTRAINT customs_charge_occurrence_unit_exists
        FOREIGN KEY (tenant_id, scope_ref)
        REFERENCES customs_compliance.declaration_unit (tenant_id, unit_id),
    CONSTRAINT customs_charge_occurrence_release_exists
        FOREIGN KEY (tenant_id, fact_basis)
        REFERENCES customs_compliance.release_outcome (tenant_id, source_id),
    CONSTRAINT customs_charge_occurrence_not_blank
        CHECK (
            btrim(occurrence_ref) <> '' AND btrim(validity_version) <> ''
            AND btrim(legal_entity_ref) <> '' AND btrim(provider_ref) <> '' AND btrim(agreement_ref) <> ''
        ),
    CONSTRAINT customs_charge_occurrence_reason_closed
        CHECK (reason IN ('CUSTOMS_CLEARANCE')),
    CONSTRAINT customs_charge_occurrence_form_closed
        CHECK (quantity_form IN ('PER_DECLARATION', 'PER_PIECE')),
    -- 修订四件同在或同缺。
    CONSTRAINT customs_charge_occurrence_revision_coupled
        CHECK (
            (corrects_version IS NULL AND revision_kind IS NULL AND revision_basis IS NULL AND revised_at IS NULL)
            OR (corrects_version IS NOT NULL AND revision_kind IS NOT NULL AND btrim(revision_basis) <> '' AND revised_at IS NOT NULL)
        ),
    CONSTRAINT customs_charge_occurrence_revision_kind_closed
        CHECK (revision_kind IS NULL OR revision_kind IN ('INVALIDATED', 'SUPERSEDED')),
    CONSTRAINT customs_charge_occurrence_revision_not_self
        CHECK (corrects_version IS NULL OR corrects_version <> validity_version)
);

-- 一版至多被修订一次：链分叉了就说不清哪一版是当前。
CREATE UNIQUE INDEX customs_charge_occurrence_one_successor
    ON customs_compliance.customs_charge_occurrence (tenant_id, occurrence_ref, corrects_version)
    WHERE corrects_version IS NOT NULL;

CREATE INDEX customs_charge_occurrence_by_unit
    ON customs_compliance.customs_charge_occurrence (tenant_id, scope_ref);

CREATE TABLE customs_compliance.customs_charge_occurrence_member (
    tenant_id        text NOT NULL,
    occurrence_ref   text NOT NULL,
    validity_version text NOT NULL,
    object_ref       text NOT NULL,

    CONSTRAINT customs_charge_occurrence_member_pkey
        PRIMARY KEY (tenant_id, occurrence_ref, validity_version, object_ref),
    CONSTRAINT customs_charge_occurrence_member_parent_fkey
        FOREIGN KEY (tenant_id, occurrence_ref, validity_version)
        REFERENCES customs_compliance.customs_charge_occurrence (tenant_id, occurrence_ref, validity_version),
    CONSTRAINT customs_charge_occurrence_member_not_blank
        CHECK (btrim(object_ref) <> '')
);

-- 按包裹反查载有它的报关收费发生项：算一件包裹的直接成本时要问。
CREATE INDEX customs_charge_occurrence_member_by_object
    ON customs_compliance.customs_charge_occurrence_member (tenant_id, object_ref);

-- 最近一次判断，一个单元一行，重判即改写。它是答复不是事实：发生项才是成本的来源；结算另拿这一行判已放行的包裹报关费说清了没有。
CREATE TABLE customs_compliance.customs_charge_judgement (
    tenant_id     text        NOT NULL,
    unit_id       text        NOT NULL,
    standing      text        NOT NULL,
    agreement_ref text,
    release_ref   text,
    judged_at     timestamptz NOT NULL,

    CONSTRAINT customs_charge_judgement_pkey
        PRIMARY KEY (tenant_id, unit_id),
    CONSTRAINT customs_charge_judgement_unit_exists
        FOREIGN KEY (tenant_id, unit_id)
        REFERENCES customs_compliance.declaration_unit (tenant_id, unit_id),
    CONSTRAINT customs_charge_judgement_standing_closed
        CHECK (standing IN (
            'HANDLER_NOT_STATED', 'OWN_HANDLED', 'AWAITING_RELEASE', 'AGREEMENT_NOT_IN_FORCE', 'AGREEMENT_CONFLICTING',
            'CHARGE_NOT_DECLARED', 'NOT_CHARGED', 'CHARGE_FORMED'
        ))
);

-- 本表之前就已全部放行的单元没人判过：补一行「还没写由谁报关」，否则那几件包裹的毛利继续把报关费当零。放行取此刻算数的最早
-- 那一份，与 domain.FullReleaseAt 同一口径。
INSERT INTO customs_compliance.customs_charge_judgement (tenant_id, unit_id, standing, release_ref, judged_at)
SELECT DISTINCT ON (unit.tenant_id, unit.unit_id)
       unit.tenant_id, unit.unit_id, 'HANDLER_NOT_STATED', released.source_id, released.received_at
  FROM customs_compliance.declaration_unit AS unit
  JOIN customs_compliance.release_outcome AS released
    ON released.tenant_id = unit.tenant_id AND released.scope_ref = unit.unit_id AND released.kind = 'FULL'
  JOIN customs_compliance.external_result AS result
    ON result.tenant_id = released.tenant_id AND result.source_id = released.source_id AND NOT result.layer_conflict
 WHERE NOT EXISTS (SELECT 1 FROM customs_compliance.external_result AS correction
                    WHERE correction.tenant_id = result.tenant_id
                      AND correction.corrects_source_id = result.source_id
                      AND correction.correction_in_force)
 ORDER BY unit.tenant_id, unit.unit_id, (result.result ->> 'occurredAt')::timestamptz, released.source_id;
