import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { SupplierAgreementRecord } from '../party/api';
import type { CustomsCaseBody, DeclarationUnitBody } from './api';
import {
  brokerAgreementChoices,
  chosenAgreementNote,
  customsChargeNote,
  handlingChoiceOf,
  handlingLanded,
  handlingOptions,
  handlingPayloadOf,
  handlingRefusalText,
  handlingText,
  lastHandlingChoice,
  manualCustomsFeeHash,
  manualCustomsFeeNote,
  unstatedUnitsAlike,
} from './declaration-handling';

const at = '2026-11-20T02:00:00Z';

function agreement(over: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord {
  return {
    objectId: 'SYN-BROKER-1', version: 'v1', scope: 'SYN-SCOPE', status: 'EFFECTIVE', effectiveStartsAt: at, publishedAt: at,
    contentRegistered: true, supplier: 'SYN-PARTY-1', ...over,
  };
}

const names = (id: string) => ({ 'SYN-PARTY-1': '合成报关行', 'SYN-PARTY-2': '合成承运商' })[id] ?? id;

function unit(over: Partial<DeclarationUnitBody> = {}): DeclarationUnitBody {
  return { unit: 'SYN-DU-1', procedure: 'SYN-PROC', members: ['SYN-PARCEL-1'], formedAt: at, ...over };
}

function record(units: DeclarationUnitBody[], over: Partial<CustomsCaseBody> = {}): CustomsCaseBody {
  return {
    case: 'SYN-CASE-1', jurisdiction: 'CN', direction: 'EXPORT', procedure: 'SYN-PROC', obligation: 'SYN-OBL', establishedAt: at,
    parcels: [], roles: [], units, ...over,
  };
}

test('选的那一格来回换：自己报不带协议，交给报关行带协议，没选没有载荷', () => {
  deepEqual(handlingPayloadOf('SYN-DU-1', 'OWN'), { unitId: 'SYN-DU-1', handling: 'OWN' });
  deepEqual(handlingPayloadOf('SYN-DU-1', 'ENTRUSTED/SYN/BROKER', ' 换了报关行 '), {
    unitId: 'SYN-DU-1', handling: 'ENTRUSTED', agreement: 'SYN/BROKER', reason: '换了报关行',
  });
  equal(handlingPayloadOf('SYN-DU-1', ''), null);
  equal(handlingPayloadOf('SYN-DU-1', 'ENTRUSTED/'), null);
  equal(handlingChoiceOf({ handling: 'ENTRUSTED', agreement: 'SYN/BROKER', statedBy: 'op', statedAt: at }), 'ENTRUSTED/SYN/BROKER');
  equal(handlingChoiceOf({ handling: 'OWN', statedBy: 'op', statedAt: at }), 'OWN');
  equal(handlingChoiceOf(undefined), '');
});

test('协议一份一项，照在用的那一版说报关怎么收费；写了的在前，没写的也能选', () => {
  const choices = brokerAgreementChoices(
    [
      agreement({ objectId: 'SYN-CARRIER-1', supplier: 'SYN-PARTY-2', chargeConditions: [{ reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' }] }),
      agreement({ version: 'v1', status: 'RETIRED' }),
      agreement({ version: 'v2', chargeConditions: [{ reason: 'CUSTOMS_CLEARANCE', charged: true, quantityForm: 'PER_DECLARATION' }] }),
      agreement({ objectId: 'SYN-ENDED', status: 'EXPIRED' }),
      agreement({ objectId: 'SYN-SHELL', supplier: undefined, contentRegistered: false }),
    ],
    names,
  );
  deepEqual(choices.map((choice) => [choice.agreement, choice.customs, choice.ready]), [
    ['SYN-BROKER-1', '按报关批次收费（一票一次）', true],
    ['SYN-ENDED', '没有在用的版本', false],
    ['SYN-CARRIER-1', '协议没写报关怎么收费', false],
  ]);
  deepEqual(handlingOptions(choices)[0], { value: 'OWN', label: '本公司自己报（没有报关费）' });
  equal(handlingOptions(choices)[1].value, 'ENTRUSTED/SYN-BROKER-1');
  const stated = { handling: 'ENTRUSTED', agreement: 'SYN-BROKER-1', statedBy: 'op', statedAt: at };
  equal(handlingText(stated, choices), '合成报关行（SYN-BROKER-1）');
  equal(handlingText(stated, null), 'SYN-BROKER-1');
  equal(handlingText(undefined, choices), '还没写');
  deepEqual(chosenAgreementNote('ENTRUSTED/SYN-BROKER-1', choices), { text: '报关：按报关批次收费（一票一次）', tone: 'muted' });
  equal(chosenAgreementNote('ENTRUSTED/SYN-CARRIER-1', choices)?.tone, 'warning');
  equal(chosenAgreementNote('OWN', choices), null);
  equal(chosenAgreementNote('ENTRUSTED/SYN-BROKER-1', null), null);
});

test('报关费那一格：每一种现况都有说法，算不出来的说下一步', () => {
  const note = (standing: string, released = true) => customsChargeNote({ charge: { standing, released, judgedAt: at } });
  equal(note('CHARGE_FORMED').tone, 'good');
  for (const standing of ['OWN_HANDLED', 'AWAITING_RELEASE', 'NOT_CHARGED']) {
    equal(note(standing).tone, 'muted', standing);
    equal(note(standing).next, undefined, standing);
  }
  for (const standing of ['CHARGE_NOT_DECLARED', 'AGREEMENT_NOT_IN_FORCE', 'AGREEMENT_CONFLICTING']) {
    equal(note(standing).tone, 'warning', standing);
    ok(note(standing).next && note(standing).recompute && note(standing).manual, standing);
  }
  equal(note('HANDLER_NOT_STATED').tone, 'warning');
  equal(note('HANDLER_NOT_STATED', false).tone, 'muted');
  equal(customsChargeNote({}).text, '先写由谁报关');
  equal(note('SYN-NEW').text, 'SYN-NEW');
  deepEqual(manualCustomsFeeNote('800.00 CNY'), { text: '已人工登记 800.00 CNY', tone: 'good' });
});

test('同一条线最近写过的那一家带出来；辖区、方向、程序有一样不同就不算', () => {
  const broker = (agreementId: string, statedAt: string) => ({ handling: 'ENTRUSTED', agreement: agreementId, statedBy: 'op', statedAt });
  const blank = unit({ unit: 'SYN-DU-9' });
  const here = record([unit({ unit: 'SYN-DU-1', handling: broker('SYN-OLD', '2026-11-01T00:00:00Z') }), blank]);
  const newer = record([unit({ unit: 'SYN-DU-2', handling: broker('SYN-NEW', '2026-11-05T00:00:00Z') }), unit({ unit: 'SYN-DU-3' })], { case: 'SYN-CASE-2' });
  const inbound = record([unit({ unit: 'SYN-DU-4', handling: broker('SYN-IMPORT', '2026-11-09T00:00:00Z') }), unit({ unit: 'SYN-DU-5' })], {
    case: 'SYN-CASE-3', direction: 'IMPORT',
  });
  equal(lastHandlingChoice([here, newer, inbound], here, blank), 'ENTRUSTED/SYN-NEW');
  equal(lastHandlingChoice([here, newer, inbound], here), 'ENTRUSTED/SYN-NEW');
  equal(lastHandlingChoice([inbound], here, blank), '');
  deepEqual(unstatedUnitsAlike([here, newer, inbound], here, blank), ['SYN-DU-3']);
});

test('答复：写下与没变都算成；没受理说服务端那一句；人工登记的去处带着批次', () => {
  equal(handlingLanded({ outcome: 'HANDLING_STATED' }), true);
  equal(handlingLanded({ outcome: 'HANDLING_UNCHANGED' }), true);
  equal(handlingLanded({ outcome: 'HANDLING_NOT_ACCEPTED', cause: '没有这个报关批次。' }), false);
  equal(handlingRefusalText({ outcome: 'HANDLING_NOT_ACCEPTED', cause: '没有这个报关批次。' }), '没有这个报关批次。');
  ok(handlingRefusalText({ outcome: 'HANDLING_UNDECIDED' }).includes('稍后'));
  equal(manualCustomsFeeHash('SYN-DU-1'), '#/supplier-bills?tab=manual-costs&declaration=SYN-DU-1');
});
