// 登录发行方的地址从哪来（操作者族 OIDC，ADR-0100）。纯函数与一个常量，零依赖：管理台的 auth/oidc.ts 与构建配置
// vite.config.ts 都从这里取，发行方地址因此只有一处写法。
//
// 发行方是部署取值，不是源码里的常量：每套环境有自己的发行方（本地演示、验收、租户的身份系统）。构建与开发服务从环境变量
// `PARCEL_OIDC_ISSUER` 读它（也认不进仓的 `.env.local`），经 vite 的 define 注进前端；没给时落到演示发行方。从前换环境
// 要改两份源码、再想办法不让改动进仓，验收检出就是那样带着两行本地改动，钉演示发行方的测试在那棵树上永远是红的。

/** 演示发行方：票 operator-channel/17 的 Dex。只是没配置时的落点，不是任何部署的默认值。 */
export const DEMO_ISSUER = 'http://127.0.0.1:5556/dex';

/** 配置给的发行方；没给、或只有空白，落到演示发行方。不裁别的——parcel-api 拿令牌的 iss 逐字比，末尾斜杠也算。 */
export function issuerFrom(configured: string | undefined): string {
  return configured === undefined || configured.trim() === '' ? DEMO_ISSUER : configured;
}

/** 开发服务同源代理 `/oidc` 要转到的那个源：发行方地址去掉路径。 */
export function issuerOriginOf(issuer: string): string {
  return new URL(issuer).origin;
}

/**
 * 换令牌走的同源地址：`/oidc` 接发行方自己的路径再接 token 一段（演示发行方即 `/oidc/dex/token`）。代理剥掉 `/oidc` 转给
 * issuerOriginOf 那个源，所以发行方挂在哪条路径下这里就带哪条路径，不写死演示发行方的那一段。
 */
export function tokenProxyPathOf(issuer: string): string {
  return `/oidc${new URL(issuer).pathname.replace(/\/$/, '')}/token`;
}

// 协议端点的部署路径与令牌中的发行方分开。换令牌仍经同源代理。
export function endpointBaseOf(issuer: string, provider?: string): string {
  const base = issuer.replace(/\/$/, '');
  return provider === 'hydra' ? `${base}/oauth2` : base;
}
