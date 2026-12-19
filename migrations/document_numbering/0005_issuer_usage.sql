-- 记开立方使用过哪些号段，模板没有放入开立方代码时也可检索。不改变序列键，不保存逐张单据。
CREATE TABLE document_numbering.series_issuer (
    tenant_id text NOT NULL,
    type_code text NOT NULL,
    series text NOT NULL,
    period text NOT NULL,
    issuer_code text NOT NULL,
    PRIMARY KEY (tenant_id, type_code, series, period, issuer_code),
    FOREIGN KEY (tenant_id, type_code, series, period)
        REFERENCES document_numbering.series_usage (tenant_id, type_code, series, period)
);
