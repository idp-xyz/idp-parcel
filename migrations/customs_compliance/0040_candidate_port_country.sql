-- 口岸目录的一版带上所在国家 / 地区码（2026-12-08 用户定，见 dox/decisions.md「关务与贸易合规」）。关务适用性判断靠它把
-- 寄件国一侧对到出口路径、收件国一侧对到进口路径；没有这一格时，任一国的进口路径都能替另一国的线路作保。
--
-- 存量安全：只加一个可空列，不回填——判断不替旧版猜国家，经没登国家的口岸的路径答状态未知、指名那个口岸，租户登一个
-- 起点更晚、带国家的新版本即解。新登记由编排拦着必带国家（编排之外没有写口），CHECK 只守写法，NULL 恒成立，直接校验。

ALTER TABLE customs_compliance.candidate_port
    ADD COLUMN country text;

ALTER TABLE customs_compliance.candidate_port
    ADD CONSTRAINT candidate_port_country_shape
        CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');
