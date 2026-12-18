import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  eligibility,
  includesEvent,
  plan,
  policy,
  read,
  roster,
  startDraft,
  status,
  weakening,
  type Access,
  type Snapshot,
  type Version,
} from './approval-model';

const start = '2026-01-01T00:00:00Z';
const end = '2026-12-31T00:00:00Z';
const at = Date.parse(start);
const write = 'REGISTRY_CONFIGURATION_WRITE';
const caller = 'SYN-ISS#SYN-A';
const other = 'SYN-ISS#SYN-B';
const face = policy.commercial.face;
const event = { action: 'SUBMIT' as const, actor: caller, at: start, reason: '首次启用', requestId: 'syn-1' };
const version: Version = { version: 1, state: 'APPROVED', distinct: true, effectiveAt: start, registeredAt: start, events: [event] };
const data: Snapshot = {
  outcome: 'APPROVAL_POLICIES_LISTED',
  actor: caller,
  now: start,
  access: [],
  rules: { commercial: [version], priceCardApproval: [], referenceReview: [] },
};

test('按主体合并区间，双人分别排除本人，未来的授予和撤销按时切换', () => {
  const access: Access[] = [
    { actor: caller, face: write, start },
    { actor: caller, face, start },
    { actor: caller, face, start, end },
    { actor: other, face: write, start },
    { actor: other, face, start: end },
    { actor: other, face: read, start: end },
  ];
  const current = eligibility(roster(access, at), 'commercial', true, false);
  deepEqual(current.approvers, [caller]);
  deepEqual(current.blocked, [caller]);
  equal(current.issue, '部分人无法送审');
  equal(eligibility(roster(access, at), 'commercial', false, false).issue, '');
  const future = eligibility(roster(access, Date.parse(end)), 'commercial', true, true);
  deepEqual(future.approvers, [other]);
  deepEqual(future.blocked, [other]);
  equal(eligibility(roster(access, at), 'referenceReview', false, false).approvers.length, 0);
  equal(eligibility(roster(access, at), 'commercial', true, false, { ...version, events: [] }).approvers.length, 2);
  equal(eligibility(roster([{ actor: caller, face, start, end }], Date.parse(end)), 'commercial', true, false).approvers.length, 0);
});

test('未登记不代选，变更不重复，附加要求和自行审批逐项判断', () => {
  const blank = startDraft([], at);
  equal(blank.distinct, undefined);
  const current = startDraft(data.rules.commercial, at);
  current.reason = '演练';
  match(plan(data, at, 'commercial', current).problem, /无需重复/);
  current.distinct = false;
  current.others = { priceCardApproval: 0 };
  equal(plan(data, at, 'commercial', current).body.items.length, 2);
  equal(weakening(undefined, false, false), false);
  equal(weakening(version, false, false), true);
  equal(weakening({ ...version, required: read }, true, false), true);
  equal(weakening(version, true, true), false);
  current.version = 0;
  match(plan(data, at, 'commercial', current).problem, /已有新版本/);
});

test('预约到时接替，待复核及已撤回不生效，批量核对必须所有请求都入册', () => {
  const future: Version = { ...version, version: 2, effectiveAt: end };
  const rows = [version, future];
  equal(status(rows, at).current, version);
  equal(status(rows, at).pending, future);
  equal(status(rows, Date.parse(end)).current, future);
  for (const state of ['PENDING', 'REJECTED', 'CANCELLED'] as const) {
    equal(status([version, { ...future, state }], Date.parse(end)).current, version);
  }
  const change = { ...event, items: [{ kind: 'commercial' as const, version: 0 }] };
  equal(includesEvent(data, change), true);
  equal(includesEvent({ ...data, actor: other }, change), false);
  equal(includesEvent(data, { ...change, items: [...change.items, { kind: 'priceCardApproval', version: 0 }] }), false);
});
