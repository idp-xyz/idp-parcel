// 异常页那几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。各口认自己那一种授予、各自留痕。

import { postMasterData, type ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { good, unread, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import type { ExceptionSignalRecordResponseBody, SignalEpisodeRecord } from '../visibility/case-api';

export type Post = <Body>(path: string, body: unknown) => Promise<ApiResult<Body>>;
export interface Answer {
  outcome: string;
  reason?: string;
  caseId?: string;
  documentNumber?: string;
  phase?: string;
  endedAt?: string;
  releaseBasis?: string;
  /** 这条先前归到案件上时写的缘故；规则立的没有。 */
  grounds?: string;
  conclusion?: string;
  mergedInto?: string;
}
interface Decision {
  path: string;
  landed: string;
  /** 册上先有了一份：上一次送了没等到答复的，这一份就是那一次；头一次送就撞上的是别人办的。 */
  already?: Readonly<Partial<Record<string, (answer: Answer) => string>>>;
  /** 册上那一份和送的对不对得上；对不上的，等过答复也不是自己那一次。 */
  same?: (answer: Answer, body: Readonly<Record<string, unknown>>) => boolean;
  /** 答复里认不出是不是自己那一次的，照实说。 */
  unsure?: string;
  words: Readonly<Partial<Record<string, string>>>;
}
const caseGone = '找不到这件案件，或者上面的货不在你能看到的范围里。';
const caseShut = '那一件已经关了，收不了新的。挑一件还开着的，或者另立一件。';
const otherCustomer = '并不进去：那一件不是同一个客户账户的货，或者还认不出是哪个客户的。这一条另立一件；是同一回事的，再用「并到别的案件」归到一处。';
const signalGone = '找不到这条异常，刷新看看。';
const onCase = ({ documentNumber, caseId }: Answer) => `这一条已经归在案件 ${documentNumber ?? caseId ?? ''} 上了，这次没有记。`;
const noCustomer = '这件货还没有受理过的运单，定不了是哪个客户。';
const elsewhere = '这件已经并到别的案件上了，到那一件上接着办。';
const shut = ({ mergedInto, conclusion }: Answer) => (mergedInto ? elsewhere : `这件先前已经关了，怎么处理完的以那一次为准${conclusion ? `：${conclusion}` : ''}。`);
const told = () => '先前已经发出去或者记过了，这次没有再记。';
const decisions = {
  takeUp: { path: '/exception-case-take-ups', landed: 'TAKEN_UP', already: { ALREADY_IN_PROGRESS: () => '已经有人在办了，没有再接一次。' }, unsure: '这件已经在处理中了；刚才那次没有等到答复，算不算你接的，看案件上「接单」那一格', words: { ALREADY_CLOSED: '这件已经关了，不用接。', NOT_FOUND: caseGone } },
  close: { path: '/exception-case-closures', landed: 'CLOSED', already: { ALREADY_CLOSED: shut }, same: ({ mergedInto, conclusion }, body) => !mergedInto && conclusion === body.conclusion, words: { NOT_FOUND: caseGone } },
  merge: { path: '/exception-case-merges', landed: 'MERGED', already: { ALREADY_CLOSED: ({ mergedInto }) => (mergedInto ? elsewhere : '这件已经关了，并不了。') }, same: ({ mergedInto }, body) => mergedInto === body.mainCaseId, words: { NOT_FOUND: caseGone, MAIN_CASE_NOT_ELIGIBLE: '那一件收不了：它已经关了，或者自己也并走了。换一件。' } },
  establish: {
    path: '/exception-case-establishments',
    landed: 'CASE_ESTABLISHED',
    already: { SIGNAL_ALREADY_ON_CASE: onCase },
    same: ({ grounds }, body) => grounds === body.grounds,
    words: { SIGNAL_NOT_FOUND: signalGone, CASE_NUMBERING_RULE_COLLISION: '案件号撞号了，这次没立上。请到「编号规则」换案件号的写法，再按一次。' },
  },
  attach: { path: '/exception-signal-attachments', landed: 'SIGNAL_ATTACHED', already: { SIGNAL_ALREADY_ON_CASE: onCase }, same: ({ caseId }, body) => body.caseId === caseId, words: { SIGNAL_NOT_FOUND: signalGone, CASE_NOT_FOUND: caseGone, CASE_ALREADY_CLOSED: caseShut, CASE_OF_ANOTHER_CUSTOMER: otherCustomer } },
  end: {
    path: '/exception-signal-episode-ends',
    landed: 'ENDED',
    already: { ALREADY_ENDED: ({ endedAt, releaseBasis }) => `先前已经结束了${endedAt ? `（${formatInstant(endedAt)}）` : ''}，这次没有改${releaseBasis ? `；那次凭的是：${releaseBasis}` : ''}。` },
    words: { NOT_FOUND: signalGone, NOT_ACCEPTED: '没有记上：这条异常刚才又发生了一次。刷新看清楚再结束。' },
  },
  judge: { path: '/customer-disclosure-decisions', landed: 'DECIDED', already: { EXISTING_RESULT: () => '先前已经看过了，结果没有变。' }, words: { NOT_ACCEPTED: signalGone } },
  authorize: {
    path: '/customer-disclosure-authorizations',
    landed: 'AUTHORIZED',
    already: { EXISTING_RESULT: () => '先前已经确认过了。' },
    words: { NOT_AWAITING_AUTHORIZATION: '这一条不在等确认，刷新看看。', DISCLOSURE_CONDITION_NO_LONGER_MET: '规则改成不告诉客户了，确认不了。要告诉的，先到「对客显示与通知」改规则。', NOT_ACCEPTED: signalGone },
  },
  tell: { path: '/customer-exception-notification-manual-records', landed: 'SUBMITTED', already: { EXISTING_RESULT: told }, words: { NOT_ACCEPTED: '这一条还不能告诉客户，刷新看看走到哪一步。' } },
  send: { path: '/customer-exception-notifications', landed: 'SUBMITTED', already: { EXISTING_RESULT: told }, words: { SUBMISSION_FAILED: '没发出去：客户那边的接口没有收下。过一会儿再发，或者打电话、发邮件告诉了再记一笔。', NOT_ACCEPTED: '这一条还不能告诉客户，刷新看看走到哪一步。' } },
  evidence: { path: '/evidence-submissions', landed: 'EVIDENCE_SUBMITTED', words: { CASE_NOT_FOUND: caseGone } },
  appraise: { path: '/evidence-appraisals', landed: 'EVIDENCE_APPRAISED', already: { EVIDENCE_ALREADY_APPRAISED: () => '先前已经有人评过了，以那一次为准。' }, words: { EVIDENCE_NOT_FOUND: '找不到这份材料，刷新看看。' } },
  redact: { path: '/evidence-disclosure-preparations', landed: 'DISCLOSURE_PREPARED', already: { DISCLOSURE_EXISTING_RESULT: () => '给他们看的那一份先前已经备过了。' }, words: { EVIDENCE_NOT_FOUND: '找不到这份材料，刷新看看。' } },
} as const satisfies Record<string, Decision>;
export type DecisionKind = keyof typeof decisions;
const undecided: Readonly<Record<string, string>> = {
  DISCLOSURE_RULE_NOT_CONFIGURED: '还没定这种异常要不要告诉这家客户，系统不替公司默认。请到「对客显示与通知」登上。',
  DISCLOSURE_CUSTOMER_ACCOUNT_UNDETERMINABLE: noCustomer,
  NOTIFICATION_POLICY_NOT_CONFIGURED: '还没定多久之内告诉、走什么渠道。请到「对客显示与通知」登上，再回来记。',
  NOTIFICATION_CHANNEL_NOT_CONFIGURED: '客户那边的推送地址还没登记，系统发不了。电话、邮件告诉了的，可以记一笔。',
  NOTIFICATION_CHANNEL_CREDENTIAL_MISSING: '推送要用的凭据没配好，系统发不了，请部署的人配置。电话、邮件告诉了的，可以记一笔。',
  NOTIFICATION_CUSTOMER_ACCOUNT_UNDETERMINABLE: noCustomer,
};
/** 没有专门说法的几种。 */
const unsettled = (outcome: string) => (outcome === 'UNDECIDED' ? '系统这次没定下来，再按一次' : outcome === 'NOT_ACCEPTED' ? '没有记上：内容不完整' : `系统答了一个这一页不认得的结果（${outcome}），刷新看看现在怎样`);
/** 送出去没等到答复的那几笔，跟着表单走：再按一次撞上册上已有的，认得出是自己那一笔。 */
export type Lost = Set<string>;
export async function put(kind: DecisionKind, body: object, done: string | ((answer: Answer) => string), lost: Lost, post: Post = postMasterData): Promise<Reading & { answer?: Answer }> {
  const { path, landed, already = {}, same = () => true, unsure, words }: Decision = decisions[kind];
  const id = JSON.stringify([path, body]);
  const found = await post<Answer>(path, body);
  if (found.kind !== 'outcome') {
    if (found.kind !== 'callerProblem') lost.add(id);
    return unread(found);
  }
  const answer = found.body;
  const before = already[answer.outcome];
  // 同一份材料再登一次不多记一份，照样附到这件案件上；在这件案件上列过的，名字还是早先那个。
  if (answer.outcome === 'EVIDENCE_EXISTING_RESULT') return { ...good('这份材料先前登过，没有多记一份；在案件上叫什么，以头一次列上的为准'), answer };
  const again = !!before && lost.has(id) && same(answer, body as Readonly<Record<string, unknown>>);
  if (answer.outcome === landed || again) return { ...good((again && unsure) || (typeof done === 'string' ? done : done(answer))), answer };
  if (before) return { done: false, over: true, text: before(answer), answer };
  const why = words[answer.outcome] ?? (answer.reason && undecided[answer.reason]);
  return { done: false, answer, text: why ?? `${unsettled(answer.outcome)}。` };
}
export const job = (kind: DecisionKind, { key, name, body, done, lost, post }: { key: string; name?: string; body: object; done: string | ((answer: Answer) => string); lost: Lost; post?: Post }): ShipmentJob => ({ key, name, content: [kind, body], run: () => put(kind, body, done, lost, post) });

type SignalRef = Pick<SignalEpisodeRecord, 'episodeId' | 'parcel' | 'kind'>;
export const signalRef = ({ parcel, kind, episodeId }: SignalRef) => ({ parcel, signalKind: kind, episodeId });

// ── 立案 ──

export interface EstablishInput {
  team: string;
  grounds: string;
  /** 立上当场算自己接了单。 */
  takeUp: boolean;
  /** 几条合成一件：头一条立上，其余并进去；头一条已经归在别的案件上的，由下一条来立。 */
  together: boolean;
}
export interface Made {
  /** 合成一件时立上的那件；断在半路再按一次，接着往它上面并。 */
  caseId?: string;
  /** 正由哪一条来立、还没立成：它没有定论之前别的不立，免得各立一件。 */
  by?: string;
}
const madeText = ({ takeUp, team }: Pick<EstablishInput, 'takeUp' | 'team'>) => (answer: Answer) => `立了案${answer.documentNumber ? ` ${answer.documentNumber}` : ''}，${takeUp ? '你接着办' : `等 ${team.trim()} 的人接`}`;
export function establishJobs(signals: readonly SignalEpisodeRecord[], { team, grounds, takeUp, together }: EstablishInput, nameOf: (signal: SignalEpisodeRecord) => string, lost: Lost, made: Made, post?: Post): ShipmentJob[] {
  const body = (signal: SignalEpisodeRecord) => ({ ...signalRef(signal), responsibleTeam: team.trim(), grounds: grounds.trim(), takeUp });
  const done = madeText({ takeUp, team });
  if (!together) return signals.map((signal) => job('establish', { key: signal.episodeId, name: nameOf(signal), body: body(signal), done, lost, post }));
  return signals.map((signal) => ({
    key: signal.episodeId,
    name: nameOf(signal),
    content: ['together', body(signal)],
    run: async () => {
      if (!made.caseId) {
        if (made.by && made.by !== signal.episodeId) return { done: false, text: '头一条没立上案，这条没有并。' };
        made.by = signal.episodeId;
        const found = await put('establish', body(signal), done, lost, post);
        if (found.done) made.caseId = found.answer?.caseId;
        if (found.over) made.by = undefined;
        return found;
      }
      return put('attach', { ...signalRef(signal), caseId: made.caseId, grounds: grounds.trim() }, '并进去了', lost, post);
    },
  }));
}

// ── 告诉客户 ──

const bytes = (text: string) => new TextEncoder().encode(text).length;
/** 留痕的两格各是一行字，长短有数。 */
function lineIssue(text: string, blank: string, most: number): string | undefined {
  const line = text.trim();
  if (!line) return blank;
  if ([...line].some((each) => each < ' ' || each === '\u007f')) return '只写一行';
  return bytes(line) > most ? '太长了，写短一点' : undefined;
}
export const tellIssues = ({ method, original }: { method: string; original: string }): { method?: string; original?: string } => ({ method: lineIssue(method, '写用什么告诉的', 200), original: lineIssue(original, '写凭什么说告诉了', 500) });

// ── 登记异常 ──

export interface RecordInput {
  signalKind: string;
  confidence: string;
  original: string;
  account: string;
}
/** 哪几件货登过了，跟着表单走：断在半路再按一次，登过的不再登。 */
export type Recorded = Map<string, ExceptionSignalRecordResponseBody>;
function recordedText(bodies: readonly ExceptionSignalRecordResponseBody[]): string {
  const cases = bodies.filter(({ caseId }) => caseId);
  const again = bodies.filter(({ outcome }) => outcome === 'HIT_RECORDED').length;
  const review = bodies.filter(({ caseId, triage }) => !caseId && (triage === 'MANUAL_REVIEW' || triage === 'ATTACH_TO_EXISTING')).length;
  const kept = bodies.length - cases.length - again - review;
  return [
    cases.length ? `${cases.length} 件照规则立了案（${cases.map(({ caseNumber, caseId }) => caseNumber ?? caseId).join('、')}），去「待接单」接` : '',
    review ? `${review} 件要人看过再定，在「要复核」里` : '',
    kept ? `${kept} 件照规则记着就行，不立案` : '',
    again ? `${again} 件凭同一份原件登过、还没了结，这次只多记一次` : '',
  ]
    .filter(Boolean)
    .join('；');
}
/** 一张通知上的几件货各登一条。`find` 把写的号认成货，认不出的说得出是哪个号。 */
export function recordJob(numbers: string, input: RecordInput, find: () => Promise<{ parcels: readonly string[] } | { wrong: string; stop?: boolean }>, nameOf: (parcel: string) => string, recorded: Recorded, post: Post = postMasterData): ShipmentJob {
  const draft = { signalKind: input.signalKind, confidence: input.confidence, original: input.original.trim(), account: input.account.trim() };
  return {
    key: 'record',
    content: [numbers, draft],
    run: async () => {
      const goods = await find();
      if ('wrong' in goods) return { done: false, stop: goods.stop, text: goods.wrong };
      const idOf = (parcel: string) => JSON.stringify([parcel, draft]);
      const wrong: string[] = [];
      for (const parcel of goods.parcels) {
        if (recorded.has(idOf(parcel))) continue;
        const found = await post<ExceptionSignalRecordResponseBody>('/exception-signal-manual-entries', { parcel, ...draft });
        if (found.kind !== 'outcome') return unread(found);
        const { outcome } = found.body;
        if (outcome === 'SIGNAL_RECORDED' || outcome === 'HIT_RECORDED') recorded.set(idOf(parcel), found.body);
        else if (outcome === 'PARCEL_NOT_TRACKED') wrong.push(`${nameOf(parcel)}：系统里还没有它的物流动态，登不了`);
        else if (outcome === 'CASE_NUMBERING_RULE_COLLISION') wrong.push(`${nameOf(parcel)}：要立案，案件号却撞号了，请到「编号规则」换案件号的写法；换好以后系统自己补立`);
        else wrong.push(`${nameOf(parcel)}：${unsettled(outcome)}`);
      }
      const bodies = goods.parcels.flatMap((parcel) => recorded.get(idOf(parcel)) ?? []);
      const said = recordedText(bodies);
      return wrong.length ? { done: false, text: [wrong.join('；'), said ? `别的登好了：${said}` : ''].filter(Boolean).join('。') } : good(said);
    },
  };
}
