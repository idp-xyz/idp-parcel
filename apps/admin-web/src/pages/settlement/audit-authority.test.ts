import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import {
  auditAuthorityFormWith,
  auditorCellText,
  auditorOptionsOf,
  auditorOptionsOfNames,
  isOperatorAuditor,
} from './audit-authority';
import { parameterRegisters } from './parameters';

const now = new Date('2026-12-10T00:00:00Z');

test('审核人要是一位操作者：发行方#sub，井号前后都不空', () => {
  equal(isOperatorAuditor('https://issuer.example#sub-1'), true);
  equal(isOperatorAuditor('SYN-AUDITOR-SETTLEMENT-01'), false);
  equal(isOperatorAuditor('#sub-1'), false);
  equal(isOperatorAuditor('https://issuer.example#'), false);
  equal(isOperatorAuditor(undefined), false);
});

test('候选从名册来：值是标识、示姓名，持审核应付授予的在前，撤销或过期的不算持', () => {
  const options = auditorOptionsOf(
    [
      { issuer: 'iss', subject: 'a', name: '甲', grants: [{ decisionKind: 'CHARGE_CONFIRMATION' }] },
      { issuer: 'iss', subject: 'b', grants: [{ decisionKind: 'SUPPLIER_BILL_AUDIT', effectiveStartsAt: '2026-01-01T00:00:00Z' }] },
      { issuer: 'iss', subject: 'c', name: '丙', grants: [{ decisionKind: 'SUPPLIER_BILL_AUDIT', revocation: { at: 'x' } }] },
      { issuer: 'iss', subject: 'd', name: '丁', grants: [{ decisionKind: 'SUPPLIER_BILL_AUDIT', effectiveEndsAt: '2026-06-01T00:00:00Z' }] },
    ],
    now,
  );
  deepEqual(options, [
    { value: 'iss#b', label: 'b' },
    { value: 'iss#a', label: '甲（还没持审核应付授予）' },
    { value: 'iss#c', label: '丙（还没持审核应付授予）' },
    { value: 'iss#d', label: '丁（还没持审核应付授予）' },
  ]);
  deepEqual(auditorOptionsOfNames(new Map([['iss#a', '甲']])), [{ value: 'iss#a', label: '甲' }]);
});

test('审核授权表单：有候选时审核人是下拉，没有候选时仍是文本格并说清写法', () => {
  const register = parameterRegisters.find((entry) => entry.id === 'supplier-audit-authority');
  if (!register) throw new Error('审核授权那本册不在');
  const picked = auditAuthorityFormWith(register.form, [{ value: 'iss#b', label: '乙' }]);
  const auditor = picked.fields.find((field) => field.path === 'auditorId');
  equal(auditor?.kind, 'select');
  deepEqual(auditor?.options, [{ value: 'iss#b', label: '乙' }]);
  equal(picked.fields.find((field) => field.path === 'supplierId')?.kind, 'text');
  const typed = auditAuthorityFormWith(register.form, []).fields.find((field) => field.path === 'auditorId');
  equal(typed?.kind, 'text');
  equal(typed?.hint?.includes('发行方#账号标识'), true);
});

test('册上审核人一格：操作者示姓名或 sub，旧行原样示', () => {
  const names = new Map([['iss#a', '甲']]);
  equal(auditorCellText('iss#a', names), '甲');
  equal(auditorCellText('iss#zz', names), 'zz');
  equal(auditorCellText('SYN-AUDITOR-SETTLEMENT-01', names), 'SYN-AUDITOR-SETTLEMENT-01');
  equal(auditorCellText(undefined, names), '—');
});
