import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { GroupLegalEntityRecord, LegalEntityProfileContent, LegalEntityProfileRevisionRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import {
  arranged,
  boardOf,
  cellId,
  cellText,
  destinationsOf,
  errandOf,
  gridRows,
  groupCellId,
  groupText,
  headId,
  invoiceAccountOf,
  invoiceBrief,
  invoiceText,
  issuesOf,
  liftHints,
  movedTo,
  signingOf,
  spotOf,
  subjectOf,
  verdictOf,
  versionsOf,
  wholeText,
  type Lift,
  type Reading,
  type Registers,
  type Signing,
  type Subject,
  type Versions,
  type Words,
} from './company-compare';
import { companySummary } from './company-directory';
import type { ProfileStatusCell } from './legal-entity-references';

const today = '2026-11-01';
const now = Date.parse('2026-11-01T04:00:00Z');
const names: Record<string, string> = { 'CN|USCC': '统一社会信用代码', 'CN|TAX': '纳税人识别号', 'CN|CUSTOMS': '海关注册编码', 'DE|VAT': 'VAT 号' };
const words: Words = {
  country: (code) => ({ CN: '中国', DE: '德国', HK: '香港' })[code] ?? code,
  currency: (code) => ({ CNY: '人民币（CNY）', USD: '美元（USD）' })[code] ?? code,
  typeName: (country, code) => names[`${country}|${code}`],
  company: (id) => `SYN 公司 ${id}`,
  operator: (id) => id ?? null,
  today,
};

const content = (over: Partial<LegalEntityProfileContent> = {}): LegalEntityProfileContent => ({
  revision: 1, basis: 'SYN', effectiveFrom: '2026-01-01T00:00:00Z',
  registeredAddress: { country: 'CN', lines: ['SYN 路 1 号'], city: 'SYN 市' },
  invoicingRegistered: true, invoiceTitle: 'SYN 甲有限公司',
  taxRegistrationNumbers: [{ typeCode: 'TAX', number: 'SYN-TAX-1' }],
  contacts: [{ name: 'SYN 甲一', phone: '001', email: 'a@syn.test', purposes: ['FINANCE'], primaryFor: ['FINANCE'] }],
  representative: { kind: 'LEGAL_REPRESENTATIVE', name: 'SYN 代表' },
  bankAccounts: [
    { holderName: 'SYN 甲有限公司', bankName: 'SYN 银行', accountNumber: '622', currency: 'CNY', swiftCode: 'SYNCNBJ', defaultForCurrency: true },
    { holderName: 'SYN 甲有限公司', bankName: 'SYN 外汇行', accountNumber: '900', currency: 'USD' },
  ],
  ...over,
});
const row = (id: string, over: Partial<GroupLegalEntityRecord> = {}): GroupLegalEntityRecord => ({
  tenantId: 'SYN-T', legalEntityId: id, partyId: `P-${id}`, partyName: `SYN ${id} 有限公司`, partyNameKnown: true,
  status: 'EFFECTIVE', kind: 'RESPONSIBLE_LEGAL_ENTITY', registeredAt: '2026-01-01T00:00:00Z', effectiveFrom: '2026-01-01T00:00:00Z',
  identityLayerRegistered: true, registrationCountry: 'CN', lifetimeRegistrationNumbers: [{ typeCode: 'USCC', number: `SYN-USCC-${id}` }],
  basis: 'SYN', revision: 1, ...over,
});
const revision = (over: Partial<LegalEntityProfileRevisionRecord>): LegalEntityProfileRevisionRecord => ({ ...content(), tenantId: 'SYN-T', legalEntityId: 'A', registeredAt: '2026-05-01T00:00:00Z', ...over });
const ready: ProfileStatusCell = { kind: 'status', effectiveRevision: 1, status: { label: '可开票', tone: 'good', description: '' } };
const missing: ProfileStatusCell = { kind: 'status', effectiveRevision: 1, needsInvoice: true, status: { label: '缺开票抬头', tone: 'warn', description: '' } };
const subject = (id: string, profile: LegalEntityProfileContent | undefined, over: Partial<Subject> = {}, record: Partial<GroupLegalEntityRecord> = {}, cell: ProfileStatusCell = ready): Subject => {
  const made = row(id, record);
  return { row: made, id, name: made.partyName ?? id, short: `SYN ${id}`, summary: companySummary(cell, profile, today), may: true, mayCorrect: true, ...over };
};
const answered = <T,>(value: T): Reading<T> => ({ kind: 'answered', value });
const quiet: Signing = { partners: answered([]), agreements: answered({ inUse: 0, due: 0, waiting: 0, total: 0 }), settlement: answered(''), credit: answered(''), packages: answered('') };
const noVersions = (): Reading<Versions> => answered({ current: null, waiting: null, last: null });
const board = (subjects: readonly Subject[], signing = () => quiet, versions: (id: string) => Reading<Versions> = noVersions) => boardOf(subjects, words, signing, versions);
const cellOf = (sections: ReturnType<typeof board>, line: string, id: string) => sections.flatMap((s) => s.lines).find((l) => l.line.id === line)!.cells.find((c) => c.companyId === id)!;
const linesOf = (sections: ReturnType<typeof board>, group: string) => sections.find((s) => s.id === group)!.lines.map((l) => l.line.id);
const textOf = (cell: ReturnType<typeof cellOf>) => cell.blocks.map((b) => b.lines.map((l) => l.map((p) => p.text).join(' ')).join('/')).join('|');

// Covers: 公司主体对照——同一项排在同一行，谁有的那一行就出现，没有的那家是空格
test('同一项资料排在同一行：行是各家的并集，常见的在前，换列的先后不动行', () => {
  const a = subject('A', content());
  const b = subject('B', content({ bankAccounts: [{ holderName: 'SYN', bankName: 'SYN', accountNumber: '1', currency: 'USD' }], taxRegistrationNumbers: [{ typeCode: 'TAX', number: '2' }, { countryCode: 'DE', typeCode: 'VAT', number: '3' }] }));
  const c = subject('C', undefined, {}, {}, { kind: 'status', status: { label: '没有资料', tone: 'warn', description: '' } });
  const sections = board([a, b, c]);
  deepEqual(linesOf(sections, 'account'), ['account.USD', 'account.CNY']);
  deepEqual(linesOf(sections, 'number'), ['number.CN.TAX', 'number.DE.VAT']);
  deepEqual(linesOf(board([b, c, a]), 'account'), ['account.USD', 'account.CNY']);
  equal(cellOf(sections, 'account.CNY', 'B').blocks.length, 0);
  // 没登这种币种的，点空格就是加一个这种币种的账户，户名先填好。
  deepEqual(cellOf(sections, 'account.CNY', 'B').errand, { kind: 'section', request: { section: 'bankAccounts', seed: { kind: 'account', currency: 'CNY', holderName: 'SYN B 有限公司' } } });
  deepEqual(cellOf(sections, 'number.DE.VAT', 'A').errand, { kind: 'section', request: { section: 'invoicing', seed: { kind: 'number', typeCode: 'VAT', countryCode: 'DE' } } });
  // 没有生效资料的那家，每一格都去整版资料。
  deepEqual(cellOf(sections, 'account.USD', 'C').errand, { kind: 'whole' });
  deepEqual(cellOf(sections, 'company.country', 'C').errand, { kind: 'identity' });
});

test('不许改的人看得到内容，没有一格能改', () => {
  const sections = board([subject('A', content(), { may: false, mayCorrect: false })]);
  ok(sections.every((s) => s.lines.every((l) => l.cells.every((c) => c.errand === null))));
  equal(cellOf(sections, 'account.CNY', 'A').blocks.length, 1);
});

test('一格里写什么：账户、证照、联系人、地址', () => {
  const profile = content({
    officeAddress: { country: 'CN', lines: ['SYN 路 1 号'], city: 'SYN 市' },
    correspondenceAddress: { country: 'DE', lines: ['SYN 街 2 号'] },
    bankAccounts: [
      { holderName: '另一户名', bankName: 'SYN 二行', accountNumber: '2', currency: 'CNY' },
      { holderName: 'SYN A 有限公司', bankName: 'SYN 一行', accountNumber: '1', currency: 'CNY', defaultForCurrency: true },
    ],
    contacts: [
      { name: 'SYN 乙', phone: '002', purposes: ['FINANCE'] },
      { name: 'SYN 甲', phone: '001', email: 'a@syn.test', position: '主管', purposes: ['FINANCE', 'LEGAL'], primaryFor: ['FINANCE', 'LEGAL'] },
      { name: 'SYN 丙', email: 'c@syn.test' },
    ],
  });
  const sections = board([subject('A', profile)]);
  equal(textOf(cellOf(sections, 'account.CNY', 'A')), 'SYN 一行 默认/1|SYN 二行/2/户名 另一户名');
  equal(textOf(cellOf(sections, 'number.CN.TAX', 'A')), 'SYN-TAX-1/长期有效');
  equal(textOf(cellOf(sections, 'contact.FINANCE', 'A')), 'SYN 甲 主要 主管/001/a@syn.test|SYN 乙 002');
  // 这种用途只有一位时不必标「主要」。
  equal(textOf(cellOf(sections, 'contact.LEGAL', 'A')), 'SYN 甲 主管/001/a@syn.test');
  equal(textOf(cellOf(sections, 'contact.other', 'A')), 'SYN 丙/c@syn.test');
  equal(textOf(cellOf(sections, 'address.office', 'A')), '与注册地址相同');
  equal(textOf(cellOf(sections, 'address.mail', 'A')), 'SYN 街 2 号/德国');
  equal(cellText(cellOf(sections, 'address.office', 'A')), 'SYN 路 1 号\nSYN 市\n中国');
});

// Covers: 公司主体对照——一格里有好几位、好几个账户时，改的是点中的那一个
test('一格里的每一块各去各的那一行，叫得出是谁', () => {
  const profile = content({
    bankAccounts: [
      { holderName: 'x', bankName: 'SYN 二行', accountNumber: '62220002', currency: 'CNY' },
      { holderName: 'x', bankName: 'SYN 一行', accountNumber: '62220001', currency: 'CNY', defaultForCurrency: true },
    ],
    contacts: [{ name: 'SYN 乙', phone: '002', purposes: ['FINANCE'] }, { name: 'SYN 甲', phone: '001', purposes: ['FINANCE'], primaryFor: ['FINANCE'] }],
    taxRegistrationNumbers: [{ typeCode: 'CUSTOMS', number: 'SYN-C' }, { typeCode: 'TAX', number: 'SYN-1' }, { typeCode: 'TAX', number: 'SYN-2' }],
  });
  const to = (sections: ReturnType<typeof board>, line: string) => cellOf(sections, line, 'A').blocks.map((b) => [b.called, b.errand?.kind === 'section' ? [b.errand.request.focus?.path, b.errand.request.focus?.row] : null]);
  const sections = board([subject('A', profile)]);
  // 默认的那个账户、主要的那一位排在前面，去的仍是它在册上的那一行。
  deepEqual(to(sections, 'account.CNY'), [['尾号 0001 的账户', ['profiles[0].bankAccounts[1].accountNumber', 1]], ['尾号 0002 的账户', ['profiles[0].bankAccounts[0].accountNumber', 0]]]);
  deepEqual(to(sections, 'contact.FINANCE'), [['SYN 甲', ['profiles[0].contacts[1]', 1]], ['SYN 乙', ['profiles[0].contacts[0]', 0]]]);
  deepEqual(to(sections, 'number.CN.TAX'), [['SYN-1', ['profiles[0].taxRegistrationNumbers[1].number', 1]], ['SYN-2', ['profiles[0].taxRegistrationNumbers[2].number', 2]]]);
  deepEqual(to(board([subject('A', profile, { may: false })]), 'contact.FINANCE'), [['SYN 甲', null], ['SYN 乙', null]]);
});

test('读得到读不到要分开：在读、没读到、没填是三回事', () => {
  const pending = subject('A', undefined, {}, {}, { kind: 'pending' });
  const failed = subject('B', undefined, {}, {}, { kind: 'unavailable' });
  const sections = board([pending, failed], () => ({ ...quiet, partners: { kind: 'unread' }, settlement: { kind: 'pending' } }), () => ({ kind: 'unread' }));
  equal(cellOf(sections, 'company.englishName', 'A').state, 'pending');
  equal(cellOf(sections, 'company.englishName', 'B').state, 'unread');
  equal(cellOf(sections, 'company.englishName', 'B').errand, null);
  // 注册号不在资料里，资料读不到也照样有。
  equal(cellOf(sections, 'company.number', 'B').state, undefined);
  equal(textOf(cellOf(sections, 'company.number', 'B')), 'SYN-USCC-B/统一社会信用代码');
  equal(cellOf(sections, 'signing.partners', 'A').state, 'unread');
  equal(cellOf(sections, 'signing.settlement', 'A').state, 'pending');
  equal(cellOf(sections, 'signing.credit', 'A').state, undefined);
  equal(cellOf(sections, 'version.current', 'A').state, 'unread');
});

// Covers: 公司主体对照——资料登了、还没到生效时间，不劝人再填一遍
test('登了还没生效的：资料那几格写待生效，不给填；一版都没登过的照样给填', () => {
  const none: ProfileStatusCell = { kind: 'status', status: { label: '资料待生效', tone: 'info', description: '' } };
  const ahead = versionsOf(row('A'), undefined, [revision({ revision: 1, effectiveFrom: '2026-12-01T00:00:00Z' })], [], now);
  const sections = board([subject('A', undefined, {}, {}, none), subject('B', undefined, {}, {}, none), subject('C', content())], () => quiet, (id) => (id === 'A' ? answered(ahead) : noVersions()));
  deepEqual([cellOf(sections, 'company.englishName', 'A').state, cellOf(sections, 'company.englishName', 'A').errand], ['later', null]);
  deepEqual([cellOf(sections, 'account.CNY', 'A').state, cellOf(sections, 'account.CNY', 'A').errand], ['later', null]);
  // 身份那几格不归资料管。
  deepEqual([cellOf(sections, 'company.country', 'A').state, cellOf(sections, 'company.country', 'A').errand], [undefined, { kind: 'identity' }]);
  equal(textOf(cellOf(sections, 'version.current', 'A')), '');
  deepEqual([cellOf(sections, 'account.CNY', 'B').state, cellOf(sections, 'account.CNY', 'B').errand], [undefined, { kind: 'whole' }]);
  equal(sections.find((s) => s.id === 'version')!.heads[0].text, '第 1 版待生效');
});

test('公司自己还没生效：资料登得早也要等到公司生效那天；停用了的没有待生效', () => {
  const book = [revision({ revision: 1, effectiveFrom: '2026-10-01T00:00:00Z' })];
  const opening = versionsOf(row('A', { effectiveFrom: '2027-03-01T00:00:00Z' }), undefined, book, [], now);
  deepEqual([opening.current, opening.waiting?.revision, opening.waiting?.effectiveFrom], [null, 1, '2027-03-01T00:00:00Z']);
  const later = versionsOf(row('A', { effectiveFrom: '2027-03-01T00:00:00Z' }), undefined, [...book, revision({ revision: 2, effectiveFrom: '2027-05-01T00:00:00Z' })], [], now);
  deepEqual([later.waiting?.revision, later.waiting?.effectiveFrom], [2, '2027-05-01T00:00:00Z']);
  equal(versionsOf(row('A', { effectiveFrom: '2027-03-01T00:00:00Z' }), undefined, [], [], now).waiting, null);
  equal(versionsOf(row('A', { deactivatedAt: '2026-10-01T00:00:00Z' }), undefined, [revision({ revision: 3, effectiveFrom: '2026-12-01T00:00:00Z' })], [], now).waiting, null);
});

// Covers: 公司主体对照——要补的写在该补的那一格
test('要补的写在该补的那一格，点下去就是那一格的编辑', () => {
  const bare = content({ invoiceTitle: undefined, representative: undefined, bankAccounts: undefined, contacts: [{ name: 'SYN', phone: '1', purposes: ['LEGAL'] }], taxRegistrationNumbers: [
    { typeCode: 'TAX', number: '1', validUntil: '2026-11-11' }, { typeCode: 'CUSTOMS', number: '2', validUntil: '2026-10-30' },
  ] });
  const s = subject('A', bare, {}, { partyNameKnown: false, partyName: undefined, identityLayerRegistered: false, lifetimeRegistrationNumbers: undefined }, missing);
  const issues = issuesOf(s, today);
  deepEqual(issues.map((i) => [i.task, i.line, i.text, i.tone]), [
    ['identity', 'company.name', '往来单位档案里查不到这家', 'warn'],
    ['identity', 'company.number', '注册地和注册号没登', 'warn'],
    ['invoice', 'invoice.title', '还没登开票抬头', 'warn'],
    ['expired', 'number.CN.CUSTOMS', '已过期 2 天', 'bad'],
    ['soon', 'number.CN.TAX', '还有 10 天到期', 'warn'],
    ['representative', 'company.representative', '没登代表人', 'warn'],
    ['bank', '', '还没登收款账户', 'warn'],
    ['contact', 'contact.LEGAL', '没指定主要联系人', 'warn'],
  ]);
  const sections = board([s]);
  equal(cellOf(sections, 'number.CN.CUSTOMS', 'A').issues[0].text, '已过期 2 天');
  // 没有自己那一行的写在组头上；那一组收起时，其余的也到组头上找。
  equal(spotOf(issues[6], 'A'), groupCellId('account', 'A'));
  equal(spotOf(issues[3], 'A'), cellId('number.CN.CUSTOMS', 'A'));
  equal(spotOf(issues[3], 'A', ['number']), groupCellId('number', 'A'));
  equal(sections.find((x) => x.id === 'number')!.heads[0].issues.length, 2);
  equal(sections.find((x) => x.id === 'invoice')!.heads[0].pill?.label, '缺开票抬头');
});

test('还没有生效资料时，缺开票资料去整版资料；停用的不催', () => {
  const none = subject('A', undefined, {}, {}, { kind: 'status', needsInvoice: true, status: { label: '没有资料', tone: 'warn', description: '' } });
  deepEqual(issuesOf(none, today).map((i) => i.errand), [{ kind: 'whole' }]);
  const closed = subject('B', undefined, { may: false }, { status: 'DEACTIVATED' }, { kind: 'status', status: { label: '已停用', tone: 'muted', description: '' } });
  deepEqual(issuesOf(closed, today), []);
  const bare = subject('C', undefined, { may: false }, { status: 'DEACTIVATED', deactivatedAt: '2026-10-01T00:00:00Z', identityLayerRegistered: false, partyNameKnown: false }, { kind: 'status', status: { label: '已停用', tone: 'muted', description: '' } });
  deepEqual(issuesOf(bare, today), []);
});

// Covers: 公司主体对照——复制出去的开票资料整段
test('开票资料整段：税号、注册资本币种的账户，海关编码不进去', () => {
  const profile = content({
    taxRegistrationNumbers: [{ typeCode: 'TAX', number: 'SYN-TAX-1' }, { typeCode: 'CUSTOMS', number: 'SYN-C' }],
    companyFacts: { registeredCapital: { amount: '1000000', currency: 'USD' } },
    channels: { phone: '021-1' },
  });
  equal(invoiceAccountOf(profile)?.currency, 'USD');
  equal(
    invoiceText(row('A'), profile, words)?.text,
    '单位名称：SYN 甲有限公司\n纳税人识别号：SYN-TAX-1\n地址：SYN 路 1 号 SYN 市\n电话：021-1\n开户行：SYN 外汇行\n账号：900',
  );
  // 没登税号就用公司注册号；没登注册资本就取默认账户；没登抬头整段都不给。
  const plain = content({ taxRegistrationNumbers: [], bankAccounts: [{ holderName: 'x', bankName: 'SYN 乙行', accountNumber: '8', currency: 'USD' }, { holderName: 'x', bankName: 'SYN 甲行', accountNumber: '7', currency: 'CNY', defaultForCurrency: true }] });
  equal(invoiceText(row('A'), plain, words)?.text, '单位名称：SYN 甲有限公司\n统一社会信用代码：SYN-USCC-A\n地址：SYN 路 1 号 SYN 市\n开户行：SYN 甲行\n账号：7');
  // 别国的增值税号顶替不了本国税号。
  equal(invoiceText(row('A'), content({ taxRegistrationNumbers: [{ countryCode: 'DE', typeCode: 'VAT', number: 'SYN-DE' }], bankAccounts: undefined }), words)?.text, '单位名称：SYN 甲有限公司\n统一社会信用代码：SYN-USCC-A\n地址：SYN 路 1 号 SYN 市');
  equal(invoiceText(row('A'), content({ taxRegistrationNumbers: [{ countryCode: 'DE', typeCode: 'VAT', number: 'SYN-DE' }, { countryCode: 'CN', typeCode: 'TAX', number: 'SYN-CN' }], bankAccounts: undefined }), words)?.text, '单位名称：SYN 甲有限公司\n纳税人识别号：SYN-CN\n地址：SYN 路 1 号 SYN 市');
  equal(invoiceText(row('A'), content({ invoiceTitle: undefined }), words), null);
  equal(invoiceText(row('A'), content({ invoicingRegistered: false }), words), null);
});

test('整组与整家复制：一行一项，账户之间空一行，签约与版本不带', () => {
  const sections = board([subject('A', content())]);
  const account = sections.find((s) => s.id === 'account')!;
  equal(groupText(account, 'A'), '户名：SYN 甲有限公司\n开户行：SYN 银行\n账号：622\n币种：人民币（CNY）\nSWIFT：SYNCNBJ\n\n户名：SYN 甲有限公司\n开户行：SYN 外汇行\n账号：900\n币种：美元（USD）');
  equal(groupText(sections.find((s) => s.id === 'contact')!, 'A'), '财务：SYN 甲一 001 a@syn.test');
  const all = wholeText(sections, 'A');
  ok(all.startsWith('【公司】\n公司全称：SYN A 有限公司'));
  ok(all.includes('【地址】\n注册地址：\nSYN 路 1 号\nSYN 市\n中国'));
  ok(!all.includes('签约') && !all.includes('版本'));
});

test('列的先后：没排过时停用的在后；排过照排的来，新登的接在后面', () => {
  const a = subject('A', content());
  const b = subject('B', content(), {}, { status: 'DEACTIVATED' });
  const c = subject('C', content());
  const ids = (order: string[]) => arranged([b, c, a], order).map((s) => s.id);
  deepEqual(ids([]), ['A', 'C', 'B']);
  deepEqual(ids(['B', 'A']), ['B', 'A', 'C']);
  // 往右挪落在目标的位置上，往左挪也是。
  deepEqual(movedTo([], ['A', 'B', 'C'], 'A', 'C'), ['B', 'C', 'A']);
  deepEqual(movedTo(['A', 'B', 'C'], ['A', 'B', 'C'], 'C', 'A'), ['C', 'A', 'B']);
  deepEqual(movedTo(['A', 'B'], ['A', 'B'], 'A', 'X'), ['A', 'B']);
  // 筛着只看得到 B 和 D 时换它们俩，A 和 C 还在各自原来的位置。
  deepEqual(movedTo(['A', 'B', 'C', 'D'], ['B', 'D'], 'D', 'B'), ['A', 'D', 'C', 'B']);
});

const relation = (over: Partial<PartyRelationshipRecord>) => ({ holderId: 'U-1', counterpartyId: 'P-A', role: 'CUSTOMER', category: 'COMMERCIAL', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', ...over }) as PartyRelationshipRecord;
const agreement = (over: Partial<SupplierAgreementRecord>) => ({ legalEntity: 'A', contentRegistered: true, status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-11-20T00:00:00Z', ...over }) as SupplierAgreementRecord;
test('签约情况从整册归到一家公司，读到几本算几本', () => {
  const registers: Registers = {
    relations: answered([relation({}), relation({ holderId: 'P-A', counterpartyId: 'U-2', role: 'SUPPLIER' }), relation({ counterpartyId: 'P-B' }), relation({ category: 'DELIVERY' })]),
    agreements: answered([agreement({}), agreement({ effectiveStartsAt: '2027-01-01T00:00:00Z', effectiveEndsAt: '2028-01-01T00:00:00Z' }), agreement({ legalEntity: 'B' })]),
    settlement: { kind: 'unread' }, credit: answered([]), packages: { kind: 'pending' },
  };
  const signing = signingOf(row('A'), registers, now);
  deepEqual(signing.partners, answered([{ unitId: 'U-1', role: 'CUSTOMER', stage: 'EFFECTIVE' }, { unitId: 'U-2', role: '~SUPPLIER', stage: 'EFFECTIVE' }]));
  deepEqual(signing.agreements, answered({ inUse: 1, waiting: 1, due: 1, total: 2 }));
  equal(signing.settlement.kind, 'unread');
  deepEqual(signing.credit, answered(''));
  equal(signing.packages.kind, 'pending');
  equal(textOf(cellOf(board([subject('A', content())], () => signing), 'signing.agreements', 'A')), '在用 1 份 待生效 1 份/1 份快到期');
});

test('排着的一版只认版本号比现在大、还没到日子的；有一家有，那一行才出现', () => {
  const book = [revision({ revision: 2 }), revision({ revision: 3, effectiveFrom: '2026-12-01T00:00:00Z', registeredAt: '2026-10-01T00:00:00Z', registeredBy: 'SYN-OP' }), revision({ revision: 9, legalEntityId: 'B', effectiveFrom: '2026-12-01T00:00:00Z' })];
  const v = versionsOf(row('A'), 2, book, [], now);
  equal(v.current?.revision, 2);
  equal(v.waiting?.revision, 3);
  deepEqual(v.last, { at: '2026-10-01T00:00:00Z', by: 'SYN-OP' });
  equal(versionsOf(row('A'), 3, book, [], now).waiting, null);
  const a = subject('A', content());
  deepEqual(linesOf(board([a]), 'version'), ['version.current', 'version.last']);
  deepEqual(linesOf(board([a], () => quiet, () => answered(v)), 'version'), ['version.current', 'version.waiting', 'version.last']);
});

// Covers: 公司主体对照——拖放只打开对方的编辑表单并放好内容
test('拖联系人：同一家放到别的用途是兼管，放到别家是加过去', () => {
  const contact = { name: 'SYN 甲一', phone: '001', email: 'a@syn.test', purposes: ['FINANCE' as const], primaryFor: ['FINANCE' as const] };
  const a = subject('A', content({ contacts: [contact] }));
  const b = subject('B', content({ contacts: [{ name: 'SYN 乙一', phone: '009', purposes: ['LEGAL'], primaryFor: ['LEGAL'] }] }));
  const lift: Lift = { kind: 'contact', id: 'A', index: 0, label: 'SYN 甲一', contact, purpose: 'FINANCE' };
  equal(verdictOf([a, b], lift, { companyId: 'A', line: 'contact.FINANCE' }), null);
  equal(verdictOf([a, b], lift, { companyId: 'A' }), null);
  deepEqual(verdictOf([a, b], lift, { companyId: 'A', line: 'contact.LEGAL' }), { tone: 'go', text: '让SYN 甲一兼管法务', request: { section: 'contacts', seed: { kind: 'duty', contact, row: 0, purpose: 'LEGAL' } } });
  const over = verdictOf([a, b], lift, { companyId: 'B', line: 'contact.BUSINESS' });
  equal(over?.text, '把SYN 甲一加到SYN B，负责商务');
  // 他在原来那家管什么，不带过去；放在用途行上就只管那一项。
  deepEqual(over?.request, { section: 'contacts', seed: { kind: 'contact', contact: { name: 'SYN 甲一', phone: '001', email: 'a@syn.test', purposes: ['BUSINESS'] } } });
  const both = subject('B', content({ contacts: [{ name: 'SYN 甲一', phone: '001' }] }));
  equal(verdictOf([a, both], lift, { companyId: 'B' })?.tone, 'no');
  equal(verdictOf([a, both], lift, { companyId: 'B', line: 'contact.LEGAL' })?.text, 'SYN B已经有这位，让SYN 甲一兼管法务');
});

// Covers: 拖同名的联系人——拖起来的是哪一位，兼管用途的就是哪一位
test('同名的两位：拖的是哪一位就改哪一位；别家先认电话对得上的', () => {
  const bare = { name: 'SYN 甲一', purposes: ['OPERATIONS' as const] };
  const full = { name: 'SYN 甲一', phone: '001', purposes: ['FINANCE' as const] };
  const a = subject('A', content({ contacts: [bare, full] }));
  const rowOf = (v: ReturnType<typeof verdictOf>) => { const seed = v?.request?.seed; return seed?.kind === 'duty' ? seed.row : null; };
  equal(rowOf(verdictOf([a], { kind: 'contact', id: 'A', index: 1, label: 'x', contact: full, purpose: 'FINANCE' }, { companyId: 'A', line: 'contact.LEGAL' })), 1);
  equal(rowOf(verdictOf([a], { kind: 'contact', id: 'A', index: 0, label: 'x', contact: bare, purpose: 'OPERATIONS' }, { companyId: 'A', line: 'contact.LEGAL' })), 0);
  const from = subject('B', content({ contacts: [full] }));
  equal(rowOf(verdictOf([from, a], { kind: 'contact', id: 'B', index: 0, label: 'x', contact: full, purpose: 'FINANCE' }, { companyId: 'A', line: 'contact.LEGAL' })), 1);
});

test('只能看的人拖不起联系人和地址，列的先后照样能换', () => {
  const profile = content({ officeAddress: { country: 'CN', lines: ['SYN 办公楼'] } });
  const lifts = (may: boolean) => ['contact.FINANCE', 'address.office'].map((line) => !!cellOf(board([subject('A', profile, { may })]), line, 'A').blocks[0].lift);
  deepEqual(lifts(true), [true, true]);
  deepEqual(lifts(false), [false, false]);
  // 有一家能改，别家（停用的）的人和地址就还能拖过去。
  const mixed = board([subject('A', profile, { may: false }), subject('B', profile)]);
  ok(cellOf(mixed, 'contact.FINANCE', 'A').blocks[0].lift);
});

test('拖地址：注册地址不收，一样的不收，已有别的要说会换掉', () => {
  const office = { country: 'CN', lines: ['SYN 办公楼'] };
  const a = subject('A', content({ officeAddress: office }));
  const b = subject('B', content({ correspondenceAddress: { country: 'CN', lines: ['SYN 旧信箱'] } }));
  const lift: Lift = { kind: 'address', id: 'A', from: 'office', label: 'SYN A的办公地址', address: office };
  equal(verdictOf([a, b], lift, { companyId: 'A', line: 'address.office' }), null);
  equal(verdictOf([a, b], lift, { companyId: 'B', line: 'address.registered' })?.tone, 'no');
  // 放在这家别的行上，照同一种地址填。
  deepEqual(verdictOf([a, b], lift, { companyId: 'B', line: 'company.name' }), { tone: 'go', text: '填作SYN B的办公地址', request: { section: 'representativeAndAddresses', seed: { kind: 'address', to: 'officeAddress', address: office } } });
  equal(verdictOf([a, b], lift, { companyId: 'B', line: 'address.mail' })?.text, '换掉SYN B现在的通信地址');
  equal(verdictOf([a, subject('B', content({ officeAddress: office }))], lift, { companyId: 'B' })?.text, 'SYN B的办公地址已经是这个');
  // 自己的办公地址也能填作自己的通信地址。
  equal(verdictOf([a, b], lift, { companyId: 'A', line: 'address.mail' })?.text, '填作SYN A的通信地址');
});

test('对方改不了资料时说清为什么；换列的先后不受限', () => {
  const a = subject('A', content());
  const closed = subject('B', undefined, { may: false }, { status: 'DEACTIVATED', deactivatedAt: '2026-10-01T00:00:00Z' });
  const bare = subject('C', undefined, { may: false }, { identityLayerRegistered: false });
  const empty = subject('D', undefined, {}, {}, { kind: 'status', status: { label: '资料待生效', tone: 'info', description: '' } });
  const failed = subject('E', undefined, {}, {}, { kind: 'unavailable' });
  const lift: Lift = { kind: 'address', id: 'A', from: 'registered', label: 'x', address: content().registeredAddress };
  const text = (s: Subject) => verdictOf([a, s], lift, { companyId: s.id, line: 'address.office' })?.text;
  equal(text(closed), 'SYN B已经停用，资料不能再改');
  equal(text(bare), '先补SYN C的注册地和注册号');
  equal(text(empty), 'SYN D此刻没有生效的资料，放不进去');
  equal(text(failed), 'SYN E的资料没读到，先重试');
  deepEqual(verdictOf([a, closed], { kind: 'company', id: 'A', label: 'SYN A' }, { companyId: 'B' }), { tone: 'go', text: '排到「SYN B」的位置' });
  ok(Object.values(liftHints).every((t) => t.length > 0));
});

// Covers: 右键菜单列出拖放能做的事——触屏拖不了、键盘也拖不了，两条路放到同一处、打开同一张表单
test('拖放能做的都在菜单里：只列放得下的', () => {
  const contact = { name: 'SYN 甲一', phone: '001', purposes: ['FINANCE' as const] };
  const a = subject('A', content({ contacts: [contact] }));
  const b = subject('B', content());
  const closed = subject('C', undefined, { may: false }, { status: 'DEACTIVATED', deactivatedAt: '2026-10-01T00:00:00Z' });
  const people = destinationsOf([a, b, closed], { kind: 'contact', id: 'A', index: 0, label: 'SYN 甲一', contact, purpose: 'FINANCE' });
  // 自己家还没管的四种用途，加上能加人的那一家；停用的不列。B 家已经有同名同电话的一位，也不列。
  deepEqual(people.map((x) => x.verdict.text), ['让SYN 甲一兼管日常联系', '让SYN 甲一兼管商务', '让SYN 甲一兼管运营', '让SYN 甲一兼管法务']);
  const other = subject('B', content({ contacts: [] }));
  equal(destinationsOf([a, other], { kind: 'contact', id: 'A', index: 0, label: 'SYN 甲一', contact, purpose: 'FINANCE' }).pop()!.verdict.text, '把SYN 甲一加到SYN B');
  const address = { country: 'CN', lines: ['SYN 办公楼'] };
  const from = subject('A', content({ officeAddress: address }));
  deepEqual(destinationsOf([from, b, closed], { kind: 'address', id: 'A', from: 'office', label: 'x', address }).map((x) => [x.place.companyId, x.place.line]), [['A', 'address.mail'], ['B', 'address.office'], ['B', 'address.mail']]);
  deepEqual(destinationsOf([a, b], { kind: 'company', id: 'A', label: 'x' }), []);
});

test('一列叫什么：常用名在先，没有就去掉公司后缀；查不到档案的用编码', () => {
  const summary = (over: Partial<LegalEntityProfileContent>) => companySummary(ready, content(over), today);
  equal(subjectOf(row('A', { partyName: 'SYN 甲物流有限公司' }), summary({ companyFacts: { commonName: ' SYN 甲 ' } }), true).short, 'SYN 甲');
  equal(subjectOf(row('A', { partyName: 'SYN 甲物流有限公司' }), summary({}), true).short, 'SYN 甲物流');
  const ghost = subjectOf(row('A', { partyName: undefined, partyNameKnown: false }), summary({}), true);
  deepEqual([ghost.name, ghost.short], ['A', 'A']);
  // 没有写授予、已停用的都不能改；没登注册地的能更正主体信息，不能改资料。
  const rights = (over: Partial<GroupLegalEntityRecord>, write: boolean) => { const s = subjectOf(row('A', over), summary({}), write); return [s.may, s.mayCorrect]; };
  deepEqual(rights({}, true), [true, true]);
  deepEqual(rights({}, false), [false, false]);
  deepEqual(rights({ status: 'DEACTIVATED', deactivatedAt: '2026-10-01T00:00:00Z' }, true), [false, false]);
  deepEqual(rights({ identityLayerRegistered: false, registrationCountry: undefined }, true), [false, true]);
});

test('有要补的先补那一件；复制开票资料说清带的是哪个账户', () => {
  const s = subject('A', content({ taxRegistrationNumbers: [{ typeCode: 'TAX', number: '1' }, { typeCode: 'TAX', number: '2', validUntil: '2026-10-01' }] }));
  const cell = cellOf(board([s]), 'number.CN.TAX', 'A');
  // 同一种登记号有两个，过期的是第二个：点「修改」直接到第二个。
  deepEqual(cell.errand, { kind: 'section', request: { section: 'invoicing', focus: { path: 'profiles[0].taxRegistrationNumbers[0].number', row: 0 } } });
  equal((errandOf(cell) as { request: { focus: { row: number } } }).request.focus.row, 1);
  equal(invoiceBrief({ holderName: 'x', bankName: 'SYN 银行', accountNumber: '6222000012345678', currency: 'USD' }, words), '带的是美元（USD）账户，SYN 银行，尾号 5678');
  equal(invoiceBrief(undefined, words), '没登收款账户，这一段里没有开户行和账号');
});

test('光标走的格子：收起的组只剩组头那一行', () => {
  const sections = board([subject('A', content()), subject('B', content())]);
  const rows = gridRows(sections, ['company', 'account', 'number', 'contact', 'address', 'signing', 'version'], [{ id: 'A' }, { id: 'B' }]);
  deepEqual(rows.slice(0, 3), [[headId('A'), headId('B')], [groupCellId('company', 'A'), groupCellId('company', 'B')], [groupCellId('invoice', 'A'), groupCellId('invoice', 'B')]]);
  deepEqual(rows[3], [cellId('invoice.title', 'A'), cellId('invoice.title', 'B')]);
  equal(rows.length, 1 + 8 + 1);
});
