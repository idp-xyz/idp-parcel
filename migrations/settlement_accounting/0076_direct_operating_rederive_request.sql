-- 直接成本毛利的重算请求：登了本位币换算、费用项目的分摊规则或分法之后，这一户的存量包裹要按新口径重算。登记口不再
-- 同笔重算整户（存量大时整笔超时、一处失败连登记一起回滚），只在这里记一行请求，由派发进程按包裹标识分批重算。
--
-- 一户一行：再登一次把同一行重置回起点、从头重来，不排第二份。phase 先走直接记在包裹上的金额（after_parcel 是上一批
-- 最后一件），再走有预期成本的发生项（after_occurrence / after_occurrence_version 是上一批最后一个），两段都走完记 DONE。
-- rederived 是本次请求已重算的件数，读口据它告诉人重算到哪了。不种任何租户的行。

CREATE TABLE settlement_accounting.direct_operating_rederive_request (
    tenant_id                text        NOT NULL,
    requested_at             timestamptz NOT NULL,
    state                    text        NOT NULL,
    phase                    text        NOT NULL,
    after_parcel             text,
    after_occurrence         text,
    after_occurrence_version text,
    rederived                integer     NOT NULL DEFAULT 0,
    finished_at              timestamptz,

    CONSTRAINT direct_operating_rederive_request_pkey
        PRIMARY KEY (tenant_id),
    CONSTRAINT direct_operating_rederive_request_state
        CHECK (state IN ('PENDING', 'DONE')),
    CONSTRAINT direct_operating_rederive_request_phase
        CHECK (phase IN ('PARCELS', 'OCCURRENCES')),
    CONSTRAINT direct_operating_rederive_request_occurrence_pair
        CHECK ((after_occurrence IS NULL) = (after_occurrence_version IS NULL)),
    CONSTRAINT direct_operating_rederive_request_finished
        CHECK ((state = 'DONE') = (finished_at IS NOT NULL)),
    CONSTRAINT direct_operating_rederive_request_counted
        CHECK (rederived >= 0 AND btrim(tenant_id) <> '')
);

-- 派发进程按请求先后认领还没走完的那几户。
CREATE INDEX direct_operating_rederive_request_pending
    ON settlement_accounting.direct_operating_rederive_request (requested_at, tenant_id)
    WHERE state = 'PENDING';
