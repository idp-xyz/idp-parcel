-- 整户重算按发生项找包裹时没装集运单元的展开，挂在单元上的发生项把单元本身当成一票去派生，留下一份「读不到服务产品形态」的
-- 答案，经营核算页上把单元列成了一票包裹。修好之后重算不再碰到单元，那份答案也就没有谁会去改掉它，只能在这里清。
-- 迁移不读别的上下文的表，认不出哪一份是单元的，所以把这一种答案整个删掉，再给这些户记一份整户重算：真包裹上同样的答案由重算
-- 写回来。先记请求再删，免得一户只存着这一种答案时请求落空。
INSERT INTO settlement_accounting.direct_operating_rederive_request (tenant_id, requested_at, state, phase)
SELECT DISTINCT tenant_id, now(), 'PENDING', 'PARCELS'
  FROM settlement_accounting.direct_operating_disposition
 WHERE reason = 'SERVICE_FORM_UNOBSERVED'
ON CONFLICT (tenant_id) DO UPDATE
   SET requested_at = EXCLUDED.requested_at, state = 'PENDING', phase = 'PARCELS',
       after_parcel = NULL, after_occurrence = NULL, after_occurrence_version = NULL,
       rederived = 0, finished_at = NULL;

DELETE FROM settlement_accounting.direct_operating_disposition
 WHERE reason = 'SERVICE_FORM_UNOBSERVED';
