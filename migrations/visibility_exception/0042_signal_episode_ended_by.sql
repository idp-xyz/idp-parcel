-- 信号发作期记下是谁结束的（UC-VE-005 的信号半边）。
-- 发作期的结束由持「结束信号发作期」决定的操作者凭解除依据作出；结束人是认证出的操作者（「发行方#sub」），不收自报。
-- 列可空：还没结束的发作期没有结束人；本迁移之前没有任何生产入口能结束发作期，存量行都没结束。
--
-- 结束人只在已结束的行上在场：没结束却写着结束人是坏写入。

ALTER TABLE visibility_exception.signal_episode
    ADD COLUMN ended_by text;

ALTER TABLE visibility_exception.signal_episode
    ADD CONSTRAINT signal_episode_ended_by_shape
        CHECK (ended_by IS NULL OR (ended_at IS NOT NULL AND btrim(ended_by) <> ''));
