import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { buildGuidedPayload, initialGuidedValues, type GuidedBuildResult } from '../../components/guided-form/guided-forms';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import { ceilingSnapshot, parameterCellText, parameterRegisters, registersOfGroup, rowsOfRegister, stallCauseText, type ParameterRegister, type SettlementParameterRow } from './parameters';
import { setCurrentFeeItemNames } from './fee-item-names';
import { emptyChargeCodeCatalogue, setCurrentChargeCodeCatalogue } from '../../vocabulary/charge-code-catalogue';

function registerOf(id: string): ParameterRegister {
  const found = parameterRegisters.find((register) => register.id === id);
  if (!found) throw new Error(`没有 ${id} 这本册`);
  return found;
}

function payloadOf(built: GuidedBuildResult): Record<string, unknown> {
  if (!built.ok) throw new Error(`表单没装成：${JSON.stringify(built.errors)} ${built.formError ?? ''}`);
  return built.payload;
}

describe('结算参数册表', () => {
  it('二十一本册各在一组，册名不重', () => {
    const ids = parameterRegisters.map((register) => register.id);
    assert.equal(ids.length, 21);
    assert.equal(new Set(ids).size, 21);
    const grouped = (['accounts', 'billing', 'confirmation', 'payable-audit', 'operating'] as const).flatMap((group) =>
      registersOfGroup(group).map((register) => register.id),
    );
    assert.deepEqual([...grouped].sort(), [...ids].sort());
  });

  it('表单不替租户预填任何取值', () => {
    for (const register of parameterRegisters) {
      const values = initialGuidedValues(register.form.fields);
      for (const field of register.form.fields) {
        if (field.kind === 'boolean') assert.equal(values[field.path], false, `${register.id}.${field.path}`);
        else assert.equal(values[field.path], '', `${register.id}.${field.path}`);
      }
    }
  });

  it('未签收收费比例：零是不收，与没填不是一回事', () => {
    const register = registerOf('final-outcome-charge-rate');
    const filled = { feeItem: 'SYN-FEE-FREIGHT', outcome: 'PARCEL_LOST', rateBps: '0', basis: 'SYN-CLAUSE-08' };
    assert.deepEqual(payloadOf(buildGuidedPayload(register.form, filled)), { ...filled, rateBps: 0 });
    assert.equal(buildGuidedPayload(register.form, { ...filled, rateBps: '' }).ok, false);
    assert.equal(parameterCellText('rate_bps', '0'), '不收');
    assert.equal(parameterCellText('rate_bps', '5000'), '50%');
  });

  it('计费时点的载荷与受控批量口同形', () => {
    const register = registerOf('sell-billing-moment-adoption');
    const built = buildGuidedPayload(register.form, { accountId: 'SYN-SA-01', billingMoment: 'EFFECTIVE_DELIVERY_FINALIZED', pricingScopeId: '' });
    assert.deepEqual(payloadOf(built), { accountId: 'SYN-SA-01', billingMoment: 'EFFECTIVE_DELIVERY_FINALIZED' });
  });

  it('经营口径两格不勾也照交 false：缺格会被登记口拒', () => {
    const built = buildGuidedPayload(registerOf('operating-basis-adoption').form, { estimated: false, confirmed: true });
    assert.deepEqual(payloadOf(built), { estimated: false, confirmed: true });
  });

  it('本位币换算的载荷与登记口同形', () => {
    const built = buildGuidedPayload(registerOf('operating-conversion').form, { fromCurrency: 'SGD', reportingCurrency: 'CNY', seriesId: 'SYN-FX-SGD-CNY' });
    assert.deepEqual(payloadOf(built), { fromCurrency: 'SGD', reportingCurrency: 'CNY', seriesId: 'SYN-FX-SGD-CNY' });
  });

  it('共享金额的规则与分法两本册与登记口同形', () => {
    const rule = buildGuidedPayload(registerOf('allocation-fee-item-rule').form, { feeItem: 'SYN-FEE-FREIGHT', ruleVersion: 'SYN-RULE/v1' });
    assert.deepEqual(payloadOf(rule), { feeItem: 'SYN-FEE-FREIGHT', ruleVersion: 'SYN-RULE/v1' });
    const form = buildGuidedPayload(registerOf('allocation-form').form, { ruleVersion: 'SYN-RULE/v1', form: 'BY_WEIGHT' });
    assert.deepEqual(payloadOf(form), { ruleVersion: 'SYN-RULE/v1', form: 'BY_WEIGHT' });
  });

  it('对账周期按周要周截日，不是按月不收月截日', () => {
    const form = registerOf('statement-cycle').form;
    const weekly = buildGuidedPayload(form, { accountId: 'SYN-SA-01', kind: 'WEEKLY', closingWeekday: '', closingMonthDay: '', since: '2026-12-01' });
    assert.equal(weekly.ok, false);
    const daily = buildGuidedPayload(form, { accountId: 'SYN-SA-01', kind: 'DAILY', closingWeekday: '', closingMonthDay: '5', since: '2026-12-01' });
    assert.equal(daily.ok, false);
    const monthEnd = buildGuidedPayload(form, { accountId: 'SYN-SA-01', kind: 'MONTHLY', closingWeekday: '', closingMonthDay: '0', since: '2026-12-01' });
    assert.deepEqual(payloadOf(monthEnd), { accountId: 'SYN-SA-01', kind: 'MONTHLY', closingMonthDay: 0, since: '2026-12-01' });
  });

  it('截单时刻照钟点填 HH:MM，报文是当天第几分钟', () => {
    const form = registerOf('statement-arrangement').form;
    const cutoff = form.fields.find((field) => field.path === 'cutoffMinute');
    assert.equal(cutoff?.kind, 'minute-of-day');
    for (const wrong of ['1080', '24:00', '18:60', '8:00']) {
      assert.equal(buildGuidedPayload(form, { accountId: 'SYN-SA-01', timeZone: 'Asia/Shanghai', cutoffMinute: wrong }).ok, false, wrong);
    }
    const built = buildGuidedPayload(form, { accountId: 'SYN-SA-01', timeZone: 'Asia/Shanghai', cutoffMinute: '18:00' });
    assert.equal(payloadOf(built).cutoffMinute, 1080);
    assert.equal(payloadOf(buildGuidedPayload(form, { accountId: 'SYN-SA-01', timeZone: 'Asia/Shanghai', cutoffMinute: '00:00' })).cutoffMinute, 0);
    assert.equal(payloadOf(buildGuidedPayload(form, { accountId: 'SYN-SA-01', timeZone: 'Asia/Shanghai', cutoffMinute: '23:59' })).cutoffMinute, 1439);
  });
});

describe('结算参数的显示', () => {
  it('封闭词译中文，集外原样回显', () => {
    assert.equal(parameterCellText('billing_moment', 'EFFECTIVE_DELIVERY_FINALIZED'), '妥投定案时');
    assert.equal(parameterCellText('direction', 'SOMETHING_ELSE'), 'SOMETHING_ELSE');
    assert.equal(parameterCellText('payer_id', undefined), '—');
  });

  it('截单时刻、周截日与月截日说成人话', () => {
    assert.equal(parameterCellText('cutoff_minute', '1080'), '18:00');
    assert.equal(parameterCellText('cutoff_minute', '0'), '00:00');
    assert.equal(parameterCellText('cutoff_minute', '1440'), '1440');
    assert.equal(parameterCellText('closing_weekday', '1'), '星期一');
    assert.equal(parameterCellText('closing_month_day', '0'), '月末');
    assert.equal(parameterCellText('adopt_estimated', 'true'), '采用');
    assert.equal(parameterCellText('ceiling_minor', '100000', { currency: 'CNY' }), '100,000 CNY');
  });

  it('费用项目：别的册按目录名称带编码，目录册自己编码列只摆编码，没起名的说还没起名', () => {
    setCurrentFeeItemNames(new Map([['SYN-FEE-FREIGHT', '运费']]));
    assert.equal(parameterCellText('fee_item', 'SYN-FEE-FREIGHT', {}, 'fee-item-mapping'), '运费（SYN-FEE-FREIGHT）');
    assert.equal(parameterCellText('fee_item', 'SYN-FEE-CUSTOMS', {}, 'fee-item-mapping'), 'SYN-FEE-CUSTOMS');
    assert.equal(parameterCellText('fee_item', 'SYN-FEE-FREIGHT', {}, 'fee-item'), 'SYN-FEE-FREIGHT');
    assert.equal(parameterCellText('name', '', { fee_item: 'SYN-FEE-CUSTOMS' }, 'fee-item'), '还没起名');
    assert.equal(parameterCellText('name', undefined, {}, 'some-other-register'), '—');
    setCurrentFeeItemNames(new Map());
  });

  it('计价费用代码按计价的参考译法带代码显示，没有译法的照码', () => {
    assert.equal(parameterCellText('pricing_charge_code', 'BASE_FREIGHT', {}, 'fee-item-mapping'), '基础运费（BASE_FREIGHT）');
    assert.equal(parameterCellText('pricing_charge_code', 'SYN_TENANT_OWN_CODE', {}, 'fee-item-mapping'), 'SYN_TENANT_OWN_CODE');
  });

  it('计价费用代码：计价「费用代码」目录上起了名的，按目录上的名称显示', () => {
    try {
      setCurrentChargeCodeCatalogue({ loaded: true, entries: [{ chargeCode: 'SYN_TENANT_OWN_CODE', name: '操作费' }] });
      assert.equal(parameterCellText('pricing_charge_code', 'SYN_TENANT_OWN_CODE', {}, 'fee-item-mapping'), '操作费（SYN_TENANT_OWN_CODE）');
    } finally {
      setCurrentChargeCodeCatalogue(emptyChargeCodeCatalogue);
    }
  });

  it('停因说到缺哪一格，没收录的照原名', () => {
    assert.equal(stallCauseText('SELL_BILLING_MOMENT_NOT_ADOPTED'), '这一户还没登计费时点');
    assert.equal(stallCauseText('NEW_CAUSE'), 'NEW_CAUSE');
  });

  it('按册取行', () => {
    const rows: SettlementParameterRow[] = [
      { register: 'billing-stall', fields: { subject: 'SYN-PARCEL-1' } },
      { register: 'settlement-moment', fields: { moment: 'CONFIRM' } },
    ];
    assert.deepEqual(rowsOfRegister(rows, 'settlement-moment'), [rows[1]]);
  });
});

// 财务照合同读的是元：上限填 1000.00，登记口收 100000；0 也是一份登记。
describe('升级上限按元填，提交前换成最小单位', () => {
  const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['JPY', 0]]) } as RefdataNames;
  const values = (ceiling: string, currency = 'CNY') => ({
    ...initialGuidedValues(registerOf('audit-escalation-ceiling').form.fields),
    supplierId: 'SYN-SUPPLIER-01',
    legalEntityId: 'SYN-LE-01',
    currency,
    ceiling,
  });
  it('读得出的交上去，小数位多了、币种小数位没读到都拦', () => {
    setCurrentRefdataNames(names);
    try {
      const form = registerOf('audit-escalation-ceiling').form;
      const payload = payloadOf(buildGuidedPayload(form, values('1000.00')));
      assert.deepEqual(ceilingSnapshot(payload, names), { supplierId: 'SYN-SUPPLIER-01', legalEntityId: 'SYN-LE-01', currency: 'CNY', ceilingMinor: 100000 });
      assert.deepEqual(ceilingSnapshot(payloadOf(buildGuidedPayload(form, values('0'))), names), { supplierId: 'SYN-SUPPLIER-01', legalEntityId: 'SYN-LE-01', currency: 'CNY', ceilingMinor: 0 });
      assert.equal(buildGuidedPayload(form, values('10.555')).ok, false);
      assert.equal(buildGuidedPayload(form, values('10.5', 'JPY')).ok, false);
    } finally {
      setCurrentRefdataNames(emptyRefdataNames);
    }
    assert.equal(buildGuidedPayload(registerOf('audit-escalation-ceiling').form, values('1000.00')).ok, false);
  });
});
