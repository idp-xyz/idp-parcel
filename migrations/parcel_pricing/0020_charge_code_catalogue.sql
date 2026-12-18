-- 计价费用代码目录：价卡与仓储计费方案上每条费用行用的代码，代码加名称，只在这里定义。价卡、仓储计费方案与结算的费用项目映射
-- 都只收目录里有的代码（登记用例核对），不在各处另造。
--
-- 按（租户、代码）排版次：代码登了就不变，改名追加一版，读的人取最新一版。只增不改——卡与评价上记的代码换个名字仍是那一项，
-- 改名不回写任何一行。最低、最高收费两个码由引擎自己出，每个租户都算有，不必在这里登；登了只是起租户自己的名称。
--
-- 目录建起来之前，代码散在各张卡（已发布的与草稿）和仓储计费方案上。这里把它们都收进目录作第一版：随产品发布的标准代码带上
-- 产品的参考名称（就是此前各页一直显示的那个名字，租户可以照同一代码再登一版改掉），别的代码名称留空，页面照代码显示、提示去起名。
-- 此后各处只收目录里有的代码，所以空名称只会出现在迁移收进来的第一版上。

CREATE TABLE parcel_pricing.charge_code (
    tenant_id     text        NOT NULL,
    charge_code   text        NOT NULL,
    revision      integer     NOT NULL,
    name          text,
    registered_at timestamptz NOT NULL,
    inserted_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT charge_code_pkey
        PRIMARY KEY (tenant_id, charge_code, revision),

    CONSTRAINT charge_code_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(charge_code) <> ''
            AND (name IS NULL OR btrim(name) <> '')
        ),

    CONSTRAINT charge_code_revision_positive
        CHECK (revision >= 1),

    CONSTRAINT charge_code_unnamed_only_first
        CHECK (name IS NOT NULL OR revision = 1)
);

-- 读的人只要每个代码的最新一版。
CREATE VIEW parcel_pricing.charge_code_current AS
SELECT DISTINCT ON (tenant_id, charge_code) tenant_id, charge_code, revision, name, registered_at, inserted_at
  FROM parcel_pricing.charge_code
 ORDER BY tenant_id, charge_code, revision DESC;

WITH plans AS (
    SELECT tenant_id, snapshot -> 'plan' AS plan FROM parcel_pricing.price_card_version
    UNION ALL
    SELECT tenant_id, content_document -> 'plan' FROM parcel_pricing.price_card_draft WHERE content_document ? 'plan'
),
used AS (
    SELECT tenant_id, plan ->> 'baseChargeCode' AS code FROM plans
    UNION SELECT tenant_id, rule ->> 'code' FROM plans, jsonb_array_elements(COALESCE(plan -> 'rules', '[]'::jsonb)) rule
    UNION SELECT tenant_id, rule ->> 'code' FROM plans, jsonb_array_elements(COALESCE(plan -> 'surchargeRules', '[]'::jsonb)) rule
    UNION SELECT tenant_id, dependency ->> 'code' FROM plans, jsonb_array_elements(COALESCE(plan -> 'chargeDependencies', '[]'::jsonb)) dependency
    UNION SELECT tenant_id, listed FROM plans, jsonb_array_elements(COALESCE(plan -> 'chargeDependencies', '[]'::jsonb)) dependency,
          jsonb_array_elements_text(COALESCE(dependency -> 'includes', '[]'::jsonb)) listed
    UNION SELECT tenant_id, listed FROM plans, jsonb_array_elements(COALESCE(plan -> 'chargeDependencies', '[]'::jsonb)) dependency,
          jsonb_array_elements_text(COALESCE(dependency -> 'excludes', '[]'::jsonb)) listed
    -- 仓储计费方案的文档照领域结构原样落库，键名是字段名本身。
    UNION SELECT tenant_id, rule ->> 'Code' FROM parcel_pricing.warehouse_plan, jsonb_array_elements(COALESCE(document -> 'Rules', '[]'::jsonb)) rule
),
reference (code, name) AS (
    VALUES
        ('BASE_FREIGHT', '基础运费'),
        ('FUEL_SURCHARGE', '燃油附加费'),
        ('REMOTE_AREA_SURCHARGE', '偏远地区费'),
        ('REMOTE_AREA_EXTENDED_SURCHARGE', '偏远地区费（二档）'),
        ('OVERSIZE_SURCHARGE', '超尺寸费'),
        ('OVERWEIGHT_SURCHARGE', '超重费'),
        ('RESIDENTIAL_DELIVERY_SURCHARGE', '住宅派送费'),
        ('LINEHAUL_FREIGHT', '干线运费'),
        ('LAST_MILE_FREIGHT', '末端派送费'),
        ('CUSTOMS_CLEARANCE', '清关费'),
        ('RESIDENTIAL_SURCHARGE', '住宅附加费'),
        ('DELIVERY_AREA_SURCHARGE', '派送区域附加费')
)
INSERT INTO parcel_pricing.charge_code (tenant_id, charge_code, revision, name, registered_at)
SELECT used.tenant_id, used.code, 1, reference.name, now()
  FROM used
  LEFT JOIN reference ON reference.code = used.code
 WHERE used.code IS NOT NULL AND btrim(used.code) <> ''
   AND used.code NOT IN ('MINIMUM_CHARGE', 'MAXIMUM_CHARGE');
