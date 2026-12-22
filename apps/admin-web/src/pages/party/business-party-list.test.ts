import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { BusinessPartyRecord, GroupLegalEntityRecord } from './api';
import { businessPartyPanelTabsOf, businessPartyTypeLabel, partiesPinnedByLegalEntities, partyIsOurCompany, partyRolesOf, shownBusinessPartyPanelTab } from './business-party-list';

// 类型由读口在行上答（ADR-0378 的 categories），这里只钉怎么照着读：哪些是角色、是不是我方公司、怎么称呼。

function record(categories: string[]): Pick<BusinessPartyRecord, 'categories'> {
  return { categories };
}

// Covers: 照读口在行上答的类别读——角色是去掉「我方公司」「无角色」两个词之后的那些，按词表序排，不随读口给的次序；词表之外的
// 词排在后面原样留着；我方公司看有没有那个词；一类都不属于的一个角色也没有、也不是我方公司。
test('partyRolesOf 与 partyIsOurCompany 照行上的类别读', () => {
  deepEqual(partyRolesOf(record(['CUSTOMER'])), ['CUSTOMER']);
  deepEqual(partyRolesOf(record(['CARRIER_AGENT', 'CUSTOMER', 'SUPPLIER'])), ['CUSTOMER', 'SUPPLIER', 'CARRIER_AGENT']);
  deepEqual(partyRolesOf(record(['OUR_COMPANY', 'ACCOUNT_HOLDER'])), ['ACCOUNT_HOLDER']);
  deepEqual(partyRolesOf(record(['FUTURE_ROLE', 'CUSTOMER'])), ['CUSTOMER', 'FUTURE_ROLE']);
  deepEqual(partyRolesOf(record(['NO_ROLE'])), []);
  deepEqual(partyRolesOf(record(['OUR_COMPANY'])), []);
  equal(partyIsOurCompany(record(['OUR_COMPANY', 'ACCOUNT_HOLDER'])), true);
  equal(partyIsOurCompany(record(['CUSTOMER'])), false);
  equal(partyIsOurCompany(record(['NO_ROLE'])), false);
});

function legalEntity(over: Partial<GroupLegalEntityRecord>): GroupLegalEntityRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    legalEntityId: 'SYN-LE-01',
    kind: 'RESPONSIBLE_LEGAL_ENTITY',
    partyId: 'SYN-PARTY-OPERATOR-01',
    partyNameKnown: true,
    partyName: '合成运营方一号（演示）',
    status: 'EFFECTIVE',
    revision: 1,
    basis: 'SYN-REG-BASIS-LE-01',
    effectiveFrom: '2026-01-02T00:00:00Z',
    registeredAt: '2026-01-02T00:00:00Z',
    identityLayerRegistered: false,
    ...over,
  };
}

// Covers: 类型列的文字——我方公司排在角色前面；不是我方公司就照角色，没角色叫「未担任角色」。
test('businessPartyTypeLabel 把我方公司排在角色前面', () => {
  equal(businessPartyTypeLabel(true, []), '我方公司');
  equal(businessPartyTypeLabel(true, ['CUSTOMER']), '我方公司 / 客户');
  equal(businessPartyTypeLabel(false, ['CUSTOMER', 'SUPPLIER']), '客户 / 供应商');
  equal(businessPartyTypeLabel(false, []), '未担任角色');
});

// Covers: 对象页收起写入口用的口径——已停用的公司主体钉着的参与方也算（与类别里的「我方公司」不同，那个只认未停用的）；
// 法人册没取到为空集。
test('partiesPinnedByLegalEntities 认已停用的公司主体', () => {
  const pinned = partiesPinnedByLegalEntities([
    legalEntity({ legalEntityId: 'LE-P1', partyId: 'P1' }),
    legalEntity({ legalEntityId: 'LE-P2', partyId: 'P2', status: 'DEACTIVATED' }),
  ]);
  equal(pinned.has('P1'), true);
  equal(pinned.has('P2'), true);
  equal(pinned.has('P3'), false);
  equal(partiesPinnedByLegalEntities(null).size, 0);
});

// Covers: 详情栏与对象页同一道门——我方公司不摆资料两签；法人册未答出时签条照常，不先多后少。
test('businessPartyPanelTabsOf 我方公司可读联系人，资料版本由公司主体维护', () => {
  const all = ['summary', 'contacts', 'profile', 'identity', 'overview'];
  deepEqual(businessPartyPanelTabsOf(false), all);
  deepEqual(businessPartyPanelTabsOf(null), all);
  deepEqual(businessPartyPanelTabsOf(true), ['summary', 'contacts', 'identity', 'overview']);
});

// Covers: 逐行翻到我方公司时签退回概要，但记下的那一签不被改掉。
test('shownBusinessPartyPanelTab 记下的签这一行没有就显概要', () => {
  equal(shownBusinessPartyPanelTab('profile', businessPartyPanelTabsOf(true)), 'summary');
  equal(shownBusinessPartyPanelTab('overview', businessPartyPanelTabsOf(true)), 'overview');
  equal(shownBusinessPartyPanelTab('contacts', businessPartyPanelTabsOf(false)), 'contacts');
});
