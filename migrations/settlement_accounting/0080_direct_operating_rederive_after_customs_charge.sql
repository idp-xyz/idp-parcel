-- 直接成本的判据又变了两处：已全部放行、报关费还说不清的包裹，原先静默把报关费当零，现在答成本不全并点名那一批；人工登记的预期成本
-- 还没审出应付的，已确认口径原先当它不存在，现在答还有成本没审。库里已存的答案照旧判据派生，随这一版给每一户存有直接成本答案的
-- 租户记一份整户重算请求，由派发进程分批重算；冲突时重置回起点，写法与理由同 0078。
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
