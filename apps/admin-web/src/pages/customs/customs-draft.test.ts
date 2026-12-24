// Covers: 清关设置几张表单拆成的登记步骤，与断了再按、同事先改时怎么接着登
import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { customsBookOf, type CustomsRecords, type NetworkSources } from './customs-book';
import { asksPayer, blankSteps, caseIssues, caseSteps, coverageSteps, gateSteps, pathSteps, payerSteps, portDraftOf, portIssues, portSteps, readingSteps, startIssue, zoneSteps, type CaseDraft, type CustomsStep } from './customs-draft';
import { runCustoms, type CustomsRunTools, type LandedCustoms } from './customs-run';

const at = Date.parse('2026-12-23T08:00:00Z');
const none: CustomsRecords = { ports: [], paths: [], zones: [], rules: [], readings: [], coverages: [], gates: [], duty: [], weight: [] };
const noNetwork: NetworkSources = { lines: [], connections: [], areas: [], nodes: [] };
const bookOf = (records: Partial<CustomsRecords> = {}, network: Partial<NetworkSources> = {}) => customsBookOf({ ...none, ...records }, { ...noNetwork, ...network }, new Set(['CN', 'US', 'SG']), at);
const word = (step: string) => step;

test('一个口岸连同它的路径一起登，编码接着口岸编', () => {
  const draft = { ...portDraftOf(undefined, 'CN', 'EXPORT'), code: 'SYN-PORT-A', name: '合成口岸' };
  equal(portIssues(draft, bookOf(), false).ways.EXPORT?.mode, '写上怎么申报');
  draft.ways[0].mode = 'SYN-MODE';
  deepEqual(portIssues(draft, bookOf(), false), { ways: {} });
  const steps = portSteps(draft, undefined);
  deepEqual(steps.map((s) => s.kind), ['candidate-port', 'declaration-path']);
  deepEqual(steps[1].payload, { pathRef: 'SYN-PORT-A-EX', portRef: 'SYN-PORT-A', direction: 'EXPORT', declarationMode: 'SYN-MODE' });
});

test('没改动的口岸和路径不白登一版', () => {
  const book = bookOf({
    ports: [{ port: 'SYN-PORT-A', displayName: '合成口岸', country: 'CN', appliesFrom: '2026-01-01T00:00:00Z' }],
    paths: [{ path: 'SYN-PATH', port: 'SYN-PORT-A', direction: 'EXPORT', declarationMode: 'SYN-MODE', appliesFrom: '2026-01-01T00:00:00Z' }],
  });
  const port = book.ports.get('SYN-PORT-A')!;
  deepEqual(portSteps(portDraftOf(port, ''), port), []);
  deepEqual(pathSteps({ code: 'SYN-PATH', port: 'SYN-PORT-A', direction: 'EXPORT', mode: 'SYN-MODE' }, port.paths[0]), []);
  equal(pathSteps({ code: 'SYN-PATH', port: 'SYN-PORT-A', direction: 'EXPORT', mode: 'SYN-MODE-2' }, port.paths[0])[0].versioned?.seen, '2026-01-01T00:00:00Z');
});

test('等放行的那一步连同税费、毛重两条规则一起登；不用等的只登一条', () => {
  const release = gateSteps('SYN-PROC', 'OUTBOUND_RELEASE', { wait: 'release', duty: 'paid', weight: 'limit', delta: '0.5', unit: 'KG' }, undefined, '出库');
  deepEqual(release.map((s) => s.kind), ['gate-catalog', 'duty-payment-gate-rule', 'weight-discrepancy-gate-rule']);
  deepEqual(release[1].payload, { action: 'OUTBOUND_RELEASE', boundaryRef: 'SYN-PROC', acceptCoverage: ['COVERED'], acceptDelta: ['NO_DELTA', 'EXCESS'], acceptValidity: ['VALID'] });
  deepEqual(gateSteps('SYN-PROC', 'OUTBOUND_RELEASE', { wait: 'open', duty: 'ignore', weight: 'ignore', delta: '', unit: 'KG' }, undefined, '出库').map((s) => s.payload), [{ action: 'OUTBOUND_RELEASE', boundaryRef: 'SYN-PROC', notGuarded: true }]);
  deepEqual(gateSteps('SYN-PROC', 'OUTBOUND_RELEASE', { wait: '', duty: 'ignore', weight: 'ignore', delta: '', unit: 'KG' }, undefined, '出库'), []);
});

const caseDraft = (over: Partial<CaseDraft> = {}): CaseDraft => ({ jurisdiction: 'SYN-JUR', countries: ['US'], direction: 'IMPORT', procedure: 'SYN-PROC', required: 'yes', basis: 'SYN-BASIS', steps: blankSteps(), reading: 'SYN-READING', ...over });

test('定要不要立清关单时，管哪些国家和回执读法一起登；不用立的不登后面几样', () => {
  const book = bookOf();
  deepEqual(caseIssues(caseDraft(), book), { steps: {} });
  deepEqual([...new Set(caseSteps(caseDraft(), book, word).map((s) => s.kind))], ['jurisdiction-coverage', 'case-requirement', 'interpretation-rule']);
  equal(caseSteps(caseDraft(), book, word).length, 8);
  deepEqual(caseSteps(caseDraft({ required: 'no' }), book, word).map((s) => s.kind), ['jurisdiction-coverage', 'case-requirement']);
  const held = bookOf({ rules: [{ jurisdiction: 'SYN-JUR', direction: 'IMPORT', procedure: 'SYN-PROC', required: true, basis: 'x' }] });
  match(caseIssues(caseDraft(), held).procedure ?? '', /不能改/);
});

test('头一次归区从网点自己起用那天算起，改归属的不带', () => {
  const network = { nodes: [{ code: 'SYN-A', version: 1, displayName: '甲', effectiveFrom: '2026-01-01T00:00:00Z' }, { code: 'SYN-B', version: 1, displayName: '乙', effectiveFrom: '2026-01-01T00:00:00Z' }] } as unknown as Partial<NetworkSources>;
  const book = bookOf({ zones: [{ node: 'SYN-B', zone: 'US', appliesFrom: '2026-02-01T00:00:00Z' }] }, network);
  const steps = zoneSteps(book.nodes, 'CN');
  deepEqual(steps.map((s) => [s.versioned?.subject, s.versioned?.at, s.versioned?.seen]), [
    ['SYN-A', '2026-01-01T00:00:00Z', undefined],
    ['SYN-B', undefined, '2026-02-01T00:00:00Z'],
  ]);
  equal(startIssue('2026-02-01T00:00:00Z', steps), '要晚于上一版的起用时间');
  equal(startIssue('2026-02-01T00:00:01Z', steps), undefined);
  deepEqual(zoneSteps(book.nodes, 'US').map((s) => s.versioned?.subject), ['SYN-A']);
});

test('回执读法只登改了的那几层', () => {
  const book = bookOf({ readings: [{ layer: 'RELEASE_RESULT', jurisdiction: 'SYN-JUR', rule: 'OLD', appliesFrom: '2026-01-01T00:00:00Z' }] });
  const rules = { REGULATORY_RECEIPT: '', BUSINESS_ACCEPTANCE: 'NEW', PROCESS_DECISION: '', ASSESSED_DUTY: '', RELEASE_RESULT: 'OLD', DISPOSITION_DECISION: '' };
  deepEqual(readingSteps(book, 'SYN-JUR', rules).map((s) => s.payload.resultLayer), ['BUSINESS_ACCEPTANCE']);
});

/** 一本记在内存里的册：同起点同内容答已在册，不同内容答冲突。 */
function shelf(answers: (string | null)[] = []) {
  const rows: { kind: string; subject: string; at: string; body: string }[] = [];
  const sent: string[] = [];
  const tools: CustomsRunTools = {
    starts: async (step) => ({ kind: 'outcome', status: 200, body: rows.filter((r) => r.kind === step.kind && r.subject === step.versioned?.subject).map((r) => r.at) }),
    register: async (kind, snapshot) => {
      const { appliesFrom = '', ...rest } = snapshot as Record<string, string>;
      const subject = rest.portRef ?? rest.nodeRef ?? rest.jurisdictionRef ?? '';
      sent.push(`${kind} ${appliesFrom}`);
      const script = answers.shift();
      const held = rows.find((r) => r.kind === kind && r.subject === subject && r.at === appliesFrom);
      const body = JSON.stringify(rest);
      if (!held && script !== 'lost') rows.push({ kind, subject, at: appliesFrom, body });
      if (script === 'lost' || script === 'landed but unheard') return { kind: 'noAnswer' } as never;
      return { kind: 'outcome', status: 201, body: { outcome: !held ? 'REGISTERED' : held.body === body ? 'EXISTING' : 'CONTENT_CONFLICT' } } as never;
    },
  };
  return { tools, rows, sent };
}
const portStep = (name: string, seen?: string): CustomsStep => ({ kind: 'candidate-port', what: `口岸「${name}」`, payload: { portRef: 'SYN-P', displayName: name, country: 'CN' }, versioned: { subject: 'SYN-P', seen } });

test('登到一半关了表单选「停下」，后面的几条不再登', async () => {
  const { tools, rows } = shelf([]);
  const zone: CustomsStep = { kind: 'node-zone', what: '网点', payload: { nodeRef: 'SYN-N', zoneRef: 'CN' }, versioned: { subject: 'SYN-N' } };
  equal(await runCustoms([portStep('甲'), zone], { pressed: '2026-12-23T08:00:00Z' }, new Map(), tools, () => !rows.length), '停下了');
  equal(rows.length, 1);
});

test('没等到答复再按一次照原来的起点重交，登上过的不多出一版', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf(['landed but unheard']);
  match(await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:00:00Z' }, landed, tools), /再按一次/);
  equal(await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:01:00Z' }, landed, tools), '');
  equal(rows.length, 1);
});

test('没等到答复又改了内容，接着自己那一版另登一版', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf(['landed but unheard']);
  await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:00:00Z' }, landed, tools);
  equal(await runCustoms([portStep('乙')], { pressed: '2026-12-23T08:01:00Z' }, landed, tools), '');
  deepEqual(rows.map((r) => r.at), ['2026-12-23T08:00:00Z', '2026-12-23T08:01:00Z']);
});

test('打开之后同事登了新的一版就停下，不盖过去', async () => {
  const { tools, rows, sent } = shelf();
  rows.push({ kind: 'candidate-port', subject: 'SYN-P', at: '2026-12-22T00:00:00Z', body: '{}' });
  match(await runCustoms([portStep('甲', '2026-01-01T00:00:00Z')], { pressed: '2026-12-23T08:00:00Z' }, new Map(), tools), /刚有人改过/);
  equal(sent.length, 0);
  ok(await runCustoms([portStep('甲', '2026-12-22T00:00:00Z')], { pressed: '2026-12-23T08:00:00Z' }, new Map(), tools) === '');
});

// Covers: 自己那一版定在将来、送出去没登上；其间同事登了一版马上起用的——起点比自己定的早，也认得出是别人改的。
test('定在将来的没登上，其间同事改过也认得出', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows, sent } = shelf(['lost']);
  match(await runCustoms([portStep('甲', '2026-01-01T00:00:00Z')], { pressed: '2026-12-23T08:00:00Z', chosen: '2027-02-01T00:00:00Z' }, landed, tools), /再按一次/);
  rows.push({ kind: 'candidate-port', subject: 'SYN-P', at: '2026-12-22T00:00:00Z', body: '{}' });
  match(await runCustoms([portStep('甲', '2026-01-01T00:00:00Z')], { pressed: '2026-12-23T08:00:00Z', chosen: '2027-02-01T00:00:00Z' }, landed, tools), /刚有人改过/);
  equal(sent.length, 1);
});

// Covers: 没登上以后改了起用时间，照改过的登；从前会照头一次按的那一刻登，将来的改动当场生效。
test('没登上的改了起用时间就照新时间登', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf(['lost']);
  await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:00:00Z' }, landed, tools);
  equal(await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:01:00Z', chosen: '2027-02-01T00:00:00Z' }, landed, tools), '');
  deepEqual(rows.map((r) => r.at), ['2027-02-01T00:00:00Z']);
});

test('其实登上了的，改时间要先告诉人，再按一次只登剩下的', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf(['landed but unheard']);
  const way: CustomsStep = { kind: 'declaration-path', what: '申报路径 W', payload: { pathRef: 'W', portRef: 'SYN-P' }, versioned: { subject: 'SYN-P' } };
  await runCustoms([portStep('甲'), way], { pressed: '2026-12-23T08:00:00Z' }, landed, tools);
  const later = { pressed: '2026-12-23T08:01:00Z', chosen: '2027-02-01T00:00:00Z' };
  match(await runCustoms([portStep('甲'), way], later, landed, tools), /已经登上了，2026-12-23 08:00 起用，时间改不了。再按一次，剩下的照新时间登/);
  equal(await runCustoms([portStep('甲'), way], later, landed, tools), '');
  deepEqual(rows.map((r) => [r.kind, r.at]), [['candidate-port', '2026-12-23T08:00:00Z'], ['declaration-path', '2027-02-01T00:00:00Z']]);
});

// Covers: 定在将来的那一版登上了、答复丢了，又改了内容：同一时间登不进去，换到它之后说清先用哪一版，再按才登。
test('排在将来的那一版撤不回来，改过的只能排在它后头', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf(['landed but unheard']);
  const pressed = '2026-12-23T08:00:00Z';
  await runCustoms([portStep('甲')], { pressed, chosen: '2027-03-01T00:00:00Z' }, landed, tools);
  match(await runCustoms([portStep('乙')], { pressed, chosen: '2027-03-01T00:00:00Z' }, landed, tools), /2027-03-01 00:00 起用，撤不回来。新的要定在它之后/);
  equal(await runCustoms([portStep('乙')], { pressed, chosen: '2027-04-01T00:00:00Z' }, landed, tools), '');
  deepEqual(rows.map((r) => r.at), ['2027-03-01T00:00:00Z', '2027-04-01T00:00:00Z']);
});

// Covers: 明明白白没收的不算交过，下一次照当时按的那一刻登。
test('没权限被拒以后再按，从再按的那一刻算', async () => {
  const landed: LandedCustoms = new Map();
  const { tools, rows } = shelf();
  match(await runCustoms([portStep('甲')], { pressed: '2026-12-23T08:00:00Z' }, landed, { ...tools, register: async () => ({ kind: 'notGranted' }) as never }), /没有登记权限/);
  equal(await runCustoms([portStep('甲')], { pressed: '2026-12-23T09:00:00Z' }, landed, tools), '');
  deepEqual(rows.map((r) => r.at), ['2026-12-23T09:00:00Z']);
});

test('登过不能改的那几样，内容不一样时说清楚', async () => {
  const { tools } = shelf();
  const rule = (required: boolean): CustomsStep => ({ kind: 'case-requirement', what: '要不要立清关单', payload: { jurisdictionRef: 'SYN-JUR', direction: 'IMPORT', procedureRef: 'P', required, basis: 'b' } });
  equal(await runCustoms([rule(true)], { pressed: '2026-12-23T08:00:00Z' }, new Map(), tools), '');
  match(await runCustoms([rule(false)], { pressed: '2026-12-23T08:00:00Z' }, new Map(), tools), /登过的不能改/);
});

// Covers: 自己刚登上、登了不能改的那一条，改了内容再按：说是自己登上的，不赖别人。
test('刚登上又改的说得清是自己登的', async () => {
  const landed: LandedCustoms = new Map();
  const { tools } = shelf(['landed but unheard']);
  const rule = (required: boolean): CustomsStep => ({ kind: 'case-requirement', what: '要不要立清关单', payload: { jurisdictionRef: 'SYN-JUR', direction: 'IMPORT', procedureRef: 'P', required, basis: 'b' } });
  match(await runCustoms([rule(true)], { pressed: '2026-12-23T08:00:00Z' }, landed, tools), /再按一次/);
  match(await runCustoms([rule(false)], { pressed: '2026-12-23T08:00:00Z' }, landed, tools), /刚才已经登上了/);
});

// Covers: 辖区管哪些国家定在将来起算的，也算写过了：再给它定一种清关方式时不另登一版名单，也不逼人把时间往后挪。
test('名单排在后头的辖区不再要国家', () => {
  const book = bookOf({ coverages: [{ jurisdiction: 'SYN-JUR', countries: ['US'], basis: 'b', appliesFrom: '2027-01-01T00:00:00Z', inForce: false, registeredAt: '2026-01-01T00:00:00Z' }] });
  const draft = { jurisdiction: 'SYN-JUR', countries: [], direction: 'IMPORT', procedure: 'P', required: 'no', basis: 'b', steps: blankSteps(), reading: '' } as const;
  equal(caseIssues({ ...draft, countries: [] }, book).countries, undefined);
  // 规则一登就算，名单不能还等着：照排着的那一份补一版现在就算的。
  const [names, rule, ...rest] = caseSteps({ ...draft, countries: [] }, book, String);
  deepEqual([names.kind, names.payload.countries, rule.kind, rest], ['jurisdiction-coverage', ['US'], 'case-requirement', []]);
});

// Covers: 规则没有生效时间，头一次写的名单和读法从最早有网点那天算起，规则登上到名单起用之间没有空档。
test('头一次写的名单和读法从最早有货走的那天算起', () => {
  const book = bookOf({}, { nodes: [{ code: 'SYN-A', version: 1, effectiveFrom: '2026-03-01T00:00:00Z' }, { code: 'SYN-B', version: 1, effectiveFrom: '2026-02-01T00:00:00Z' }] as unknown as NetworkSources['nodes'] });
  const steps = caseSteps(caseDraft(), book, word).filter((s) => s.versioned);
  deepEqual([steps.length, [...new Set(steps.map((s) => s.versioned?.at))]], [7, ['2026-02-01T00:00:00Z']]);
  equal(coverageSteps(book, 'SYN-JUR', ['US'], 'b')[0].versioned?.at, '2026-02-01T00:00:00Z');
});

// Covers: 换过方向以后，看不见的那一步填过也不登、也不拦——登了的不能改。
test('换了方向就只登看得见的那几步', () => {
  const book = bookOf();
  const release = { wait: 'release', duty: 'ignore', weight: 'limit', delta: '', unit: 'KG' } as const;
  const draft = caseDraft({ direction: 'EXPORT', reading: '', steps: { ...blankSteps(), FINAL_DELIVERY: release, OUTBOUND_RELEASE: { ...release, weight: 'ignore' } } });
  deepEqual(caseIssues(draft, book).steps, {});
  deepEqual([...new Set(caseSteps(draft, book, word).flatMap((s) => (s.payload.action as string) ?? []))], ['OUTBOUND_RELEASE']);
  deepEqual(Object.keys(caseIssues({ ...draft, direction: 'IMPORT' }, book).steps), ['FINAL_DELIVERY']);
  // 管几国的进口才有转往他国那一步。
  const moving = caseDraft({ steps: { ...blankSteps(), CROSS_CUSTOMS_MOVEMENT: { ...release, wait: 'open' } } });
  equal(caseSteps(moving, book, word).some((s) => s.kind === 'gate-catalog'), false);
  equal(caseSteps({ ...moving, countries: ['US', 'CN'] }, book, word).some((s) => s.kind === 'gate-catalog'), true);
});

test('辖区改名单整份重报', () => {
  const book = bookOf({ coverages: [{ jurisdiction: 'SYN-JUR', countries: ['US'], basis: 'b', appliesFrom: '2026-01-01T00:00:00Z', inForce: true, registeredAt: '2026-01-01T00:00:00Z' }] });
  deepEqual(coverageSteps(book, 'SYN-JUR', ['US', 'CN'], 'b2')[0].payload, { jurisdictionRef: 'SYN-JUR', countries: ['CN', 'US'], basis: 'b2' });
});

test('等税费付清的才问付款流水上要不要写明付款人；登过的、册子没读到的不问', () => {
  const paid = { ...blankSteps(), FINAL_DELIVERY: { wait: 'release' as const, duty: 'paid' as const, weight: 'ignore' as const, delta: '', unit: 'KG' } };
  const held = [{ procedure: 'SYN-P', payerRequired: true, registeredAt: '2026-01-01T00:00:00Z' }];
  equal(asksPayer(' SYN-P2 ', paid, ['FINAL_DELIVERY'], { payers: held }), true);
  equal(asksPayer(' SYN-P ', paid, ['FINAL_DELIVERY'], { payers: held }), false);
  equal(asksPayer('SYN-P2', paid, ['FINAL_DELIVERY'], { payers: undefined }), false);
  equal(asksPayer('SYN-P2', blankSteps(), ['FINAL_DELIVERY'], { payers: [] }), false);
  deepEqual(payerSteps(' SYN-P2 ', 'yes').map((step) => step.payload), [{ procedureRef: 'SYN-P2', payerRequired: true }]);
  deepEqual(payerSteps('SYN-P2', ''), []);
});
