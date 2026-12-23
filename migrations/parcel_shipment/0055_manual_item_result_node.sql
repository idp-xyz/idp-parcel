-- 待人工处理项的结果加「在哪个网点办的」（重排路线的，是从哪个网点起运）。登记时拿它与节点作业的控制记录核，对不上不落。
-- 可空：无法处理的、不在网点办的不报，这一格立起来之前登下的也没有。
ALTER TABLE parcel_shipment.post_intake_disposition_manual_result
    ADD COLUMN handled_node text,
    ADD CONSTRAINT post_intake_disposition_manual_result_node_not_blank
        CHECK (handled_node IS NULL OR btrim(handled_node) <> '');
