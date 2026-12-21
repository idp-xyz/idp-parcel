import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { issuerFrom, issuerOriginOf } from './src/auth/oidc-issuer';

// 开发代理到 parcel-api，缺省目标 :19080。cmd/parcel-api 自身缺省仍监听 :8080（本机被
// Windows 服务占用，见 README「与后端联调」），起后端时用 IDP_PARCEL_HTTP_ADDR=:19080 对齐；
// 目标换别处用 PARCEL_API_TARGET。
// 路径约定：前端一律带 /api 前缀发起（装配侧 configureShipmentRequestApi
// 传 basePrefix='/api'），代理剥掉前缀转发——parcel-api 的路由本身不带
// /api（如 POST /v1/shipment-requests），前缀只属前端侧的转发约定，
// 这样单条代理规则即可覆盖全部端点，不必逐路径枚举。
//
// 两个本机取值——parcel-api 在哪、登录发行方是谁——都从 `PARCEL_` 开头的环境变量读，也认本目录下不进仓的 `.env.local`
// （loadEnv 两处都看，环境变量优先）。发行方只在这里读一次：前端经 define 拿到同一个值，代理目标从它推，换环境不改源码。
const outboundProxy = process.env.https_proxy || process.env.HTTPS_PROXY;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'PARCEL_');
  const apiTarget = env.PARCEL_API_TARGET || 'http://localhost:19080';
  const oidcIssuer = issuerFrom(env.PARCEL_OIDC_ISSUER);
  const oidcTarget = issuerOriginOf(oidcIssuer);
  return {
    plugins: [react()],
    // src/auth/oidc.ts 的 ISSUER 读的就是这个名字。
    define: {
      __PARCEL_OIDC_ISSUER__: JSON.stringify(oidcIssuer),
      __PARCEL_OIDC_PROVIDER__: JSON.stringify(env.PARCEL_OIDC_PROVIDER ?? ''),
    },
    build: {
      rollupOptions: {
        output: {
          // 按变更频率拆 vendor 块：react 与组件库几乎不随业务页变，拆开后业务改动不失效它们的缓存。
          // 页面另按域懒加载（page-registry.tsx）：应用代码本身大到能把入口块推过告警线，加载闪烁由首屏后
          // 空闲预取盖住。vendor 块仍超线，病根在上游组件库，见 README「已知跟进」。
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
              return 'react-vendor';
            }
            if (/@tanstack[\/](react-table|table-core|react-virtual|virtual-core)[\/]/.test(id)) return 'table-vendor';
            if (id.includes('@idpxyz')) return 'ui-kit';
            // 兜底规则也收懒加载页独用的第三方依赖，会把它提前拉进首屏。今天各页只经 ui-kit 用第三方依赖；
            // 哪天某页独用一个重依赖，先改这条。
            return 'vendor';
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
        // OIDC 令牌交换同源转发（为什么留着它见 src/auth/oidc.ts 文件头）：授权跳转是顶层导航不受 CORS 约束，
        // 只有换令牌的 XHR 借道。演示发行方即 /oidc/dex/token → http://127.0.0.1:5556/dex/token。
        '/oidc': {
          target: oidcTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/oidc/, ''),
          // Vite 的 http-proxy 中间件要显式传 agent 才走系统代理（http_proxy 之类）。只对 https 发行方接它：
          // 回环上的发行方经系统代理反而到不了。
          agent: outboundProxy && oidcTarget.startsWith('https:') ? new HttpsProxyAgent(outboundProxy) : undefined,
        },
      },
    },
  };
});
