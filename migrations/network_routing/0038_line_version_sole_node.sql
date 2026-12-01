-- 线路版本可以只声明一个节点、不带节点间连接：只做尾程的租户用一个派送站就能开网，候选只有交付段。
-- 两种形态互斥：带连接的线路两端由连接定，sole_node 必须空；不带连接的线路必须指名那个节点。
ALTER TABLE network_routing.line_version
    ADD COLUMN sole_node text;

ALTER TABLE network_routing.line_version
    DROP CONSTRAINT line_version_segments_ordered_nonempty;

ALTER TABLE network_routing.line_version
    ADD CONSTRAINT line_version_segments_or_sole_node
        CHECK (
            jsonb_typeof(segments) = 'array'
            AND (
                (jsonb_array_length(segments) >= 1 AND sole_node IS NULL)
                OR (jsonb_array_length(segments) = 0 AND sole_node IS NOT NULL AND btrim(sole_node) <> '')
            )
        );
