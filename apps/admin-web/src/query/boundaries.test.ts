import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// 认证协议独立于登录后的业务取数。新增业务页必须走统一的请求与结果判读入口。
test('管理台只有认证协议和业务传输层直接调用 HTTP', () => {
  const http: string[] = [];
  const clients: string[] = [];
  function visit(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, item.name);
      if (item.isDirectory()) visit(file);
      else if (/\.tsx?$/.test(item.name) && !item.name.endsWith('.test.ts')) {
        const code = readFileSync(file, 'utf8').split('\n').filter(line => !/^\s*(?:\/\/|\*)/.test(line)).join('\n');
        if (/\bfetch\s*\(|\bnew\s+XMLHttpRequest\s*\(/.test(code)) http.push(file);
        if (/\bnew\s+QueryClient\s*\(/.test(code)) clients.push(file);
      }
    }
  }
  visit('src');
  deepEqual(http.sort(), [join('src', 'auth', 'oidc.ts'), join('src', 'pages', 'catalogue-api.ts')]);
  deepEqual(clients, [join('src', 'query', 'client.ts')]);
});
