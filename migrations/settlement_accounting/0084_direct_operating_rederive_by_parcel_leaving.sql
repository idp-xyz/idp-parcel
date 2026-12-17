-- 直接成本看段的那一步改成按件判：网络服务包裹走过的段，原先要等整段关了才算到齐，现在看这一件离没离段、它的运费有没有确定的答复
-- （形成了、协议不计费、运营判失效），自营的段这一件离了就算。库里已存的答案照旧判据派生，随这一版给每一户存有直接成本答案的租户记
-- 一份整户重算请求，由派发进程分批重算；冲突时重置回起点，写法与理由同 0078。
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
