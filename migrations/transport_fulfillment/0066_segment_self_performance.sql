-- 本段由本公司自营：运营逐段声明一个实际履约段由租户自己的人与车完成，没有外部服务方，也就没有供应商成本可等。结算据它把这一段
-- 当作成本已齐——毛利是直接毛利，不含租户自营作业的成本。
--
-- 一行是一代声明：依据原话、谁声明的。与采用册同一种代次链：只插不改，解除另记一行；第二代起必须指名上一代，上一代必须已有解除，
-- 于是一段上的各代排成一条线，只有最后一代可能没有解除。声明与采用委托互斥，那是两张表之间的事，由编排在同一把段锁下判，库面
-- 不另设跨表约束。
CREATE TABLE transport_fulfillment.segment_self_performance (
    tenant_id           text        NOT NULL,
    segment_ref         text        NOT NULL,
    generation          integer     NOT NULL,
    previous_generation integer,

    basis               text        NOT NULL,
    declared_by         text        NOT NULL,
    content_digest      text        NOT NULL,
    recorded_at         timestamptz NOT NULL,
    inserted_at         timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT segment_self_performance_pkey
        PRIMARY KEY (tenant_id, segment_ref, generation),

    CONSTRAINT segment_self_performance_segment_fkey
        FOREIGN KEY (tenant_id, segment_ref)
        REFERENCES transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref),

    CONSTRAINT segment_self_performance_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(segment_ref) <> ''
            AND btrim(basis) <> ''
            AND btrim(declared_by) <> ''
            AND btrim(content_digest) <> ''
        ),

    CONSTRAINT segment_self_performance_generation_chained
        CHECK (
            (generation = 1 AND previous_generation IS NULL)
            OR (generation > 1 AND previous_generation = generation - 1)
        )
);

-- 一行是对一段的一代声明的一次解除：谁解的。自营之下不形成发生项，解除没有别的东西要跟着变。只插不改。
CREATE TABLE transport_fulfillment.segment_self_performance_withdrawal (
    tenant_id    text        NOT NULL,
    segment_ref  text        NOT NULL,
    generation   integer     NOT NULL,

    withdrawn_by text        NOT NULL,
    recorded_at  timestamptz NOT NULL,
    inserted_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT segment_self_performance_withdrawal_pkey
        PRIMARY KEY (tenant_id, segment_ref, generation),

    CONSTRAINT segment_self_performance_withdrawal_declaration_fkey
        FOREIGN KEY (tenant_id, segment_ref, generation)
        REFERENCES transport_fulfillment.segment_self_performance (tenant_id, segment_ref, generation),

    CONSTRAINT segment_self_performance_withdrawal_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(segment_ref) <> '' AND btrim(withdrawn_by) <> '')
);

ALTER TABLE transport_fulfillment.segment_self_performance
    ADD CONSTRAINT segment_self_performance_previous_withdrawn
        FOREIGN KEY (tenant_id, segment_ref, previous_generation)
        REFERENCES transport_fulfillment.segment_self_performance_withdrawal (tenant_id, segment_ref, generation);
