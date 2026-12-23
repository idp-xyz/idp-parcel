// Covers: 报价表单按天填、按操作者时区换成时刻；逐格的问题；条款合成一行；没等到答复的那一次怎么认出其实已经记上了。
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { QuotationListItem } from './quotation-api';
import { alreadySent, lastOfDays, quotationSendIssues, quotationSendPayload, type QuotationSendDraft } from './quotation-send';
import type { QuotableCard } from './quote-book';

const card: QuotableCard = { key: 'SYN-SELL@v1', lane: 'APPROVED_DRAFT', planId: 'SYN-SELL', planVersion: 'v1', contentDigest: 'digest', scope: 'SYN-SC', products: [], startsAt: '2026-01-01T00:00:00Z', rivals: [], note: '' };
const draft: QuotationSendDraft = { customer: 'SYN-CUS-1', card: card.key, legalEntity: 'SYN-LE-1', from: '2026-11-23', to: '2026-11-30', terms: ' 含税；\n月结 30 天 ' };

test('最后一天整天都算：送的是下一天当地的零点；不带发出人、时刻与编号', () => {
  const payload = quotationSendPayload(draft, card, 'Asia/Shanghai');
  equal(Date.parse(payload.validFrom), Date.parse('2026-11-22T16:00:00Z'));
  equal(Date.parse(payload.validUntil), Date.parse('2026-11-30T16:00:00Z'));
  equal(payload.terms, '含税；月结 30 天');
  equal(quotationSendPayload({ ...draft, terms: '含税\n\n月结 30 天' }, card, 'Asia/Shanghai').terms, '含税；月结 30 天');
  deepEqual([payload.lane, payload.planId, payload.planVersion, payload.contentDigest], ['APPROVED_DRAFT', 'SYN-SELL', 'v1', 'digest']);
  equal(['sender', 'sentAt', 'quotationId'].some((key) => key in payload), false);
});

test('逐格说差什么；最后一天比开始早、已经过了的不给发', () => {
  deepEqual(quotationSendIssues(draft, '2026-11-23'), {});
  deepEqual(Object.keys(quotationSendIssues({ customer: '', card: '', legalEntity: '', from: '', to: '', terms: '' }, '2026-11-23')), ['customer', 'card', 'legalEntity', 'from', 'to']);
  equal(quotationSendIssues({ ...draft, to: '2026-11-22' }, '2026-11-01').to, '比开始那天还早');
  equal(quotationSendIssues(draft, '2026-12-01').to, '已经过了，客户答复不了');
  equal(quotationSendIssues({ ...draft, to: draft.from }, draft.from).to, undefined, '只有一天也行');
  equal(lastOfDays('2026-11-23', 7), '2026-11-29');
});

test('没等到答复的那一次：册上多出来一模一样的一条就是它；以前就有的、差一格的不算', () => {
  const payload = quotationSendPayload(draft, card, 'Asia/Shanghai');
  const item = (quotationId: string, more: Partial<QuotationListItem> = {}) => ({ ...payload, quotationId, ...more }) as unknown as QuotationListItem;
  equal(alreadySent(payload, [item('Q1'), item('Q2')], new Set(['Q1']))?.quotationId, 'Q2');
  equal(alreadySent(payload, [item('Q1')], new Set(['Q1'])), undefined);
  equal(alreadySent(payload, [item('Q2', { terms: '含税' })], new Set()), undefined);
  equal(alreadySent(payload, [item('Q2', { validUntil: '2026-12-01T16:00:00Z' })], new Set()), undefined);
  equal(alreadySent(payload, [item('Q2', { validFrom: '2026-11-22T16:00:00.000Z' })], new Set())?.quotationId, 'Q2', '同一刻两种写法');
});
