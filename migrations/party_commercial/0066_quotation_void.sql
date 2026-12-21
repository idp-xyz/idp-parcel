-- 报价作废。只增不改，一条发出至多一条，记下就不恢复。
--
-- 发出记录与答复都只增不改，发错、重复发出或改价重报的那一条没有别的办法收回。作废另记一行，发出那一行原样留着；
-- 状态仍在读的时候派生。已经有答复的不能作废，已经作废的不能再记答复：两张表之间的这条互斥由写口锁住发出那一行来守。
--
-- 本迁移不回填，也不插默认行。

CREATE TABLE party_commercial.quotation_void (
    tenant_id     text        NOT NULL,
    quotation_id  text        NOT NULL,
    reason        text        NOT NULL,
    voided_by     text        NOT NULL,
    voided_at     timestamptz NOT NULL,

    CONSTRAINT quotation_void_pkey
        PRIMARY KEY (tenant_id, quotation_id),

    CONSTRAINT quotation_void_send_fkey
        FOREIGN KEY (tenant_id, quotation_id)
        REFERENCES party_commercial.quotation_send (tenant_id, quotation_id),

    CONSTRAINT quotation_void_reason_present
        CHECK (
            btrim(reason) <> ''
            AND reason = btrim(reason)
            AND reason !~ '[[:cntrl:]]'
        ),

    CONSTRAINT quotation_void_operator_present
        CHECK (
            btrim(voided_by) <> ''
            AND voided_by = btrim(voided_by)
        )
);
