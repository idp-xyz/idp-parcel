import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { DEMO_ISSUER, endpointBaseOf, issuerFrom, issuerOriginOf, tokenProxyPathOf } from './oidc-issuer';

// Covers: 发行方是部署取值——配置给了就用它（逐字，不裁末尾斜杠），没给或只有空白落到演示发行方；代理目标是它的源，
// 换令牌的同源地址带着它自己的路径，不写死演示发行方的那一段。
test('发行方地址：配置优先、没给落到演示发行方；代理目标与换令牌地址都从它推', () => {
  equal(issuerFrom(undefined), DEMO_ISSUER);
  equal(issuerFrom('  '), DEMO_ISSUER);
  equal(issuerFrom('http://127.0.0.1:5557/dex'), 'http://127.0.0.1:5557/dex');
  equal(issuerFrom('https://login.example.test/realms/parcel/'), 'https://login.example.test/realms/parcel/');

  equal(issuerOriginOf(DEMO_ISSUER), 'http://127.0.0.1:5556');
  equal(issuerOriginOf('https://login.example.test/realms/parcel'), 'https://login.example.test');

  equal(tokenProxyPathOf(DEMO_ISSUER), '/oidc/dex/token');
  equal(tokenProxyPathOf('https://login.example.test/realms/parcel'), '/oidc/realms/parcel/token');
  equal(tokenProxyPathOf('https://login.example.test/realms/parcel/'), '/oidc/realms/parcel/token');
  equal(tokenProxyPathOf('https://login.example.test'), '/oidc/token');
});

test('统一登录端点可在发行方路径下多一层，发行方本身保持不变', () => {
  const issuer = 'https://login.example.test/';
  equal(endpointBaseOf(DEMO_ISSUER), DEMO_ISSUER);
  equal(endpointBaseOf(issuer, 'hydra'), 'https://login.example.test/oauth2');
  equal(tokenProxyPathOf(endpointBaseOf(issuer, 'hydra')), '/oidc/oauth2/token');
});
