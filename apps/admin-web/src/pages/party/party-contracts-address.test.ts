import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { contractForAccountHash, customerAskOf, customerListOf, customerPlainHash, newContractHash, partyContractsListHash, resolutionKeyForAccountHash } from './party-contracts-address';

// Covers: 改版前的六个取值都还认得；认不得的不当成要办的事，也不当成点名看列表；保存的视图打开就是看列表。
test('客户与合同的旧地址照样认', () => {
  equal(customerListOf('#/party-contracts'), null);
  equal(customerListOf('#/party-contracts?tab=nope'), null);
  equal(customerListOf('#/party-contracts?tab=accounts&q=SYN'), 'accounts');
  equal(customerListOf(partyContractsListHash('keys')), 'keys');
  equal(customerListOf('#/party-contracts?view=SYN'), 'contracts');
  equal(customerListOf('#/party-contracts?view=SYN&tab=keys'), 'keys');
  deepEqual(customerAskOf('#/party-contracts?tab=register'), { open: 'account', from: '' });
  deepEqual(customerAskOf(newContractHash()), { open: 'contract', account: '', from: '' });
  equal(customerAskOf('#/party-contracts?tab=accounts'), null);
});

// Covers: 带着哪一户、由哪家公司接、办完回哪一页过来；不认得的来处不当回事。
test('别的页带着一户过来签合同、登接单依据', () => {
  equal(contractForAccountHash('SYN-ACC/1'), '#/party-contracts?tab=publish-contract&account=SYN-ACC%2F1');
  deepEqual(customerAskOf(contractForAccountHash('SYN-ACC/1', 'business-parties')), { open: 'contract', account: 'SYN-ACC/1', from: 'business-parties' });
  deepEqual(customerAskOf(resolutionKeyForAccountHash('SYN-ACC-1', 'SYN-LE-1', 'commercial-policies')), { open: 'basis', account: 'SYN-ACC-1', company: 'SYN-LE-1', from: 'commercial-policies' });
  deepEqual(customerAskOf(resolutionKeyForAccountHash('SYN-ACC-1') + '&from=nowhere'), { open: 'basis', account: 'SYN-ACC-1', company: '', from: '' });
});

// Covers: 认下以后只留检索词与正看着的列表；不在看列表时不再算在用保存的视图。
test('认下以后地址恢复成平时的样子', () => {
  equal(customerPlainHash(resolutionKeyForAccountHash('SYN-ACC-1', 'SYN-LE-1', 'business-parties'), null), '#/party-contracts');
  equal(customerPlainHash('#/party-contracts?q=SYN&view=SYN-V&tab=keys', 'keys'), '#/party-contracts?q=SYN&view=SYN-V&tab=keys');
  equal(customerPlainHash('#/party-contracts?q=SYN&view=SYN-V', null), '#/party-contracts?q=SYN');
});
