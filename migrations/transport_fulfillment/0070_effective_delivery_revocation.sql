-- 签收可撤销：照错误的签收单登成了妥投、货其实没交到，运营照原件把这份签收撤销。
--
-- 撤销记在被撤销的那一版自己身上，不另立版本：它没有说出新的交付内容，只说原来那份不算数。只能撤销当前版；五格同在同缺。
-- 被撤销的行仍是该次尝试的当前版——同一次尝试不能再登一份签收，重新派送走新的派送尝试。

ALTER TABLE transport_fulfillment.effective_delivery
    ADD COLUMN revoked_at              timestamptz,
    ADD COLUMN revocation_reason       text,
    ADD COLUMN revocation_original_ref text,
    ADD COLUMN revoked_by              text,
    ADD COLUMN revocation_recorded_at  timestamptz,
    ADD CONSTRAINT effective_delivery_revocation_complete
        CHECK (num_nonnulls(revoked_at, revocation_reason, revocation_original_ref, revoked_by, revocation_recorded_at) IN (0, 5)),
    ADD CONSTRAINT effective_delivery_revocation_filled
        CHECK (btrim(revocation_reason) <> '' AND btrim(revocation_original_ref) <> '' AND btrim(revoked_by) <> ''),
    ADD CONSTRAINT effective_delivery_revocation_current
        CHECK (revoked_at IS NULL OR is_current);
