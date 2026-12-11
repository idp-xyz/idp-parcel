import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildGuidedPayload, guidedValuesOf, initialGuidedValues, type GuidedFormValues } from '../../components/guided-form/guided-forms';
import { claimMaterialEndpoints, claimMaterialForm, claimMaterialPrefill, type ClaimMaterialKind } from './claim-material-forms';

// 钉「表单装出的就是命令行吃的那一份」：演示租户灌的三份收讫与撤销（scripts/demo-seeds/data/visibility，哪份是哪一口照灌种脚本
// 300-visibility.sh 认）逐份摊回表单值、再由表单装出报文，与原件逐键相等。种子带 tenantId 是受控批量口的写法，在线口不收，比对前拿掉。

const seedRoot = '../../scripts/demo-seeds';

const kindOfCommand: Record<string, ClaimMaterialKind> = {
  'claim-material-receipt': 'MATERIAL_RECEIPT',
  'claim-material-receipt-revocation': 'MATERIAL_RECEIPT_REVOCATION',
};

function roundTrip(kind: ClaimMaterialKind, snapshot: Record<string, unknown>, label: string): void {
  const form = claimMaterialForm(kind);
  const values = initialGuidedValues(form.fields, guidedValuesOf(form.fields, snapshot));
  const built = buildGuidedPayload(form, values);
  ok(built.ok, `${label}：表单没装出来 ${JSON.stringify(built.ok ? null : built)}`);
  if (built.ok) deepEqual(built.payload, snapshot, label);
}

test('演示种子里的收讫与撤销逐份经表单装回原样，两口都有', () => {
  const script = readFileSync(`${seedRoot}/steps/300-visibility.sh`, 'utf8');
  const covered = new Set<ClaimMaterialKind>();
  for (const [, command, file] of script.matchAll(/parcel-ve-register" ([a-z-]+) -input "\$SEEDS\/(visibility\/[^"]+\.json)"/g)) {
    const kind = kindOfCommand[command];
    if (!kind) continue;
    const { tenantId: _tenant, ...online } = JSON.parse(readFileSync(`${seedRoot}/data/${file}`, 'utf8')) as Record<string, unknown>;
    roundTrip(kind, online, file);
    covered.add(kind);
  }
  deepEqual([...covered].sort(), ['MATERIAL_RECEIPT', 'MATERIAL_RECEIPT_REVOCATION']);
});

function build(kind: ClaimMaterialKind, values: GuidedFormValues) {
  const form = claimMaterialForm(kind);
  return buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...values });
}

test('从索赔行带进来的只有批次与索赔项；材料与时间每次照实物填', () => {
  deepEqual(claimMaterialPrefill({ batch: 'SYN-BATCH', itemId: 'SYN-ITEM' }), { batch: 'SYN-BATCH', item: 'SYN-ITEM' });
  equal(claimMaterialPrefill(undefined), undefined);
  const prefilled = build('MATERIAL_RECEIPT', claimMaterialPrefill({ batch: 'SYN-BATCH', itemId: 'SYN-ITEM' }) ?? {});
  equal(prefilled.ok, false, '只带了两格不让提交');
});

test('收讫与撤销各要齐全部格；撤销的原收到时间要写全秒与时区，才指得到那一笔', () => {
  const identity = { batch: 'B', item: 'I', material: 'M', receivedAt: '2026-09-01T16:00:00+08:00' };
  const receipt = build('MATERIAL_RECEIPT', { ...identity, receivedBy: 'SYN-OPS' });
  ok(receipt.ok);
  if (receipt.ok) deepEqual(receipt.payload, { ...identity, receivedBy: 'SYN-OPS' });
  equal(build('MATERIAL_RECEIPT', identity).ok, false, '经手人必填');
  equal(build('MATERIAL_RECEIPT_REVOCATION', { ...identity, receivedAt: '2026-09-01T16:00', revokedBy: 'R', revokedAt: '2026-09-02T00:00:00Z' }).ok, false);
  const revocation = build('MATERIAL_RECEIPT_REVOCATION', { ...identity, revokedBy: 'R', revokedAt: '2026-09-02T00:00:00Z' });
  ok(revocation.ok);
  if (revocation.ok) deepEqual(revocation.payload, { ...identity, revokedBy: 'R', revokedAt: '2026-09-02T00:00:00Z' });
});

test('两口的端点与服务端挂的路径同字', () => {
  deepEqual(claimMaterialEndpoints, {
    MATERIAL_RECEIPT: '/claim-material-receipt-registrations',
    MATERIAL_RECEIPT_REVOCATION: '/claim-material-receipt-revocations',
  });
});
