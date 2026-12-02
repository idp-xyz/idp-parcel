-- 轨迹源端点登记册（domain.TrackingSourceEndpoint）与拉取册：外部承运轨迹的拉取节拍要的两本册。
--
-- 端点：一个轨迹源对到的连接器配置——走哪家适配器、去哪个地址、凭据在运行环境里叫什么、等多久，以及节拍的四样：替哪个
-- 分配方的凭证去问、同一份凭证隔多久再问、一份凭证问多久为止、一拍最多问几份。只增修订：同一个源再登一条即新修订，旧的
-- 留着，读口取最新一条。凭据只记变量名，值不进库。
--
-- 拉取册：一份凭证在一个源上最近一次被问的时刻、那一次落在哪一格、交回了几条素材。它是节拍自己的进度，不是事实，覆盖写；
-- 「此刻该问谁」读的是外部承运凭证登记册本身，这里不另存清单。

CREATE TABLE transport_fulfillment.tracking_source_endpoint (
    tenant_id             text        NOT NULL,
    source_ref            text        NOT NULL,
    revision              bigint      NOT NULL,
    source_kind           text        NOT NULL,
    endpoint              text        NOT NULL,
    credential_var        text        NOT NULL,
    timeout_ms            bigint      NOT NULL,
    assigner_ref          text        NOT NULL,
    pull_interval_seconds bigint      NOT NULL,
    pull_window_seconds   bigint      NOT NULL,
    max_subjects_per_beat integer     NOT NULL,
    registered_at         timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, source_ref, revision),
    CONSTRAINT tracking_source_endpoint_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(source_ref) <> '' AND btrim(source_kind) <> ''
               AND btrim(endpoint) <> '' AND btrim(credential_var) <> '' AND btrim(assigner_ref) <> ''
               AND revision > 0 AND timeout_ms > 0 AND pull_interval_seconds > 0 AND pull_window_seconds > 0
               AND max_subjects_per_beat > 0)
);

CREATE TABLE transport_fulfillment.tracking_pull (
    tenant_id      text        NOT NULL,
    source_ref     text        NOT NULL,
    credential_ref text        NOT NULL,
    pulled_at      timestamptz NOT NULL,
    disposition    text        NOT NULL,
    materials      integer     NOT NULL,
    PRIMARY KEY (tenant_id, source_ref, credential_ref),
    CONSTRAINT tracking_pull_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(source_ref) <> '' AND btrim(credential_ref) <> ''
               AND btrim(disposition) <> '' AND materials >= 0)
);
