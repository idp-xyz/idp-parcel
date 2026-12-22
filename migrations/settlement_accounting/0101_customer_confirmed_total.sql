-- 一个客户应收作用域名下已确认费用（连同调整）的合计，不再每确认一笔就把整个账户的历史重加一遍。
--
-- 每次变动在写费用、写调整的同一事务里由触发器记一笔（customer_confirmed_entry），重算推进余额时并进合计、删掉那些笔。合计加未并的笔
-- 就是按账重加会得到的数。分成两张表是为了锁：确认费用先写费用行、后取作用域锁，登记调整先取作用域锁、后写调整；触发器若直接改合计
-- 那一行，两头就会互相等。只追加的笔谁也不等谁，并进合计只在持作用域锁时做。

CREATE TABLE settlement_accounting.customer_confirmed_total (
    tenant_id    text   NOT NULL,
    legal_entity text   NOT NULL,
    account_id   text   NOT NULL,
    currency     text   NOT NULL,
    total_minor  bigint NOT NULL,
    CONSTRAINT customer_confirmed_total_pkey PRIMARY KEY (tenant_id, legal_entity, account_id, currency)
);

CREATE TABLE settlement_accounting.customer_confirmed_entry (
    entry_id     bigint GENERATED ALWAYS AS IDENTITY,
    tenant_id    text   NOT NULL,
    legal_entity text   NOT NULL,
    account_id   text   NOT NULL,
    currency     text   NOT NULL,
    entry_minor  bigint NOT NULL,
    CONSTRAINT customer_confirmed_entry_pkey PRIMARY KEY (entry_id)
);
CREATE INDEX customer_confirmed_entry_by_scope
    ON settlement_accounting.customer_confirmed_entry (tenant_id, legal_entity, account_id, currency);

-- 记进合计的只有已确认的客户应收；调整随它所挂的费用，币种相同才计。
CREATE FUNCTION settlement_accounting.enter_confirmed_charge(charge settlement_accounting.customer_charge, sign integer)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO settlement_accounting.customer_confirmed_entry (tenant_id, legal_entity, account_id, currency, entry_minor)
    SELECT charge.tenant_id, charge.responsible_entity, charge.settlement_account_id, charge.settlement_currency,
           sign * (charge.settlement_minor + COALESCE((
               SELECT SUM(CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor ELSE -adjustment.settlement_minor END)
                 FROM settlement_accounting.charge_adjustment AS adjustment
                WHERE adjustment.tenant_id = charge.tenant_id AND adjustment.charge_id = charge.charge_id
                  AND adjustment.settlement_currency = charge.settlement_currency), 0))
     WHERE charge.stage = 'CONFIRMED' AND charge.charge_direction = 'RECEIVABLE'
       AND charge.responsible_entity IS NOT NULL AND charge.settlement_account_id IS NOT NULL
$$;

CREATE FUNCTION settlement_accounting.customer_charge_enters_confirmed_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        PERFORM settlement_accounting.enter_confirmed_charge(OLD, -1);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM settlement_accounting.enter_confirmed_charge(NEW, 1);
    END IF;
    RETURN NULL;
END
$$;

CREATE TRIGGER customer_charge_confirmed_total
    AFTER INSERT OR DELETE ON settlement_accounting.customer_charge
    FOR EACH ROW EXECUTE FUNCTION settlement_accounting.customer_charge_enters_confirmed_total();
CREATE TRIGGER customer_charge_confirmed_total_moved
    AFTER UPDATE ON settlement_accounting.customer_charge
    FOR EACH ROW
    WHEN ((OLD.stage, OLD.charge_direction, OLD.responsible_entity, OLD.settlement_account_id, OLD.settlement_currency, OLD.settlement_minor)
          IS DISTINCT FROM
          (NEW.stage, NEW.charge_direction, NEW.responsible_entity, NEW.settlement_account_id, NEW.settlement_currency, NEW.settlement_minor))
    EXECUTE FUNCTION settlement_accounting.customer_charge_enters_confirmed_total();

CREATE FUNCTION settlement_accounting.charge_adjustment_enters_confirmed_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    adjustment settlement_accounting.charge_adjustment;
    factor     integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'charge_adjustment rows are append-only';
    END IF;
    IF TG_OP = 'DELETE' THEN
        adjustment := OLD;
        factor := -1;
    ELSE
        adjustment := NEW;
        factor := 1;
    END IF;
    INSERT INTO settlement_accounting.customer_confirmed_entry (tenant_id, legal_entity, account_id, currency, entry_minor)
    SELECT charge.tenant_id, charge.responsible_entity, charge.settlement_account_id, charge.settlement_currency,
           factor * CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor ELSE -adjustment.settlement_minor END
      FROM settlement_accounting.customer_charge AS charge
     WHERE charge.tenant_id = adjustment.tenant_id AND charge.charge_id = adjustment.charge_id
       AND charge.stage = 'CONFIRMED' AND charge.charge_direction = 'RECEIVABLE'
       AND charge.responsible_entity IS NOT NULL AND charge.settlement_account_id IS NOT NULL
       AND charge.settlement_currency = adjustment.settlement_currency;
    RETURN NULL;
END
$$;

CREATE TRIGGER charge_adjustment_confirmed_total
    AFTER INSERT OR DELETE OR UPDATE OF charge_id, direction, settlement_currency, settlement_minor
    ON settlement_accounting.charge_adjustment
    FOR EACH ROW EXECUTE FUNCTION settlement_accounting.charge_adjustment_enters_confirmed_total();

INSERT INTO settlement_accounting.customer_confirmed_total (tenant_id, legal_entity, account_id, currency, total_minor)
SELECT charge.tenant_id, charge.responsible_entity, charge.settlement_account_id, charge.settlement_currency,
       SUM(charge.settlement_minor + COALESCE(adjusted.net, 0))
  FROM settlement_accounting.customer_charge AS charge
  LEFT JOIN LATERAL (
      SELECT SUM(CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor ELSE -adjustment.settlement_minor END) AS net
        FROM settlement_accounting.charge_adjustment AS adjustment
       WHERE adjustment.tenant_id = charge.tenant_id AND adjustment.charge_id = charge.charge_id
         AND adjustment.settlement_currency = charge.settlement_currency) AS adjusted ON true
 WHERE charge.stage = 'CONFIRMED' AND charge.charge_direction = 'RECEIVABLE'
   AND charge.responsible_entity IS NOT NULL AND charge.settlement_account_id IS NOT NULL
 GROUP BY 1, 2, 3, 4;

-- 费用表此前只有主键：截单、补归属日（每一拍都查）、出凭证与费用页都要扫全租户。
CREATE INDEX customer_charge_confirmed_by_account
    ON settlement_accounting.customer_charge (tenant_id, settlement_account_id, settlement_currency, attribution_date)
    WHERE stage = 'CONFIRMED';
CREATE INDEX customer_charge_unattributed
    ON settlement_accounting.customer_charge (tenant_id, settlement_account_id)
    WHERE stage = 'CONFIRMED' AND attribution_date IS NULL;
CREATE INDEX customer_charge_confirmed_by_entity
    ON settlement_accounting.customer_charge (tenant_id, responsible_entity, attribution_date)
    WHERE stage = 'CONFIRMED';
CREATE INDEX customer_charge_by_formed_at
    ON settlement_accounting.customer_charge (tenant_id, formed_at DESC, charge_id DESC);

-- 按终局计收冲减掉的合计每次重算都要取；这类调整只在没签收就结束或撤销签收时才有。
CREATE INDEX charge_adjustment_final_outcome
    ON settlement_accounting.charge_adjustment (tenant_id, charge_id)
    WHERE kind = 'FINAL_OUTCOME_RATE';
