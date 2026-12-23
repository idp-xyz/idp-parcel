-- 「无需付款」可以只说其中一笔核定税费：监管作废了那一份、后来核成零或免掉，别的几笔照样要付。
--
-- duty_ref 为空的那一行仍说整个范围；带税费引用的只管那一笔。同一笔税费可以先定过谁付、后来又说不用付，两件事各占一行，所以
-- 义务依据进主键。登过的行都不改。

ALTER TABLE customs_compliance.duty_payment_collaboration
    DROP CONSTRAINT duty_payment_collaboration_pkey,
    ADD CONSTRAINT duty_payment_collaboration_pkey
        PRIMARY KEY (tenant_id, scope_ref, duty_ref, kind),
    DROP CONSTRAINT duty_payment_collaboration_basis_matches_kind,
    ADD CONSTRAINT duty_payment_collaboration_basis_matches_kind
        CHECK (
            (kind = 'ASSESSED_DUTY' AND btrim(duty_ref) <> '' AND no_pay_basis = '')
            OR (kind = 'EXPLICITLY_NOT_REQUIRED' AND (duty_ref = '' OR btrim(duty_ref) <> '') AND btrim(no_pay_basis) <> '')
        );
