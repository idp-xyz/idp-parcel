import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ApiResult, EnablementAnswerBody, EnablementRecord } from './api';
import {
  ENABLEMENT_SOURCE_LIMIT,
  actionFor,
  actionLabel,
  confirmMessage,
  currentEnablement,
  enablementByCode,
  enablementLabel,
  enablementStandingCounts,
  filterByEnablementStanding,
  enablementOutcomeNote,
  enablementScopeNote,
  nextRegistration,
  sourceProblem,
  standingCell,
  standingOf,
  bulkConfirmMessage,
  bulkOutcomeNote,
  bulkTargets,
  rowsInEnablementScope,
} from './enablement';

const china: EnablementRecord = {
  code: 'CN',
  standing: 'ENABLED',
  effectiveFrom: '2026-06-01T00:00:00Z',
  latestRevision: 2,
  history: [
    { revision: 1, status: 'DISABLED', effectiveFrom: '2026-05-01T00:00:00Z', registeredBy: 'idp#a', recordedAt: '2026-05-01T00:00:00Z' },
    { revision: 2, status: 'ENABLED', effectiveFrom: '2026-06-01T00:00:00Z', source: 'MEMO-2', registeredBy: 'idp#b', recordedAt: '2026-06-01T00:00:00Z' },
  ],
};
const singapore: EnablementRecord = {
  code: 'SG',
  standing: 'NOT_CONFIGURED',
  latestRevision: 1,
  history: [{ revision: 1, status: 'ENABLED', effectiveFrom: '2030-01-01T00:00:00Z', registeredBy: 'idp#a', recordedAt: '2026-06-01T00:00:00Z' }],
};
const byCode = enablementByCode([china, singapore]);

test('没登记过的码就是未配置，不是启用也不是停用', () => {
  equal(standingOf(byCode, 'CN'), 'ENABLED');
  equal(standingOf(byCode, 'US'), 'NOT_CONFIGURED');
  // 册上有行但全是未来生效：读回已经导出为未配置，页面照读回走。
  equal(standingOf(byCode, 'SG'), 'NOT_CONFIGURED');
});

test('登记人取此刻生效的那一笔：未来的不算，同一生效时点修订大的算', () => {
  equal(currentEnablement(undefined, '2026-06-01T00:00:00Z'), null);
  equal(currentEnablement(china, 'not-a-time'), null);
  equal(currentEnablement(china, '2026-06-01T00:00:00Z')?.registeredBy, 'idp#b');
  equal(currentEnablement(china, '2026-05-15T00:00:00Z')?.registeredBy, 'idp#a');
  equal(currentEnablement(singapore, '2026-06-01T00:00:00Z'), null);
  equal(currentEnablement(singapore, '2030-01-01T00:00:00Z')?.registeredBy, 'idp#a');

  const tied: EnablementRecord = {
    code: 'CN',
    standing: 'DISABLED',
    effectiveFrom: '2026-06-01T00:00:00Z',
    latestRevision: 2,
    history: [
      { revision: 1, status: 'ENABLED', effectiveFrom: '2026-06-01T00:00:00Z', registeredBy: 'idp#a', recordedAt: '2026-06-01T00:00:00Z' },
      { revision: 2, status: 'DISABLED', effectiveFrom: '2026-06-01T00:00:00Z', source: 'MEMO', registeredBy: 'idp#b', recordedAt: '2026-06-02T00:00:00Z' },
    ],
  };
  equal(currentEnablement(tied, '2026-07-01T00:00:00Z')?.registeredBy, 'idp#b');
  equal(currentEnablement(tied, '2026-07-01T00:00:00Z')?.source, 'MEMO');
});

test('启用状态计数三种都在，没登记的算未配置', () => {
  deepEqual(enablementStandingCounts(['CN', 'SG', 'US'], byCode), [
    { standing: 'ENABLED', label: '已启用', count: 1 },
    { standing: 'DISABLED', label: '已停用', count: 0 },
    { standing: 'NOT_CONFIGURED', label: '未配置', count: 2 },
  ]);
});

test('启用状态筛选：全部保留次序，点一种只留这一种', () => {
  const rows = [{ code: 'US' }, { code: 'CN' }, { code: 'SG' }];
  deepEqual(
    filterByEnablementStanding(rows, 'ALL', byCode).map((row) => row.code),
    ['US', 'CN', 'SG'],
  );
  deepEqual(
    filterByEnablementStanding(rows, 'ENABLED', byCode).map((row) => row.code),
    ['CN'],
  );
  deepEqual(
    filterByEnablementStanding(rows, 'NOT_CONFIGURED', byCode).map((row) => row.code),
    ['US', 'SG'],
  );
  deepEqual(filterByEnablementStanding(rows, 'DISABLED', byCode), []);
});

test('状态词说人话，集外取值原样显示', () => {
  equal(enablementLabel('ENABLED'), '已启用');
  equal(enablementLabel('DISABLED'), '已停用');
  equal(enablementLabel('NOT_CONFIGURED'), '未配置');
  equal(enablementLabel('SOMETHING_NEW'), 'SOMETHING_NEW');
});

test('页头那句话说清只能用已启用的，未配置与已停用都选不到', () => {
  ok(enablementScopeNote.includes('只能用这里已启用的'));
  ok(enablementScopeNote.includes('未配置和已停用的都选不到'));
  ok(!enablementScopeNote.includes('不受限制'));
  for (const banned of ['修订', '服务端', '修订号']) ok(!enablementScopeNote.includes(banned));
});

test('已启用的只能停用，其余都是启用', () => {
  equal(actionFor('ENABLED'), 'DISABLE');
  equal(actionFor('DISABLED'), 'ENABLE');
  equal(actionFor('NOT_CONFIGURED'), 'ENABLE');
  equal(actionLabel('ENABLE'), '启用');
  equal(actionLabel('DISABLE'), '停用');
});

test('下一笔登记接册上最新的号；首笔是 1', () => {
  const now = new Date('2026-07-01T12:00:00Z');
  deepEqual(nextRegistration('COUNTRY', 'US', undefined, 'ENABLE', '', now), {
    kind: 'COUNTRY',
    code: 'US',
    revision: 1,
    status: 'ENABLED',
    effectiveFrom: '2026-07-01T12:00:00.000Z',
  });
  const next = nextRegistration('COUNTRY', 'CN', china, 'DISABLE', ' MEMO-3 ', now);
  equal(next.revision, 3);
  equal(next.status, 'DISABLED');
  equal(next.source, 'MEMO-3');
});

test('生效时点取此刻与册上最晚生效时点中较晚的：本机钟慢也不会早于上一笔', () => {
  const slowClock = new Date('2026-05-15T00:00:00Z');
  equal(nextRegistration('COUNTRY', 'CN', china, 'DISABLE', '', slowClock).effectiveFrom, '2026-06-01T00:00:00.000Z');
  // 册上有未来生效的行：后一笔要不早于它，否则登记册会拒。
  equal(nextRegistration('COUNTRY', 'SG', singapore, 'DISABLE', '', new Date('2026-07-01T00:00:00Z')).effectiveFrom, '2030-01-01T00:00:00.000Z');
});

test('来源单据只拦过长，空白不带', () => {
  equal(sourceProblem(''), null);
  equal(sourceProblem('x'.repeat(ENABLEMENT_SOURCE_LIMIT)), null);
  ok(sourceProblem('单'.repeat(ENABLEMENT_SOURCE_LIMIT + 1))?.includes('200'));
  ok(!('source' in nextRegistration('CURRENCY', 'USD', undefined, 'ENABLE', '   ', new Date())));
});

const outcome = (body: EnablementAnswerBody): ApiResult<EnablementAnswerBody> => ({ kind: 'outcome', status: 200, body });

test('登记答复说人话：登记上了或早已登过算落定，其余把原因摆出来', () => {
  const landed = enablementOutcomeNote(outcome({ outcome: 'REGISTERED' }), 'ENABLE');
  equal(landed.landed, true);
  equal(landed.text, '已启用。');
  const already = enablementOutcomeNote(outcome({ outcome: 'ALREADY_REGISTERED' }), 'DISABLE');
  equal(already.landed, true);
  ok(already.text.includes('早已登记过'));

  const conflict = enablementOutcomeNote(outcome({ outcome: 'CONTENT_CONFLICT' }), 'ENABLE');
  equal(conflict.landed, false);
  ok(conflict.text.includes('刷新'));

  const notInCatalogue = enablementOutcomeNote(outcome({ outcome: 'NOT_ACCEPTED', refusalReason: 'CODE_NOT_IN_CATALOGUE' }), 'ENABLE');
  equal(notInCatalogue.landed, false);
  ok(notInCatalogue.text.includes('目录里没有这个码'));
  const stale = enablementOutcomeNote(outcome({ outcome: 'NOT_ACCEPTED', refusalReason: 'REVISION_OUT_OF_SEQUENCE' }), 'ENABLE');
  ok(stale.text.includes('别人改过'));
});

test('接入拒绝与传输失败也说人话，不露修订号、服务端这类词', () => {
  const answers: ApiResult<EnablementAnswerBody>[] = [
    { kind: 'unconfigured' },
    { kind: 'loginRequired' },
    { kind: 'notGranted' },
    { kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST' },
    { kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' },
    { kind: 'transport', message: 'boom' },
    outcome({ outcome: 'NOT_ACCEPTED', refusalReason: 'INPUT_NOT_WELL_FORMED' }),
    outcome({ outcome: 'NOT_ACCEPTED', refusalReason: 'EFFECTIVE_BEFORE_PRIOR' }),
    outcome({ outcome: 'NOT_ACCEPTED' }),
  ];
  for (const answer of answers) {
    const note = enablementOutcomeNote(answer, 'ENABLE');
    equal(note.landed, false);
    ok(note.text.length > 0);
    for (const banned of ['修订', '服务端', 'revision', 'MALFORMED']) ok(!note.text.includes(banned), `${answer.kind}: ${note.text}`);
  }
  // 服务端随 4xx 给的理由散文原样示出。
  equal(enablementOutcomeNote({ kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST', detail: '这一格不对' }, 'ENABLE').text, '这一格不对');
});

test('确认语说清启用之后才选得到、停用之后新登记不能用而已登记的不受影响', () => {
  ok(confirmMessage('ENABLE', '中国').includes('才选得到'));
  ok(confirmMessage('DISABLE', '中国').includes('新的登记不能再用它'));
  ok(confirmMessage('DISABLE', '中国').includes('不受影响'));
  for (const action of ['ENABLE', 'DISABLE'] as const) ok(!confirmMessage(action, '中国').includes('只是登记'));
});

test('状态格：没读到时不假装未配置', () => {
  deepEqual(standingCell(null, byCode, 'CN'), { kind: 'loading' });
  deepEqual(standingCell({ kind: 'notGranted' }, new Map(), 'CN'), { kind: 'unreadable' });
  deepEqual(standingCell({ kind: 'outcome', status: 200, body: { enablements: [china] } }, byCode, 'CN'), { kind: 'standing', standing: 'ENABLED' });
  deepEqual(standingCell({ kind: 'outcome', status: 200, body: { enablements: [china] } }, byCode, 'US'), { kind: 'standing', standing: 'NOT_CONFIGURED' });
});

// Covers: 成批启用 / 停用——只对这一动作还用得着的码动手；确认语说清几个；有没登记上的逐个点名带原因，全登记上了不出话。
test('成批动作只对用得着的码动手', () => {
  const byCode = enablementByCode([
    { code: 'DE', standing: 'ENABLED', latestRevision: 1, history: [] },
    { code: 'FR', standing: 'DISABLED', latestRevision: 2, history: [] },
  ]);
  deepEqual(bulkTargets(['DE', 'FR', 'IT'], byCode, 'ENABLE'), ['FR', 'IT']);
  deepEqual(bulkTargets(['DE', 'FR', 'IT'], byCode, 'DISABLE'), ['DE']);
  equal(bulkConfirmMessage('ENABLE').startsWith('启用之后，'), true);
  equal(bulkConfirmMessage('DISABLE').startsWith('停用之后新的登记不能再用它们'), true);
  equal(bulkOutcomeNote('ENABLE', 26, []), null);
  equal(
    bulkOutcomeNote('ENABLE', 2, [{ name: '法国', text: '这一行刚被别人改过，请刷新后再试。' }]),
    '2 个已启用；1 个没登记上：法国（这一行刚被别人改过，请刷新后再试。）',
  );
  equal(bulkOutcomeNote('DISABLE', 0, [{ name: '法国', text: '原因' }]), '1 个没登记上：法国（原因）');
});

// Covers: 已废止的码（ISO 撤销了的币种）不进启用状态的三格，除非它此刻还启用着。
test('已废止的码只在还启用着时算进启用状态这一维', () => {
  const rows = [{ code: 'BGN' }, { code: 'HRK' }, { code: 'EUR' }];
  const retired = (row: { code: string }) => row.code !== 'EUR';
  const byCode = new Map<string, EnablementRecord>([['BGN', { code: 'BGN', standing: 'ENABLED', latestRevision: 1, history: [] }]]);
  deepEqual(rowsInEnablementScope(rows, byCode, retired).map((row) => row.code), ['BGN', 'EUR']);
  deepEqual(rowsInEnablementScope(rows, byCode).map((row) => row.code), ['BGN', 'HRK', 'EUR']);
});
