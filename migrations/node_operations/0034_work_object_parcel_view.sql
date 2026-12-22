-- 箱件与合包里是哪些包裹：节点作业发布给别的上下文读的只读视图。箱件取收寄时关联到的包裹；合包取装进过它的每个成员，移出的也算——
-- 按客户收窄时宁可少给看，不把装过别家货的合包给只看得见一家的人。成员认不出包裹的照登成员自己的引用，对不上任何包裹。

CREATE VIEW node_operations.work_object_parcel AS
SELECT reception.tenant_id,
       reception.intake ->> 'unit'        AS work_object,
       reception.intake ->> 'association' AS work_parcel
  FROM node_operations.reception AS reception
 WHERE reception.intake IS NOT NULL
   AND reception.intake ->> 'association' IS NOT NULL
UNION ALL
SELECT fact.tenant_id,
       fact.unit_id,
       COALESCE(reception.intake ->> 'association', fact.member_id)
  FROM node_operations.consolidation_fact AS fact
  LEFT JOIN node_operations.reception AS reception
    ON reception.tenant_id = fact.tenant_id
   AND reception.intake ->> 'unit' = fact.member_id
   AND reception.intake IS NOT NULL
   AND reception.intake ->> 'association' IS NOT NULL
 WHERE fact.action = 'ADD_MEMBER';
