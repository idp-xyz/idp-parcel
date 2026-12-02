-- 已受理委托下一件包裹取消时放掉它的份额（dox/contexts/settlement-accounting.md「接受前财务控制」）：冻结与信用暴露各加
-- 「按份额放掉的金额」与「最近一次放的时刻」两列，转出册加一格说这一份是转出的还是放掉的。
--
-- 放掉的与转出的分两列记：转出的成了正式扣费，放掉的回到可用余额（或让出额度），合成一个数就答不出这笔占用到底收走了多少。
-- 占着的金额 = amount_minor - converted_minor - share_released_minor（仅 status 为占着时），求和仍由账本当场做。
--
-- 各份都离开了占用时的状态：有过转出的是 4=CONVERTED；一分没转出、全是按份额放掉的是 2=RELEASED，released_at 取最后
-- 那一次放的时刻。整笔释放（委托没受理成）照旧是 2，放的是当时还占着的余额。

ALTER TABLE settlement_accounting.funds_freeze
    ADD COLUMN share_released_minor bigint      NOT NULL DEFAULT 0,
    ADD COLUMN share_released_at    timestamptz,
    DROP CONSTRAINT funds_freeze_conversion_coherent,
    DROP CONSTRAINT funds_freeze_status_coherent,
    ADD CONSTRAINT funds_freeze_conversion_coherent
        CHECK (
            converted_minor >= 0
            AND share_released_minor >= 0
            AND converted_minor + share_released_minor <= amount_minor
            AND ((converted_minor = 0) = (converted_at IS NULL))
            AND (converted_at IS NULL OR converted_at >= frozen_at)
            AND ((share_released_minor = 0) = (share_released_at IS NULL))
            AND (share_released_at IS NULL OR share_released_at >= frozen_at)
        ),
    ADD CONSTRAINT funds_freeze_status_coherent
        CHECK (
            (status = 1 AND released_at IS NULL AND converted_minor + share_released_minor < amount_minor)
            OR (status = 2 AND released_at IS NOT NULL AND released_at >= frozen_at AND converted_minor < amount_minor)
            OR (status = 4 AND released_at IS NULL AND converted_minor > 0
                AND converted_minor + share_released_minor = amount_minor)
        );

ALTER TABLE settlement_accounting.credit_exposure
    ADD COLUMN share_released_minor bigint      NOT NULL DEFAULT 0,
    ADD COLUMN share_released_at    timestamptz,
    DROP CONSTRAINT credit_exposure_conversion_coherent,
    DROP CONSTRAINT credit_exposure_status_coherent,
    ADD CONSTRAINT credit_exposure_conversion_coherent
        CHECK (
            converted_minor >= 0
            AND share_released_minor >= 0
            AND converted_minor + share_released_minor <= amount_minor
            AND ((converted_minor = 0) = (converted_at IS NULL))
            AND (converted_at IS NULL OR converted_at >= exposed_at)
            AND ((share_released_minor = 0) = (share_released_at IS NULL))
            AND (share_released_at IS NULL OR share_released_at >= exposed_at)
        ),
    ADD CONSTRAINT credit_exposure_status_coherent
        CHECK (
            (status = 1 AND released_at IS NULL AND converted_minor + share_released_minor < amount_minor)
            OR (status = 2 AND released_at IS NOT NULL AND released_at >= exposed_at AND converted_minor < amount_minor)
            OR (status = 4 AND released_at IS NULL AND converted_minor > 0
                AND converted_minor + share_released_minor = amount_minor)
        );

-- 转出册的一行原先只有一种去向：这件包裹的份额转成了正式扣费。现在另有一种：这件包裹取消了，份额放掉了。键不变——
-- 一件包裹在一笔占用里的份额只离开一次，先到者为准：放掉之后取消被认定不成立、包裹照常计费时，份额已经不在占用里，
-- 费用照常完整入账，不再从占用里转。
ALTER TABLE settlement_accounting.pre_acceptance_control_conversion
    ADD COLUMN disposition   text NOT NULL DEFAULT 'CONVERTED',
    ADD COLUMN release_basis text,
    ALTER COLUMN charge_id DROP NOT NULL,
    DROP CONSTRAINT pre_acceptance_control_conversion_text_present,
    ADD CONSTRAINT pre_acceptance_control_conversion_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(legal_entity) <> ''
            AND btrim(account_id) <> ''
            AND btrim(currency) <> ''
            AND btrim(control_request_id) <> ''
            AND btrim(parcel_id) <> ''
        ),
    ADD CONSTRAINT pre_acceptance_control_conversion_disposition_closed
        CHECK (disposition IN ('CONVERTED', 'RELEASED')),
    -- 转出的记是哪一笔已确认费用把它转出的，放掉的记是凭哪一份取消放的；两格各属一种去向，不混填。
    ADD CONSTRAINT pre_acceptance_control_conversion_basis_coherent
        CHECK (
            (disposition = 'CONVERTED' AND charge_id IS NOT NULL AND btrim(charge_id) <> '' AND release_basis IS NULL)
            OR (disposition = 'RELEASED' AND charge_id IS NULL AND release_basis IS NOT NULL AND btrim(release_basis) <> '')
        );
