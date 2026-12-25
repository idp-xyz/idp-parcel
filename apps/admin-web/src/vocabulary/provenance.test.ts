import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { manualTrace } from './provenance';

test('谁、凭哪份原件：带出录入人短名，各环节用自己的动词', () => {
  equal(manualTrace('https://idp.syn.example/realms/ops#SYN-OP-7', '海关放行通知书.pdf'), 'SYN-OP-7 录入，原件：海关放行通知书.pdf');
  equal(manualTrace('SYN-OP-2', '通话记录 11-13', '告知'), 'SYN-OP-2 告知，原件：通话记录 11-13');
});
