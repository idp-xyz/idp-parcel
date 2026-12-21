import { test } from 'node:test';
import { equal, ok } from 'node:assert/strict';
import { companyHelp } from './legal-entity-help';

test('公司主体的字段说明使用简短纯文本，链接和操作留在页面', () => {
  for (const [key, text] of Object.entries(companyHelp)) {
    ok(text.trim().length > 0 && [...text].length <= 60, key);
    equal(/https?:|[<>\n]/.test(text), false, key);
  }
});
