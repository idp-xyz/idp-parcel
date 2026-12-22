import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  contractForAccountHash,
  isPartyContractsRegisterView,
  partyContractsListOf,
  partyContractsStartOf,
  partyContractsViewHash,
  partyContractsViewOf,
  resolutionKeyForAccountHash,
} from './party-contracts-address';

// Covers: 缺省与认不得的值都是合同目录；三本列表与三本登记视图各认各的；离开登记视图回对应的列表；写回只改这一个键。
test('客户与合同页的视图住在查询串上', () => {
  equal(partyContractsViewOf('#/party-contracts'), 'contracts');
  equal(partyContractsViewOf('#/party-contracts?tab=accounts'), 'accounts');
  equal(partyContractsViewOf('#/party-contracts?tab=keys'), 'keys');
  equal(partyContractsViewOf('#/party-contracts?q=SYN&tab=publish-contract'), 'publish-contract');
  equal(partyContractsViewOf('#/party-contracts?tab=nope'), 'contracts');
  equal(isPartyContractsRegisterView('register'), true);
  equal(isPartyContractsRegisterView('register-key'), true);
  equal(isPartyContractsRegisterView('accounts'), false);
  equal(isPartyContractsRegisterView('keys'), false);
  equal(partyContractsListOf('publish-contract'), 'contracts');
  equal(partyContractsListOf('register'), 'accounts');
  equal(partyContractsListOf('register-key'), 'keys');
  equal(partyContractsViewHash('#/party-contracts?q=SYN', 'accounts'), '#/party-contracts?q=SYN&tab=accounts');
  equal(partyContractsViewHash('#/party-contracts?q=SYN&tab=register', 'contracts'), '#/party-contracts?q=SYN');
});

// Covers: 从往来单位带着客户账户过来的两张登记视图认得出是哪一户；换到别的视图就不带了；列表与新增账户不认这两个键。
test('签合同与登接单依据可以带着一户客户账户过来', () => {
  equal(contractForAccountHash('SYN-ACC/1'), '#/party-contracts?tab=publish-contract&account=SYN-ACC%2F1');
  deepEqual(partyContractsStartOf(contractForAccountHash('SYN-ACC/1')), { account: 'SYN-ACC/1', company: '' });
  equal(resolutionKeyForAccountHash('SYN-ACC-1', 'SYN-LE-1'), '#/party-contracts?tab=register-key&account=SYN-ACC-1&company=SYN-LE-1');
  deepEqual(partyContractsStartOf(resolutionKeyForAccountHash('SYN-ACC-1', 'SYN-LE-1')), { account: 'SYN-ACC-1', company: 'SYN-LE-1' });
  equal(partyContractsViewHash(resolutionKeyForAccountHash('SYN-ACC-1', 'SYN-LE-1'), 'keys'), '#/party-contracts?tab=keys');
  equal(partyContractsStartOf('#/party-contracts?tab=register-key'), null);
  equal(partyContractsStartOf('#/party-contracts?tab=keys&account=SYN-ACC-1'), null);
  equal(partyContractsStartOf('#/party-contracts?tab=register&account=SYN-ACC-1'), null);
});
