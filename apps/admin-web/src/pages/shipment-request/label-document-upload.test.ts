import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { labelDocumentFormatOf, labelDocumentUploadEndpoint } from './label-document-upload';

test('面单文件的格式按扩展名记，没有扩展名不猜', () => {
  equal(labelDocumentUploadEndpoint, '/label-transactions/label-documents');
  equal(labelDocumentFormatOf('label.PDF'), 'PDF');
  equal(labelDocumentFormatOf(' labels.v2.zpl '), 'ZPL');
  equal(labelDocumentFormatOf('label'), '');
});
