import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { RefdataNames } from '../refdata-names';
import {
  billKey,
  billLabel,
  billNumberOf,
  billProgress,
  billProgressOrder,
  billNumberingKey,
  billNumberingKeyParts,
  billVersionNote,
  billVersionProblem,
  claimOfBillKey,
  claimedAmountProblem,
  claimedMinorOf,
  classificationChoices,
  currentExpectedCosts,
  differingClassificationWords,
  hasReceptionProblems,
  legacyBillNumberOf,
  linesForSupplier,
  lineDisposition,
  matchSummary,
  NO_EXPECTED_COST,
  operatorWords,
  payableLabel,
  payableNumberAbsenceNote,
  payableNumberName,
  payableNumberState,
  payableNumberStateOrder,
  receptionAnswerText,
  receptionPayload,
  receptionProblems,
  unrecordedSupplierCount,
  type ReceptionDraft,
} from './supplier-bills';
import type { SupplierBillReceptionRecord, SupplierExpectedCostRecord } from './api';

const bill = (overrides: Partial<SupplierBillReceptionRecord> = {}): SupplierBillReceptionRecord => ({
  claim: 'SYN-PARTY-CARRIER-TRUNK-01/INV-2610-001',
  claimVersion: '1',
  supplier: 'SYN-PARTY-CARRIER-TRUNK-01',
  legalEntity: 'SYN-LE-01',
  period: '2026-10',
  currency: 'CNY',
  lineCount: 3,
  matchCount: 3,
  totalClaimedAmount: '3300',
  classificationCounts: { MATCHED: 2, PRICE_VARIANCE: 1 },
  payableLineCount: 1,
  payableAmount: '1000',
  matchedWithoutPayableCount: 1,
  rejectedAmount: '0',
  openDisputeAmount: '0',
  undecidedAmount: '2300',
  auditAuthorityConfigured: true,
  auditAuthorityConfiguredNow: true,
  receivedAt: '2026-10-31T08:00:00Z',
  recordedAt: '2026-11-01T08:00:00Z',
  ...overrides,
});

test('账单号：先取服务端账单号册上的；旧行（主张标识形如「供应商/账单号」）从主张标识取回，取不到照旧显主张标识', () => {
  equal(billNumberOf({ claim: 'BILL-20261102-1', supplier: 'S', supplierBillNumber: 'INV-9' }), 'INV-9');
  equal(billNumberOf({ claim: 'SYN-PARTY-CARRIER-TRUNK-01/INV/2610-001', supplier: 'SYN-PARTY-CARRIER-TRUNK-01' }), 'INV/2610-001');
  equal(legacyBillNumberOf('SYN-BILL-DEMO-1', 'SYN-PARTY-CARRIER-TRUNK-01'), undefined);
  equal(legacyBillNumberOf('SYN-PARTY-CARRIER-TRUNK-01/', 'SYN-PARTY-CARRIER-TRUNK-01'), undefined);
  equal(billLabel({ claim: 'SYN-BILL-DEMO-1', supplier: 'SYN-PARTY-CARRIER-TRUNK-01' }), 'SYN-BILL-DEMO-1');
});

test('版本由系统排：排号的键、没排好时拦住登记、登记过的号醒目地说是重发', () => {
  equal(billNumberingKey('', 'INV-1'), '');
  equal(billNumberingKey('A', '  '), '');
  deepEqual(billNumberingKeyParts(billNumberingKey('A', ' INV-1 ')), { supplier: 'A', billNumber: 'INV-1' });
  equal(billVersionProblem({ status: 'idle' }), null);
  match(billVersionProblem({ status: 'loading' }) ?? '', /查完再登记/);
  match(billVersionProblem({ status: 'failed' }) ?? '', /重试/);
  const ready = (takenVersions: string[], version: string) => ({ status: 'ready', version, replacesPendingDraft: false, takenVersions }) as const;
  equal(billVersionProblem(ready([], '1')), null);
  deepEqual(billVersionNote(ready([], '1')), { text: '这家供应商的这个账单号第一次登记。', caution: false });
  const again = billVersionNote(ready(['1', '2'], '3'));
  equal(again.caution, true);
  match(again.text, /已经登记过 2 版/);
  match(again.text, /第 3 次来件/);
});

test('账单走到哪一步：先说要人动手的那件', () => {
  equal(billProgress(bill()).label, '待审核');
  equal(billProgress(bill({ auditAuthorityConfiguredNow: false })).label, '审核人未配置');
  // 审核人登没登看此刻的审核授权册：接收时没登、后来补登了，就是待审核，不再说未配置；接收时登了、后来册上没有了，照此刻说。
  equal(billProgress(bill({ auditAuthorityConfigured: false, auditAuthorityConfiguredNow: true })).label, '待审核');
  equal(billProgress(bill({ auditAuthorityConfigured: true, auditAuthorityConfiguredNow: false })).label, '审核人未配置');
  // 都给过结果但还有争议没解；争议解完（或一段争议都没有）即已审完，拒绝的那几段也算审完。
  equal(billProgress(bill({ undecidedAmount: '0', openDisputeAmount: '500' })).label, '有争议待再审');
  deepEqual(billProgress(bill({ undecidedAmount: '0', openDisputeAmount: '0', rejectedAmount: '300' })), { label: '已审完', tone: 'good' });
});

test('对上情况：分类经用语词典说中文，不出英文码', () => {
  equal(matchSummary(bill({ classificationCounts: { MATCHED: 3 } })), '3 行全对上');
  const summary = matchSummary(bill({ classificationCounts: { MATCHED: 1, PRICE_VARIANCE: 1, NO_MATCHING_OCCURRENCE: 1 } }));
  equal(summary, '对上 1/3 行 · 找不到对应的成本 1 · 价格不符 1');
  equal(/[A-Z_]{4,}/.test(summary), false);
  equal(matchSummary(bill({ lineCount: 2, classificationCounts: { MATCHED: 1 } })), '对上 1/2 行 · 没有匹配记录 1');
});

test('一行走到哪一步：还有没审的金额就摆审核；只剩争议说待再审；都给过结果说已审完', () => {
  deepEqual(lineDisposition({ undecidedAmount: '300', openDisputeAmount: '0' }), { label: '待审核', tone: 'warn', auditable: true });
  deepEqual(lineDisposition({ undecidedAmount: '0', openDisputeAmount: '200' }), { label: '有争议待再审', tone: 'warn', auditable: false });
  equal(lineDisposition({ undecidedAmount: '0', openDisputeAmount: '0' }).label, '已审完');
});

test('应付以应付单号为主标识；没号照旧显应付标识，按记下的原因说', () => {
  equal(payableNumberName, '应付单号');
  equal(payableLabel({ payable: 'PAYABLE-1', documentNumber: 'AP-202611-00001' }), 'AP-202611-00001');
  equal(payableLabel({ payable: 'PAYABLE-1' }), 'PAYABLE-1');
  equal(payableNumberAbsenceNote({ documentNumber: 'AP-202611-00001' }), undefined);
  equal(payableNumberAbsenceNote({ documentNumberAbsence: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED' }), '开立时单据编号时区未配置，无单据号');
  equal(payableNumberAbsenceNote({ documentNumberAbsence: 'ISSUED_BEFORE_NUMBERING' }), '上线前开立，无单据号');
});

test('操作证据：登了姓名说姓名，没登说短名；缺席说不记提交方；审核人不带前缀同样认', () => {
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#syn-operator-config-01'), 'syn-operator-con…');
  equal(operatorWords(undefined), '不记提交方');
  const names = new Map([['http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', '配置员甲']]);
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', names), '配置员甲');
  equal(operatorWords('http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', names), '配置员甲');
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#syn-operator-config-01', names), 'syn-operator-con…');
});

const cost = (overrides: Partial<SupplierExpectedCostRecord>): SupplierExpectedCostRecord => ({
  version: 'V1',
  occurrence: 'TCO-1',
  occurrenceReason: 'ACTUAL_FULFILLMENT',
  occurrenceVersion: 'V1',
  occurredAt: '2026-10-30T00:00:00Z',
  feeItem: 'FEE-TRUNK',
  purchaseRuleVersion: 'PLAN@v1',
  agreement: 'AGR/v3',
  evaluation: 'EVAL-1',
  originalCurrency: 'CNY',
  originalAmount: '8500',
  settlementCurrency: 'CNY',
  settlementAmount: '8500',
  recordedAt: '2026-10-30T00:00:00Z',
  ...overrides,
});

test('能拿来对账的预期成本只列所选供应商的、当前那一版、同币种的', () => {
  const costs = [
    cost({ version: 'V1', supplier: 'TRUNK' }),
    cost({ version: 'V2', priorVersion: 'V1', correctionReason: 'R', supplier: 'TRUNK' }),
    cost({ version: 'W1', withdrawn: true, supplier: 'TRUNK' }),
    cost({ version: 'U1', settlementCurrency: 'USD', supplier: 'TRUNK' }),
    cost({ version: 'L1', supplier: 'LM' }),
    cost({ version: 'OLD' }),
  ];
  deepEqual(
    currentExpectedCosts(costs, 'CNY', 'TRUNK').map((item) => item.version),
    ['V2'],
  );
  deepEqual(
    currentExpectedCosts(costs, '', 'TRUNK').map((item) => item.version),
    ['V2', 'U1'],
  );
  deepEqual(
    currentExpectedCosts(costs, 'CNY', 'LM').map((item) => item.version),
    ['L1'],
  );
  // 没选供应商一份都不列；没记供应商的旧行哪一家都不列，只计数。
  deepEqual(currentExpectedCosts(costs, 'CNY', ''), []);
  equal(unrecordedSupplierCount(costs, 'CNY'), 1);
  equal(unrecordedSupplierCount(costs, 'USD'), 0);
});

test('换了供应商，各行选的别家预期成本连同对上方式清掉，找不到对应的成本与本家的留着', () => {
  const line = (expected: string, classification: string) => ({ expected, classification, claimed: '8500', feeItem: '', basis: '' });
  const lines = [line('V2', 'MATCHED'), line('L1', 'MATCHED'), line(NO_EXPECTED_COST, 'NO_MATCHING_OCCURRENCE'), line('', '')];
  deepEqual(linesForSupplier(lines, [cost({ version: 'V2', supplier: 'TRUNK' })]), [
    line('V2', 'MATCHED'),
    line('', ''),
    line(NO_EXPECTED_COST, 'NO_MATCHING_OCCURRENCE'),
    line('', ''),
  ]);
});

test('对上方式照匹配门的形状给：金额相等才能选已对上，没有预期成本只能选找不到对应的成本', () => {
  deepEqual(classificationChoices('V1', '8500', '8500').map((option) => option.value), ['MATCHED', 'DUPLICATE_BILLING']);
  deepEqual(classificationChoices('V1', '9000', '8500').map((option) => option.value), ['QUANTITY_VARIANCE', 'PRICE_VARIANCE', 'DUPLICATE_BILLING']);
  deepEqual(classificationChoices(NO_EXPECTED_COST, '9000', undefined).map((option) => option.value), ['NO_MATCHING_OCCURRENCE']);
  deepEqual(classificationChoices('', '9000', undefined), []);
  equal(classificationChoices('V1', '8500', '8500')[0].label, '已对上');
});

const draft = (overrides: Partial<ReceptionDraft> = {}): ReceptionDraft => ({
  supplier: 'SYN-PARTY-CARRIER-TRUNK-01',
  legalEntity: 'SYN-LE-01',
  billNumber: 'INV-2610-001',
  version: '1',
  period: '2026-10',
  currency: 'CNY',
  receivedAt: '2026-11-01T08:00:00Z',
  supplementsClaim: '',
  lines: [
    { expected: 'V1', classification: 'MATCHED', claimed: '85.00', feeItem: '', basis: '' },
    { expected: NO_EXPECTED_COST, classification: 'NO_MATCHING_OCCURRENCE', claimed: '3', feeItem: 'FEE-OTHER', basis: '查过 10 月干线' },
  ],
  ...overrides,
});

const costs = new Map([['V1', { feeItem: 'FEE-TRUNK', settlementAmount: '8500' }]]);
const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2]]) } as RefdataNames;

test('登记表单的本地检查：缺格、金额写法、对上方式与依据', () => {
  const now = Date.parse('2026-11-02T00:00:00Z');
  equal(hasReceptionProblems(receptionProblems(draft(), costs, now, names)), false);
  const blank = receptionProblems(draft({ supplier: '', billNumber: ' ', receivedAt: '2026-11-03T00:00:00Z', lines: [] }), costs, now, names);
  ok(blank.fields.supplier && blank.fields.billNumber && blank.fields.receivedAt && blank.fields.lines);
  const lines = receptionProblems(
    draft({
      lines: [
        { expected: 'V1', classification: 'MATCHED', claimed: '90.00', feeItem: '', basis: '' },
        { expected: 'V1', classification: 'PRICE_VARIANCE', claimed: '12.555', feeItem: '', basis: ' ' },
        { expected: '', classification: '', claimed: '1', feeItem: '', basis: '' },
        { expected: NO_EXPECTED_COST, classification: 'NO_MATCHING_OCCURRENCE', claimed: '1', feeItem: '', basis: '查过' },
      ],
    }),
    costs,
    now,
    names,
  ).lines;
  ok(lines[0].classification, '金额不等却选已对上要拦');
  ok(lines[1].claimed && lines[1].basis, '金额写坏、差异不带依据要拦');
  ok(lines[2].expected);
  ok(lines[3].feeItem, '找不到对应的成本要人填费用项目');
});

// 财务照账单读的是元：填 19.20 就是 1920 分，与预期成本比、交给接收口都按换过的最小单位。
test('主张金额照账单按元填，按币种的小数位换成最小单位；小数位多了、币种小数位没读到都拦', () => {
  equal(claimedMinorOf('85.00', 2), '8500');
  equal(claimedMinorOf('1,234.5', 2), '123450');
  equal(claimedMinorOf('12.555', 2), '');
  equal(claimedMinorOf('0', 2), '');
  equal(claimedMinorOf('85', undefined), '');
  equal(claimedAmountProblem('85', 2), null);
  match(claimedAmountProblem('12.555', 2) ?? '', /小数至多 2 位/);
  match(claimedAmountProblem('85', undefined) ?? '', /先选币种/);
  match(claimedAmountProblem('0.00', 2) ?? '', /大于 0/);
  const unscaled = receptionProblems(draft(), costs, Date.parse('2026-11-02T00:00:00Z'), { countries: new Map(), currencies: new Map() });
  ok(unscaled.lines[0].claimed, '币种小数位没读到时不猜');
});

test('接收载荷：主张标识由调用方交进来、账单号单放一格、行号从 1 起、已对上不带依据、可缺的格缺就不写', () => {
  const payload = receptionPayload(draft(), costs, 'BILL-20261102-030405-ABC', names);
  equal(payload.claim, 'BILL-20261102-030405-ABC');
  equal(payload.supplierBillNumber, 'INV-2610-001');
  deepEqual(payload.lines, [
    { line: '1', feeItem: 'FEE-TRUNK', claimed: '8500' },
    { line: '2', feeItem: 'FEE-OTHER', claimed: '300' },
  ]);
  deepEqual(payload.directives, [
    { line: '1', classification: 'MATCHED', expectedVersion: 'V1' },
    { line: '2', classification: 'NO_MATCHING_OCCURRENCE', basis: '查过 10 月干线' },
  ]);
  equal('supplementsClaim' in payload, false);
  equal(receptionPayload(draft({ supplementsClaim: 'X/INV-0' }), costs, 'BILL-1').supplementsClaim, 'X/INV-0');
});

test('接收答复说人话：受理、审核人未配置、重复、版本冲突、未受理、未配置、预期成本不是当前版', () => {
  equal(receptionAnswerText({ outcome: 'BILL_RECEIVED' }, 'INV-1'), '已登记账单 INV-1，对上的行可以在右栏审核。');
  match(receptionAnswerText({ outcome: 'BILL_RECEIVED', auditAuthority: 'UNCONFIGURED' }, 'INV-1'), /还没有登记审核人/);
  match(receptionAnswerText({ outcome: 'EXISTING_RESULT' }, 'INV-1'), /已经登记过了/);
  match(receptionAnswerText({ outcome: 'VERSION_CONFLICT' }, 'INV-1'), /系统已经排到下一版/);
  match(receptionAnswerText({ outcome: 'SOURCE_NOT_ACCEPTED' }, 'INV-1'), /没有登记/);
  match(receptionAnswerText({ outcome: 'BILL_UNDECIDED', undecidedReason: 'CONVERSION_UNCONFIGURED' }, 'INV-1'), /换算依据.*未配置/);
  equal(
    receptionAnswerText({ outcome: 'EXPECTED_COST_NOT_CURRENT', notCurrent: { line: '2', version: 'V1', withdrawn: false, successor: 'V2' } }, 'INV-1'),
    '没有登记：第 2 行选的预期成本 V1 已经被更正过（现在是 V2），改选当前那一版再登记。',
  );
  match(receptionAnswerText({ outcome: 'SUPPLIER_BILL_NUMBER_CONFLICT', registeredClaim: 'BILL-OLD' }, 'INV-1'), /账单号 INV-1 已经登记过/);
  match(receptionAnswerText({ outcome: 'CLAIM_SUPPLIER_CONFLICT', registeredSupplier: 'SUP-A' }, 'INV-1', () => '甲公司'), /是甲公司的，同一份账单的新版本不能换供应商/);
});

test('接收答复说人话：选了别家供应商的预期成本、选了没记供应商的预期成本（ADR-0358）', () => {
  const names: Record<string, string> = { 'SYN-PARTY-CARRIER-LM-01': '合成末端承运方' };
  const supplierName = (id: string) => names[id] ?? id;
  equal(
    receptionAnswerText(
      { outcome: 'EXPECTED_COST_SUPPLIER_MISMATCH', expectedCostSupplier: { line: '1', version: 'L1', supplier: 'SYN-PARTY-CARRIER-LM-01' } },
      'INV-1',
      supplierName,
    ),
    '没有登记：第 1 行选的预期成本 L1 是合成末端承运方的，不是这张账单的供应商的。改选这家的预期成本，或改成「找不到对应的成本」。',
  );
  // 取不到名称时退回标识。
  match(
    receptionAnswerText(
      { outcome: 'EXPECTED_COST_SUPPLIER_MISMATCH', expectedCostSupplier: { line: '1', version: 'L1', supplier: 'SYN-PARTY-UNKNOWN' } },
      'INV-1',
      supplierName,
    ),
    /是SYN-PARTY-UNKNOWN的/,
  );
  match(receptionAnswerText({ outcome: 'EXPECTED_COST_SUPPLIER_MISMATCH' }, 'INV-1'), /别家供应商/);
  match(
    receptionAnswerText({ outcome: 'EXPECTED_COST_SUPPLIER_UNRECORDED', expectedCostSupplier: { line: '2', version: 'OLD' } }, 'INV-1'),
    /第 2 行选的预期成本 OLD 还没记是哪家供应商的.*补记/,
  );
  equal(/[A-Z_]{8,}/.test(receptionAnswerText({ outcome: 'EXPECTED_COST_SUPPLIER_UNRECORDED' }, 'INV-1')), false);
});

test('对不上的分类从取值表取界面词：不含已对上，不出英文码', () => {
  const words = differingClassificationWords();
  ok(words.includes('价格不符') && words.includes('找不到对应的成本'));
  equal(words.includes('已对上'), false);
  equal(/[A-Z_]{4,}/.test(words), false);
});

test('状态胶囊的先后表盖住两个判法答得出的每一格，先要人动手的在前', () => {
  const progress = [
    bill(),
    bill({ auditAuthorityConfiguredNow: false }),
    bill({ undecidedAmount: '0', openDisputeAmount: '300' }),
    bill({ undecidedAmount: '0' }),
  ].map((row) => billProgress(row).label);
  deepEqual(progress, [...billProgressOrder]);
  deepEqual([payableNumberState({ documentNumber: 'AP-202611-00001' }).label, payableNumberState({}).label], [...payableNumberStateOrder]);
});

test('选中的账单不在页上时按主张读回：从 billKey 取回主张身份，主张标识里带斜杠也取得对', () => {
  const key = billKey({ claim: 'SYN-PARTY-1/INV/2610-001', claimVersion: '2' });
  equal(claimOfBillKey(key), 'SYN-PARTY-1/INV/2610-001');
});

test('账单接收未受理：页面那句之后接服务端的原因与那一格', () => {
  equal(
    receptionAnswerText({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '册上没有行 L1 点名的预期成本版本：SYN-COST-9', field: 'directives' }, 'B-1'),
    '没有登记：账单内容立不起来——选的预期成本不在册上，或金额与所选的对上方式不符（已对上要金额一样，数量或价格不符要金额不一样）。' +
      '原因：册上没有行 L1 点名的预期成本版本：SYN-COST-9；不成立的那一格：逐行对上方式。',
  );
});
