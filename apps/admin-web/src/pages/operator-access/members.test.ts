import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { activationPage, invitationHash, parseInvitation, memberBasicsProblem, memberGrants } from './members';

test('姓名、登录邮箱和添加原因校验，邮箱不作为账号标识', () => {
  ok(memberBasicsProblem('', 'demo@example.invalid', '新员工入职'));
  ok(memberBasicsProblem('新成员', '非邮箱', '新员工入职'));
  ok(memberBasicsProblem('新成员', 'demo@example.invalid', ''));
  equal(memberBasicsProblem('新成员', 'demo@example.invalid', '新员工入职'), null);
  const grant = {
    capabilityFace: 'MASTER_DATA_AND_OPERATIONS_READ', basis: '新员工入职', effectiveStartsAt: '2026-12-18T00:00:00Z',
  };
  deepEqual(memberGrants([{ subject: 'SYN-USER', issuer: 'SYN-ISSUER', ...grant }]), [grant]);
});

test('邀请只用片段传递单次凭证，拒绝任意跳转地址', () => {
  const token = 'A'.repeat(52), activation = 'B'.repeat(43);
  deepEqual(parseInvitation(invitationHash(token, activation)), { token, activation });
  deepEqual(parseInvitation(invitationHash(token)), { token, activation: '' });
  equal(parseInvitation('#/join/' + token + '.https://example.invalid'), null);
  equal(parseInvitation('#/join/not-a-token'), null);
});

test('激活只能去配置的统一登录站点，不接受跳转参数或非本机明文地址', () => {
  equal(activationPage('https://login.example.invalid'), 'https://login.example.invalid/invite');
  equal(activationPage('http://localhost:4000/'), 'http://localhost:4000/invite');
  for (const url of [undefined, '', 'http://login.example.invalid', 'https://login.example.invalid/?next=https://other.invalid', 'https://login.example.invalid@other.invalid']) {
    equal(activationPage(url), null);
  }
});
