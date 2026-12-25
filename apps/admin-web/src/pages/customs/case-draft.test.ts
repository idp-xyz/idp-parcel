import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { credentialBody, credentialIssues, establishIssues, itemDraftOf, itemIssues, itemOf, manifestIssues, manifestStep, resultDraftOf, resultIdOf, resultIssues, resultStep, type CredentialDraft, type ManifestDraft } from './case-draft';
import { blankEstablish } from './case-establish';
import { accepted, released, unitOf } from './case-samples';

const now = Date.parse('2026-12-23T08:00:00Z');
const at = '2026-12-23T06:00:00Z';
const unit = unitOf('DU-1', { results: [accepted('DU-1')] });
const filled = { layer: 'RELEASE_RESULT', kind: 'FULL', condition: '', role: 'SYN-CBP', number: '5316', said: '放行', at, original: 'SYN-MAIL' };

test('建单缺哪几格就说哪几格，角色一行没填全也算缺', () => {
  deepEqual(Object.keys(establishIssues(blankEstablish)), ['jurisdiction', 'direction', 'procedure', 'obligation', 'parcels', 'roles']);
  const whole = { jurisdiction: 'J', direction: 'EXPORT' as const, procedure: 'P', obligation: 'O', parcels: ['A'], roles: [{ role: '申报人', party: 'X', authority: 'Y' }] };
  deepEqual(establishIssues(whole), {});
  ok(establishIssues({ ...whole, roles: [{ role: '申报人', party: 'X', authority: ' ' }] }).roles);
});

test('录答复：附条件的要写条件；时间不能晚于现在；不是放行不问放到什么程度', () => {
  deepEqual(resultIssues(filled, now), {});
  ok(resultIssues({ ...filled, kind: 'CONDITIONAL' }, now).condition);
  ok(resultIssues({ ...filled, kind: '' }, now).kind);
  equal(resultIssues({ ...filled, layer: 'REGULATORY_RECEIPT', kind: '' }, now).kind, undefined);
  equal(resultIssues({ ...filled, at: '2026-12-23T09:00:00Z' }, now).at, '不能晚于现在');
  equal(resultIssues({ ...filled, at: '没填全' }, now).at, '时间没填全');
});

test('录答复送出去的：标识由批次、哪一种与受理号定，撞上册上的往后编；只有放行带放行内容', () => {
  equal(resultIdOf(unit, 'RELEASE_RESULT', '5316'), 'DU-1/RELEASE_RESULT/5316');
  equal(resultIdOf(unit, 'BUSINESS_ACCEPTANCE', ''), 'DU-1/BUSINESS_ACCEPTANCE-2');
  const body = resultStep({ ...filled, kind: 'CONDITIONAL', condition: '补交合同' }, unit).body as Record<string, unknown>;
  deepEqual([body.scope, body.release, body.claimedVersion, body.attempt], ['DU-1', { kind: 'CONDITIONAL', authority: 'SYN-CBP', condition: '补交合同' }, 'V-DU-1', 1]);
  const receipt = resultStep({ ...filled, layer: 'REGULATORY_RECEIPT' }, unit).body as Record<string, unknown>;
  deepEqual([receipt.release, receipt.scope, receipt.correctsSourceId], [undefined, 'DU-1', undefined]);
});

test('更正：先照原来的写，没改不让交；记在原来那一版、原来说的那一批上', () => {
  const before = released('DU-1', { submissionVersion: 'V-OLD', scope: 'DU-2', rawSemantics: '放行', release: { kind: 'PARTIAL', authority: 'SYN-CBP-01', scope: 'DU-2' } });
  const draft = { ...resultDraftOf(before), original: 'SYN-MAIL-2' };
  equal(draft.kind, 'PARTIAL');
  ok(resultIssues(draft, now, before).same);
  equal(resultIssues({ ...draft, kind: 'FULL' }, now, before).same, undefined);
  const body = resultStep({ ...draft, kind: 'FULL' }, unit, before).body as Record<string, unknown>;
  deepEqual([body.correctsSourceId, body.claimedVersion, body.scope], [before.source, 'V-OLD', 'DU-2']);
});

test('核对项：交给谁、说法不一的是哪几样都要写；同一项不列两次；换一版要比原来晚', () => {
  const item = { ...itemDraftOf('a'), obligation: '缴税', basis: '税单', at };
  deepEqual(itemIssues(item, [item], now), {});
  ok(itemIssues({ ...item, state: 'HANDED_OVER' }, [item], now).handedTo);
  ok(itemIssues({ ...item, state: 'CONFLICT', between: '甲\n甲\n' }, [item], now).between);
  equal(itemIssues(item, [item, { ...item, key: 'b' }], now).obligation, '这一项列了两次');
  equal(itemIssues({ ...item, floor: at }, [item], now).at, '要晚于上一次登的');
  deepEqual(itemOf({ ...item, state: 'CONFLICT', between: ' 甲 \n乙\n', handedTo: 'X' }), { obligation: '缴税', state: 'CONFLICT', basis: '税单', appliesFrom: at, conflictsWith: ['甲', '乙'] });
});

test('舱单：新录要方向与报法；换版本只送版本与管哪些货，和现在同一版不让交', () => {
  const draft: ManifestDraft = { manifest: 'MF-1', version: 'v2', procedure: '', direction: '', scope: 'S', carrier: 'C', original: 'O' };
  deepEqual(Object.keys(manifestIssues(draft)), ['direction', 'procedure']);
  deepEqual(manifestIssues(draft, { version: 'v1' }), {});
  ok(manifestIssues(draft, { version: 'v2' }).version);
  equal(manifestStep(draft, true).path, '/customs-external-manifest-reference-revision-manual-registrations');
  equal('direction' in manifestStep(draft, true).body, false);
});

test('凭证：到期要晚于起始；次数没写就不带，不当成零', () => {
  const draft: CredentialDraft = { credential: 'C', issuer: 'I', holder: 'H', procedure: 'P', from: at, to: '2027-12-23T06:00:00Z', uses: '' };
  deepEqual(credentialIssues(draft), {});
  ok(credentialIssues({ ...draft, to: at }).to);
  for (const uses of ['0', '-1', '一次']) ok(credentialIssues({ ...draft, uses }).uses, uses);
  equal('uses' in credentialBody(draft), false);
  equal(credentialBody({ ...draft, uses: ' 12 ' }).uses, 12);
});
