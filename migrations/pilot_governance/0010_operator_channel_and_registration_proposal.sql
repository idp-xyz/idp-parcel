-- 治理登记进管理台（2026-12-10 定）：试点治理页上的开通、暂停与两人确认的提议，和受控命令行跑的是同一批用例处理器。
--
-- 一、执行留痕多一种通道。命令行那一轨记 OS 进程属主与主机名；管理台这一轨记送达这笔登记的操作者（「OPERATOR/发行方#主体」），
-- 那是认证过的身份，不是登记内容——执行人、决定人仍是登记者声明的那一格，在各记录表自己的列上。一行恰属一轨：两轨的格
-- 不混着填，判据在库上再守一道。已落的行都是命令行那一轨，照旧满足。
ALTER TABLE pilot_governance.channel_execution
    ADD COLUMN operator text,
    ALTER COLUMN os_user DROP NOT NULL,
    ALTER COLUMN hostname DROP NOT NULL;

ALTER TABLE pilot_governance.channel_execution
    DROP CONSTRAINT channel_execution_not_blank;

ALTER TABLE pilot_governance.channel_execution
    ADD CONSTRAINT channel_execution_not_blank
        CHECK (
            btrim(command) <> ''
            AND btrim(record_reference) <> ''
            AND btrim(outcome) <> ''
            AND (
                (operator IS NULL AND btrim(coalesce(os_user, '')) <> '' AND btrim(coalesce(hostname, '')) <> '')
                OR (operator IS NOT NULL AND btrim(operator) <> '' AND os_user IS NULL AND hostname IS NULL)
            )
        );

-- 二、治理提议册。阶段评审、恢复与接管要两个人：一人在页上提议（整份登记输入原样存下），另一位操作者确认，确认时才把这份输入
-- 交给登记用例。提议人不能确认自己的提议；提议人可以撤回。确认之后登记册不肯落的（冲突、引用悬空）记为被拒，答案原样留下。
-- 状态只往前走：待确认 → 已确认落册 / 撤回 / 被拒，关上的提议不再动。
--
-- 同一份内容同时只有一条待确认：重复点「提议」交回已有那一条，不让确认人面对两条一样的。关上之后可以再提。
CREATE TABLE pilot_governance.registration_proposal (
    proposal_id    text        NOT NULL,
    command        text        NOT NULL,
    payload        jsonb       NOT NULL,
    payload_digest text        NOT NULL,
    proposed_by    text        NOT NULL,
    proposed_at    timestamptz NOT NULL,
    state          text        NOT NULL,
    closed_by      text,
    closed_at      timestamptz,
    outcome        text,
    outcome_detail text        NOT NULL DEFAULT '',
    inserted_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT registration_proposal_pkey PRIMARY KEY (proposal_id),
    CONSTRAINT registration_proposal_command_closed
        CHECK (command IN ('stage-review', 'resume', 'takeover')),
    CONSTRAINT registration_proposal_state_closed
        CHECK (state IN ('PENDING', 'CONFIRMED', 'WITHDRAWN', 'REFUSED')),
    CONSTRAINT registration_proposal_not_blank
        CHECK (btrim(proposal_id) <> '' AND btrim(payload_digest) <> '' AND btrim(proposed_by) <> ''),
    CONSTRAINT registration_proposal_closure
        CHECK (
            (state = 'PENDING' AND closed_by IS NULL AND closed_at IS NULL AND outcome IS NULL)
            OR (state <> 'PENDING' AND btrim(coalesce(closed_by, '')) <> '' AND closed_at IS NOT NULL)
        ),
    -- 两人规则的第二道：确认（落册或被拒）的人不是提议人，撤回的人就是提议人。
    CONSTRAINT registration_proposal_two_persons
        CHECK (
            (state NOT IN ('CONFIRMED', 'REFUSED') OR (btrim(coalesce(outcome, '')) <> '' AND closed_by <> proposed_by))
            AND (state <> 'WITHDRAWN' OR closed_by = proposed_by)
        )
);

CREATE UNIQUE INDEX registration_proposal_one_pending_per_content
    ON pilot_governance.registration_proposal (command, payload_digest)
    WHERE state = 'PENDING';

CREATE INDEX registration_proposal_recent
    ON pilot_governance.registration_proposal (proposed_at DESC, proposal_id);
