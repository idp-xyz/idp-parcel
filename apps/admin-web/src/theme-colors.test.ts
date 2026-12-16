import { test } from 'node:test';
import { deepEqual, ok } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// 颜色类只用主题里定义过的名字：`text-idpxyz-<名字>` 写了而 tailwind.config.js 没有这一色时，Tailwind 不生成样式也不报错，那一处悄悄回落成
// 继承色。`danger` 就这样缺过：一百多处报错文字全显成普通黑字，没有任何检查发现。
// 测试的 cwd 是 apps/admin-web（scripts/run-tests.mjs）。

function definedColors(): Set<string> {
  const block = /idpxyz: \{([\s\S]*?)\n {8}\}/.exec(readFileSync('tailwind.config.js', 'utf8'));
  return new Set([...(block?.[1] ?? '').matchAll(/^\s*([a-zA-Z]+): 'var\(/gm)].map((match) => match[1]));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

const colorClass = /(?<![\w-])(?:text|bg|border(?:-[lrtbxy])?|ring|outline|divide|fill|stroke|accent|caret|decoration|placeholder|from|via|to)-idpxyz-([a-zA-Z]+)/g;

test('颜色类只用主题里定义过的名字', () => {
  const defined = definedColors();
  ok(defined.has('text') && defined.has('danger'), '没从 tailwind.config.js 读出颜色表');
  const unknown: string[] = [];
  for (const file of sourceFiles('src')) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const match of line.matchAll(colorClass)) {
          if (!defined.has(match[1])) unknown.push(`${file}:${index + 1}: idpxyz-${match[1]}`);
        }
      });
  }
  deepEqual(unknown, []);
});
