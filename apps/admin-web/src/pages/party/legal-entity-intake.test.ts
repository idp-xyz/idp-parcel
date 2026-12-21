import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { emptyLegalEntityDraft, legalEntityPayloadOf } from './legal-entity-form';
import {
  availableTypes,
  intakeProblems,
  nextCode,
  collectPages,
  readThroughPages,
  correctionDraft,
  type IntakeFacts,
  type Mode,
} from './legal-entity-intake';
import type { GroupLegalEntityRecord, RegistrationNumberTypeRecord, BusinessPartyRecord } from './api';

const start = '2026-01-01T00:00:00Z';
const end = '2026-03-01T00:00:00Z';
const number = { typeCode: 'SYN-ID', number: '123' };
const type = {
  countryCode: 'GB',
  typeCode: number.typeCode,
  typeName: '合成注册号',
  layer: 'IDENTITY',
  effectiveFrom: start,
  deactivatedAt: end,
  formatPattern: '[0-9]{3}',
} as RegistrationNumberTypeRecord;
const draft = {
  ...emptyLegalEntityDraft(),
  legalEntityId: 'LE-0002',
  partyName: 'SYN 公司',
  registrationCountry: 'GB',
  lifetimeNumbers: [number],
  revision: '1',
};
const facts: IntakeFacts = { countries: ['GB'], types: [type], entities: [], party: undefined };
const entity = {
  ...draft,
  identityLayerRegistered: true,
  lifetimeRegistrationNumbers: [number],
  partyId: 'SYN-P',
  effectiveFrom: start,
  revision: 2,
  status: 'EFFECTIVE',
} as unknown as GroupLegalEntityRecord;
const party = { partyId: 'SYN-P', effectiveFrom: start } as BusinessPartyRecord;
function check(
  change: Partial<typeof draft>,
  scope: Partial<IntakeFacts> = {},
  mode: Mode = 'now',
  correcting?: GroupLegalEntityRecord,
) {
  return intakeProblems({ ...draft, ...change }, { ...facts, ...scope }, mode, 'UTC', new Date(start), correcting);
}
test('首次登记必须有名称、编码、启用的国家、完整且不重复的注册号', () => {
  deepEqual(check({}), {});
  for (const change of [
    { partyName: ' ' },
    { legalEntityId: '' },
    { registrationCountry: 'US' },
    { lifetimeNumbers: [] },
    { lifetimeNumbers: [{ number: '', typeCode: '' }] },
    { lifetimeNumbers: [number, number] },
    { lifetimeNumbers: [{ ...number, number: '1' }] },
    { lifetimeNumbers: [{ ...number, typeCode: 'EIN' }] },
  ])
    equal(Object.keys(check(change)).length > 0, true);
  equal(Object.keys(check({}, { types: [] })).length > 0, true);
});
test('类型按主体时点左闭右开，今天已停用的类型允许按有效期补录', () => {
  const types = [type, { ...type, layer: 'PROFILE' }, { ...type, countryCode: 'US' }];
  deepEqual(availableTypes(types, 'GB', Date.parse(start)), [type]);
  deepEqual(availableTypes(types, 'GB', Date.parse(end)), []);
  deepEqual(availableTypes(types, 'GB', Date.parse(start) - 1), []);
  for (const mode of ['future', 'history'] as const) {
    equal(Object.keys(check({}, {}, mode)).length > 0, true);
    equal(Object.keys(check({ effectiveFrom: '2026-01-01T00:00' }, {}, mode)).length > 0, true);
  }
  deepEqual(check({ effectiveFrom: '2026-02-01T00:00' }, {}, 'future'), {});
});
test('同码主体拒绝新增，已有档案显式复用，生效前、停用后不可用', () => {
  match(JSON.stringify(check({}, { entities: [entity] })), /已登记/);
  equal(Object.keys(check({}, { party })).length > 0, true);
  const reuse = { partyId: party.partyId, partyMode: 'existing' as const };
  deepEqual(check(reuse, { party }), {});
  for (const candidate of [
    undefined,
    { ...party, effectiveFrom: end },
    { ...party, deactivatedAt: start },
    { ...party, identityLayerRegistered: true },
  ]) {
    equal(Object.keys(check(reuse, { party: candidate })).length > 0, true);
  }
  equal(Object.keys(check({}, { entities: [{ ...entity, legalEntityId: 'OTHER' }] })).length > 0, true);
});
test('更正锁定编码和关联单位，要求依据、变更内容及当前版本', () => {
  const edit = { ...correctionDraft(entity), revision: '3' };
  const scope = { party, entities: [entity] };
  equal(edit.partyId, 'SYN-P');
  equal(edit.legalEntityId, entity.legalEntityId);
  const fixed = { ...edit, identityCorrectionBasis: 'SYN-01', lifetimeNumbers: [{ ...number, number: '321' }] };
  deepEqual(check(fixed, scope, 'now', entity), {});
  for (const change of [
    { identityCorrectionBasis: '' },
    { lifetimeNumbers: [number] },
    { legalEntityId: 'other' },
    { partyId: 'other' },
  ]) {
    equal(Object.keys(check({ ...fixed, ...change }, scope, 'now', entity)).length > 0, true);
  }
  equal(Object.keys(check(fixed, { ...scope, entities: [{ ...entity, revision: 3 }] }, 'now', entity)).length > 0, true);
});
test('读完所有游标再建议未占用编码，后页故障不能当成空页', async () => {
  const rows = await collectPages(
    async (after) => ({
      kind: 'outcome',
      status: 200,
      body: {
        ids: [after ? 'LE-0002' : 'LE-0001'],
        page: { size: 1, next: after ? null : 'more', total: 2 },
      },
    }),
    (body) => body.ids,
  );
  deepEqual(rows, ['LE-0001', 'LE-0002']);
  equal(nextCode([...rows!, 'LE-0003']), 'LE-0004');
  equal(
    await collectPages(
      async (after) =>
        after
          ? { kind: 'transport', message: '断开' }
          : {
              kind: 'outcome',
              status: 200,
              body: {
                ids: ['LE-0001'],
                page: { size: 1, next: 'more', total: 2 },
              },
            },
      (body) => body.ids,
    ),
    null,
  );
});

test('刚保存的关联档案在原时点之前不能用，立即重试用新的时钟，不重复建档', () => {
  const saved = { ...party, effectiveFrom: '2026-01-01T00:00:00.750Z' };
  const pinned = { ...draft, companionRegisteredPartyId: party.partyId };
  const retry = (instant: string) => intakeProblems(pinned, { ...facts, party: saved }, 'now', 'UTC', new Date(instant));
  match(JSON.stringify(retry(start)), /所选时点无效/);
  deepEqual(retry(saved.effectiveFrom), {});
  deepEqual(retry('2026-01-01T00:00:01Z'), {});
});

test('重复游标和不完整页不能用于判定首次登记', async () => {
  for (const next of ['SYN-loop', null]) {
    const result = await collectPages(
      async () => ({
        kind: 'outcome',
        status: 200,
        body: {
          ids: ['LE-0001'],
          page: { size: 1, total: 2, next },
        },
      }),
      (body) => body.ids,
    );
    equal(result, null);
  }
});

test('历史主体首次补登只带登记依据，不发送更正依据', () => {
  const legacy = { ...entity, registrationCountry: undefined, lifetimeRegistrationNumbers: undefined, identityLayerRegistered: false };
  const scope = { party, entities: [legacy] };
  const edit = { ...correctionDraft(legacy), revision: '3', registrationCountry: 'GB', lifetimeNumbers: [number] };
  match(JSON.stringify(check(edit, scope, 'now', legacy)), /补登依据/);
  const complete = { ...edit, basis: 'SYN-REGISTRATION' };
  deepEqual(check(complete, scope, 'now', legacy), {});
  const item = legalEntityPayloadOf(complete, 'UTC').legalEntities[0];
  equal(item.basis, 'SYN-REGISTRATION');
  equal('identityCorrectionBasis' in item, false);
});

test('精确编码从第二页命中，后续页面不再读取', async () => {
  const seen: (string | null)[] = [];
  const { answer } = await readThroughPages(
    async (after) => {
      seen.push(after);
      return {
        kind: 'outcome',
        status: 200,
        body: {
          ids: [after ? 'LE-0002' : 'LE-00021'],
          page: { size: 1, total: 3, next: after ? 'more' : 'second' },
        },
      };
    },
    (body) => body.ids,
    (value) => value === 'LE-0002',
  );
  deepEqual(seen, [null, 'second']);
  equal(answer.kind === 'outcome' && answer.body.ids[0], 'LE-0002');
});
