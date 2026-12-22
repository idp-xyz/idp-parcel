import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  businessPartiesViewOf,
  newDeliveryHash,
  newDeliveryAccount,
  businessPartyObjectHash,
  businessPartyRegisters,
  deactivationLinkHash,
  deactivationPresetOf,
  deliveryAuthorizationLinkHash,
  relationshipAmendHash,
  relationshipAmendTargetOf,
  withoutRelationshipAmendTarget,
  deliveryAuthorizationPresetOf,
  withoutDeliveryAuthorizationPreset,
  identityEditHash,
  identityEditRequested,
  isRegisterPageBook,
  registerPageBooks,
  registerViewHash,
  listAfterRegistrationHash,
  relationshipsOfPartyHash,
  relationshipsOfPartyIn,
  withoutDeactivationPreset,
  withoutRelationshipsOfParty,
} from './business-parties-address';

// 本文件钉的是 hash 是位置的唯一权威：列表、三本册的登记视图与对象页都从地址判出，停用深链落到停用册，预填用过即从地址去掉。

test('深链带册、种类与标识，读回来是同一份预填且落在停用册', () => {
  const hash = deactivationLinkHash({ kind: 'LEGAL_ENTITY', id: 'SYN-LE-01' });
  equal(hash, '#/business-parties?register=identity-deactivation&deactivate=LEGAL_ENTITY&id=SYN-LE-01');
  deepEqual(deactivationPresetOf(hash), { kind: 'LEGAL_ENTITY', id: 'SYN-LE-01' });
  deepEqual(businessPartiesViewOf(hash), { kind: 'register', register: 'identity-deactivation' });
});

test('种类不在封闭集或标识为空都当没带', () => {
  equal(deactivationPresetOf('#/business-parties?deactivate=PARTY_RELATIONSHIP&id=X'), null);
  equal(deactivationPresetOf('#/business-parties?deactivate=LEGAL_ENTITY'), null);
  equal(deactivationPresetOf('#/business-parties?deactivate=LEGAL_ENTITY&id=%20'), null);
  equal(deactivationPresetOf('#/business-parties'), null);
});

// Covers: 旧式深链只带 deactivate 与 id、不带 register，照样落到停用册；用过之后去掉预填两键、登记键写实为停用册，检索词照留。
test('旧式停用深链不带登记键也落到停用册；去掉预填后登记键写实', () => {
  const legacy = '#/business-parties?q=SYN&deactivate=LEGAL_ENTITY&id=SYN-LE-01';
  deepEqual(businessPartiesViewOf(legacy), { kind: 'register', register: 'identity-deactivation' });
  equal(withoutDeactivationPreset(legacy), '#/business-parties?q=SYN&register=identity-deactivation');
  equal(
    withoutDeactivationPreset('#/business-parties?register=identity-deactivation&deactivate=LEGAL_ENTITY&id=SYN-LE-01'),
    '#/business-parties?register=identity-deactivation',
  );
  // 没有预填时什么都不加：别把一个普通列表地址改成登记视图。
  equal(withoutDeactivationPreset('#/business-parties?q=SYN'), '#/business-parties?q=SYN');
});

// Covers: register 与 deactivate 并存时登记键为准——预填只有停用表单会读，别的册照登记键开。
test('登记键与停用预填并存时登记键为准', () => {
  deepEqual(businessPartiesViewOf('#/business-parties?register=party-relationship&deactivate=LEGAL_ENTITY&id=X'), {
    kind: 'register',
    register: 'party-relationship',
  });
});

test('标识里的特殊字符经地址往返不走样', () => {
  const id = 'LE/上海 01&x';
  deepEqual(deactivationPresetOf(deactivationLinkHash({ kind: 'CUSTOMER_ACCOUNT', id })), { kind: 'CUSTOMER_ACCOUNT', id });
});

// Covers: 列表 / 三本册 / 对象页三种视图；认不得的册名落回列表；对象地址先认，带了登记键也是对象页。
test('地址判出列表、登记视图与对象页', () => {
  deepEqual(businessPartiesViewOf('#/business-parties'), { kind: 'list' });
  deepEqual(businessPartiesViewOf('#/business-parties?q=SYN'), { kind: 'list' });
  for (const register of businessPartyRegisters) {
    deepEqual(businessPartiesViewOf(`#/business-parties?register=${register}`), { kind: 'register', register });
  }
  deepEqual(businessPartiesViewOf('#/business-parties?register=no-such-book'), { kind: 'list' });
  deepEqual(businessPartiesViewOf('#/business-parties/SYN-PARTY-OPERATOR-01'), { kind: 'object', partyId: 'SYN-PARTY-OPERATOR-01' });
  deepEqual(businessPartiesViewOf('#/business-parties/SYN-PARTY-01?register=business-party'), {
    kind: 'object',
    partyId: 'SYN-PARTY-01',
  });
  // 标识叫 register 的参与方照样有对象页：登记视图不占第二段。
  deepEqual(businessPartiesViewOf('#/business-parties/register'), { kind: 'object', partyId: 'register' });
  deepEqual(businessPartiesViewOf('#/business-parties/%E0'), { kind: 'list' });
  deepEqual(businessPartiesViewOf('#/group-legal-entities/SYN-LE-01'), { kind: 'list' });
});

// Covers: 三本册里只有身份与停用占整页；合作关系的登记键照样认（「地址判出列表、登记视图与对象页」那一例），但它不在整页那
// 一组里——页面据此把表单摆进合作关系视图，而不是换整页（票 business-party-redesign/11）。
test('占整页登记视图的只有身份与停用两本册', () => {
  deepEqual(registerPageBooks, ['business-party', 'identity-deactivation']);
  deepEqual(
    businessPartyRegisters.filter((register) => !isRegisterPageBook(register)),
    ['party-relationship'],
  );
});

// Covers: 进出登记视图与换册只改登记键，检索词等别的键原样；对象地址编码标识、经判读往返不走样。
test('登记视图地址只改登记键；对象地址往返不走样', () => {
  equal(registerViewHash('#/business-parties?q=SYN', 'business-party'), '#/business-parties?q=SYN&register=business-party');
  equal(
    registerViewHash('#/business-parties?q=SYN&register=business-party', 'party-relationship'),
    '#/business-parties?q=SYN&register=party-relationship',
  );
  equal(registerViewHash('#/business-parties?q=SYN&register=business-party', null), '#/business-parties?q=SYN');
  const id = 'P/上海 01&x';
  deepEqual(businessPartiesViewOf(businessPartyObjectHash(id)), { kind: 'object', partyId: id });
});

// Covers: 登完去看结果的地址（票 business-party-ux/06）——去掉登记键、清掉检索词，别的键原样；本来就在列表且没有检索词时原样交回。
test('登完回列表的地址去掉登记键并清掉检索词', () => {
  equal(listAfterRegistrationHash('#/business-parties?q=SYN&register=business-party'), '#/business-parties');
  equal(listAfterRegistrationHash('#/business-parties?register=party-relationship&view=saved'), '#/business-parties?view=saved');
  equal(listAfterRegistrationHash('#/business-parties'), '#/business-parties');
});

// Covers: 编辑态只认 `edit=identity`；进出只改这一个键；对象地址上带了编辑键仍是对象页。
test('对象页「更正名称」的编辑态住在查询串上', () => {
  equal(identityEditRequested('#/business-parties/SYN-P-01?edit=identity'), true);
  equal(identityEditRequested('#/business-parties/SYN-P-01?edit=profile'), false);
  equal(identityEditHash('#/business-parties/SYN-P-01', true), '#/business-parties/SYN-P-01?edit=identity');
  equal(identityEditHash('#/business-parties/SYN-P-01?edit=identity', false), '#/business-parties/SYN-P-01');
  deepEqual(businessPartiesViewOf('#/business-parties/SYN-P-01?edit=identity'), { kind: 'object', partyId: 'SYN-P-01' });
});

// Covers: 对象页送人去名录看「这家单位名下的全部合作关系」——地址落在列表（不是对象页、不是登记视图），带着那一家的编码，
// 编码里的保留字符照样读得回来；用过从地址去掉时别的键原样留着；没带或是空白都当没带。
test('看某家单位名下全部合作关系的深链：落在列表、读得回、用过即去', () => {
  const id = 'SYN-PARTY/甲?&=01';
  const hash = relationshipsOfPartyHash(id);
  deepEqual(businessPartiesViewOf(hash), { kind: 'list' });
  equal(relationshipsOfPartyIn(hash), id);
  equal(withoutRelationshipsOfParty(hash), '#/business-parties');
  equal(withoutRelationshipsOfParty('#/business-parties?q=SYN&relationships-of=SYN-PARTY-01'), '#/business-parties?q=SYN');
  equal(relationshipsOfPartyIn('#/business-parties'), null);
  equal(relationshipsOfPartyIn('#/business-parties?relationships-of=%20'), null);
});

// Covers: 送货交接单答「没有授权」时把人送到合作关系表单——地址落在合作关系那一本登记册，四样事实读得回（编码里的保留
// 字符照样）；送货的单位或客户账户缺一样、或登记键不是合作关系，都当没带；开单时间认不出是时刻的只丢这一格；用过从地址
// 去掉之后登记键与别的键留着。
test('授权深链：落在合作关系登记、四样事实读得回、缺要紧的当没带、用过即去', () => {
  const preset = { deliveringParty: 'SYN-PARTY/甲&01', customerAccount: 'SYN-ACCOUNT=01', node: 'SYN-NODE-01', since: '2026-10-20T11:00:00Z' };
  const hash = deliveryAuthorizationLinkHash(preset);
  deepEqual(businessPartiesViewOf(hash), { kind: 'register', register: 'party-relationship' });
  deepEqual(deliveryAuthorizationPresetOf(hash), preset);
  equal(withoutDeliveryAuthorizationPreset(hash), '#/business-parties?register=party-relationship');
  equal(deliveryAuthorizationPresetOf(withoutDeliveryAuthorizationPreset(hash)), null);

  const noNode = deliveryAuthorizationLinkHash({ ...preset, node: '', since: 'not-a-time' });
  deepEqual(deliveryAuthorizationPresetOf(noNode), { ...preset, node: '', since: '' });
  equal(deliveryAuthorizationPresetOf(deliveryAuthorizationLinkHash({ ...preset, customerAccount: ' ' })), null);
  equal(deliveryAuthorizationPresetOf(deliveryAuthorizationLinkHash({ ...preset, deliveringParty: '' })), null);
  equal(deliveryAuthorizationPresetOf('#/business-parties?authorize=SYN-PARTY-01&account=SYN-ACCOUNT-01'), null);
  equal(
    withoutDeliveryAuthorizationPreset('#/business-parties?q=SYN&register=party-relationship&authorize=A&account=B&node=C&since=D'),
    '#/business-parties?q=SYN&register=party-relationship',
  );
});

// Covers: 对象页送人去名录修改一段合作关系——地址落在合作关系那一本登记册、带着关系编号（保留字符照样读得回）；用过去掉
// 之后登记键留着；没带、只有空白、或登记键不是合作关系都当没带。
test('修改合作关系的深链：落在合作关系登记、编号读得回、用过即去', () => {
  const id = 'REL-SYN/甲&01';
  const hash = relationshipAmendHash(id);
  deepEqual(businessPartiesViewOf(hash), { kind: 'register', register: 'party-relationship' });
  equal(relationshipAmendTargetOf(hash), id);
  equal(withoutRelationshipAmendTarget(hash), '#/business-parties?register=party-relationship');
  equal(relationshipAmendTargetOf('#/business-parties?register=party-relationship'), null);
  equal(relationshipAmendTargetOf('#/business-parties?register=party-relationship&amend=%20'), null);
  equal(relationshipAmendTargetOf('#/business-parties?amend=REL-1'), null);
});

test('代送授权可从客户账户进入，返回普通关系和名录不残留专项参数', () => {
  const link = newDeliveryHash('SYN +/A');
  equal(newDeliveryAccount(link), 'SYN +/A');
  equal(newDeliveryAccount(newDeliveryHash()), '');
  equal(newDeliveryAccount(registerViewHash(link, 'party-relationship')), null);
  equal(registerViewHash(link, null), '#/business-parties');
});
