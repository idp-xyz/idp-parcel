import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { base64ByteLength, fitWithin, logoDataUrl, logoOfDataUrl, logoSizeText } from './company-logo';

test('base64 的字节数按填充算', () => {
  equal(base64ByteLength(''), 0);
  equal(base64ByteLength('iVBORw0KGgo='), 8);
  equal(base64ByteLength('AAAA'), 3);
  equal(base64ByteLength('AA=='), 1);
});

test('等比缩进边长里，小图不放大', () => {
  deepEqual(fitWithin(1200, 600, 320), { width: 320, height: 160 });
  deepEqual(fitWithin(600, 1200, 320), { width: 160, height: 320 });
  deepEqual(fitWithin(100, 40, 320), { width: 100, height: 40 });
  deepEqual(fitWithin(4000, 1, 320), { width: 320, height: 1 });
});

test('data URL 与标志记录互转；不是 PNG 或 JPEG 的不认', () => {
  const logo = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
  equal(logoDataUrl(logo), 'data:image/png;base64,iVBORw0KGgo=');
  deepEqual(logoOfDataUrl(logoDataUrl(logo)), logo);
  equal(logoOfDataUrl('data:image/svg+xml;base64,PHN2Zy8+'), null);
  equal(logoOfDataUrl('data:,'), null);
  equal(logoSizeText(logo), '1 KB');
});
