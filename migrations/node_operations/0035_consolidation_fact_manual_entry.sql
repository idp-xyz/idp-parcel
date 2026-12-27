-- 手工登记的集运作业事实记下录入人与所凭原件。网点没有作业终端时，操作员照装袋单把六步录进来：录入人取出示的操作者，与现场动手的
-- performed_by 分立。设备上报与受控批量导入的行两格都空，已有的行照此就是 NULL，不回填。
--
-- 两格成对，在场时不得空白。先按 IS NULL 分支再比，避开三值逻辑放行半套。
ALTER TABLE node_operations.consolidation_fact
    ADD COLUMN entered_by text,
    ADD COLUMN original_document text;

ALTER TABLE node_operations.consolidation_fact
    ADD CONSTRAINT consolidation_fact_manual_entry_paired
        CHECK (
            (entered_by IS NULL) = (original_document IS NULL)
            AND (entered_by IS NULL OR btrim(entered_by) <> '')
            AND (original_document IS NULL OR btrim(original_document) <> '')
        );
