-- 包裹收尾与终局失效。
--
-- 一、final_outcome 的责任结果加 PARCEL_LOST（货物丢失）。
--
-- 二、post_intake_disposition_completion：收寄后处置（退运、终止服务）办完时，运营照单据登记的那一笔——谁登的、凭哪份原件、哪天办完。
-- 终局本身在 final_outcome；这一张只记登记留痕，与终局同一事务落。更正（换原件或改时间）另落一行，按结果版本认。
--
-- 三、final_outcome_revocation：一版终局失效的记录（今天只有一个来路：运输撤销了它所依据的签收）。失效不删那一版，只把它翻下当前位，
-- 之后包裹没有当前终局，等下一份责任结果；一版至多失效一次。

ALTER TABLE parcel_shipment.final_outcome
    DROP CONSTRAINT final_outcome_kind_closed,
    ADD CONSTRAINT final_outcome_kind_closed
        CHECK (outcome_kind IN
            ('EFFECTIVE_DELIVERY', 'RETURN_COMPLETED',
             'SERVICE_TERMINATED', 'REGULATORY_DISPOSITION_EXECUTED',
             'LABEL_SERVICE_OUTCOME', 'LABEL_SERVICE_FAILURE', 'PARCEL_LOST'));

CREATE TABLE parcel_shipment.post_intake_disposition_completion (
    tenant_id        text        NOT NULL,
    parcel_id        text        NOT NULL,
    decision_version integer     NOT NULL,
    outcome_kind     text        NOT NULL,
    outcome_version  text        NOT NULL,
    evidence_ref     text        NOT NULL,
    occurred_at      timestamptz NOT NULL,
    registered_by    text        NOT NULL,
    registered_at    timestamptz NOT NULL,

    CONSTRAINT post_intake_disposition_completion_pkey
        PRIMARY KEY (tenant_id, parcel_id, outcome_kind, outcome_version),
    CONSTRAINT post_intake_disposition_completion_decision_fkey
        FOREIGN KEY (tenant_id, parcel_id, decision_version)
        REFERENCES parcel_shipment.post_intake_disposition_decision (tenant_id, parcel_id, version),
    CONSTRAINT post_intake_disposition_completion_final_fkey
        FOREIGN KEY (tenant_id, parcel_id, outcome_kind, outcome_version)
        REFERENCES parcel_shipment.final_outcome (tenant_id, parcel_id, outcome_kind, outcome_version),
    CONSTRAINT post_intake_disposition_completion_kind_closed
        CHECK (outcome_kind IN ('RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST')),
    CONSTRAINT post_intake_disposition_completion_filled
        CHECK (btrim(evidence_ref) <> '' AND btrim(registered_by) <> '')
);

CREATE TABLE parcel_shipment.final_outcome_revocation (
    tenant_id       text        NOT NULL,
    parcel_id       text        NOT NULL,
    outcome_kind    text        NOT NULL,
    outcome_version text        NOT NULL,
    final_version   text        NOT NULL,
    reason          text        NOT NULL,
    revoked_at      timestamptz NOT NULL,
    recorded_at     timestamptz NOT NULL,

    CONSTRAINT final_outcome_revocation_pkey
        PRIMARY KEY (tenant_id, parcel_id, outcome_kind, outcome_version),
    CONSTRAINT final_outcome_revocation_final_fkey
        FOREIGN KEY (tenant_id, parcel_id, outcome_kind, outcome_version)
        REFERENCES parcel_shipment.final_outcome (tenant_id, parcel_id, outcome_kind, outcome_version),
    CONSTRAINT final_outcome_revocation_filled
        CHECK (btrim(final_version) <> '' AND btrim(reason) <> '')
);
