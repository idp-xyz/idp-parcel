import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { BusinessPartyProfileRevisionRecord } from './api';
import { languageTagLabel } from './legal-entity-profile';
import {
  businessPartyProfileChanged,
  businessPartyProfileComparisonOf,
  businessPartyProfileRevisionChangesOf,
  businessPartyProfileRevisionSummaryOf,
  profileChangesByGroup,
  businessPartyProfileDraftBasedOn,
  businessPartyProfileLocalProblems,
  businessPartyProfileMissingFields,
  businessPartyProfilePayloadOf,
  businessPartyProfileStateOf,
  businessPartyProfileUpdateBasisOf,
  businessPartyProfileVersionFact,
  customerLacksContacts,
  effectiveBusinessPartyProfile,
  emptyBusinessPartyProfileDraft,
  otherLanguageNameOf,
  profileClosedLine,
  profileContactsEmptyNoteOf,
  profileSummaryEmptyNoteOf,
  profileVersionsEmptyNoteOf,
  suggestedBusinessPartyProfileRevision,
  waitingBusinessPartyProfile,
} from './business-party-profile';

const record: BusinessPartyProfileRevisionRecord = {
  tenantId: 'SYN-TENANT-01',
  partyId: 'SYN-PARTY-SHIPPER-01',
  revision: 1,
  basis: 'SYN-BASIS',
  effectiveFrom: '2026-01-01T00:00:00Z',
  registeredAt: '2026-01-01T00:00:00Z',
  names: [{ language: 'en', name: 'SYN Shipper One' }],
  correspondenceAddress: { country: 'CN', lines: ['上海市 SYN 路 1 号'] },
  taxRegistrationNumbers: [],
  invoicingRegistered: true,
  invoiceTitle: '合成货主一号',
  contacts: [{ name: '林悦', email: 'finance@example.invalid', purposes: ['FINANCE'], primaryFor: ['FINANCE'] }],
};

// Covers: 载荷换主体格、不带法定代表人与注册地址（没填时）、带其他语言名称，空行不送；与法人资料同形的各格照带。
test('往来单位资料的载荷', () => {
  const draft = { ...emptyBusinessPartyProfileDraft('SYN-PARTY-01'), basis: 'SYN-B', effectiveFrom: '2026-03-01T08:00', revision: '1' };
  draft.names = [{ language: 'en', name: 'SYN One' }, { language: '', name: '' }];
  draft.correspondenceCountry = 'CN';
  draft.correspondenceLines = '上海市\n\nSYN 路';
  const item = businessPartyProfilePayloadOf(draft, 'Asia/Shanghai').profiles[0];
  equal(item.partyId, 'SYN-PARTY-01');
  equal('legalEntityId' in item, false);
  equal('representative' in item, false);
  equal('registeredAddress' in item, false);
  deepEqual(item.names, [{ language: 'en', name: 'SYN One' }]);
  deepEqual(item.correspondenceAddress, { country: 'CN', lines: ['上海市', 'SYN 路'] });
  equal(item.effectiveFrom, '2026-03-01T00:00:00Z');
  // 服务类型一项没勾，这一键缺席。
  equal('serviceCategories' in item, false);
});

// Covers: 服务类型照词表次序送、重复的只送一次；预填沿用基线那一版的；勾上或去掉一项都算改动。
test('服务类型：载荷照词表次序，预填沿用，增减都算改动', () => {
  const draft = { ...emptyBusinessPartyProfileDraft('SYN-PARTY-01'), serviceCategories: ['CUSTOMS_BROKERAGE', 'END_TO_END', 'CUSTOMS_BROKERAGE'] };
  deepEqual(businessPartyProfilePayloadOf(draft, 'UTC').profiles[0].serviceCategories, ['END_TO_END', 'CUSTOMS_BROKERAGE']);

  const base = businessPartyProfileDraftBasedOn('SYN-PARTY-SHIPPER-01', { ...record, serviceCategories: ['AIR_LINEHAUL'] });
  deepEqual(base.serviceCategories, ['AIR_LINEHAUL']);
  deepEqual(businessPartyProfileDraftBasedOn('SYN-PARTY-SHIPPER-01', record).serviceCategories, []);
  equal(businessPartyProfileChanged(base, { ...base, serviceCategories: ['AIR_LINEHAUL'] }, 'UTC'), false);
  equal(businessPartyProfileChanged(base, { ...base, serviceCategories: ['AIR_LINEHAUL', 'LAST_MILE'] }, 'UTC'), true);
  equal(businessPartyProfileChanged(base, { ...base, serviceCategories: [] }, 'UTC'), true);
});

// Covers: 保存前的核对里，服务类型勾上的一项是新增、去掉的一项是移除，没动的不列；它们排在最前。来源单据只动这一张卡时点出
// 是哪几项，连别的卡一起动时点出卡名。
test('服务类型的改动进核对表与来源单据', () => {
  const based = { ...record, serviceCategories: ['AIR_LINEHAUL', 'WAREHOUSING'] };
  const draft = businessPartyProfileDraftBasedOn('SYN-PARTY-SHIPPER-01', based);
  const comparison = businessPartyProfileComparisonOf(based, { ...draft, serviceCategories: ['WAREHOUSING', 'CUSTOMS_BROKERAGE'] }, 'UTC');
  const changed = comparison.fields.filter((field) => field.kind !== 'unchanged');
  deepEqual(
    changed.map((field) => [field.group, field.field, field.kind]),
    [
      ['服务类型', '空运干线', 'removed'],
      ['服务类型', '报关清关', 'added'],
    ],
  );
  equal(comparison.fields[0].group, '服务类型');
  equal(businessPartyProfileUpdateBasisOf(comparison), '更新服务类型：移除 空运干线、新增 报关清关');

  const both = businessPartyProfileComparisonOf(
    based,
    { ...draft, serviceCategories: ['WAREHOUSING'], names: [{ language: 'en', name: 'Renamed' }] },
    'UTC',
  );
  equal(businessPartyProfileUpdateBasisOf(both), '更新资料：服务类型、名称与地址');
});

// Covers: 注册地址不算必填；来源单据与生效时间照旧必填；名称半行、语言重复本地先提。
test('往来单位资料的必填与本地问题', () => {
  const missing = businessPartyProfileMissingFields(emptyBusinessPartyProfileDraft('P')).map((field) => field.label);
  deepEqual(missing, ['来源单据', '生效时间']);
  const draft = { ...emptyBusinessPartyProfileDraft('P'), revision: '1' };
  draft.names = [{ language: 'en', name: '' }, { language: 'en', name: 'A' }, { language: 'EN', name: 'B' }];
  const problems = businessPartyProfileLocalProblems(draft, 'UTC');
  equal(problems['profiles[0].names[0]']?.[0], '语言与名称需要成对填写；不需要的行请移除');
  equal(problems['profiles[0].names[1]'], undefined);
  equal(problems['profiles[0].names[2]']?.[0], '此语言已经填写');
  equal(problems['profiles[0].registeredAddress'], undefined);
  const halfAddress = businessPartyProfileLocalProblems({ ...draft, names: [], addressCountry: 'CN' }, 'UTC');
  equal(halfAddress['profiles[0].registeredAddress']?.[0], '国家 / 地区与地址需要一起填写');
});

// Covers: 预填基于此刻有效的一版（服务端答的修订号），三格「这一次更新」不沿用；没改内容判为未改，改了判为改了；修订号建议最大加一。
test('往来单位资料的预填与改动判读', () => {
  const body = { outcome: 'X', partyId: 'SYN-PARTY-SHIPPER-01', effectiveRevision: 1, revisions: [record, { ...record, revision: 2, effectiveFrom: '2027-01-01T00:00:00Z' }] };
  const effective = effectiveBusinessPartyProfile(body);
  equal(effective?.revision, 1);
  equal(effectiveBusinessPartyProfile({ ...body, effectiveRevision: undefined }), null);
  equal(suggestedBusinessPartyProfileRevision(body.revisions), 3);
  equal(suggestedBusinessPartyProfileRevision(null), 1);
  // 排着的那一版：版本号比此刻有效的大才算；都没生效时是最新登记的那一版。
  equal(waitingBusinessPartyProfile(body)?.revision, 2);
  equal(waitingBusinessPartyProfile({ ...body, effectiveRevision: 2 }), null);
  equal(waitingBusinessPartyProfile({ revisions: [{ ...record, revision: 2 }, { ...record, revision: 3 }, record], effectiveRevision: undefined })?.revision, 3);
  equal(waitingBusinessPartyProfile({ revisions: [], effectiveRevision: undefined }), null);
  const base = businessPartyProfileDraftBasedOn('SYN-PARTY-SHIPPER-01', effective);
  equal(base.basis, '');
  equal(base.invoiceTitle, '合成货主一号');
  equal(base.correspondenceLines, '上海市 SYN 路 1 号');
  equal(base.addressCountry, '');
  deepEqual(base.names, [{ language: 'en', name: 'SYN Shipper One' }]);
  equal(businessPartyProfileChanged(base, { ...base, basis: 'new', effectiveFrom: '2026-05-01T08:00' }, 'UTC'), false);
  equal(businessPartyProfileChanged(base, { ...base, names: [{ language: 'en', name: 'Renamed' }] }, 'UTC'), true);
});

// Covers: 抬头名称下那一行先取英文（含 en-GB 这类地区写法），没有英文取第一个；没有资料、没有名称或名称全空都不显。
test('otherLanguageNameOf 先取英文', () => {
  equal(otherLanguageNameOf(record), 'SYN Shipper One');
  equal(otherLanguageNameOf({ names: [{ language: 'ja', name: 'SYN 日本' }, { language: 'en-GB', name: 'SYN UK' }] }), 'SYN UK');
  equal(otherLanguageNameOf({ names: [{ language: 'ja', name: 'SYN 日本' }, { language: 'eng', name: 'SYN ENG' }] }), 'SYN 日本');
  equal(otherLanguageNameOf({ names: [{ language: 'en', name: '  ' }] }), null);
  equal(otherLanguageNameOf({}), null);
  equal(otherLanguageNameOf(null), null);
});

// Covers: 只对此刻是客户的单位提示；没有资料与资料里没有联系人都算缺，有一位就不提示；别的角色不提示。
test('customerLacksContacts 只提示缺联系人的客户', () => {
  equal(customerLacksContacts(['CUSTOMER'], null), true);
  equal(customerLacksContacts(['CUSTOMER'], { ...record, contacts: [] }), true);
  equal(customerLacksContacts(['CUSTOMER', 'SUPPLIER'], record), false);
  equal(customerLacksContacts(['CARRIER_AGENT'], null), false);
  equal(customerLacksContacts([], { ...record, contacts: [] }), false);
});

// Covers: 头部「资料」格分清在读、读不到、未登记、尚无生效版本与第几版；读不到不冒充未登记，别家的答复不认。
test('businessPartyProfileVersionFact 分清没登与读不到', () => {
  const party = 'SYN-PARTY-SHIPPER-01';
  const answer = (effectiveRevision: number | undefined, revisions: BusinessPartyProfileRevisionRecord[], partyId = party) =>
    ({ kind: 'outcome', status: 200, body: { outcome: 'X', partyId, effectiveRevision, revisions } }) as const;
  equal(businessPartyProfileVersionFact(null, party), '…');
  equal(businessPartyProfileVersionFact({ kind: 'transport', message: 'down' }, party), '读不到');
  equal(businessPartyProfileVersionFact(answer(undefined, []), party), '未登记');
  equal(businessPartyProfileVersionFact(answer(undefined, [{ ...record, effectiveFrom: '2099-01-01T00:00:00Z' }]), party), '尚无生效版本');
  equal(businessPartyProfileVersionFact(answer(1, [record]), party), '第 1 版');
  equal(businessPartyProfileVersionFact(answer(1, [record], 'SYN-PARTY-OTHER'), party), '…');
});

// Covers: 资料状态分清在读、读不到、别家的答复（当作在读）、没登过、登过却都在未来生效、有生效版；有生效版交出的就是那一版。
test('businessPartyProfileStateOf 分清在读、空着与有生效版', () => {
  const party = 'SYN-PARTY-SHIPPER-01';
  const answer = (effectiveRevision: number | undefined, revisions: BusinessPartyProfileRevisionRecord[], partyId = party) =>
    ({ kind: 'outcome', status: 200, body: { outcome: 'X', partyId, effectiveRevision, revisions } }) as const;
  deepEqual(businessPartyProfileStateOf(null, party), { kind: 'note', text: '正在读取资料…' });
  deepEqual(businessPartyProfileStateOf({ kind: 'transport', message: 'down' }, party), { kind: 'note', text: '资料暂时读不到，稍后刷新再看。' });
  deepEqual(businessPartyProfileStateOf(answer(1, [record], 'SYN-PARTY-OTHER'), party), { kind: 'note', text: '正在读取资料…' });
  const unregistered = businessPartyProfileStateOf(answer(undefined, []), party);
  deepEqual([unregistered.kind, unregistered.kind === 'empty' && unregistered.scheduled], ['empty', false]);
  const scheduled = businessPartyProfileStateOf(answer(undefined, [{ ...record, effectiveFrom: '2099-01-01T00:00:00Z' }]), party);
  deepEqual([scheduled.kind, scheduled.kind === 'empty' && scheduled.scheduled], ['empty', true]);
  const present = businessPartyProfileStateOf(answer(1, [record, { ...record, revision: 2, effectiveFrom: '2099-01-01T00:00:00Z' }]), party);
  deepEqual([present.kind, present.kind === 'present' && present.record.revision], ['present', 1]);
});

// Covers: 资料空着时各处的话——概要里没登过与都在未来生效各一句，是客户才补建议那一行；联系人签按「有资料没联系人 / 没有生效的
// 资料 / 没登过」各一个标题、同一句去处。登过停用的往来单位（末一个参数为假）登记册不再收新的资料：去处那一句换掉，
// 对客户的建议不提，资料版本也不再说「登记后」。
test('资料空着时的标题与说明', () => {
  deepEqual(profileSummaryEmptyNoteOf(false, ['SUPPLIER'], true), {
    title: '还没有登记资料',
    lines: ['联系人、地址、税号与收款账户都在「更新资料」里登记。'],
  });
  deepEqual(profileSummaryEmptyNoteOf(false, ['CUSTOMER'], true), {
    title: '还没有登记资料',
    lines: ['联系人、地址、税号与收款账户都在「更新资料」里登记。', '这家单位是客户，建议登记一位联系人，下单和对账时找得到人。'],
  });
  deepEqual(profileSummaryEmptyNoteOf(true, [], true), { title: '还没有生效的资料', lines: ['已登记的版本都在未来生效。'] });
  const body = { outcome: 'X', partyId: record.partyId, revisions: [record] };
  const nobody = { title: '还没有联系人', lines: ['商务、运营、财务、法务各找谁，登在这里。'] };
  deepEqual(profileContactsEmptyNoteOf({ kind: 'present', record: { ...record, contacts: [] }, body }, true), nobody);
  deepEqual(profileContactsEmptyNoteOf({ kind: 'empty', scheduled: true, body }, true), { title: '还没有生效的资料', lines: ['已登记的版本都在未来生效，要改请用「更新资料」。'] });
  deepEqual(profileContactsEmptyNoteOf({ kind: 'empty', scheduled: false, body: { ...body, revisions: [] } }, true), nobody);
  deepEqual(profileVersionsEmptyNoteOf(true), { title: '还没有登记资料', lines: ['登记后每一版都列在这里，旧版本不会被覆盖。'] });
  // 登过停用的
  deepEqual(profileSummaryEmptyNoteOf(false, ['CUSTOMER'], false), { title: '还没有登记资料', lines: [profileClosedLine] });
  deepEqual(profileSummaryEmptyNoteOf(true, [], false), { title: '还没有生效的资料', lines: ['已登记的版本都在未来生效。', profileClosedLine] });
  deepEqual(profileContactsEmptyNoteOf({ kind: 'present', record: { ...record, contacts: [] }, body }, false), {
    title: '还没有联系人',
    lines: [profileClosedLine],
  });
  deepEqual(profileVersionsEmptyNoteOf(false), { title: '还没有登记资料', lines: [profileClosedLine] });
});

// Covers: 保存前核对的比较（票 business-party-redesign/11）——预填后不动，没有一行有变化；其他语言名称按语言比、排在最前：
// 名称变了是修改、多一种语言是新增、去掉是移除，整行空着的不算；内容各格的改动借法人资料的比较，排在名称之后。
test('businessPartyProfileComparisonOf：其他语言名称排在最前，内容各格借法人资料的比较', () => {
  const untouched = businessPartyProfileDraftBasedOn(record.partyId, record);
  const changedOf = (draft: typeof untouched) =>
    businessPartyProfileComparisonOf(record, draft, 'UTC')
      .fields.filter((field) => field.kind !== 'unchanged')
      .map((field) => [field.field, field.kind, field.before, field.after]);
  deepEqual(changedOf(untouched), []);

  const renamed = {
    ...untouched,
    names: [
      { language: 'en', name: ' SYN Shipper 1 ' },
      { language: 'ja', name: 'SYN 荷主' },
      { language: '', name: '' },
    ],
  };
  deepEqual(changedOf(renamed), [
    [`其他语言名称 · ${languageTagLabel('en')}`, 'modified', 'SYN Shipper One', 'SYN Shipper 1'],
    [`其他语言名称 · ${languageTagLabel('ja')}`, 'added', '', 'SYN 荷主'],
  ]);

  const dropped = { ...untouched, names: [], invoiceTitle: '合成货主一号有限公司' };
  deepEqual(changedOf(dropped), [
    [`其他语言名称 · ${languageTagLabel('en')}`, 'removed', 'SYN Shipper One', ''],
    ['开票抬头', 'modified', '合成货主一号', '合成货主一号有限公司'],
  ]);
});

// Covers: 来源单据的自动写法——没改动说尚无改动；只动了一张卡点出改了哪几处；动了几张卡点出是哪几张，次序同卡片。
test('businessPartyProfileUpdateBasisOf：一张卡点出改动，几张卡点出卡名', () => {
  const untouched = businessPartyProfileDraftBasedOn(record.partyId, record);
  const basisOf = (draft: typeof untouched) => businessPartyProfileUpdateBasisOf(businessPartyProfileComparisonOf(record, draft, 'UTC'));
  equal(basisOf(untouched), '更新资料：尚无改动');
  equal(
    basisOf({ ...untouched, names: [{ language: 'en', name: 'SYN Shipper 1' }] }),
    `更新名称与地址：修改 其他语言名称 · ${languageTagLabel('en')}`,
  );
  equal(basisOf({ ...untouched, names: [], invoiceTitle: '合成货主一号有限公司' }), '更新资料：名称与地址、税务与开票');
});

// Covers: 「资料版本」点开一版看到的内容——头一版与空白比，登了的项都是新增、两边都空的项不列、法人资料才有的两组不出现；
// 后一版与前一版比，没变的项留着标未变化（要看全貌时用），服务类型连没变的一起列；提要说首次登记、改了几项或内容相同。
test('businessPartyProfileRevisionChangesOf：头一版全是新增，后一版只标出变了的，空项与法人专有的组不列', () => {
  const first = { ...record, revision: 1, serviceCategories: ['CUSTOMS_BROKERAGE'] };
  const initial = businessPartyProfileRevisionChangesOf(undefined, first);
  ok(initial.fields.length > 0);
  ok(initial.fields.every((field) => field.kind === 'added' && field.before === ''));
  // 开票资料那一格两边都有字：登了开票的头一版照新增列，没登的不列它。
  ok(initial.fields.some((field) => field.id === 'invoicing' && field.after === '已登记'));
  equal(
    businessPartyProfileRevisionChangesOf(undefined, { ...first, invoicingRegistered: false, invoiceTitle: undefined }).fields.some(
      (field) => field.id === 'invoicing',
    ),
    false,
  );
  equal(initial.fields.some((field) => field.group === '公司概况' || field.group === '代表人信息'), false);
  equal(initial.fields.some((field) => field.before === '' && field.after === ''), false);
  equal(initial.fields[0].group, '服务类型');
  equal(businessPartyProfileRevisionSummaryOf(true, initial), '首次登记');

  const second = { ...first, revision: 2, serviceCategories: ['CUSTOMS_BROKERAGE', 'WAREHOUSING'] };
  const later = businessPartyProfileRevisionChangesOf(first, second);
  deepEqual(
    later.fields.filter((field) => field.kind !== 'unchanged').map((field) => [field.group, field.field, field.kind]),
    [['服务类型', '仓储', 'added']],
  );
  ok(later.fields.some((field) => field.group === '服务类型' && field.field === '报关清关' && field.kind === 'unchanged'));
  equal(businessPartyProfileRevisionSummaryOf(false, later), '改了 1 项');
  equal(businessPartyProfileRevisionSummaryOf(false, businessPartyProfileRevisionChangesOf(first, { ...first, revision: 2 })), '内容与上一版相同');

  const grouped = profileChangesByGroup(later.fields);
  equal(grouped[0].group, '服务类型');
  equal(grouped.reduce((total, entry) => total + entry.fields.length, 0), later.fields.length);
  equal(new Set(grouped.map((entry) => entry.group)).size, grouped.length);
});

// Covers: 名录识别字段的预填、保存、清除和修订核对。两个标志的字节长度相同也应识别替换。
test('外部单位常用名与标志按资料修订保存', () => {
  const logo = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
  const before = { ...record, commonName: 'SYN Transit', logo };
  const draft = businessPartyProfileDraftBasedOn(record.partyId, before);
  equal(draft.commonName, before.commonName);
  const item = businessPartyProfilePayloadOf(draft, 'UTC').profiles[0];
  equal(item.commonName, draft.commonName);
  deepEqual(item.logo, logo);
  equal('companyFacts' in item, false);
  const changed = { ...draft, commonName: 'SYN Route', logo: { ...logo, data: 'iVBORw0KGas=' } };
  const sending = businessPartyProfileComparisonOf(before, changed, 'UTC');
  const history = businessPartyProfileRevisionChangesOf(before, { ...before, commonName: changed.commonName, logo: changed.logo });
  for (const diff of [sending, history]) {
    deepEqual(diff.fields.filter(x => x.kind === 'modified').map(x => x.field), ['常用名', '单位标志']);
  }
  equal(businessPartyProfileChanged(draft, { ...draft, logo: null }, 'UTC'), true);
  deepEqual(businessPartyProfileLocalProblems({ ...draft, commonName: 'a\nb' }, 'UTC')['profiles[0].commonName'], ['请填写单行名称']);
});
