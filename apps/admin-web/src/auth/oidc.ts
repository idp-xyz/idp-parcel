// 管理台登录走操作者族发行方的 OIDC authorization_code + PKCE 公开客户端流（ADR-0100 决定二第一条）。
//
// 边界先说清：这里的登录态只决定控制台页面开不开，后端不采信它。访问令牌随 /api 请求以 Bearer 外送
// （auth/bearer.ts），由 parcel-api 自己校验签名、iss、aud 与有效期（ADR-0100 决定二）；哪些口认它由装配点
// 逐口定（ADR-0100 决定四），没换口的照旧答未配置或走隔离读（ADR-0078），不因本模块存在而改变。
//
// 令牌只在内存（票 operator-channel/07）：访问令牌、id_token、refresh_token 只活在本模块的 currentSession
// 里，不进 sessionStorage / localStorage。代价是刷新页面或新开标签页都要重走一次登录（签发方那边的会话还在
// 时只是一次跳转来回）。仍放 sessionStorage 的只有登录中间态（PKCE verifier、state、nonce、回到哪）：它要
// 熬过跳到签发方再跳回来的那次整页导航，内存熬不过；它也不是令牌——没有签发方回传的一次性 code，它换不到
// 任何东西。
//
// 令牌交换经 vite 代理 `/oidc` 同源转发，授权跳转是顶层导航、直达签发方。演示发行方对本地开发源放了 CORS，直连也通；
// 留着同源转发，换令牌那一下就不依赖签发方放不放 CORS，换到不放的签发方时只改代理目标。
//
// 发行方是部署取值，从构建配置注进来（来历与落点见 oidc-issuer.ts）；客户端标识是演示部署形态：票 operator-channel/17 的
// 演示发行方（Dex）上登记的公开客户端，不是租户实例参数。换部署时给 PARCEL_OIDC_ISSUER，同步签发方上的回调白名单。
// - 发行方地址要与 parcel-api 的 IDP_PARCEL_OPERATOR_OIDC_ISSUER 逐字相同：parcel-api 拿令牌的 iss 逐字比，
//   不折叠末尾斜杠。
// - 客户端标识同时是 parcel-api 操作者族的受众（IDP_PARCEL_OPERATOR_OIDC_AUDIENCE），签发方把它写进访问令牌的 aud。
// - 签发方只登了 http://localhost:5173/auth/callback 这一个回调、逐字匹配，而回调地址取页面的 origin，所以本地
//   开发要按 localhost 打开管理台，按 127.0.0.1 打开会被签发方拒。
import { endpointBaseOf, issuerFrom, tokenProxyPathOf } from './oidc-issuer';

// vite 的 define 把这个名字换成配置里的发行方；node 测试进程里没有它，typeof 探一下不会抛。
declare const __PARCEL_OIDC_ISSUER__: string | undefined;
declare const __PARCEL_OIDC_PROVIDER__: string | undefined;
export const ISSUER = issuerFrom(typeof __PARCEL_OIDC_ISSUER__ === 'string' ? __PARCEL_OIDC_ISSUER__ : undefined);
const CLIENT_ID = 'idp-parcel-admin-web';
const SCOPE = 'openid profile email offline_access';

// 同源代理前缀：演示发行方即 /oidc/dex/token → http://127.0.0.1:5556/dex/token（见 vite.config.ts）。
const endpointBase = endpointBaseOf(ISSUER, typeof __PARCEL_OIDC_PROVIDER__ === 'string' ? __PARCEL_OIDC_PROVIDER__ : undefined);
const TOKEN_URL = tokenProxyPathOf(endpointBase);
const AUTHORIZE_URL = `${endpointBase}/auth`;

export const CALLBACK_PATH = '/auth/callback';

const PENDING_KEY = 'parcel.oidc.pending';
// 上一版把整份会话（含 refresh_token 原文）存在 sessionStorage 的这个键下。升级后它不会再被读，却会一直躺到标签页
// 关掉，刷新后没再点登录的标签页里也一样，所以模块一加载就清，不等开始登录。只清这一个键：回调页加载本模块时，
// 登录中间态正等着 completeLogin 来读。node 测试进程加载本模块时还没有 sessionStorage。
const LEGACY_SESSION_KEY = 'parcel.oidc.session';
if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(LEGACY_SESSION_KEY);

// 提前量：到期前这么久就当作不可用并续期，避免拿着临界令牌发请求。
const RENEW_SKEW_MS = 30_000;

// 令牌端点不可达时不能让登录门永久停在「正在检查登录状态」；超过这段时间交给登录门呈现可重试的错误。
const TOKEN_REQUEST_TIMEOUT_MS = 10_000;
// 签发方漏给 expires_in 时的兜底寿命。不能记成「此刻已过期」——那会让每次
// 会话检查都去换一次令牌，把轮换型 refresh_token 磨完。
const FALLBACK_LIFETIME_SECONDS = 300;

export interface OidcSession {
  accessToken: string;
  idToken: string;
  refreshToken?: string;
  /** epoch 毫秒的令牌到期时刻；实际何时视为不可用见 RENEW_SKEW_MS。 */
  expiresAt: number;
  claims: Record<string, unknown>;
}

interface PendingLogin {
  verifier: string;
  state: string;
  nonce: string;
  returnTo: string;
}

// 会话只在这一个变量里（见文件头「令牌只在内存」）。
let currentSession: OidcSession | null = null;

function randomUrlSafe(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

// atob 产出的是一串 Latin-1 字节，直接当文本 JSON.parse 会把多字节字符按字节
// 拆开——操作员姓名多为中文，那样解出来就是乱码。必须按 UTF-8 重解一次。
function base64UrlDecodeToText(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0)));
}

// id_token 载荷只做 base64url 解码取声明展示，不在前端验签：签名的受益方是
// 资源服务器，本模块拿它只当「登录了谁」的显示来源，信道安全由 TLS 承担。
function decodeJwtPayload(token: string): Record<string, unknown> {
  const payload = token.split('.')[1] ?? '';
  if (!payload) return {};
  try {
    return JSON.parse(base64UrlDecodeToText(payload)) as Record<string, unknown>;
  } catch {
    // 解不开就当没有声明：这只影响徽章显示什么名字，不该把整次登录判死。
    return {};
  }
}

export function isCallback(): boolean {
  return window.location.pathname === CALLBACK_PATH;
}

/**
 * 登录回来要落回的页内位置，交给 beginLogin。带上 hash：页面位置在 hash 里（Layout 的位置权威），丢了它就落回工作台——
 * 令牌只在内存之后每次刷新都要重新登录，丢 hash 就成了每次刷新都丢页面。
 */
export function currentLocation(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

export async function beginLogin(returnTo: string): Promise<void> {
  const verifier = randomUrlSafe(32);
  const pending: PendingLogin = {
    verifier,
    state: randomUrlSafe(16),
    nonce: randomUrlSafe(16),
    returnTo,
  };
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('state', pending.state);
  url.searchParams.set('nonce', pending.nonce);
  url.searchParams.set('code_challenge', await pkceChallenge(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  window.location.assign(url.toString());
}

function redirectUri(): string {
  return `${window.location.origin}${CALLBACK_PATH}`;
}

// React StrictMode 在开发模式会把挂载 effect 跑两遍，两次并发交换会拿同一个
// code 各 POST 一次——授权码单次有效，第二次必 invalid_grant，且规范允许签发方
// 就此吊销第一次已发的令牌。模块级单例让两次调用共享同一个在途 Promise。
let inFlightCompletion: Promise<{ session: OidcSession; returnTo: string }> | null = null;

/** 回调页调用：核对 state、用 code 换令牌，成功后返回应回到的页内路径。 */
export function completeLogin(): Promise<{ session: OidcSession; returnTo: string }> {
  inFlightCompletion ??= doCompleteLogin().catch((error: unknown) => {
    // 失败后放行下一次重试；成功的结果则保持共享，防重复消费。
    inFlightCompletion = null;
    throw error;
  });
  return inFlightCompletion;
}

async function doCompleteLogin(): Promise<{ session: OidcSession; returnTo: string }> {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get('error');
  if (authError) {
    throw new Error(`签发方拒绝授权：${authError}（${params.get('error_description') ?? '无说明'}）`);
  }
  const code = params.get('code');
  const state = params.get('state');
  const rawPending = sessionStorage.getItem(PENDING_KEY);
  if (!code || !state || !rawPending) {
    throw new Error('回调缺少 code/state 或本地无进行中的登录，请重新登录');
  }
  let pending: PendingLogin;
  try {
    pending = JSON.parse(rawPending) as PendingLogin;
  } catch {
    sessionStorage.removeItem(PENDING_KEY);
    throw new Error('本地的登录中间态已损坏，请重新登录');
  }
  if (state !== pending.state) {
    throw new Error('state 不匹配，登录请求可能被伪造，请重新登录');
  }
  sessionStorage.removeItem(PENDING_KEY);

  const session = await exchange({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    client_id: CLIENT_ID,
    code_verifier: pending.verifier,
  });
  // 先要有 id_token 才谈得上核 nonce：没有它就无从判断登录的是谁，此时报
  // 「nonce 不匹配」会把成因指错方向。
  if (!session.idToken) {
    currentSession = null;
    throw new Error('签发方未返回 id_token，无法确认登录的是谁，请重新登录');
  }
  if (session.claims.nonce !== pending.nonce) {
    currentSession = null;
    throw new Error('nonce 不匹配，令牌不来自本次登录，请重新登录');
  }
  return { session, returnTo: pending.returnTo || '/' };
}

// previous 只在续期时传：续期响应按规范可以省略 id_token 与 refresh_token，
// 省略处沿用上一次的值，不能当成「身份没了」。
async function exchange(form: Record<string, string>, previous?: OidcSession): Promise<OidcSession> {
  let response: Response;
  try {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), TOKEN_REQUEST_TIMEOUT_MS);
    try {
      response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timeout);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('令牌端点响应超时，请检查开发代理 /oidc、网络连接或统一身份服务状态');
    }
    throw new Error('连不上令牌端点，请检查开发代理 /oidc 是否可达');
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      `令牌交换失败（HTTP ${response.status}）：${String(body.error ?? '')} ${String(body.error_description ?? '')}`.trim(),
    );
  }

  const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
  if (!accessToken) {
    // 交换「成功」却没拿到令牌，等于没登录。这里必须硬失败：把空令牌当会话存
    // 下去就是造了一个看起来登录了的身份，红线「不造开发用采信身份」不允许。
    throw new Error('签发方未返回访问令牌，登录未完成');
  }
  const idToken = typeof body.id_token === 'string' && body.id_token ? body.id_token : (previous?.idToken ?? '');
  const lifetimeSeconds = Number(body.expires_in);

  const session: OidcSession = {
    accessToken,
    idToken,
    // 轮换型 refresh_token：给了新的就换，没给则沿用旧的。
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : previous?.refreshToken,
    expiresAt:
      Date.now() +
      (Number.isFinite(lifetimeSeconds) && lifetimeSeconds > 0 ? lifetimeSeconds : FALLBACK_LIFETIME_SECONDS) * 1000,
    claims: decodeJwtPayload(idToken),
  };
  currentSession = session;
  return session;
}

// 定时续期、页面回到前台、门自己的挂载检查会并发触到续期。轮换型 refresh_token
// 下第二次续期必失败，且规范允许签发方就此吊销整条令牌链——与授权码交换同理，
// 用在途 Promise 单例把并发收成一次。
let inFlightRenewal: Promise<OidcSession | null> | null = null;

/** 取当前可用会话；临近到期且有 refresh_token 时静默续期，续不动返回 null。 */
export async function ensureSession(): Promise<OidcSession | null> {
  const session = currentSession;
  if (!session) return null;
  if (Date.now() < session.expiresAt - RENEW_SKEW_MS) return session;
  if (!session.refreshToken) {
    currentSession = null;
    return null;
  }
  inFlightRenewal ??= renew(session).finally(() => {
    inFlightRenewal = null;
  });
  return inFlightRenewal;
}

async function renew(previous: OidcSession): Promise<OidcSession | null> {
  try {
    return await exchange(
      {
        grant_type: 'refresh_token',
        refresh_token: previous.refreshToken ?? '',
        client_id: CLIENT_ID,
      },
      previous,
    );
  } catch {
    currentSession = null;
    return null;
  }
}

/**
 * 发请求用（main.tsx 把它接到 auth/bearer.ts）：取当前访问令牌，临近到期先静默续期。没有可用会话交回 null——
 * 请求照发、不带令牌，由服务端答「需要登录」，页面照那一格呈现；不在这里拦请求或替服务端下结论。
 */
export async function accessTokenForRequest(): Promise<string | null> {
  const session = await ensureSession();
  return session?.accessToken ?? null;
}

/** 距该会话下次该续期还有多久（毫秒）；已到点返回 0。供登录门排定时器。 */
export function millisUntilRenewal(session: OidcSession): number {
  return Math.max(0, session.expiresAt - RENEW_SKEW_MS - Date.now());
}

// 只清本地会话，不做 RP 发起的签发方登出：演示发行方的发现文档里没有 end_session_endpoint，无从发起。
// 签发方侧会话由其自身过期策略结束。
export function logout(): void {
  currentSession = null;
  sessionStorage.removeItem(PENDING_KEY);
  window.location.assign('/');
}

/**
 * 这个会话的操作者在后端各册上记的那个串：「发行方#sub」。后端认的是访问令牌，这里取的是身份令牌的声明——
 * 同一个发行方给同一个人签的两张令牌，这一对是一样的。它只用来在界面上认「这是不是我」（比如派给谁的波次），
 * 不当授权用：能不能做以后端的答复为准。声明里缺一格就答 null，不猜。
 */
export function operatorIdOf(session: OidcSession | null): string | null {
  const issuer = session?.claims.iss;
  const subject = session?.claims.sub;
  return typeof issuer === 'string' && issuer !== '' && typeof subject === 'string' && subject !== '' ? `${issuer}#${subject}` : null;
}

export async function currentOperatorId(): Promise<string | null> {
  return operatorIdOf(await ensureSession());
}

/** 展示用：从声明里挑一个人能认出来的名字。 */
export function displayName(session: OidcSession): string {
  const claims = session.claims;
  return String(claims.email ?? claims.name ?? claims.preferred_username ?? claims.sub ?? '已登录');
}
