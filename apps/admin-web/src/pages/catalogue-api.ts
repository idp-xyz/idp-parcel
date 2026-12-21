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

function requestUrl(path: string): string {
  return `${apiBase}${path}`;
}

// 主数据页共用同一套 HTTP 结果代数；非 2xx 不吸收到业务 outcome。
export async function exchangeMasterData<Body>(path: string): Promise<ApiResult<Body>> {
  let response: Response;
  try {
    response = await fetch(requestUrl(path), {
      method: 'GET',
      headers: await withBearer({ Accept: 'application/json' }),
    });
  } catch (error) {
    return {
      kind: 'transport',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      kind: 'transport',
      message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api`,
    };
  }

  if (response.ok) {
    return { kind: 'outcome', status: response.status, body: payload as Body };
  }

  return classifyMasterDataResponse<Body>(response, payload);
}

// 登记写面共用同一套结果代数（ADR-0085：在线登记口与登记 CLI 消费同一登记用例，答案
// 代数一致）。它与查阅那半只差方法与请求体——分成两个函数而不是加一个可选参数，是为了
// 让「这一次是读还是写」在调用点看得见：写行的 Intake 与读行不是同一个，隔离读准入
// （ADR-0078）换得了读行换不了写行，调用点长得一样会让这条区别在阅读时消失。
export async function postMasterData<Body>(
  path: string,
  payload: unknown,
): Promise<ApiResult<Body>> {
  let response: Response;
  try {
    response = await fetch(requestUrl(path), {
      method: 'POST',
      headers: await withBearer({ Accept: 'application/json', 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
  } catch (error) {
    return {
      kind: 'transport',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      kind: 'transport',
      message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api`,
    };
  }

  return classifyMasterDataResponse<Body>(response, body);
}

/** 作业台提交一笔等到这一限。到了就停，工位用同一个事实号再送，不另铸一笔。 */
export const workFactTimeoutMs = 20_000;

/** 作业事实请求头（ADR-0149 决定二）：设备号、作业范围种类与作业范围引用。 */
export interface WorkFactHeaders {
  deviceId: string;
  scopeKind: string;
  scopeReference: string;
}

/**
 * 模拟一线作业端发送作业事实：走操作者 Bearer 令牌并附带设备与作业范围三格请求头。
 * 后端按 MintWorkFact 核操作者该范围的 WORK_FACT_REGISTRATION 授予与设备在用状态，前端不绕过任何门禁。
 */
export async function postWorkFact<Body>(
  path: string,
  payload: unknown,
  headers: WorkFactHeaders,
): Promise<ApiResult<Body>> {
  let response: Response;
  try {
    response = await fetch(requestUrl(path), {
      method: 'POST',
      headers: await withBearer({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Parcel-Device-Id': headers.deviceId,
        'Parcel-Work-Scope-Kind': headers.scopeKind,
        'Parcel-Work-Scope-Reference': headers.scopeReference,
      }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(workFactTimeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      kind: 'transport',
      message: timedOut ? '超过时限，没有送到' : error instanceof Error ? error.message : String(error),
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      kind: 'transport',
      message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api`,
    };
  }

  return classifyMasterDataResponse<Body>(response, body);
}

// 上传写面与 JSON 写面分开：价卡导入的表单恰有一个文件格（ADR-0101），Content-Type 必须由
// 浏览器带上 multipart 边界。这里若写死 application/json，服务端会把整份字节当成坏的表单拒掉，
// 而页面会把那一格 400 读成「文件有问题」。
export async function postMasterDataForm<Body>(
  path: string,
  body: FormData,
): Promise<ApiResult<Body>> {
  let response: Response;
  try {
    response = await fetch(requestUrl(path), {
      method: 'POST',
      headers: await withBearer({ Accept: 'application/json' }),
      body,
    });
  } catch (error) {
    return {
      kind: 'transport',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      kind: 'transport',
      message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api`,
    };
  }

  return classifyMasterDataResponse<Body>(response, payload);
}

/** 读一口可能交回文件而不是 JSON 的查阅。JSON 答复（含业务结论）走与查阅相同的判别；文件答复交回字节与文件名。 */
export async function exchangeMasterDataFile(path: string): Promise<{ kind: 'file'; blob: Blob; fileName: string } | ApiResult<unknown>> {
  let response: Response;
  try {
    response = await fetch(requestUrl(path), {
      method: 'GET',
      headers: await withBearer({}),
    });
  } catch (error) {
    return {
      kind: 'transport',
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const type = response.headers.get('Content-Type') ?? '';
  if (type.includes('json') || !response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        kind: 'transport',
        message: `响应不是 JSON（HTTP ${response.status}），请求可能未到达 parcel-api`,
      };
    }
    return classifyMasterDataResponse(response, payload);
  }
  return { kind: 'file', blob: await response.blob(), fileName: dispositionFileName(response.headers.get('Content-Disposition') ?? '') };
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
