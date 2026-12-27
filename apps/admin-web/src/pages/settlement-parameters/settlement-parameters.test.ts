import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { CustomerContractRecord, SettlementPolicyRecord, SupplierAgreementRecord } from '../party/api';
import type { SettlementParameterRow } from '../settlement/parameters';
import { auditorOptionsOf, auditorText, isOperatorAuditor } from './auditors';
import { parameterPlaceHash, parameterPlaceOf, parametersHash, settlementStallsHash } from './settlement-parameters-address';
import { accountEntry, auditorChanged, auditorEntry, auditorIssues, ceilingChanged, ceilingEntry, ceilingIssue, ceilingText, customerDraft, customerIssues, cutoffEntry, firstClosing, habitsOf, keptAlone, lineIssues, linkEntry, minuteOf, momentChoices, partEntry, payableEntry, rowsFor, supplierDraft, supplierSettled } from './settlement-parameters-draft';
import { causeChoices, companyRowsOf, conversionsOf, customerRowsOf, customerStallNote, momentsText, openingFor, resumeNote, stallCause, stallsOf, suggestAccount, supplierRowsOf, unsettledContracts } from './settlement-parameters-words';

const now = new Date('2026-12-26T08:00:00Z');
const row = (register: string, fields: Record<string, string>): SettlementParameterRow => ({ register, fields });
const account = (id: string, customer: string, more: Record<string, string> = {}) => row('settlement-account', { account_id: id, direction: 'RECEIVABLE', legal_entity_id: 'SYN-LE-1', counterparty_id: customer, currency: 'CNY', settlement_policy_id: 'SYN-SP-' + customer, payer_id: customer, responsibility_basis: 'SYN-CON-' + customer, ...more });
const contract = (customer: string, more: Partial<CustomerContractRecord> = {}): CustomerContractRecord => ({ objectId: 'SYN-CON-' + customer, version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z', contentRegistered: true, bindings: [], sellPriceArrangement: { sources: [{ pricingScope: 'SYN-SCOPE' }] }, ...more });
const policy = (customer: string, more: Partial<SettlementPolicyRecord> = {}): SettlementPolicyRecord => ({ objectId: 'SYN-SP-' + customer, version: 'v1', method: 'MONTHLY', legalEntity: 'SYN-LE-1', counterparty: customer, contractLabel: `SYN-CON-${customer}/v1`, chargeScope: 'FREIGHT', currency: 'CNY', effectiveStartsAt: '2026-01-01T00:00:00Z', registeredAt: '2026-01-01T00:00:00Z', status: 'EFFECTIVE', ...more });
const agreement = (supplier: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({ objectId: 'SYN-AG-' + supplier, version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', publishedAt: '2026-01-01T00:00:00Z', contentRegistered: true, supplier, legalEntity: 'SYN-LE-1', ...more });
const settledFor = (id: string) => [
  row('sell-billing-moment-adoption', { account_id: id, billing_moment: 'NETWORK_INTAKE_ADOPTED' }),
  row('statement-arrangement', { account_id: id, timezone_name: 'Asia/Shanghai', cutoff_minute: '1080', revision: '2' }),
  row('statement-cycle', { account_id: id, cycle_kind: 'WEEKLY', closing_weekday: '0', since_date: '2026-12-01' }),
];
const at = { account: 'SYN-SA-NEW', today: '2026-12-26', zone: 'Asia/Shanghai' };

test('地址：早先各签的地址还认得，队与看法对得上，点开的那一行只在给人的链接里', () => {
  deepEqual(parameterPlaceOf('#/settlement-parameters?tab=stalls'), { show: 'stalls', task: 'stalled', cause: '' });
  deepEqual(parameterPlaceOf('#/settlement-parameters?tab=payable-audit'), { show: 'suppliers', task: '', cause: '' });
  deepEqual(parameterPlaceOf('#/settlement-parameters?tab=confirmation'), { show: 'customers', task: '', cause: '' });
  deepEqual(parameterPlaceOf('#/settlement-parameters?tab=operating'), { show: 'company', task: '', cause: '' });
  deepEqual(parameterPlaceOf('#/settlement-parameters'), { show: 'customers', task: '', cause: '' });
  equal(settlementStallsHash, '#/settlement-parameters?task=stalled');
  deepEqual(parameterPlaceOf(parametersHash({ task: 'supplier' })), { show: 'suppliers', task: 'supplier', cause: '' });
  equal(parameterPlaceHash('#/settlement-parameters?tab=billing&q=SYN&open=x', { show: 'company', task: '', cause: '' }), '#/settlement-parameters?q=SYN&show=company');
});

test('客户：开了户的缺哪几样、还没开户的也列；都定了的不催', () => {
  const rows = customerRowsOf([account('SYN-SA-A', 'A'), ...settledFor('SYN-SA-A'), account('SYN-SA-B', 'B')], [policy('A'), policy('B'), policy('C')], [contract('A'), contract('B'), contract('C')], now);
  deepEqual(rows.map(({ customer, gaps }) => [customer, gaps]), [['A', []], ['B', ['moment', 'cutoff', 'cycle']], ['C', ['account', 'moment', 'cutoff', 'cycle']]]);
  equal(rows[0].cutoff?.revision, 2);
  equal(rows[2].account, undefined);
});

test('客户：合同写明不收销售价的不用定几时计费；要先占额度的才要估价；没写价格来源的要问价格范围', () => {
  const [free, held, old] = customerRowsOf([], [policy('A'), policy('B'), policy('C')], [contract('A', { sellPriceArrangement: { sources: [], noSellPriceBasis: 'SYN-BASIS' } }), contract('B', { bindings: [{ chargeScope: 'FREIGHT', policyId: 'SYN-FC' }] as CustomerContractRecord['bindings'] }), contract('C', { sellPriceArrangement: undefined })], now);
  ok(free.free && !free.gaps.includes('moment'));
  ok(held.controlled && held.gaps.includes('estimate'));
  ok(old.asksScope && !free.asksScope && !held.asksScope);
});

test('客户：没有在用合同的不催；停在它上面的费用等着的那一样照样要补', () => {
  const stall = row('billing-stall', { source: 'SELL_INITIATION', subject: 'SYN-P-1', moment: 'NETWORK_INTAKE_ADOPTED', account: 'SYN-SA-A', cause: 'SELL_BILLING_MOMENT_NOT_ADOPTED', stoppedAt: '2026-12-20T00:00:00Z' });
  const over = contract('A', { retiredAt: '2026-12-01T00:00:00Z' });
  deepEqual(customerRowsOf([account('SYN-SA-A', 'A')], [policy('A')], [over], now)[0].gaps, []);
  const [waiting] = customerRowsOf([account('SYN-SA-A', 'A'), stall], [policy('A')], [over], now);
  deepEqual([waiting.idle, waiting.gaps, waiting.stalled], [true, ['moment'], 1]);
  const reweigh = row('billing-stall', { ...stall.fields, source: 'SELL_REQUEST', cause: 'REWEIGH_ADJUSTMENT_NOT_ADOPTED' });
  deepEqual(customerRowsOf([account('SYN-SA-A', 'A'), ...settledFor('SYN-SA-A'), reweigh], [policy('A')], [contract('A')], now)[0].gaps, ['reweigh']);
});

test('客户：合同或结算政策没读到，不说没开户，也不说合同不在用', () => {
  const [known, ...others] = customerRowsOf([account('SYN-SA-A', 'A')], [policy('A'), policy('B')], null, now);
  equal(others.length, 0);
  equal(known.idle, false);
  deepEqual(known.gaps, ['moment', 'cutoff', 'cycle']);
});

test('同一份结算政策换了币种，新币种要另开一户；付款方就是客户自己的不另写', () => {
  const rows = customerRowsOf([account('SYN-SA-A', 'A')], [policy('A', { currency: 'USD', version: 'v2' })], [contract('A')], now);
  deepEqual(rows.map(({ currency, account: id, idle }) => [currency, id, idle]), [['CNY', 'SYN-SA-A', true], ['USD', undefined, false]]);
  equal(rows[0].payer, undefined);
});

test('账户编号照现有的写法起，撞了号加后缀', () => {
  const known = { parties: ['SYN-PTY-A', 'SYN-PTY-B'], entities: ['SYN-LE-SZ', 'SYN-LE-SH'] };
  equal(suggestAccount(['SYN-SA-A-SZ', 'SYN-SA-B-SH'], { party: 'SYN-PTY-B', entity: 'SYN-LE-SZ', currency: 'USD' }, known), 'SYN-SA-B-SZ-USD');
  equal(suggestAccount(['SYN-SA-OLD', 'SYN-SA-B'], { party: 'SYN-PTY-A', entity: 'SYN-LE-SZ', currency: 'USD', sibling: { account: 'SYN-SA-OLD', currency: 'CNY' } }, known), 'SYN-SA-OLD-USD');
  equal(suggestAccount([], { party: 'SYN-PTY-A', entity: 'SYN-LE-SZ', currency: 'USD', sibling: { account: 'SYN-SA-OLD-CNY', currency: 'CNY' } }, known), 'SYN-SA-OLD-USD');
  equal(suggestAccount([], { party: 'SYN-PTY-A', entity: 'SYN-LE-SZ', currency: 'CNY' }, known), 'SA-A-SZ-CNY');
  equal(suggestAccount(['SA-A-SZ-CNY'], { party: 'SYN-PTY-A', entity: 'SYN-LE-SZ', currency: 'CNY' }, known), 'SA-A-SZ-CNY-2');
});

test('开户：缺的先勾上、照别的客户先填；登上去的是哪几样', () => {
  const [done, fresh] = customerRowsOf([account('SYN-SA-A', 'A'), ...settledFor('SYN-SA-A')], [policy('A'), policy('B')], [contract('A'), contract('B')], now);
  const draft = customerDraft([fresh], habitsOf([done]), at);
  deepEqual(draft.on, { moment: true, estimate: false, cutoff: true, cycle: true, reweigh: false });
  deepEqual([draft.moment, draft.clock, draft.kind, draft.weekday, draft.basis], ['NETWORK_INTAKE_ADOPTED', '18:00', 'WEEKLY', '0', 'SYN-CON-B']);
  deepEqual(customerIssues([fresh], draft, ['SYN-SA-A']), {});
  match(customerIssues([fresh], { ...draft, account: 'SYN-SA-A' }, ['SYN-SA-A']).account ?? '', /有人用了/);
  deepEqual(accountEntry(fresh, draft).document, { accountId: 'SYN-SA-NEW', direction: 'RECEIVABLE', legalEntityId: 'SYN-LE-1', counterpartyId: 'B', currency: 'CNY', settlementPolicyId: 'SYN-SP-B', responsibilityBasis: 'SYN-CON-B' });
  deepEqual(partEntry('moment', 'X', draft), { kind: 'sell-billing-moment-adoption', document: { accountId: 'X', billingMoment: 'NETWORK_INTAKE_ADOPTED' } });
  equal(partEntry('moment', 'X', { ...draft, moment: 'SHIPMENT_MEMBERS_INTAKE_ADOPTED' }).kind, 'shipment-billing-moment-adoption');
  deepEqual(partEntry('cycle', 'X', draft).document, { accountId: 'X', kind: 'WEEKLY', closingWeekday: 0, since: '2026-12-26' });
  deepEqual(partEntry('cycle', 'X', { ...draft, kind: 'DAILY' }).document, { accountId: 'X', kind: 'DAILY', since: '2026-12-26' });
  deepEqual(cutoffEntry('X', { clock: '17:30', zone: 'Asia/Shanghai' }, 2).document, { accountId: 'X', timeZone: 'Asia/Shanghai', cutoffMinute: 1050, seenRevision: 2 });
});

test('先不定的不送；一样都没勾、又不是开户的不给登', () => {
  const [one] = customerRowsOf([account('SYN-SA-B', 'B')], [policy('B')], [contract('B')], now);
  const draft = customerDraft([one], {}, at);
  const off = { ...draft, on: { moment: false, estimate: false, cutoff: false, cycle: false, reweigh: false } };
  deepEqual(customerIssues([one], off, []), { none: '至少勾一样' });
  deepEqual(Object.keys(customerIssues([one], draft, [])), ['moment', 'clock', 'kind']);
});

test('几户一起定：定过的不动；没写价格来源的那一户，计费时点和估价另外单独定', () => {
  const rows = customerRowsOf([account('SYN-SA-A', 'A'), ...settledFor('SYN-SA-A').slice(1), account('SYN-SA-B', 'B'), account('SYN-SA-C', 'C')], [policy('A'), policy('B'), policy('C')], [contract('A'), contract('B'), contract('C', { sellPriceArrangement: undefined })], now);
  deepEqual(rowsFor('moment', rows).map(({ customer }) => customer), ['A', 'B']);
  deepEqual(rowsFor('cutoff', rows).map(({ customer }) => customer), ['B', 'C']);
  deepEqual(keptAlone(rows).map(({ customer }) => customer), ['C']);
  deepEqual(rowsFor('moment', [rows[2]]).length, 1);
});

test('没写价格来源的合同到期了，停着的货照样要带价格范围；合同没读到的，几时计费和估价先不给定', () => {
  const stall = row('billing-stall', { source: 'SELL_INITIATION', subject: 'SYN-P-1', moment: 'NETWORK_INTAKE_ADOPTED', account: 'SYN-SA-A', cause: 'SELL_BILLING_MOMENT_NOT_ADOPTED' });
  const old = contract('A', { sellPriceArrangement: undefined, effectiveEndsAt: '2026-12-01T00:00:00Z' });
  const [idle] = customerRowsOf([account('SYN-SA-A', 'A'), stall], [policy('A')], [old], now);
  ok(idle.idle && idle.asksScope);
  equal(customerDraft([idle], {}, at).scope, 'SYN-SCOPE');
  // 新一版写了价格来源，早先那一版接的货还是照登的范围找。
  ok(customerRowsOf([account('SYN-SA-A', 'A')], [policy('A'), policy('A', { version: 'v2', contractLabel: 'SYN-CON-A/v2' })], [old, contract('A', { version: 'v2' })], now)[0].asksScope);
  const estimated = row('pre-acceptance-estimate-adoption', { account_id: 'SYN-SA-A', pricing_scope_id: 'SYN-SCOPE-2' });
  equal(customerDraft([customerRowsOf([account('SYN-SA-A', 'A'), stall, estimated], [policy('A')], [old], now)[0]], {}, at).scope, 'SYN-SCOPE-2');
  const [blind] = customerRowsOf([account('SYN-SA-A', 'A'), stall], [policy('A')], null, now);
  deepEqual([rowsFor('moment', [blind]).length, rowsFor('estimate', [blind]).length, rowsFor('cutoff', [blind]).length], [0, 0, 1]);
});

test('几户一起定：头一户的价格范围不带给别家，用不到的不顺手登', () => {
  const rows = customerRowsOf([account('SYN-SA-C', 'C'), account('SYN-SA-A', 'A')], [policy('A'), policy('C')], [contract('A'), contract('C', { sellPriceArrangement: undefined })], now);
  const draft = customerDraft(rows, { moment: 'NETWORK_INTAKE_ADOPTED' }, at);
  equal(draft.scope, '');
  deepEqual(partEntry('moment', 'SYN-SA-A', draft).document, { accountId: 'SYN-SA-A', billingMoment: 'NETWORK_INTAKE_ADOPTED' });
  deepEqual(rowsFor('estimate', rows), []);
});

test('几时计费分逐件与整票两样：定了整票的，逐件的还停着就还要定，也只给选逐件的', () => {
  const whole = row('shipment-billing-moment-adoption', { account_id: 'SYN-SA-A', billing_moment: 'SHIPMENT_MEMBERS_INTAKE_ADOPTED' });
  const stall = row('billing-stall', { source: 'SELL_INITIATION', subject: 'SYN-P-1', moment: 'NETWORK_INTAKE_ADOPTED', account: 'SYN-SA-A', cause: 'SELL_BILLING_MOMENT_NOT_ADOPTED' });
  const of = (...more: SettlementParameterRow[]) => customerRowsOf([account('SYN-SA-A', 'A'), ...settledFor('SYN-SA-A').slice(1), ...more], [policy('A')], [contract('A')], now);
  const values = (rows: ReturnType<typeof of>) => momentChoices(rows).map(({ value }) => value);
  const each = ['NETWORK_INTAKE_ADOPTED', 'EFFECTIVE_DELIVERY_FINALIZED'];
  deepEqual([of()[0].gaps, values(of())], [['moment'], [...each, 'SHIPMENT_MEMBERS_INTAKE_ADOPTED']]);
  deepEqual([of(whole)[0].gaps, values(of(whole))], [[], each]);
  deepEqual([of(whole, stall)[0].gaps, values(of(whole, stall))], [['moment'], each]);
  deepEqual(values(of(stall)), each);
  deepEqual(values(of(settledFor('SYN-SA-A')[0], stall)), ['SHIPMENT_MEMBERS_INTAKE_ADOPTED']);
  equal(momentsText(of(settledFor('SYN-SA-A')[0], whole)[0], 'short'), '收寄时、整票收齐时');
  equal(rowsFor('moment', of(settledFor('SYN-SA-A')[0], whole)).length, 0);
});

test('有货停着等开户的，结算政策到期了也列得出来；别家的到期了不列', () => {
  const over = { effectiveEndsAt: '2026-12-01T00:00:00Z' };
  const [policies, contracts] = [[policy('A', over), policy('B', over)], [contract('A', { customerAccountId: 'SYN-ACC-A' }), contract('B', { customerAccountId: 'SYN-ACC-B' })]];
  deepEqual(customerRowsOf([], policies, contracts, now), []);
  const [late, ...others] = customerRowsOf([], policies, contracts, now, ['SYN-ACC-A']);
  deepEqual([others.length, late.customer, late.idle, late.gaps], [0, 'A', true, ['account', 'moment', 'cutoff', 'cycle']]);
  equal(customerDraft([late], {}, at).basis, 'SYN-CON-A');
  equal(customerRowsOf([], policies, contracts, now, ['']).length, 2);
  deepEqual([openingFor([late], 'SYN-ACC-A').length, openingFor([late], 'SYN-ACC-B').length, openingFor([late], '').length], [1, 0, 1]);
});

test('在用合同没有在用的结算政策管着的点得出来；写明不收销售价的不算；哪一本没读到都不说', () => {
  const contracts = [contract('A'), contract('B'), contract('C', { sellPriceArrangement: { sources: [], noSellPriceBasis: 'SYN-BASIS' } })];
  deepEqual(unsettledContracts([policy('A'), policy('B', { effectiveEndsAt: '2026-12-01T00:00:00Z' })], contracts, now).map(({ objectId }) => objectId), ['SYN-CON-B']);
  deepEqual([unsettledContracts(null, contracts, now), unsettledContracts([], null, now)], [[], []]);
});

test('钟点几种写法都认；头一张账单截到哪天与后端数得一样', () => {
  deepEqual(['18:00', '1800', '8：05', '24:00', '18', '6点'].map(minuteOf), [1080, 1080, 485, undefined, undefined, undefined]);
  equal(firstClosing({ kind: 'DAILY', weekday: '', monthDay: '', since: '2026-12-26' }), '2026-12-27');
  equal(firstClosing({ kind: 'WEEKLY', weekday: '6', monthDay: '', since: '2026-12-26' }), '2027-01-02');
  equal(firstClosing({ kind: 'MONTHLY', weekday: '', monthDay: '0', since: '2026-12-31' }), '2027-01-31');
  equal(firstClosing({ kind: 'MONTHLY', weekday: '', monthDay: '26', since: '2026-12-26' }), '2027-01-26');
  equal(firstClosing({ kind: 'WEEKLY', weekday: '', monthDay: '', since: '2026-12-26' }), undefined);
});

test('供应商：没开应付、审核人不是操作者、有账户的币种没定上限都要补；协议不在用的不催；协议没读到的说不准', () => {
  const pair = { supplier_id: 'S1', legal_entity_id: 'SYN-LE-1' };
  const rows = [row('supplier-payable-account', { ...pair, currency: 'CNY', account_id: 'SYN-SA-S1' }), row('supplier-payable-account', { ...pair, currency: 'USD', account_id: 'SYN-SA-S1U' }), row('supplier-audit-authority', { ...pair, auditor_id: 'SYN-ROLE-AP', revision: '1' }), row('audit-escalation-ceiling', { ...pair, currency: 'CNY', ceiling_minor: '500000', revision: '3' })];
  const [one, two] = supplierRowsOf(rows, [agreement('S1'), agreement('S2')], now);
  deepEqual([one.gaps, one.open, one.auditorVoid], [['auditor', 'ceiling'], ['USD'], true]);
  deepEqual(two.gaps, ['payable', 'auditor', 'ceiling']);
  deepEqual(supplierRowsOf(rows, [], now).map(({ idle, gaps }) => [idle, gaps]), [[true, []]]);
  equal(supplierRowsOf(rows, null, now)[0].idle, false);
  const [late] = supplierRowsOf([], [], now, 'S9|SYN-LE-1');
  deepEqual([late.supplier, late.entity, late.idle], ['S9', 'SYN-LE-1', true]);
  deepEqual(supplierDraft(one).lines, [
    { currency: 'CNY', account: 'SYN-SA-S1', opened: true, ceiling: null },
    { currency: 'USD', account: 'SYN-SA-S1U', opened: true, ceiling: null },
  ]);
});

test('供应商：审核人、再批的人、升级金额照现在的那一版改，没动的不交；再批的人不能是审核人自己', () => {
  const pair = { supplier_id: 'S1', legal_entity_id: 'SYN-LE-1' };
  const rows = [
    row('supplier-payable-account', { ...pair, currency: 'CNY', account_id: 'SYN-SA-S1' }),
    row('supplier-audit-authority', { ...pair, auditor_id: 'SYN#a', escalation_approver_id: 'SYN#b', revision: '2' }),
    row('audit-escalation-ceiling', { ...pair, currency: 'CNY', ceiling_minor: '500000', revision: '3' }),
  ];
  const [one] = supplierRowsOf(rows, [agreement('S1')], now);
  equal(supplierSettled(one), true);
  const draft = supplierDraft(one);
  deepEqual([draft.auditor, draft.approver, auditorChanged(one, draft)], ['SYN#a', 'SYN#b', false]);
  equal(auditorChanged(one, { ...draft, approver: '' }), true);
  deepEqual(auditorEntry(one, { auditor: 'SYN#c', approver: 'SYN#b' }).document, { supplierId: 'S1', legalEntityId: 'SYN-LE-1', auditorId: 'SYN#c', escalationApproverId: 'SYN#b', seenRevision: 2 });
  deepEqual(auditorEntry(one, { auditor: 'SYN#a', approver: '' }).document, { supplierId: 'S1', legalEntityId: 'SYN-LE-1', auditorId: 'SYN#a', seenRevision: 2 });
  deepEqual(Object.keys(auditorIssues(one, { ...draft, approver: 'SYN#a' })), ['approver']);
  deepEqual(Object.keys(auditorIssues(one, { ...draft, auditor: '' })), ['auditor']);
  deepEqual(auditorIssues(one, draft), {});
  const [line] = draft.lines;
  deepEqual([ceilingText(line, one, 2), ceilingText(line, one, undefined), ceilingChanged(line, one, 2)], ['5000.00', '', false]);
  deepEqual([ceilingChanged({ ...line, ceiling: '5,000' }, one, 2), ceilingChanged({ ...line, ceiling: '8000' }, one, 2)], [false, true]);
  ok(ceilingIssue('', 2, true));
  equal(ceilingIssue('', 2), undefined);
  deepEqual(ceilingEntry(one, { ...line, ceiling: '8000' }, 2).document, { supplierId: 'S1', legalEntityId: 'SYN-LE-1', currency: 'CNY', ceilingMinor: 800000, seenRevision: 3 });
});

test('供应商：册上早有这种币的应付账户就用它；金额按币种的小数位换算，0 也算数', () => {
  const rows = [account('SYN-SA-S1', 'S1', { direction: 'PAYABLE' })];
  const [one] = supplierRowsOf(rows, [agreement('S1')], now);
  const [line] = supplierDraft(one).lines;
  deepEqual([line.currency, line.account], ['CNY', 'SYN-SA-S1']);
  const scale = (currency: string) => (currency === 'JPY' ? 0 : 2);
  deepEqual(lineIssues({ ...line, ceiling: '1000' }, [line], one, { taken: ['SYN-SA-S1'], scale }), {});
  match(lineIssues({ ...line, account: 'SYN-SA-X' }, [line], one, { taken: ['SYN-SA-X'], scale }).account ?? '', /有人用了/);
  ok(lineIssues({ ...line, currency: 'JPY', account: 'N', ceiling: '10.5' }, [line], one, { taken: [], scale }).ceiling);
  equal(ceilingEntry(one, { ...line, ceiling: '1,000.5' }, 2).document.ceilingMinor, 100050);
  equal(ceilingEntry(one, { ...line, ceiling: '0' }, 2).document.ceilingMinor, 0);
  equal(payableEntry(one, line).document.settlementPolicyId, 'SYN-AG-S1');
  deepEqual(linkEntry(one, line).document, { supplierId: 'S1', legalEntityId: 'SYN-LE-1', currency: 'CNY', accountId: 'SYN-SA-S1' });
});

test('全公司：协议里要收费的情形才要定；协议没读到的说不知道；有停着的照样要定', () => {
  const charged = agreement('S1', { chargeConditions: [{ reason: 'BOOKING', charged: true, quantityForm: 'PER_BOOKING' }, { reason: 'CANCELLATION', charged: false }] });
  const stateOf = (rows: readonly SettlementParameterRow[], agreements: SupplierAgreementRecord[] | null) => Object.fromEntries(companyRowsOf(rows, agreements, now).map(({ key, state }) => [key, state]));
  const states = stateOf([row('settlement-moment', { moment: 'CONFIRM' })], [charged]);
  deepEqual([states.confirm, states.cut, states['trigger:BOOKING'], states['trigger:CANCELLATION'], states.basis, states.conversion], ['set', 'missing', 'missing', 'spare', 'missing', 'spare']);
  equal(stateOf([], null)['trigger:BOOKING'], 'unknown');
  equal(stateOf([row('billing-stall', { source: 'BUY_INITIATION', subject: 'O', moment: 'CANCELLATION', cause: 'OCCURRENCE_REASON_NOT_REGISTERED' })], [charged])['trigger:CANCELLATION'], 'missing');
  const blank = row('buy-evaluation-trigger', { occurrence_reason: 'BOOKING', moment: 'OCCURRENCE_FORMED', revision: '1' });
  equal(stateOf([blank], [charged])['trigger:BOOKING'], 'missing');
  equal(stateOf([blank, row('buy-evaluation-trigger', { ...blank.fields, fee_item_ref: 'SYN-FEE', revision: '2' })], [charged])['trigger:BOOKING'], 'set');
});

test('汇率：账户上用着几种币、哪几种还没定；只有一种币的不用定', () => {
  const usd = account('SYN-SA-U', 'U', { currency: 'USD' });
  deepEqual(conversionsOf([account('SYN-SA-A', 'A')]).missing, []);
  deepEqual(conversionsOf([account('SYN-SA-A', 'A'), usd]).missing, ['CNY', 'USD']);
  const set = conversionsOf([account('SYN-SA-A', 'A'), usd, account('SYN-SA-S', 'S', { currency: 'SGD' }), row('operating-conversion', { from_currency: 'USD', reporting_currency: 'CNY', series_id: 'SYN-FX' })]);
  deepEqual([set.reporting, set.missing], ['CNY', ['SGD']]);
});

test('停着的：客户费用认包裹，供应商成本认段与件数；同一句话的停因合着数', () => {
  const stalls = stallsOf([
    row('billing-stall', { source: 'SELL_REQUEST', subject: 'SYN-P-1', moment: 'NETWORK_INTAKE_ADOPTED', account: 'SYN-SA-A', cause: 'FEE_ITEM_MAPPING_INCOMPLETE', stoppedAt: '2026-12-21T00:00:00Z' }),
    row('billing-stall', { source: 'BUY_INITIATION', subject: 'SYN-O-1', occurrenceVersion: '1', moment: 'BOOKING', cause: 'OCCURRENCE_REASON_NOT_REGISTERED', supplier: 'S1', scope: 'SYN-SEG-1', parcel: 'SYN-P-2', parcels: '3', stoppedAt: '2026-12-20T00:00:00Z' }),
    row('billing-stall', { source: 'BUY_INITIATION', subject: 'SYN-O-2', occurrenceVersion: '1', moment: 'BOOKING', cause: 'FEE_ITEM_NOT_REGISTERED', stoppedAt: '2026-12-22T00:00:00Z' }),
  ]);
  deepEqual(stalls.map(({ buy, parcel, parcels }) => [buy, parcel, parcels]), [[true, 'SYN-P-2', 3], [false, 'SYN-P-1', 1], [true, '', 0]]);
  deepEqual(causeChoices(stalls).map(({ label }) => label), ['这种情形没定成本记哪项费用（2）', '有费用代码没归类（1）']);
  equal(customerStallNote(stalls.filter(({ buy }) => !buy)), '有 1 笔客户费用停着没算出来：有费用代码没归类（1 笔）。缺的补上以后系统自己接着算。');
  equal(customerStallNote([]), undefined);
  match(stallCause('SYN-UNKNOWN').short, /SYN-UNKNOWN/);
});

test('续办的答复：又停下、没答上来的不算办好；已经不停着的算', () => {
  deepEqual(resumeNote({ outcome: 'OPERATOR_RESUME_ANSWERED', items: [] }), { text: '已经不停着了', stuck: false });
  deepEqual(resumeNote({ outcome: 'OPERATOR_RESUME_ANSWERED', items: [{ result: 'RESUMED' }] }), { text: '已经重新去算', stuck: false });
  deepEqual(resumeNote({ outcome: 'OPERATOR_RESUME_ANSWERED', items: [{ result: 'STILL_STALLED', stillStalledOn: 'PRICE_CARD_NOT_CONFIGURED' }] }), { text: '又停下了：没有可用的价格表', stuck: true });
  ok(resumeNote({ outcome: 'OPERATOR_RESUME_NOT_ACCEPTED', items: [] }).stuck);
});

test('审核人：只认操作者标识；持审核授予的排前面', () => {
  deepEqual(['SYN-ISS#u1', 'SYN-ROLE', '#u1', 'SYN-ISS#', undefined].map(isOperatorAuditor), [true, false, false, false, false]);
  const held = { decisionKind: 'SUPPLIER_BILL_AUDIT', effectiveStartsAt: '2026-01-01T00:00:00Z' };
  const options = auditorOptionsOf([{ issuer: 'I', subject: 'b', name: '乙', grants: [] }, { issuer: 'I', subject: 'a', name: '甲', grants: [held] }, { issuer: 'I', subject: 'c', name: '丙', grants: [{ ...held, revocation: {} }] }], now);
  deepEqual(options.map(({ value, granted }) => [value, granted]), [['I#a', true], ['I#c', false], ['I#b', false]].sort((x, y) => Number(y[1]) - Number(x[1])));
  equal(auditorText('SYN-ROLE', new Map()), 'SYN-ROLE');
  equal(auditorText('I#a', new Map([['I#a', '甲']])), '甲');
  equal(auditorText('I#z', new Map()), 'z');
});
