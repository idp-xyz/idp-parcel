import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  emptyServiceProductFormDraft,
  initialServiceProductFormDraft,
  readServiceProductFormSnapshot,
  serviceProductFormGapSummary,
  serviceProductFormGaps,
  serviceProductFormPayload,
} from './service-product-form-registration';

test('空表不送，空格按页面顺序报', () => {
  const draft = emptyServiceProductFormDraft();
  equal(serviceProductFormPayload(draft), null);
  deepEqual(
    serviceProductFormGaps(draft).map((gap) => gap.label),
    ['产品', '版本', '适用范围', '形态'],
  );
  equal(serviceProductFormGapSummary(serviceProductFormGaps(draft)), '还有 4 项要填：产品、版本、适用范围、形态');
});

test('填齐才组载荷，形态不默认', () => {
  const draft = { productId: ' SYN-PROD ', version: ' v1 ', scope: ' SYN-SCOPE-01 ', form: 'NETWORK_SERVICE' as const };
  deepEqual(serviceProductFormPayload(draft), {
    scope: 'SYN-SCOPE-01',
    forms: [{ productId: 'SYN-PROD', version: 'v1', form: 'NETWORK_SERVICE' }],
  });
  equal(serviceProductFormPayload({ ...draft, form: '' }), null);
});

test('粘贴的快照：在线口不收 tenantId，形态只认两个词', () => {
  const ok = readServiceProductFormSnapshot(
    '{"scope":"SYN-SCOPE-01","forms":[{"productId":"SYN-PROD","version":"v1","form":"LABEL_CHANNEL_SERVICE"}]}',
  );
  deepEqual(ok, {
    ok: true,
    snapshot: {
      scope: 'SYN-SCOPE-01',
      forms: [{ productId: 'SYN-PROD', version: 'v1', form: 'LABEL_CHANNEL_SERVICE' }],
    },
  });
  equal(readServiceProductFormSnapshot('not json').ok, false);
  equal(readServiceProductFormSnapshot('{"tenantId":"IDP-DEMO","scope":"S","forms":[{"productId":"P","version":"v1","form":"NETWORK_SERVICE"}]}').ok, false);
  equal(readServiceProductFormSnapshot('{"scope":"S","forms":[{"productId":"P","version":"v1","form":"NOT_A_FORM"}]}').ok, false);
  equal(readServiceProductFormSnapshot('{"scope":"S","mappings":[]}').ok, false);
});

test('形态不预选；只有带着上一版登过的形态时照它填上，并记下照哪一版', () => {
  const target = { productId: 'SYN-PROD-CN-SG', version: 'v2', scope: 'SYN-SCOPE-01' };
  deepEqual(initialServiceProductFormDraft(target), { draft: { ...target, form: '' }, prefilledFrom: null });
  deepEqual(initialServiceProductFormDraft({ ...target, prefill: { form: 'NETWORK_SERVICE', from: 'v1' } }), {
    draft: { ...target, form: 'NETWORK_SERVICE' },
    prefilledFrom: 'v1',
  });
  deepEqual(initialServiceProductFormDraft({ ...target, prefill: { form: 'SOMETHING_ELSE', from: 'v1' } }), {
    draft: { ...target, form: '' },
    prefilledFrom: null,
  });
  deepEqual(initialServiceProductFormDraft(null), { draft: emptyServiceProductFormDraft(), prefilledFrom: null });
});
