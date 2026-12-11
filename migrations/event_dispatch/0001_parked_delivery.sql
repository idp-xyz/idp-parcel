-- 停放的投递：派发预算耗尽、被 outbox 落为 ABANDONED 的信封，派发进程在落下的同一笔事务里把整份信封抄到这里。
--
-- 为什么要另抄一份而不是在 outbox 里往后推：框架（idp-bento-go）的存储合同只有 Claim / MarkPublished / RecordFailure /
-- Abandon 四个口，没有「推后不计次」的口；每次认领都加一次尝试、每次记失败都加一次失败，到上限就落 ABANDONED。在原分区里
-- 往后推还会让同一分区后面的信封一起等（有的分区键粗到整个租户），所以停放是移出分区，与今天落 ABANDONED 时分区照常往下走
-- 是同一个次序语义，只是多了一条把它送到的路。
--
-- status 三格：WAITING 是消费方未决、按退避自动重投；ABANDONED 是硬失败、到期限或超了认领上限，等人在页面上点「重新投递」；
-- DELIVERED 是重投送到了。重投用的是同一份信封（同一 source 与 event_id），各消费方的 inbox 恰一次门照常认得已处理过的那几路。
--
-- automatic_cause 两格是派发自己动过这一行的理由，与人请求重新投递的留痕分开记。只动因为没有接收方而等人的行（装配缺口）：
-- 部署之后这类事件有了路，自动排回 WAITING（ROUTE_WIRED）；登为终局事实了，自动了结成 DELIVERED（DECLARED_TERMINAL）。
--
-- 回填：本迁移施加之前已经落 ABANDONED 的信封一并抄进来，一律记 ABANDONED 等人决定——不替运维把历史上放弃的事件
-- 自动重放一遍。回填读的是框架 schema（bento，迁移计划里排在本模块之前施加），只读不写。
--
-- 终局事实（本产品发出、产品里没有消费方的事件类型，派发进程在 cmd/parcel-dispatch 的 terminalEvents 里登）当年因为没有
-- 订阅方落的 ABANDONED 不抄：派发如今把它们送到零个订阅者算送到，抄进来只会在「事件投递」页上堆一片重新投递也没用的行。
-- 它们留在 bento.outbox 里原样不动。下面的类型名单是施加那一刻的终局事实；之后再登的不回头改这里。

CREATE TABLE event_dispatch.parked_delivery (
    source                  text        NOT NULL,
    event_id                text        NOT NULL,
    scope                   text        NOT NULL,
    event_type              text        NOT NULL,
    subject                 text        NOT NULL,
    envelope                jsonb       NOT NULL,
    parked_at               timestamptz NOT NULL,
    parked_code             text        NOT NULL,
    status                  text        NOT NULL,
    next_attempt_at         timestamptz,
    horizon_from            timestamptz NOT NULL,
    redrive_attempts        integer     NOT NULL DEFAULT 0,
    hard_failures           integer     NOT NULL DEFAULT 0,
    last_attempted_at       timestamptz,
    last_code               text        NOT NULL,
    last_error              text        NOT NULL DEFAULT '',
    delivered_at            timestamptz,
    redelivery_requested_by text,
    redelivery_reason       text,
    redelivery_requested_at timestamptz,
    automatic_cause         text,
    automatic_cause_at      timestamptz,

    CONSTRAINT parked_delivery_pk PRIMARY KEY (source, event_id),
    CONSTRAINT parked_delivery_status_chk CHECK (status IN ('WAITING', 'ABANDONED', 'DELIVERED')),
    CONSTRAINT parked_delivery_schedule_chk CHECK ((status = 'WAITING') = (next_attempt_at IS NOT NULL)),
    CONSTRAINT parked_delivery_delivered_chk CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL)),
    CONSTRAINT parked_delivery_counts_chk CHECK (redrive_attempts >= 0 AND hard_failures >= 0),
    CONSTRAINT parked_delivery_text_chk CHECK (
        btrim(source) <> '' AND btrim(event_id) <> '' AND btrim(parked_code) <> '' AND btrim(last_code) <> ''
    ),
    CONSTRAINT parked_delivery_request_chk CHECK (
        (redelivery_requested_at IS NULL AND redelivery_requested_by IS NULL AND redelivery_reason IS NULL)
        OR (
            redelivery_requested_at IS NOT NULL
            AND redelivery_requested_by IS NOT NULL AND btrim(redelivery_requested_by) <> ''
            AND redelivery_reason IS NOT NULL AND btrim(redelivery_reason) <> ''
        )
    ),
    CONSTRAINT parked_delivery_automatic_chk CHECK (
        (automatic_cause IS NULL AND automatic_cause_at IS NULL)
        OR (automatic_cause IN ('ROUTE_WIRED', 'DECLARED_TERMINAL') AND automatic_cause_at IS NOT NULL)
    )
);

CREATE INDEX parked_delivery_due_idx ON event_dispatch.parked_delivery (next_attempt_at) WHERE status = 'WAITING';
CREATE INDEX parked_delivery_scope_idx ON event_dispatch.parked_delivery (scope, status, parked_at DESC);
CREATE INDEX parked_delivery_gap_idx ON event_dispatch.parked_delivery (event_type)
    WHERE status = 'ABANDONED' AND last_code = 'dispatch.no_subscriber';

INSERT INTO event_dispatch.parked_delivery (
    source, event_id, scope, event_type, subject, envelope,
    parked_at, parked_code, status, next_attempt_at, horizon_from, last_code
)
SELECT o.source, o.event_id, o.scope, o.event_type, o.subject,
       jsonb_build_object(
           'specversion', o.spec_version, 'id', o.event_id, 'source', o.source, 'type', o.event_type,
           'version', o.event_version, 'scope', o.scope, 'subject', o.subject, 'partition_key', o.partition_key,
           'occurred_at', to_char(o.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'recorded_at', to_char(o.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'correlation_id', o.correlation_id, 'causation_id', o.causation_id,
           'traceparent', o.traceparent, 'tracestate', o.tracestate,
           'content_type', o.content_type, 'payload', o.payload
       ),
       o.abandoned_at, o.failure_code, 'ABANDONED', NULL, o.abandoned_at, o.failure_code
FROM bento.outbox AS o
WHERE o.status = 'ABANDONED'
  AND NOT (o.failure_code = 'dispatch.no_subscriber' AND o.event_type IN (
    'customs-compliance.case-closure.recorded',
    'customs-compliance.disposition-verification.recorded',
    'customs-compliance.follow-up.recorded',
    'customs-compliance.follow-up.replacement-effective',
    'customs-compliance.follow-up.replacement-proposed',
    'customs-compliance.gate-verification.recorded',
    'customs-compliance.manifest.recorded',
    'customs-compliance.regulatory-restriction.changed',
    'network-routing.reachability-judgment.formed',
    'node-operations.collaboration-acceptance.decided',
    'node-operations.execution-fact.recorded',
    'node-operations.sealed-snapshot.recorded',
    'pilot-governance.resumption.recorded',
    'pilot-governance.suspension.recorded',
    'pilot-governance.takeover.recorded',
    'settlement-accounting.advance-recovery.formed',
    'settlement-accounting.charge-confirmation.formed',
    'settlement-accounting.claim-adjustment.formed',
    'settlement-accounting.claim-amount.formed',
    'settlement-accounting.cost-allocation.formed',
    'settlement-accounting.operating-result.derived',
    'settlement-accounting.recovery-acknowledgement.formed',
    'settlement-accounting.recovery-adjustment.formed',
    'settlement-accounting.recovery-receivable.formed',
    'settlement-accounting.settlement-application.applied',
    'settlement-accounting.settlement-application.reversed',
    'settlement-accounting.statement.included',
    'settlement-accounting.statement.published',
    'settlement-accounting.statement.voided',
    'settlement-accounting.supplier-bill.credit-note-formed',
    'settlement-accounting.supplier-bill.payable-audited',
    'settlement-accounting.supplier-bill.received',
    'transport-fulfillment.capacity-consumption.recorded',
    'transport-fulfillment.disposition-execution.recorded',
    'transport-fulfillment.offsite-pickup.formed',
    'transport-fulfillment.regulatory-acceptance.recorded',
    'transport-fulfillment.transport-commission.submitted',
    'visibility-exception.claim-liability.concluded',
    'visibility-exception.customer-notification.formed',
    'visibility-exception.customer-view.published',
    'visibility-exception.disposition-request.sent',
    'visibility-exception.signal-triage.concluded',
    'visibility-exception.visibility-gap.formed'
  ))
ON CONFLICT (source, event_id) DO NOTHING;
