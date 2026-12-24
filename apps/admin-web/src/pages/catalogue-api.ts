import { executeCommand, readRequest } from '../query/requests';
import { hearServerClock } from '../query/server-clock';
import { accessRefusalOf, type AccessRefusal } from '../auth/access-refusal';
import { withBearer } from '../auth/bearer';
import { problemCodeOf, problemDetailOf, problemReasonOf } from './problem-body';

export type ApiResult<Body> =
  | { kind: 'outcome'; status: number; body: Body }
  // 接入那一格三态（unconfigured / loginRequired / notGranted），判据与续办在 auth/access-refusal.ts。
  | AccessRefusal
  // `detail` 是服务端随 4xx 交回的理由散文（票 admin-web-group-legal-entities/11；首例是 party-commercial 写口的
  // 形状拒绝）。散文不是代数：原样示出、不查表、不据此分支——纪律同登记答案的 `cause`。缺席即服务端没给，
  // 不是漏字段；5xx 不带它，那是依赖故障的内部原文。
  | { kind: 'callerProblem'; status: number; code: string; detail?: string }
  // `reason` 是服务端具名停下的那一格（problemReasonOf）：带着它的 5xx 已经形成答案（没有办），不是依赖故障。
  | { kind: 'noAnswer'; status: number; code: string; reason?: string }
  | { kind: 'transport'; message: string };

let apiBase = '';

export function configureMasterDataApi(config: { basePrefix: string }) {
  apiBase = config.basePrefix.replace(/\/$/, '');
}

/** 作业台提交一笔等到这一限。到了就停，工位用同一个事实号再送，不另铸一笔。 */
export const workFactTimeoutMs = 20_000;

/** 作业事实请求头（ADR-0149 决定二）：设备号、作业范围种类与作业范围引用。 */
export interface WorkFactHeaders {
  deviceId: string;
  scopeKind: string;
  scopeReference: string;
}

type RequestOptions = {
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: BodyInit | null;
  workFact?: boolean;
};

type FileResult = { kind: 'file'; blob: Blob; fileName: string };

async function send<Body>(url: string, init: RequestOptions, file: true): Promise<ApiResult<Body> | FileResult>;
async function send<Body>(url: string, init: RequestOptions, file?: false): Promise<ApiResult<Body>>;
async function send<Body>(url: string, init: RequestOptions, file = false): Promise<ApiResult<Body> | FileResult> {
  let response: Response;
  try {
    const { workFact, headers, ...request } = init;
    response = await fetch(url, {
      ...request,
      headers: await withBearer(headers ?? {}),
      ...(workFact ? { signal: AbortSignal.timeout(workFactTimeoutMs) } : {}),
    });
    hearServerClock(response.headers.get('Date'));
    if (file && response.ok && !response.headers.get('Content-Type')?.includes('json')) {
      return { kind: 'file', blob: await response.blob(), fileName: dispositionFileName(response.headers.get('Content-Disposition') ?? '') };
    }
  } catch (error) {
    const timedOut = init.workFact && error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      kind: 'transport',
      message: timedOut ? '超过时限，没有送到' : error instanceof Error ? error.message : String(error),
    };
  }
  try {
    return classifyMasterDataResponse<Body>(response, await response.json());
  } catch {
    // parcel-api 自己答的 404 带问题体；光秃秃的 404 是它没有这一条路，页面比它新时就会这样。
    if (response.status === 404) return { kind: 'transport', message: '服务端还没有这一项（HTTP 404），多半是它的版本比页面旧，请联系管理员更新服务端' };
    return { kind: 'transport', message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api` };
  }
}

// 三类 API 保留各自的路径配置。查询合并的是已解析的结果，Response 流只消费一次。
export function exchangeJson<Body>(base: string, path: string, init: RequestOptions): Promise<ApiResult<Body>> {
  const url = base + path;
  const run = () => send<Body>(url, init);
  return init.method === 'GET' ? readRequest(url, 'json', run) : executeCommand(path, run);
}

export function exchangeMasterData<Body>(path: string): Promise<ApiResult<Body>> {
  return exchangeJson(apiBase, path, { method: 'GET', headers: { Accept: 'application/json' } });
}

export function postMasterData<Body>(path: string, payload: unknown): Promise<ApiResult<Body>> {
  return postJson(apiBase, path, payload, { Accept: 'application/json' });
}

export async function postJson<Body>(
  base: string, path: string, payload: unknown, headers: Record<string, string> = {}, workFact = false,
): Promise<ApiResult<Body>> {
  let body: string;
  try {
    body = JSON.stringify(payload);
  } catch (error) {
    return { kind: 'transport', message: error instanceof Error ? error.message : String(error) };
  }
  return exchangeJson(base, path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body, workFact });
}

export function postWorkFact<Body>(path: string, payload: unknown, headers: WorkFactHeaders): Promise<ApiResult<Body>> {
  return postJson(apiBase, path, payload, {
    Accept: 'application/json',
    'Parcel-Device-Id': headers.deviceId,
    'Parcel-Work-Scope-Kind': headers.scopeKind,
    'Parcel-Work-Scope-Reference': headers.scopeReference,
  }, true);
}

// multipart 边界由浏览器写入。
export function postMasterDataForm<Body>(path: string, body: FormData): Promise<ApiResult<Body>> {
  return exchangeJson(apiBase, path, { method: 'POST', headers: { Accept: 'application/json' }, body });
}

export function exchangeMasterDataFile(path: string): Promise<FileResult | ApiResult<unknown>> {
  const url = apiBase + path;
  return readRequest(url, 'file', () => send<unknown>(url, { method: 'GET' }, true));
}

/** 附件的文件名。带中文的名字写在 filename* 上，filename 只是给不认它的客户端的退路。 */
export function dispositionFileName(disposition: string): string {
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // 编码坏了就用退路那个名字。
    }
  }
  return disposition.match(/filename="([^"]+)"/)?.[1] ?? 'download';
}

function classifyMasterDataResponse<Body>(
  response: Response,
  payload: unknown,
): ApiResult<Body> {
  if (response.ok) {
    return { kind: 'outcome', status: response.status, body: payload as Body };
  }

  const code = problemCodeOf(payload);
  const refusal = accessRefusalOf(response.status, code);
  if (refusal) return refusal;
  if (response.status >= 500) {
    const reason = problemReasonOf(payload);
    return reason === undefined ? { kind: 'noAnswer', status: response.status, code } : { kind: 'noAnswer', status: response.status, code, reason };
  }
  // 只在服务端真给了一句字符串时才带上这一格：别的形状不是散文，不冒充；缺席时不多出一个值为 undefined 的键，
  // 调用侧按「有没有这一格」判，不必再判值。
  const detail = problemDetailOf(payload);
  return detail === undefined
    ? { kind: 'callerProblem', status: response.status, code }
    : { kind: 'callerProblem', status: response.status, code, detail };
}
