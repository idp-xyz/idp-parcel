-- 报价单上印的线路：发出报价的人写给客户看的那一句，如「深圳 → 洛杉矶」。空串是没写，报价单上不印；早先的各条照此。

ALTER TABLE party_commercial.quotation_send
    ADD COLUMN route text NOT NULL DEFAULT '',
    ADD CONSTRAINT quotation_send_route_plain CHECK (route = btrim(route) AND route !~ '[[:cntrl:]]');
ALTER TABLE party_commercial.quotation_send ALTER COLUMN route DROP DEFAULT;
