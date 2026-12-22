-- 没有签收的终局怎么收费：租户按「费用项目 × 终局种类」登计收比例（万分比，零即不收，超过一万即另加），改比例追加一版。
-- 没登的停在未配置，费用保持预估。本迁移不种任何租户的行。

CREATE TABLE settlement_accounting.final_outcome_charge_rate (
    tenant_id    text        NOT NULL,
    fee_item     text        NOT NULL,
    outcome_kind text        NOT NULL,
    revision     integer     NOT NULL,
    rate_bps     integer     NOT NULL,
    basis        text        NOT NULL,
    recorded_at  timestamptz NOT NULL,

    CONSTRAINT final_outcome_charge_rate_pkey PRIMARY KEY (tenant_id, fee_item, outcome_kind, revision),
    CONSTRAINT final_outcome_charge_rate_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(fee_item) <> '' AND btrim(basis) <> ''),
    CONSTRAINT final_outcome_charge_rate_kind_closed
        CHECK (outcome_kind IN ('RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST', 'REGULATORY_DISPOSITION_EXECUTED')),
    CONSTRAINT final_outcome_charge_rate_bounds CHECK (revision >= 1 AND rate_bps BETWEEN 0 AND 100000)
);

-- 终局会失效（签收撤销）、也会换一份（重新派送、收尾更正）：一笔费用上先后到过的终局依据都留着，同一种至多一份在用。
ALTER TABLE settlement_accounting.charge_confirmation_basis ADD COLUMN withdrawn_at timestamptz;
ALTER TABLE settlement_accounting.charge_confirmation_basis DROP CONSTRAINT charge_confirmation_basis_pkey;
ALTER TABLE settlement_accounting.charge_confirmation_basis
    ADD CONSTRAINT charge_confirmation_basis_pkey PRIMARY KEY (tenant_id, charge_id, fee_item, basis_kind, basis_ref);
CREATE UNIQUE INDEX charge_confirmation_basis_in_force
    ON settlement_accounting.charge_confirmation_basis (tenant_id, charge_id, fee_item, basis_kind)
    WHERE withdrawn_at IS NULL;

-- 按终局计收是系统按登记的比例记的，指名据以结算的那份终局与比例；不引新评价，也不是商业让利。
ALTER TABLE settlement_accounting.charge_adjustment
    ADD COLUMN final_outcome_ref text,
    ADD COLUMN final_outcome_rate_bps integer;
ALTER TABLE settlement_accounting.charge_adjustment
    DROP CONSTRAINT charge_adjustment_kind_closed,
    DROP CONSTRAINT charge_adjustment_basis_slotted_by_kind;
ALTER TABLE settlement_accounting.charge_adjustment
    ADD CONSTRAINT charge_adjustment_kind_closed
        CHECK (kind IN ('PRICING_CORRECTION', 'COMMERCIAL_CONCESSION', 'FINAL_OUTCOME_RATE')),
    ADD CONSTRAINT charge_adjustment_basis_slotted_by_kind
        CHECK (
            (kind = 'PRICING_CORRECTION'
             AND evaluation_ref IS NOT NULL AND btrim(evaluation_ref) <> ''
             AND authorization_ref IS NULL AND final_outcome_ref IS NULL AND final_outcome_rate_bps IS NULL)
            OR (kind = 'COMMERCIAL_CONCESSION'
                AND authorization_ref IS NOT NULL AND btrim(authorization_ref) <> ''
                AND evaluation_ref IS NULL AND final_outcome_ref IS NULL AND final_outcome_rate_bps IS NULL)
            OR (kind = 'FINAL_OUTCOME_RATE'
                AND final_outcome_ref IS NOT NULL AND btrim(final_outcome_ref) <> ''
                AND final_outcome_rate_bps IS NOT NULL AND final_outcome_rate_bps >= 0
                AND evaluation_ref IS NULL AND authorization_ref IS NULL)
        );
