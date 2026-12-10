import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { nextPageOf, type CheckState } from './golive-judge';
import { effectiveAccountConditions, goLiveSteps, resolutionKeyVerdict } from './golive-steps';

const met: CheckState = { kind: 'met' };
const unmet: CheckState = { kind: 'unmet' };

function stepNumbered(number: number) {
  const step = goLiveSteps.find((candidate) => candidate.number === number);
  if (!step) throw new Error(`没有第 ${number} 步`);
  return step;
}

test('第 5 步的判据按依赖排：合同之后是结算政策与客户服务规则，解析键在接单规则包之后、供应商协议之前', () => {
  deepEqual(
    stepNumbered(5).checks.map((check) => [check.label, check.page, check.optional ?? false]),
    [
      ['至少一个服务产品已发布', 'service-products', false],
      ['接受前财务控制已发布', 'commercial-policies', false],
      ['价格政策已登', 'commercial-policies', false],
      ['授权规则已发布', 'commercial-policies', false],
      ['至少一份客户合同已生效', 'party-contracts', false],
      ['结算政策已发布', 'commercial-policies', false],
      ['客户服务规则已发布', 'commercial-policies', false],
      ['接单规则包已登', 'commercial-policies', false],
      ['每个在用的客户账户都登了解析键', 'party-contracts', false],
      ['至少一份供应商协议已发布', 'supplier-agreements', false],
    ],
  );
});

test('登完规则包、还没给账户登解析键时，第 5 步领去合同页，不先去供应商协议页', () => {
  const checks = stepNumbered(5).checks.map((check) => ({
    page: check.page,
    optional: check.optional,
    state: check.label === '每个在用的客户账户都登了解析键' || check.label === '至少一份供应商协议已发布' ? unmet : met,
  }));
  equal(nextPageOf(checks, stepNumbered(5).pages[0]), 'party-contracts');
});

const effective = (accountId: string) => ({ accountId, status: 'EFFECTIVE' });
const retired = (accountId: string) => ({ accountId, status: 'DEACTIVATED' });

test('解析键要每个在用的客户账户都登了才算做到，一个在用账户都没有不算', () => {
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01')], []), { met: false, fact: '1 个在用的客户账户里 0 个登了解析键' });
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), effective('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }]), {
    met: false,
    fact: '2 个在用的客户账户里 1 个登了解析键',
  });
  deepEqual(
    resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), effective('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }, { customerAccountId: 'SYN-ACCOUNT-02' }]),
    { met: true, fact: '2 个在用的客户账户里 2 个登了解析键' },
  );
  deepEqual(resolutionKeyVerdict([], []), { met: false, fact: '0 个在用的客户账户里 0 个登了解析键' });
});

test('停用的账户不计入：没登键的停用账户不卡这一步，停用账户登过的键也不顶在用账户的数', () => {
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), retired('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }]), {
    met: true,
    fact: '1 个在用的客户账户里 1 个登了解析键',
  });
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), retired('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-02' }]), {
    met: false,
    fact: '1 个在用的客户账户里 0 个登了解析键',
  });
  deepEqual(effectiveAccountConditions.filters.status, ['EFFECTIVE']);
});

test('空租户做完规则、还没签合同时，第 5 步先领去合同页而不是去登规则包', () => {
  const checks = stepNumbered(5).checks.map((check) => ({
    page: check.page,
    optional: check.optional,
    state: ['至少一份客户合同已生效', '结算政策已发布', '客户服务规则已发布', '接单规则包已登', '每个在用的客户账户都登了解析键', '至少一份供应商协议已发布'].includes(
      check.label,
    )
      ? unmet
      : met,
  }));
  equal(nextPageOf(checks, stepNumbered(5).pages[0]), 'party-contracts');
});

test('第 2 步要求三条审批与复核规则都登了，都在操作者与授予页补', () => {
  const rules = stepNumbered(2).checks.filter((check) => check.label.endsWith('规则已登记'));
  deepEqual(
    rules.map((check) => [check.label, check.page, check.optional ?? false]),
    [
      ['商业发布稿的审批规则已登记', 'operator-access', false],
      ['价卡发布的审批规则已登记', 'operator-access', false],
      ['汇率、燃油费率与分区表的复核规则已登记', 'operator-access', false],
    ],
  );
});
