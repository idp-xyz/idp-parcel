-- 作业范围的显示名。作业范围的身份是种类加引用（节点、场外或仓的编码），引用本身常常是一串号。
-- 场外作业范围没有网点那种版本名称，所以另立这一张表只登给人看的名字。
--
-- 这张表可以改、可以删，不照授予册「只增不改」办：名字不是授权的证据。没登名字的范围没有行，界面上照旧示引用。

CREATE TABLE access_identity.work_scope_name (
    tenant_id   text        NOT NULL,
    kind        text        NOT NULL,
    reference   text        NOT NULL,
    name        text        NOT NULL,
    recorded_by text        NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT work_scope_name_pkey PRIMARY KEY (tenant_id, kind, reference),
    CONSTRAINT work_scope_name_kind CHECK (kind IN ('NODE', 'OFFSITE', 'WAREHOUSE')),
    CONSTRAINT work_scope_name_not_blank CHECK (
        btrim(reference) <> '' AND btrim(name) <> '' AND btrim(recorded_by) <> ''
    ),
    CONSTRAINT work_scope_name_length CHECK (char_length(name) <= 60)
);
