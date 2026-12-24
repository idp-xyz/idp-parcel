import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { emptyAcceptanceRulePackageDraft, emptyAmendmentRuleDraft, type AcceptanceRulePackageDraft } from './acceptance-rule-package-form';
import { emptyAuthorizationRuleDraft } from './authorization-rule-form';
import { emptyClaimDeadlineDraft, emptyServiceRuleDraft, type ServiceRuleDraft } from './customer-service-rule-form';
import { emptyControlItemDraft, emptyControlPolicyDraft } from './pre-acceptance-financial-control-policy-form';
import { emptyPricePolicyDraft } from './price-policy-form';
import { authorizationBook, controlBook, levelFor, openedFrom, ordered, packageBook, priceBook, serviceBook } from './rule-books';

const zone = 'Asia/Shanghai';

test('控制策略：顺序按摆的先后排；同一项费用上同一种控制只能一项', () => {
  const row = { ...emptyControlItemDraft(), control: 'CREDIT_CHECK', chargeScope: '运费', onFailure: 'REJECT', responsibility: 'SYN-LE' };
  const draft = { ...emptyControlPolicyDraft(), jointPassCondition: 'ALL_CONTROLS_PASS', controls: [{ ...row, order: '9' }, row, { ...row, chargeScope: '仓储费' }] };
  deepEqual(ordered(draft).controls.map((c) => c.order), ['1', '2', '3']);
  deepEqual(controlBook.missing(draft), { 'preAcceptanceFinancialControlPolicy.controls[1]': '和第 1 项重了，留一项' });
  const half = { ...draft, controls: [emptyControlItemDraft(), emptyControlItemDraft()] };
  ok(!Object.values(controlBook.missing(half)).some((text) => text.includes('重了')), '还没填的行不算重');
});

test('价格政策：正文范围空着跟业务范围，起止照抄；方向不同要选换算；免税不带分类', () => {
  const draft = { ...emptyPricePolicyDraft(), scope: 'SYN-SC', effectiveStartsAt: '2026-03-01T00:00', direction: 'SELL', pricingPlan: 'P@v1', planDirection: 'BUY', taxDisposition: 'TAX_NOT_APPLICABLE', taxClassification: 'VAT6' };
  const full = priceBook.mirror!(draft);
  deepEqual([full.policyScope, full.policyEffectiveStartsAt, full.taxClassification], ['SYN-SC', '2026-03-01T00:00', '']);
  equal(priceBook.mirror!({ ...draft, policyScope: 'SYN-OWN' }).policyScope, 'SYN-OWN', '旧版两处本来不同的照留');
  equal(priceBook.missing(draft)['pricePolicy.conversion'], '方向不同，选怎么换算');
  ok(!('pricePolicy.caliber.taxClassification' in priceBook.missing(draft)));
  equal(priceBook.missing({ ...draft, fxQuoteType: 'SYN-Q' })['pricePolicy.caliber.fx.asOfSemantics'], '选按哪个时点取汇率', '外币三格写了一格就要写全');
});

test('授权规则：动作带出等级，资料修订由公司自己定；只给价格政策授权的一版不用写谁能取消', () => {
  deepEqual(['MANUAL_REVIEW', 'AUTHORIZED_DISPOSITION', 'WAREHOUSE_FULFILLMENT_AGENCY', 'SOURCE_DATA_AMENDMENT'].map(levelFor), ['OPERATION_DECISION_HOLDER', 'OPERATION_DECISION_HOLDER', 'WAREHOUSE_FULFILLMENT_AGENT', '']);
  const draft = emptyAuthorizationRuleDraft();
  equal(Object.keys(authorizationBook.missing(draft)).length, 1);
  deepEqual(authorizationBook.missing({ ...draft, pricePolicy: 'SYN-PP-1' }), {});
  deepEqual(authorizationBook.missing({ ...draft, rows: [{ party: 'CUSTOMER', rule: 'A' }, { party: 'CUSTOMER', rule: 'B' }] }), { 'authorizationRule.cancellationAuthority[1]': '和第 1 行重了，留一行' });
});

test('客户服务规则：三样至少一样；同一种期限只能一行，首次索赔可以按索赔类型分开', () => {
  const draft: ServiceRuleDraft = { ...emptyServiceRuleDraft(), appliesTo: 'serviceProduct', appliesToId: 'SYN-P', responsible: 'SYN-LE' };
  deepEqual(serviceBook.missing(draft), { customerServiceRule: '期限、材料、赔付至少写一样' });
  const row = { ...emptyClaimDeadlineDraft(), kind: 'FIRST_CLAIM', startEvent: 'DELIVERED', days: '14', calendar: 'Asia/Shanghai' };
  deepEqual(serviceBook.missing({ ...draft, claimDeadlines: [row, { ...row, claimKind: 'LOSS' }] }), {});
  deepEqual(serviceBook.missing({ ...draft, claimDeadlines: [row, row] }), { 'customerServiceRule.claimDeadlines[1]': '和第 1 种重了，留一种' });
  ok(serviceBook.paths(draft).includes('customerServiceRule'), '整份的话要有地方显');
});

test('接单规则包：转人工复核至少写一项资料；重复的行点后一行；写了多久失效就要写哪种结果算完结', () => {
  const blank = emptyAcceptanceRulePackageDraft();
  const rule = { category: 'ROUTE', reference: 'SYN-R1' };
  const draft: AcceptanceRulePackageDraft = { ...blank, body: { ...blank.body, serviceProduct: 'SYN-P', legalEntity: 'SYN-LE', rules: [rule] } };
  const root = 'acceptanceRulePackage';
  deepEqual(packageBook.missing(draft), {});
  deepEqual(packageBook.missing({ ...draft, sourceDataAmendment: { closed: 'false', rules: [] } }), { [`${root}.sourceDataAmendment`]: '没写到的转人工复核，就至少写一项资料怎么改' });
  deepEqual(packageBook.missing({ ...draft, sourceDataAmendment: { closed: 'true', rules: [] } }), {}, '一律不让改时可以一项不写');
  const amend = { ...emptyAmendmentRuleDraft(), dataGroup: '收件地址', stage: 'S', intent: 'I', allowance: 'ALLOWED' };
  deepEqual(packageBook.missing({ ...draft, sourceDataAmendment: { closed: 'false', rules: [amend, { ...amend, allowance: 'DENIED' }] } }), { [`${root}.sourceDataAmendment.rules[1]`]: '和第 1 项重了，留一项' });
  deepEqual(packageBook.missing({ ...draft, body: { ...draft.body, rules: [rule, rule] } }), { [`${root}.rulePackageBody.rules[1]`]: '和第 1 条重了，留一条' });
  deepEqual(packageBook.missing({ ...draft, finalRuleValidity: { anchor: 'A', duration: 'P7D' } }), { [`${root}.finalRuleValidity`]: '设了有效期，就要写明哪种结果算完结' });
  equal(packageBook.missing({ ...draft, finalRuleValidity: { anchor: 'A', duration: 'P1.5D' } })[`${root}.finalRuleValidity.duration`], '天和小时都填整数');
});

test('出新版：内容照抄，从今天起、长期有效，版本号由系统排', () => {
  const draft = { ...emptyPricePolicyDraft(), objectId: 'SYN-PP-1', version: 'v1', effectiveEndsAt: '2026-12-31T00:00', direction: 'SELL' };
  const next = openedFrom(draft, { scope: 'SYN-SC', today: '2026-03-01T00:00' });
  deepEqual([next.objectId, next.version, next.scope, next.effectiveStartsAt, next.effectiveEndsAt, next.direction], ['SYN-PP-1', '', 'SYN-SC', '2026-03-01T00:00', '', 'SELL']);
  equal(priceBook.payload(priceBook.mirror!(next), zone).pricePolicy?.effectiveStartsAt, priceBook.payload(next, zone).effectiveStartsAt);
});
