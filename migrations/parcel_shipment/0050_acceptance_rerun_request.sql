-- 重新受理请求：运营对一份已提交、受理却没有跑起来的委托下的「重新受理」（dox/contexts/parcel-shipment.md「受理没有跑起来」）。
--
-- 一版一行：同一版本再请求一次只刷新请求人、理由与时刻。请求的效果是让派发进程下一拍拿这一版重跑接受判断链，链自己认得已形成的
-- 判断与决定，所以重复请求不会多出第二个结果；按次追加只会让「这一版还有没有待办的请求」变成要去重才答得出的问题。
--
-- 「请求之后处理过没有」不记在这一行上：由处理尝试表在请求时刻之后有没有新行、委托是否已离开停住的状态答出，两处各写各的就会漂开。
-- requested_at 取库时刻，与处理尝试的 recorded_at 同一只钟，比较才站得住。
--
-- 不设外键，理由同 0005：委托聚合与判断库不在同一条写入路径上。

CREATE TABLE parcel_shipment.acceptance_rerun_request (
    tenant_id           text        NOT NULL,
    shipment_request_id text        NOT NULL,
    submission_version  text        NOT NULL,
    requested_by        text        NOT NULL,
    reason              text        NOT NULL,
    requested_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT acceptance_rerun_request_pkey
        PRIMARY KEY (tenant_id, shipment_request_id, submission_version),

    CONSTRAINT acceptance_rerun_request_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(shipment_request_id) <> ''
            AND btrim(submission_version) <> ''
            AND btrim(requested_by) <> ''
            AND btrim(reason) <> ''
        )
);
