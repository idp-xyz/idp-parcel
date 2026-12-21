import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  quotationCanPublish,
  quotationNextStep,
  quotationPublicationRequirementOutcomeLabels,
  quotationPublicationRequirementText,
  quotationSteps,
  quotationStillLeadsSomewhere,
} from './quotation-effectiveness';

test('发布前要不要客户接受三态各有说法，没登记答没定', () => {
  match(quotationPublicationRequirementText(undefined), /还没定/);
  match(quotationPublicationRequirementText('UNCONFIGURED'), /还没定/);
  match(quotationPublicationRequirementText('REQUIRED'), /先有客户接受才能发布/);
  match(quotationPublicationRequirementText('NOT_REQUIRED'), /也可以先发布/);
});

test('进度照办事次序列，客户接受只在公司要求时才是必经的一步', () => {
  const detail = { scopeNamed: true, priceOnRegister: true, selectsNow: false, validAcceptance: false };
  deepEqual(
    quotationSteps(detail).map((step) => [step.id, step.done, step.optional === true]),
    [
      ['acceptance', false, true],
      ['contract', true, false],
      ['publication', true, false],
      ['period', false, false],
    ],
  );
  equal(quotationSteps({ ...detail, publicationRequirement: 'REQUIRED' })[0].optional, undefined);
});

test('拒绝与过期的报价不再指人去发合同，指去重新报', () => {
  for (const reading of ['REJECTED', 'EXPIRED', 'REFERENCED_PRICE_WITHDRAWN']) {
    const next = quotationNextStep({ reading, effectivenessNextStep: 'PUBLISH_CONTRACT' });
    equal(next.action, 'price-card');
    equal(quotationStillLeadsSomewhere(reading), false);
  }
});

test('没接受之前先等客户；接受之后按还差的那一步说', () => {
  equal(quotationNextStep({ reading: 'PENDING', effectivenessNextStep: 'PUBLISH_CONTRACT' }).action, undefined);
  match(quotationNextStep({ reading: 'PENDING', effectivenessNextStep: 'PUBLISH_CARD' }).text, /等客户答复/);
  const accepted = { reading: 'ACCEPTED', validAcceptance: true };
  const contract = quotationNextStep({ ...accepted, effectivenessNextStep: 'PUBLISH_CONTRACT', pricingScope: 'SCOPE-US' });
  equal(contract.action, 'contract');
  match(contract.text, /SCOPE-US/);
  equal(quotationNextStep({ ...accepted, effectivenessNextStep: 'PUBLISH_CARD' }).action, 'publish');
  match(quotationNextStep({ ...accepted, effectivenessNextStep: 'ALREADY_EFFECTIVE' }).text, /不用再做什么/);
  match(quotationNextStep({ reading: 'PENDING', effectivenessNextStep: 'ALREADY_EFFECTIVE' }).text, /到期自己失效/);
  match(quotationNextStep({ ...accepted, effectivenessNextStep: 'NOT_SELECTABLE' }).text, /不在适用期内/);
});

test('发布按钮只在合同已写明、客户已接受、草稿未撤下也未发布时出现', () => {
  const ready = { lane: 'APPROVED_DRAFT', scopeNamed: true, priceOnRegister: false, referencedDraftWithdrawn: false, validAcceptance: true };
  equal(quotationCanPublish(ready), true);
  equal(quotationCanPublish({ ...ready, scopeNamed: false }), false);
  equal(quotationCanPublish({ ...ready, priceOnRegister: true }), false);
  equal(quotationCanPublish({ ...ready, referencedDraftWithdrawn: true }), false);
  equal(quotationCanPublish({ ...ready, validAcceptance: false }), false);
  equal(quotationCanPublish({ ...ready, lane: 'REGISTERED_PRICE_CARD' }), false);
});

test('规则登记的答复用中文，重放与冲突不覆盖', () => {
  equal(quotationPublicationRequirementOutcomeLabels.RECORDED, '已保存。');
  match(quotationPublicationRequirementOutcomeLabels.ALREADY_RECORDED, /没有改动/);
  match(quotationPublicationRequirementOutcomeLabels.CONTENT_CONFLICT, /没有覆盖/);
});
