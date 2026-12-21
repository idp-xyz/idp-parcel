-- 人把一份没让动作过门的放行检查了结：货已经送到、退回或作废，那次动作再问多少遍也过不了，这一份就一直挂在卡关清单上。
--
-- 只追加：判断册的原行不改，了结也不改不删；一份判断至多了结一次，主键就是判断册的主键。了结不是放行：它只让清单不再列这一份，
-- 限制、门禁与放行三册都不动，答复或依据变了的新判断另有标识，照常进清单。

CREATE TABLE customs_compliance.action_admission_closure (
    tenant_id    text        NOT NULL,
    judgement_id text        NOT NULL,

    reason       text        NOT NULL,
    -- 了结的操作者（发行方#sub）。
    closed_by    text        NOT NULL,
    closed_at    timestamptz NOT NULL,

    CONSTRAINT action_admission_closure_pkey
        PRIMARY KEY (tenant_id, judgement_id),
    CONSTRAINT action_admission_closure_judgement_exists
        FOREIGN KEY (tenant_id, judgement_id)
        REFERENCES customs_compliance.action_admission_judgement (tenant_id, judgement_id),
    CONSTRAINT action_admission_closure_not_blank
        CHECK (btrim(reason) <> '' AND btrim(closed_by) <> '')
);
