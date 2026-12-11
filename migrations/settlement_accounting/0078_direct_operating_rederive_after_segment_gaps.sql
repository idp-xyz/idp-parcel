-- 0077 改了直接成本的判据：网络服务包裹走过的段没采用运输委托、没关段或实际履约发生项还挂着未形成，原先静默算零成本，
-- 现在答成本不全并点名那几段。库里已存的答案是照旧判据派生的，而整户重算只在登换算、分摊规则或分法时才记请求，段的请求
-- 只在段此后再变时才记——不重算，旧答案会一直留着。所以随这一版给每一户存有直接成本答案的租户记一份整户重算请求，由派发
-- 进程照 0076 的游标分批重算。
--
-- 这不是给租户种配置：一行也不凭空造，只按库里已有的答案排活。「存有答案」是 operating_result 里账期词为 DIRECT 的毛利行
-- （按包裹的直接成本结果，见 directOperatingPeriod），或 direct_operating_disposition 里答不出毛利的那一行；两样都没有的户
-- 不记。已有请求的户照登记口那条冲突规则重置回起点、从头重来（见 DirectOperatingRederives 的 RequestDirectOperatingRederive），不排第二份。

INSERT INTO settlement_accounting.direct_operating_rederive_request (tenant_id, requested_at, state, phase)
SELECT answered.tenant_id, now(), 'PENDING', 'PARCELS'
  FROM (
        SELECT tenant_id FROM settlement_accounting.operating_result WHERE period_ref = 'DIRECT'
        UNION
        SELECT tenant_id FROM settlement_accounting.direct_operating_disposition
       ) AS answered
ON CONFLICT (tenant_id) DO UPDATE
   SET requested_at = EXCLUDED.requested_at, state = 'PENDING', phase = 'PARCELS',
       after_parcel = NULL, after_occurrence = NULL, after_occurrence_version = NULL,
       rederived = 0, finished_at = NULL;
