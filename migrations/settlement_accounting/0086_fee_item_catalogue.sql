-- 费用项目目录：本公司的标准费用项目（charge code），编码加名称。各本参数册与费用都只记编码，名称在这里。
--
-- 按（租户、编码）排版次：编码登了就不变，改名追加一版，读的人取最新一版。只增不改——费用、对账单与经营核算上记的编码
-- 换个名字仍是那一项，改名不回写任何一行。
--
-- 目录建起来之前，编码散在各本参数册与已形成的费用里。这里把它们都收进目录作第一版，名称留空：名称是租户取值，迁移不代起，
-- 页面照编码显示、提示去起名。此后参数册只收目录里有的编码（登记用例核对），所以空名称只会出现在迁移收进来的第一版上。

CREATE TABLE settlement_accounting.fee_item (
    tenant_id     text        NOT NULL,
    fee_item      text        NOT NULL,
    revision      integer     NOT NULL,
    name          text,
    registered_at timestamptz NOT NULL,
    inserted_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT fee_item_pkey
        PRIMARY KEY (tenant_id, fee_item, revision),

    CONSTRAINT fee_item_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(fee_item) <> ''
            AND (name IS NULL OR btrim(name) <> '')
        ),

    CONSTRAINT fee_item_revision_positive
        CHECK (revision >= 1),

    CONSTRAINT fee_item_unnamed_only_first
        CHECK (name IS NOT NULL OR revision = 1)
);

-- 读的人只要每个编码的最新一版。
CREATE VIEW settlement_accounting.fee_item_current AS
SELECT DISTINCT ON (tenant_id, fee_item) tenant_id, fee_item, revision, name, registered_at, inserted_at
  FROM settlement_accounting.fee_item
 ORDER BY tenant_id, fee_item, revision DESC;

INSERT INTO settlement_accounting.fee_item (tenant_id, fee_item, revision, name, registered_at)
SELECT DISTINCT tenant_id, fee_item, 1, NULL::text, now()
  FROM (
        SELECT tenant_id, fee_item FROM settlement_accounting.fee_item_mapping
        UNION SELECT tenant_id, fee_item_ref FROM settlement_accounting.buy_evaluation_trigger WHERE fee_item_ref IS NOT NULL
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.charge_confirmation_condition
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.charge_attribution
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.allocation_fee_item_rule
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.supplier_cost_adjustment
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.customer_charge
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.supplier_expected_cost
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.evaluation_request WHERE fee_item IS NOT NULL
        UNION SELECT tenant_id, fee_item FROM settlement_accounting.charge_confirmation_basis
       ) AS referenced(tenant_id, fee_item)
 WHERE btrim(fee_item) <> '';
