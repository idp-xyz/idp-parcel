import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { instantToLocalInput, localInputToInstant } from './local-input';

test('本地时间到分换成 UTC 到秒；写坏的不猜', () => {
  equal(localInputToInstant('昨天'), null);
  equal(localInputToInstant('2026-11-01T09:05')?.endsWith(':00Z'), true);
  equal(localInputToInstant(instantToLocalInput(new Date('2026-11-01T09:05:00Z'))), '2026-11-01T09:05:00Z');
});
