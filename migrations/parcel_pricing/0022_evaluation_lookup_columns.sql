-- 按「哪件货、哪边的价、哪张价卡」找评价：争议复核手里拿的是包裹号与价卡编号，不是评价标识。
--
-- 四列都由库从快照生成，不由写入方另写：权威仍在 snapshot，生成列不可能与它分岔，读回评价对象照旧只经快照装载与整图重验。
-- 快照里没有那一格的（迁移之前以合成内容落册的隔离评价）生成空值，按这几样就找不到它，按标识与摘要仍找得到。

ALTER TABLE parcel_pricing.evaluation
    ADD COLUMN subject_id text GENERATED ALWAYS AS (snapshot #>> '{input,subject,id}') STORED,
    ADD COLUMN direction text GENERATED ALWAYS AS (snapshot ->> 'direction') STORED,
    ADD COLUMN plan_id text GENERATED ALWAYS AS (snapshot #>> '{planReference,id}') STORED,
    ADD COLUMN plan_version text GENERATED ALWAYS AS (snapshot #>> '{planReference,version}') STORED;

-- 同一件货的几笔放在一起看，与「没算成的那一笔后来算成了没有」都按它找。
CREATE INDEX evaluation_by_subject
    ON parcel_pricing.evaluation (tenant_id, subject_id, direction, recorded_at)
    WHERE subject_id IS NOT NULL;
