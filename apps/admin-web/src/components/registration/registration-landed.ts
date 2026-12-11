import type { ApiResult } from '../../pages/catalogue-api';
import type { RegistrationResponseBody } from './RegistrationPanel';

// 一笔登记答回来之后，同页的读该不该重读（登记面板的 onRegistered 与登记刷新范围据此触发）。
//
// 答复码有四百多个，列不出一张「落了」的白名单，所以反过来认：201 一定落了；200 带着业务答案时，除非答复码或答复体说的是
// 没办成（未受理、冲突、拒绝、未决、找不到、未配置……），都算落了——重放（EXISTING、ALREADY_*、REPLAYED）也算，册面本来就
// 该是那个样子。认错一笔的代价不对称：多重读一次无害，漏一次就是登完了列表还是旧的，所以拿不准的一律算落了。
// 没答成业务答案的（接入拒绝、调用方问题、没形成答案、传输失败）一律不算。

/** 答复码里只要有其中一个词，就是没办成。按整词认：INVALIDATED、INVALIDATION 不是 INVALID。 */
const notLandedWords = new Set([
  'NOT',
  'CANNOT',
  'CONFLICT',
  'REFUSED',
  'REJECTED',
  'UNDECIDED',
  'UNKNOWN',
  'MISMATCH',
  'MISSING',
  'FAILED',
  'UNCERTAIN',
  'BLOCKED',
  'UNCONFIGURED',
  'EXPIRED',
  'UNAVAILABLE',
  'INVALID',
  'MALFORMED',
  'DENIED',
]);

/** 以这几个词收尾、又不带 NOT 的，是把一件「没办成」的事登下了（IDENTITY_CONFLICT_RECORDED、INVALIDATION_RECORDED）。 */
const landedEndings = new Set(['RECORDED', 'REGISTERED', 'DISPOSED', 'INVALIDATED']);

/** 答复体里只随「没办成」出现的格（RegistrationResponseBody 各格的注释）。 */
function carriesRefusal(body: RegistrationResponseBody): boolean {
  return (
    body.refusalReason !== undefined ||
    body.refusal !== undefined ||
    body.field !== undefined ||
    body.cause !== undefined ||
    body.undecidedReason !== undefined ||
    (body.blockingItems?.length ?? 0) > 0
  );
}

/** 这个答复码说的是不是一笔落了的登记（含重放）。 */
export function outcomeLanded(outcome: string): boolean {
  const words = outcome.split('_');
  if (words.includes('NOT')) return false;
  if (landedEndings.has(words[words.length - 1])) return true;
  return !words.some((word) => notLandedWords.has(word));
}

/** 这一笔登记落了（新登或重放）：同页的读该重读了。 */
export function registrationLanded(
  answer: ApiResult<RegistrationResponseBody>,
): answer is { kind: 'outcome'; status: number; body: RegistrationResponseBody } {
  if (answer.kind !== 'outcome') return false;
  if (answer.status === 201) return true;
  if (answer.status !== 200 || typeof answer.body?.outcome !== 'string' || answer.body.outcome === '') return false;
  return !carriesRefusal(answer.body) && outcomeLanded(answer.body.outcome);
}

/** 一笔登记答回来之后叫谁重读：落了就先告诉所在的登记刷新范围，再调页面给的 onRegistered；没落谁也不叫。交回落没落。 */
export function noticeRegistration(
  answer: ApiResult<RegistrationResponseBody>,
  scope: () => void,
  onRegistered?: (body: RegistrationResponseBody) => void,
): boolean {
  if (!registrationLanded(answer)) return false;
  scope();
  onRegistered?.(answer.body);
  return true;
}

/** 多册面板里选中那一口的 onRegistered：那一口自己给的先调，再调面板的、带上选册键。 */
export function registeredFor(
  targetId: string,
  own: ((body: RegistrationResponseBody) => void) | undefined,
  panel: ((targetId: string, body: RegistrationResponseBody) => void) | undefined,
): (body: RegistrationResponseBody) => void {
  return (body) => {
    own?.(body);
    panel?.(targetId, body);
  };
}

/**
 * 按 reloadKey 重问的读此刻该交出的那份：答的正是这一问就交；悄悄重读（同页登成一笔之后）还在途时接着交手上那份，表格不回
 * 加载中；按了重试的那一问还在途时交 null，人分得出是没按到还是还没回。
 */
export function answerWhileReloading<Answer>(
  loaded: { reloadKey: number; answer: Answer } | null,
  reloadKey: number,
  quiet: boolean,
): Answer | null {
  if (loaded === null) return null;
  return loaded.reloadKey === reloadKey || quiet ? loaded.answer : null;
}
