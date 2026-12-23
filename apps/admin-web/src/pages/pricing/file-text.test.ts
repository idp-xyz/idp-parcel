import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { readTextFile } from './file-text';

const file = (...bytes: number[]) => new Blob([new Uint8Array(bytes)]);

// Covers: Excel 在中文 Windows 上另存的 CSV 是 GBK，「Unicode 文本」是 UTF-16；解不通的不当成乱码交出去。
test('CSV 按它自己的编码读', async () => {
  equal(await readTextFile(new Blob(['邮编,分区'])), '邮编,分区');
  equal(await readTextFile(file(0xef, 0xbb, 0xbf, 0x31)), '1');
  equal(await readTextFile(file(0xd3, 0xca, 0xb1, 0xe0)), '邮编');
  equal(await readTextFile(file(0xff, 0xfe, 0xae, 0x90, 0x16, 0x7f)), '邮编');
  equal(await readTextFile(file(0xd3, 0xca, 0xff, 0xff)), null);
});
