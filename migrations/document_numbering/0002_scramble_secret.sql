-- 单据号的加扰密钥：租户在「设置 → 单据编号」页上生成，存在规则册旁边（用户 2026-12-03 定，取代原先由部署方在实例配置里
-- 给一份密钥文件的做法）。密钥驱动加扰流水的置换；用加扰流水的模板要先有它才登得上。
--
-- 一个租户至多一把：主键就是租户，第二次生成走 ON CONFLICT DO NOTHING，落不上。没有 UPDATE 与 DELETE 的入口——换密钥
-- 等于换了一张置换表，新号与旧密钥下已出的号落在同一段取值里，撞上的只能跳成空号。本迁移不种任何行：密钥是租户取值，
-- 产品不给默认。
--
-- secret 这一列没有任何读口交回；只有取号渲染时读它。长度下限与 docnumber.minScrambleSecretLength 同值，库里再守一道：
-- 短到能被穷举的密钥，加扰只剩形式。

CREATE TABLE document_numbering.scramble_secret (
    tenant_id     text        NOT NULL,
    secret        text        NOT NULL,
    registered_by text        NOT NULL,
    registered_at timestamptz NOT NULL,
    inserted_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT scramble_secret_pkey
        PRIMARY KEY (tenant_id),

    CONSTRAINT scramble_secret_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(registered_by) <> ''
        ),

    CONSTRAINT scramble_secret_long_enough
        CHECK (char_length(secret) >= 32)
);
