-- 受控通道命令集合放进「改归范围」一词（admission-rescope）：把一批已归入某个对象范围的生产写入，在切换时刻改归另一个范围。
-- 它是两人规则下的一种提议，执行落留痕，所以提议册与留痕表两处的命令集合都要认得它。
--
-- 按 0006 头注的约定走新迁移放宽，不改旧文件：约束名不变，集合只增不改，已落的行全部仍满足。第一道镜像仍在领域
-- （domain.ChannelCommand 与 domain.TwoPersonCommand）。
ALTER TABLE pilot_governance.channel_execution
    DROP CONSTRAINT channel_execution_command_closed;

ALTER TABLE pilot_governance.channel_execution
    ADD CONSTRAINT channel_execution_command_closed
        CHECK (command IN ('authority-interval', 'suspend', 'resume', 'stage-review', 'takeover', 'admission-rescope'));

ALTER TABLE pilot_governance.registration_proposal
    DROP CONSTRAINT registration_proposal_command_closed;

ALTER TABLE pilot_governance.registration_proposal
    ADD CONSTRAINT registration_proposal_command_closed
        CHECK (command IN ('stage-review', 'resume', 'takeover', 'admission-rescope'));
