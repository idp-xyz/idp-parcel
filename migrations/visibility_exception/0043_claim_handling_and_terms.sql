-- 索赔受理之后各步的落库：责任结论的版本、办理记录，以及租户自己的索赔类型与索赔材料目录。
--
-- 一、责任结论带版本。交给结算的意图按版本认：复核换了结论要让结算看到新的一版，重放同一版不重复交付；只按索赔项认，复核后的
-- 那一份会被当成重放丢掉。存量行按有没有前版推出来：有前版即第 2 版（复核至多留一个前版，这一列之前也没有生产入口能复核）。

ALTER TABLE visibility_exception.claim_item
    ADD COLUMN conclusion_version integer;

UPDATE visibility_exception.claim_item
   SET conclusion_version = CASE WHEN prior_conclusion IS NULL THEN 1 ELSE 2 END
 WHERE conclusion IS NOT NULL;

ALTER TABLE visibility_exception.claim_item
    ADD CONSTRAINT claim_item_conclusion_version_shape
        CHECK (
            (conclusion IS NULL AND conclusion_version IS NULL)
            OR (conclusion IS NOT NULL AND conclusion_version >= 1
                AND (prior_conclusion IS NOT NULL) = (conclusion_version > 1))
        );

-- 二、索赔办理记录：谁、什么时候、办了哪一步、凭什么。索赔行只留当前状态，代录、核资格、裁定、延期、结论、复核、撤回的经过在这里，
-- 只增不改（没有 UPDATE 与 DELETE 路径）。各格只在归它的那一步在场，与领域 NewClaimHandlingRecord 同一组判据。
-- 指向索赔行的外键：经过离不开它说的那一项。

CREATE TABLE visibility_exception.claim_handling_record (
    tenant_id    text        NOT NULL,
    batch_ref    text        NOT NULL,
    item_id      text        NOT NULL,
    seq          bigint      GENERATED ALWAYS AS IDENTITY,

    action       text        NOT NULL,
    note         text,
    screen       text,
    checks       jsonb,
    ruling       text,
    against      jsonb,
    conclusion   text,
    deadline     timestamptz,
    rule_version text,
    recorded_by  text        NOT NULL,
    recorded_at  timestamptz NOT NULL,

    CONSTRAINT claim_handling_record_pkey PRIMARY KEY (tenant_id, batch_ref, item_id, seq),

    CONSTRAINT claim_handling_record_claim_fkey
        FOREIGN KEY (tenant_id, batch_ref, item_id)
        REFERENCES visibility_exception.claim_item (tenant_id, batch_ref, item_id)
        ON DELETE RESTRICT,

    CONSTRAINT claim_handling_record_action_decided
        CHECK (action IN ('RECORDED_ON_BEHALF', 'ELIGIBILITY_SCREENED', 'DIMENSION_RULED', 'SUPPLEMENT_EXTENDED',
                          'LIABILITY_CONCLUDED', 'LIABILITY_REVIEWED', 'WITHDRAWN_ON_BEHALF')),

    CONSTRAINT claim_handling_record_not_blank
        CHECK (btrim(recorded_by) <> '' AND (note IS NULL OR btrim(note) <> '')),

    CONSTRAINT claim_handling_record_shape
        CHECK (
            (note IS NULL) = (action = 'ELIGIBILITY_SCREENED')
            AND (screen IS NOT NULL) = (action = 'ELIGIBILITY_SCREENED')
            AND (checks IS NOT NULL) = (action = 'ELIGIBILITY_SCREENED')
            AND (ruling IS NOT NULL) = (action = 'DIMENSION_RULED')
            AND (conclusion IS NOT NULL) = (action IN ('LIABILITY_CONCLUDED', 'LIABILITY_REVIEWED'))
            AND (deadline IS NOT NULL) = (action IN ('SUPPLEMENT_EXTENDED', 'LIABILITY_CONCLUDED'))
            AND (rule_version IS NULL OR action = 'LIABILITY_CONCLUDED')
        ),

    CONSTRAINT claim_handling_record_screen_decided
        CHECK (screen IS NULL OR screen IN ('ELIGIBLE', 'INELIGIBLE', 'AWAITING_SUPPLEMENT')),

    CONSTRAINT claim_handling_record_ruling_decided
        CHECK (ruling IS NULL OR ruling IN ('WITHIN_DEADLINE', 'AFTER_DEADLINE', 'NOT_DUPLICATE', 'DUPLICATE',
                                            'MATERIALS_SUFFICIENT', 'MATERIALS_NOT_SUPPLIED', 'APPLICANT_VERIFIED')),

    -- 裁定重复关系的那一笔必写明当时看到的是哪几项：后来再冒出来的不在它之内。
    CONSTRAINT claim_handling_record_against_shape
        CHECK ((against IS NOT NULL) = (ruling IS NOT NULL AND ruling IN ('NOT_DUPLICATE', 'DUPLICATE'))),

    CONSTRAINT claim_handling_record_conclusion_decided
        CHECK (conclusion IS NULL OR conclusion IN ('FULLY_ESTABLISHED', 'PARTIALLY_ESTABLISHED', 'NOT_ESTABLISHED',
                                                    'UNDETERMINABLE'))
);

-- 三、租户自己的索赔类型与索赔材料目录：代码由系统生成，人只写名称；服务规则、可索赔范围、登记索赔与收材料都从同一本目录里选，
-- 同一个东西不会在两处写成两个字。产品自带的几种不在这本册里。改名只换给人看的叫法，引用它的规则与索赔一格不动。

CREATE TABLE visibility_exception.claim_term (
    tenant_id     text        NOT NULL,
    term_kind     text        NOT NULL,
    term_ref      text        NOT NULL,
    name          text        NOT NULL,
    registered_at timestamptz NOT NULL,

    CONSTRAINT claim_term_pkey PRIMARY KEY (tenant_id, term_kind, term_ref),
    -- 同一类里两个同名的，人分不出该选哪一个。
    CONSTRAINT claim_term_name_unique UNIQUE (tenant_id, term_kind, name),
    CONSTRAINT claim_term_kind_decided CHECK (term_kind IN ('CLAIM_KIND', 'CLAIM_MATERIAL')),
    CONSTRAINT claim_term_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(term_ref) <> '' AND btrim(name) <> '')
);
