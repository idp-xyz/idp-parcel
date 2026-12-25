// 运输页各张表单送什么、答回来怎么说。纯逻辑，不带 React。
//
// 段号、任务号、尝试号都从表单打开时起的那一个编号来，断了再按还是同一笔。空着的时间按按下去那一刻。

import { postMasterData, type ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { parcelNoOf } from '../shipment-request/ref-no';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { goodsLinesOf, resolveGoods, type GoodsNumberReaders, type ResolvedGoods } from './handover-goods';
import { missingText, uncostedWhy, type AttemptOutcome } from './transport-queues';
import type { DeliveryStandingRecord } from './transport-registers';

const post = <Body extends { outcome: string }>(what: string, body: unknown): Promise<ApiResult<Body>> => postMasterData<Body>(`/transport-fulfillment-${what}`, body);
const over = (text: string): Reading => ({ done: false, over: true, text });
const again = '这次没记上，系统暂时查不到要用的资料。再按一次。';
const incomplete = '有格子没填对，没有登上。核对一遍再登。';
const stale = '刚才已经有人改过。关掉重新打开，照新的来。';
const problems = {
  OUTSIDE_ADMISSION_SCOPE: '公司还没放开这一步，没有登上。请管上线的同事放开。',
  MALFORMED_REQUEST: incomplete,
  NO_ANSWER_FORMED: again,
};
/** 一件货怎么叫：运单号，没读到就是包裹号。 */
export type NameOf = (object: string) => string;
const some = (objects: readonly string[], nameOf: NameOf) => `${objects.slice(0, 5).map(nameOf).join('、')}${objects.length > 5 ? ` 等 ${objects.length} 件` : ''}`;

// ── 双方：网点或往来单位 ──

export const nodeSide = (code: string) => `node|${code}`;
export const partySide = (party: string) => `party|${party}`;
export const sideId = (side: string) => side.slice(side.indexOf('|') + 1);
export const isNode = (side: string) => side.startsWith('node|');

// ── 交接 ──

export type Verdict = 'HANDED_OVER' | 'REFUSED' | 'PENDING_CONFIRMATION';
export interface HandoverDraft {
  id: string;
  /** 货上的号，一行一个。 */
  numbers: string;
  from: string;
  to: string;
  /** 接着送到哪个网点；海关放不放行要据它问。 */
  onward: string;
  verdict: Verdict;
  basis: string;
  slip: string;
  at: string;
  /** 交给承运商做什么。 */
  action: string;
  /** 接着用的那一段；空着就新开一段。 */
  segment: string;
  planned: string;
  rule: string;
}
/** 没有另外写的，按这一条认定交接成立。 */
export const usualRule = '交接单两边签字';
export const newSegment = (id: string) => `SEG-${id}`;

export function handoverRequest(draft: HandoverDraft): Record<string, unknown> {
  const [handed, slip] = [draft.verdict === 'HANDED_OVER', draft.slip.trim()];
  const carried = handed && !isNode(draft.to);
  return {
    scope: `HOS-${draft.id}`,
    version: `HOV-${draft.id}`,
    releasedBy: sideId(draft.from),
    receivedBy: sideId(draft.to),
    verdict: draft.verdict,
    releasingEvidence: slip,
    receivingEvidence: slip,
    rule: draft.rule.trim() || usualRule,
    ...(handed ? {} : { basis: draft.basis.trim() }),
    ...(carried ? { segment: draft.segment || newSegment(draft.id), ...(draft.action ? { segmentServiceAction: draft.action } : {}), ...(draft.planned.trim() ? { plannedSegment: draft.planned.trim() } : {}) } : {}),
    ...(isNode(draft.from) ? { releasingNode: sideId(draft.from) } : {}),
    ...(isNode(draft.to) ? { receivingNode: sideId(draft.to) } : {}),
    ...(draft.onward && !isNode(draft.to) ? { onwardNode: draft.onward } : {}),
    originalDocument: slip,
  };
}
export function handoverIssues(draft: HandoverDraft): Partial<Record<'numbers' | 'from' | 'to' | 'action' | 'basis' | 'slip', string>> {
  const carried = draft.verdict === 'HANDED_OVER' && !!draft.to && !isNode(draft.to);
  return {
    ...(goodsLinesOf(draft.numbers).length ? {} : { numbers: '填这张单上的货' }),
    ...(draft.from ? {} : { from: '选是谁交的' }),
    ...(!draft.to ? { to: '选交给谁' } : draft.to === draft.from ? { to: '和交货的是同一家' } : {}),
    ...(carried && !draft.action && !draft.segment ? { action: '选交给它做什么' } : {}),
    ...(draft.verdict !== 'HANDED_OVER' && !draft.basis.trim() ? { basis: draft.verdict === 'REFUSED' ? '写一句对方为什么不收' : '写一句哪里对不上' } : {}),
    ...(draft.slip.trim() ? {} : { slip: '填交接单的编号' }),
  };
}

export interface HandoverEntry {
  object: string;
  outcome: string;
  answerNotFormed?: boolean;
  segmentContinuationReference?: string;
  segmentEntryRefusal?: string;
  gateReading?: { answer: string };
}
const entryRefusals: Readonly<Record<string, string>> = {
  SEGMENT_CLOSED: '这一段已经关了',
  SEGMENT_SERVICE_ACTION_CONFLICT: '这一段当初说的不是做这个的',
  SEGMENT_SERVICE_ACTION_UNKNOWN: '这一段当初说的不是做这个的',
  LATER_CONTROL_FACTS: '后来已经交给别人了，或者已经送到了',
};
/** 一张单各件的答复合成一句：没登全的再按一次接着登，登了却没进段、海关没放行的点名说。 */
export function handoverReading(entries: readonly HandoverEntry[], unsent: number, nameOf: NameOf): Reading {
  const which = (test: (entry: HandoverEntry) => boolean) => entries.filter(test).map(({ object }) => object);
  const unfinished = which((entry) => !!entry.answerNotFormed || entry.outcome === 'HANDOVER_UNDECIDED' || !!entry.segmentContinuationReference);
  const landed = entries.length - unfinished.length;
  if (unfinished.length || unsent) return { done: false, stop: true, text: `登了 ${landed} 件，还有 ${unfinished.length + unsent} 件没登完。什么都不用改，再按一次接着登。` };
  const conflicted = which(({ outcome }) => outcome === 'SOURCE_CONFLICT');
  if (conflicted.length) return over(`${some(conflicted, nameOf)} 刚才已经登过，内容和现在的不一样。到「交接单」里看看登成了什么。`);
  const refused = which(({ outcome }) => outcome !== 'HANDOVER_REGISTERED' && outcome !== 'EXISTING_VERSION');
  if (refused.length) return { done: false, text: `${some(refused, nameOf)} 没有登上：时间不能晚于现在，也不能早于它上一次交接。改好再登。` };
  const said = entries.every(({ outcome }) => outcome === 'EXISTING_VERSION') ? `这 ${entries.length} 件刚才已经登过了，没有再登一次。` : `登好了 ${entries.length} 件。`;
  const outside = entries.filter((entry) => entry.segmentEntryRefusal);
  const blocked = which(({ gateReading }) => gateReading?.answer === 'BLOCKED');
  const warnings = [
    ...(outside.length ? [`${some(outside.map(({ object }) => object), nameOf)} 没有算进这一段：${[...new Set(outside.map((entry) => entryRefusals[entry.segmentEntryRefusal ?? ''] ?? entry.segmentEntryRefusal))].join('、')}。`] : []),
    ...(blocked.length ? [`${some(blocked, nameOf)} 交出去的时候海关还没有放行，马上告诉管清关的同事。`] : []),
  ];
  return warnings.length ? over([said, ...warnings].join('')) : good(said);
}

const perRequest = 200;
/** 写着的号先认成货，认不全就一件都不送；认全了一张单分批送，断在半路的再按一次从头送，登过的不会重登。 */
export function handoverJob(draft: HandoverDraft, readers: GoodsNumberReaders): ShipmentJob {
  const request = handoverRequest(draft);
  const numbers = goodsLinesOf(draft.numbers);
  return {
    key: `handover/${draft.id}`,
    content: { ...request, numbers, at: draft.at },
    run: async (pressed) => {
      const goods = await goodsOf(numbers, readers);
      if ('text' in goods) return goods;
      const nameOf = (object: string) => goods.written.get(object) ?? parcelNoOf(object);
      const entries: HandoverEntry[] = [];
      for (let start = 0; start < goods.objects.length; start += perRequest) {
        const objects = goods.objects.slice(start, start + perRequest);
        const answer = await post<{ outcome: string; entries: HandoverEntry[] }>('handover-manual-entries', { ...request, objects, judgedAt: draft.at || pressed });
        if (answer.kind !== 'outcome' || !answer.body.entries) return start ? handoverReading(entries, goods.objects.length - start, nameOf) : read(answer, {}, problems);
        entries.push(...answer.body.entries);
      }
      return handoverReading(entries, 0, nameOf);
    },
  };
}
/** 一串号认成货；有认不出的一件都不办，说得出是哪一个。 */
async function goodsOf(numbers: readonly string[], readers: GoodsNumberReaders): Promise<ResolvedGoods | Reading> {
  const found = await resolveGoods(numbers, readers);
  if (found.kind === 'unavailable') return { done: false, text: '没有读到这些号是哪几件货，什么都没登。再按一次。' };
  return found.goods.problems.length || !found.goods.objects.length ? { done: false, text: `一件都没登：${found.goods.problems.join('；') || '没有认出货来'}。` } : found.goods;
}

// ── 派送 ──

export interface DispatchDraft {
  id: string;
  /** 送到收件人手上，还是上门去收。 */
  kind: 'DELIVERY' | 'PICKUP';
  objects: readonly string[];
  /** 不是从哪件货上点开的：照单子抄的号，一行一个。 */
  numbers: string;
  place: string;
  from: string;
  to: string;
  conditions: string;
}
export function dispatchIssues(draft: DispatchDraft): Partial<Record<'objects' | 'place' | 'from' | 'to' | 'conditions', string>> {
  const pickup = draft.kind === 'PICKUP';
  return {
    ...(draft.objects.length || goodsLinesOf(draft.numbers).length ? {} : { objects: pickup ? '填要收哪几件' : '填要派哪几件' }),
    ...(draft.place.trim() ? {} : { place: pickup ? '填到哪去收' : '填送到哪' }),
    ...(draft.from ? {} : { from: pickup ? '填最早什么时候去收' : '填最早什么时候送' }),
    ...(!draft.to ? { to: pickup ? '填最晚什么时候收走' : '填最晚什么时候送到' } : draft.from && Date.parse(draft.to) <= Date.parse(draft.from) ? { to: '要晚于最早的时间' } : {}),
    ...(draft.conditions.trim() ? {} : { conditions: '填照什么条件交' }),
  };
}
interface DispatchAnswer {
  outcome: string;
  objects?: string[];
  place?: string;
  windowFrom?: string;
  windowTo?: string;
  conditions?: string;
}
/**
 * 没等到答复又按一次的，头一次可能已经建成：同一个任务号后端只交回原来那一项，不改它。这中间改过格子的，要说清楚存下的是哪一份。
 */
export function dispatchJob(draft: DispatchDraft, readers: GoodsNumberReaders): ShipmentJob {
  const numbers = draft.objects.length ? [] : goodsLinesOf(draft.numbers);
  const request = { task: `TASK-${draft.id}`, kind: draft.kind, place: draft.place.trim(), windowFrom: draft.from, windowTo: draft.to, conditions: draft.conditions.trim() };
  return {
    key: `dispatch/${draft.id}`,
    content: { ...request, objects: draft.objects, numbers },
    run: async (pressed) => {
      const goods = numbers.length ? await goodsOf(numbers, readers) : { objects: draft.objects };
      if ('text' in goods) return goods;
      const { objects } = goods;
      const opened = draft.kind === 'PICKUP' ? `上门揽收的任务建好了，${objects.length} 件。收没收到，由去收的那家报上来。` : `派送任务建好了，${objects.length} 件。承运商送完，照签收单登结果。`;
      return read<DispatchAnswer>(
        await post<DispatchAnswer>('dispatch-task-registrations', { ...request, objects, openedAt: pressed }),
        {
          DISPATCH_TASK_OPENED: good(opened),
          DISPATCH_TASK_ALREADY_OPEN: (body) =>
            sameTask({ ...request, objects }, body)
              ? good(opened)
              : over(`刚才那一次已经建成了：${body.objects?.length ?? 0} 件，${formatInstant(body.windowFrom ?? '')} 到 ${formatInstant(body.windowTo ?? '')} 送。后来改的没有存。要照改过的来，关掉这张，到「派送」里重新建一项，系统认新的那一项。`),
          INPUT_NOT_ACCEPTED: '没有建成：派送时间的头尾要对，货、地点和交付条件都要填。改好再建。',
          DISPATCH_TASK_UNDECIDED: again,
        },
        problems,
      );
    },
  };
}

const sameTask = (request: { objects: readonly string[]; place: string; windowFrom: string; windowTo: string; conditions: string }, body: DispatchAnswer): boolean =>
  body.place === request.place &&
  body.conditions === request.conditions &&
  Date.parse(body.windowFrom ?? '') === Date.parse(request.windowFrom) &&
  Date.parse(body.windowTo ?? '') === Date.parse(request.windowTo) &&
  body.objects?.length === request.objects.length &&
  request.objects.every((object) => body.objects!.includes(object));

/** 叫系统照现在的资料，把没建成的派送任务再建一次。 */
export async function reaskDispatches(nameOf: NameOf): Promise<Reading> {
  interface Asked {
    outcome: string;
    items: { object: string; outcome: string; missing?: string[] }[];
    remaining: number;
  }
  return read<Asked>(
    await post<Asked>('delivery-dispatch-reasks', { scope: 'ALL', limit: perRequest }),
    {
      PENDING_DELIVERY_DISPATCHES_REASKED: ({ items, remaining }) => {
        const formed = items.filter(({ outcome }) => outcome === 'DISPATCH_TASK_FORMED' || outcome === 'DISPATCH_TASK_ALREADY_FORMED').length;
        const short = items.filter(({ outcome }) => outcome === 'REQUIREMENT_MISSING');
        const rest = items.length - formed - short.length;
        if (!items.length) return good('没有等着系统建的。货交给派送的承运商以后还没有派送任务的，照派送单手工建。');
        return good(
          [
            formed ? `建成了 ${formed} 件` : '一件都没建成',
            ...(short.length ? [`${some(short.map(({ object }) => object), nameOf)} 还缺${missingText([...new Set(short.flatMap(({ missing }) => missing ?? []))])}`] : []),
            ...(rest ? [`${rest} 件这次没有结果`] : []),
            ...(remaining ? [`还有 ${remaining} 件没问到，再按一次`] : []),
          ].join('；') + '。',
        );
      },
      INPUT_NOT_ACCEPTED: over(incomplete),
      REASK_UNDECIDED: again,
    },
    problems,
  );
}

/** 签收单上签收的那几格；几件一起签收的共用。 */
export interface SignDraft {
  method: string;
  recipient: string;
  slip: string;
}
export const signIssues = (draft: SignDraft): Partial<Record<'method' | 'recipient' | 'slip', string>> => ({
  ...(draft.method.trim() ? {} : { method: '选怎么交的' }),
  ...(draft.recipient.trim() ? {} : { recipient: '填谁签收的' }),
  ...(draft.slip.trim() ? {} : { slip: '填签收单的编号' }),
});
export function signJob(attempt: string, object: string, draft: SignDraft, nameOf: NameOf, ready: () => boolean = () => true): ShipmentJob {
  const slip = draft.slip.trim();
  const request = { attempt, object, method: draft.method.trim(), recipient: draft.recipient.trim(), proof: slip, originalDocument: slip };
  return {
    key: `sign/${object}`,
    name: `${nameOf(object)} 的签收`,
    content: request,
    run: async () =>
      !ready()
        ? { done: false, text: '派送结果没登上，签收先没有登。' }
        : read(
            await post('delivery-manual-entries', request),
            {
              DELIVERY_REGISTERED: good('签收登好了。'),
              EXISTING_VERSION: good('签收已经登过了，没有再登一次。'),
              SOURCE_CONFLICT: over('这一次派送已经登过另一份签收。刷新看看。'),
              NOT_EFFECTIVE: over('这一次派送没有妥投，登不了签收。刷新看看。'),
              DELIVERY_RESULT_PENDING_CONFIRMATION: over('这一次派送的结果还说不准，先把结果定下来。'),
              DELIVERY_IS_REVOKED: over('这一次派送的签收撤销过。再派一次，在那一次上登。'),
              SOURCE_NOT_ACCEPTED: incomplete,
              DELIVERY_UNDECIDED: again,
            },
            problems,
          ),
  };
}

/** 一件货在这张签收单上是什么结果。 */
export interface ResultLine {
  outcome: AttemptOutcome;
  why: string;
}
export interface ResultDraft extends SignDraft {
  id: string;
  /** 谁去派的。 */
  by: string;
  at: string;
  lines: Readonly<Record<string, ResultLine>>;
}
export const delivered = (draft: ResultDraft, objects: readonly string[]) => objects.filter((object) => (draft.lines[object]?.outcome ?? 'DELIVERED') === 'DELIVERED');
export function resultIssues(draft: ResultDraft, objects: readonly string[]): { objects?: string; by?: string; method?: string; recipient?: string; slip?: string; lines: ReadonlySet<string> } {
  const { slip, method, recipient } = signIssues(draft);
  return {
    ...(objects.length ? {} : { objects: '至少勾一件' }),
    ...(draft.by ? {} : { by: '选是谁去派的' }),
    ...(slip ? { slip } : {}),
    ...(delivered(draft, objects).length ? { ...(method ? { method } : {}), ...(recipient ? { recipient } : {}) } : {}),
    lines: new Set(objects.filter((object) => draft.lines[object] && draft.lines[object].outcome !== 'DELIVERED' && !draft.lines[object].why.trim())),
  };
}
/** 一张签收单按下去以后记着的：哪项任务用哪个派送编号，哪几次登上了。没全成再按一次时，办成的那几件编号不能挪给别的货。 */
export interface ResultRun {
  attempts: Map<string, string>;
  landed: Set<string>;
}
export const resultRun = (): ResultRun => ({ attempts: new Map(), landed: new Set() });
/**
 * 一张签收单：同一项派送任务里的几件合成一次派送，登完结果，妥投的接着登签收。系统自己建的任务一件一项，一张单上几件就是几次派送。
 * 没登上的那一次，签收不送。
 */
export function resultJobs(goods: readonly DeliveryStandingRecord[], draft: ResultDraft, { attempts, landed }: ResultRun, nameOf: NameOf): ShipmentJob[] {
  const byTask = new Map<string, DeliveryStandingRecord[]>();
  for (const row of goods) if (row.task) byTask.set(row.task.task, [...(byTask.get(row.task.task) ?? []), row]);
  const jobs = [...byTask.values()].map((rows) => {
    const task = rows[0].task!;
    const attempt = attempts.get(task.task) ?? `ATT-${draft.id}-${attempts.size + 1}`;
    attempts.set(task.task, attempt);
    const slip = draft.slip.trim();
    const results = rows.map(({ object }) => {
      const { outcome, why } = draft.lines[object] ?? { outcome: 'DELIVERED' as const, why: '' };
      return { object, outcome, ...(outcome === 'DELIVERED' ? {} : { basis: why.trim() }) };
    });
    const request = { task: task.task, attempt, executedBy: draft.by, place: task.place, plannedFrom: task.windowFrom, plannedTo: task.windowTo, evidence: slip, originalDocument: slip };
    const record: ShipmentJob = {
      key: `attempt/${task.task}`,
      name: `${some(rows.map(({ object }) => object), nameOf)} 的派送结果`,
      content: { ...request, results, at: draft.at },
      run: async (pressed) => {
        const at = draft.at || pressed;
        const reading = read(
          await post('delivery-attempt-manual-entries', { ...request, arrivedAt: at, objects: results.map((result) => ({ ...result, occurredAt: at })) }),
          {
            ATTEMPT_RECORDED: good('派送结果登好了。'),
            EXISTING_RESULT: good('这一次派送已经登过了，没有再登一次。'),
            SOURCE_CONFLICT: over('这一次派送刚才已经登过，内容和现在的不一样。刷新看看登成了什么。'),
            DELIVERY_TASK_NOT_OPEN: over('这项派送任务已经结束了，或者没有这一项。先建派送任务。'),
            OBJECT_OUTSIDE_TASK: over('有货不在这项派送任务里。刷新看看。'),
            SOURCE_NOT_ACCEPTED: '没有登上：时间不能晚于现在；没妥投的要写原因。改好再登。',
            DELIVERY_ATTEMPT_UNDECIDED: again,
          },
          problems,
        );
        if (reading.done) landed.add(attempt);
        return reading;
      },
    };
    const signed = delivered(draft, rows.map(({ object }) => object)).map((object) => signJob(attempt, object, draft, nameOf, () => landed.has(attempt)));
    return { record, signed };
  });
  return jobs.flatMap(({ record, signed }) => [record, ...signed]);
}
/** 一张签收单办完说的那一句。 */
export function resultText(draft: ResultDraft, objects: readonly string[]): string {
  const ok = delivered(draft, objects).length;
  const failed = objects.length - ok;
  return `${[ok ? `${ok} 件妥投，签收也登了` : '', failed ? `${failed} 件没送到，要再派` : ''].filter(Boolean).join('；')}。`;
}

export interface SettleDraft extends ResultLine {
  source: string;
  at: string;
}
export function settleJob(row: DeliveryStandingRecord, draft: SettleDraft): ShipmentJob {
  const attempt = row.attempt!;
  const request = {
    attempt: attempt.attempt,
    object: row.object,
    outcome: draft.outcome,
    ...(draft.outcome === 'DELIVERED' ? {} : { basis: draft.why.trim() }),
    source: draft.source.trim(),
    occurredAt: draft.at || attempt.occurredAt,
  };
  return {
    key: `settle/${row.object}`,
    content: request,
    run: async (pressed) =>
      read(
        await post('delivery-attempt-result-confirmations', { ...request, correctedAt: pressed }),
        {
          RESULT_CORRECTED: good(draft.outcome === 'DELIVERED' ? '定下来了，妥投。接着登签收。' : '定下来了，没有送到。约好时间再派。'),
          EXISTING_CORRECTION: good('刚才已经这样定过了。'),
          SOURCE_CONFLICT: over(stale),
          RESULT_NOT_PENDING: over('这一次的结果已经定过了。刷新看看。'),
          SOURCE_NOT_ACCEPTED: '没有定成：时间不能晚于现在；没妥投的要写原因。改好再定。',
          CORRECTION_UNDECIDED: again,
        },
        problems,
      ),
  };
}

export interface RevokeDraft {
  reason: string;
  slip: string;
  at: string;
}
export function revokeJob(delivery: { object: string; attempt: string; version: string }, draft: RevokeDraft): ShipmentJob {
  const request = { object: delivery.object, attempt: delivery.attempt, version: delivery.version, reason: draft.reason.trim(), originalDocument: draft.slip.trim() };
  return {
    key: `revoke/${delivery.object}`,
    content: { ...request, at: draft.at },
    run: async (pressed) =>
      read(
        await post('delivery-revocations', { ...request, revokedAt: draft.at || pressed }),
        {
          DELIVERY_REVOKED: good('签收撤销了。客户那边看到的签收跟着撤下来，确认过的运费照规则冲回。'),
          ALREADY_REVOKED: good('这份签收已经撤销过了。'),
          DELIVERY_NOT_FOUND: over('找不到这份签收。刷新看看。'),
          DELIVERY_VERSION_MOVED: over('签收单刚改过。关掉重新打开，照新的来。'),
          REVOCATION_TIME_NOT_ACCEPTED: '没有撤销：时间不能早于签收，也不能晚于现在。',
          SOURCE_NOT_ACCEPTED: incomplete,
        },
        problems,
      ),
  };
}

// ── 运输段 ──

interface Generation {
  generation: number;
  withdrawn: boolean;
}
/** 一段：叫什么，照委托与自己运各自最近一代。两样各数各的代次：改成另一样时，带的是那一样自己取消过的那一代，从没定过就不带。 */
export interface CoveredSegment {
  segment: string;
  name: string;
  adoption?: Generation;
  own?: Generation;
}
const follow = (last?: Generation) => (last?.withdrawn ? { afterGeneration: last.generation } : {});
export function adoptJob(segment: CoveredSegment, commission: string, provider: string): ShipmentJob {
  const request = { segment: segment.segment, commission, provider, ...follow(segment.adoption) };
  return {
    key: `adopt/${segment.segment}`,
    name: segment.name,
    content: request,
    run: async () =>
      read(
        await post('segment-commission-adoptions', request),
        {
          COMMISSION_ADOPTED: good('定好了。货运完，系统照委托上的协议算供应商成本。'),
          EXISTING_ADOPTION: good('这一段已经是这样定的了。'),
          ADOPTION_CONFLICT: over(stale),
          SEGMENT_NOT_FOUND: over('没有这一段。刷新看看。'),
          COMMISSION_NOT_FOUND: '找不到这份委托。换一份。',
          COMMISSION_NOT_ADOPTABLE: '这份委托取消了。换一份。',
          COMMISSION_CANCELLED_AFTER_START: '这份委托在货开始运以后取消了。换一份。',
          PROVIDER_MISMATCH: '委托上的承运商和这一段的不是同一家。换一份委托。',
          SEGMENT_WITHOUT_EFFECTIVE_PARTICIPATION: over('这一段上的货都改判掉了，没有可以算的。'),
          SEGMENT_STARTED_BEFORE_COMMISSION: '货开始运比委托发出还早，两边至少有一个时间填错了。换一份委托，或者按实际发出的时间重新提交一份。',
          SEGMENT_SELF_PERFORMED: over('这一段刚定成本公司自己运。关掉重新打开。'),
          INPUT_NOT_ACCEPTED: over(stale),
          ADOPTION_UNDECIDED: again,
        },
        problems,
      ),
  };
}
export function ownJob(segment: CoveredSegment, basis: string): ShipmentJob {
  const request = { segment: segment.segment, basis: basis.trim(), ...follow(segment.own) };
  return {
    key: `own/${segment.segment}`,
    name: segment.name,
    content: request,
    run: async () =>
      read(
        await post('segment-self-performance-declarations', request),
        {
          SELF_PERFORMANCE_DECLARED: good('定好了，本公司自己运，不再等供应商成本。'),
          EXISTING_SELF_PERFORMANCE: good('这一段已经是这样定的了。'),
          SELF_PERFORMANCE_CONFLICT: over(stale),
          SEGMENT_NOT_FOUND: over('没有这一段。刷新看看。'),
          SEGMENT_COMMISSION_ADOPTED: over('这一段刚定成委托承运商运。关掉重新打开。'),
          SELF_PERFORMANCE_ALREADY_WITHDRAWN: over(stale),
          INPUT_NOT_ACCEPTED: incomplete,
          SELF_PERFORMANCE_UNDECIDED: again,
        },
        problems,
      ),
  };
}
/** 定错了的取消掉：委托与自营各有各的一口。 */
export function releaseJob(segment: string, cover: { commission: string; generation: number } | { own: true; generation: number }): ShipmentJob {
  const request = 'own' in cover ? { segment, generation: cover.generation } : { segment, generation: cover.generation, commission: cover.commission };
  return {
    key: `release/${segment}`,
    content: request,
    run: async () =>
      read(
        await post('own' in cover ? 'segment-self-performance-withdrawals' : 'segment-commission-adoption-withdrawals', request),
        {
          ADOPTION_WITHDRAWN: good('取消了。这一段回到没定谁来运，重新定一次。'),
          SELF_PERFORMANCE_WITHDRAWN: good('取消了。这一段回到没定谁来运，重新定一次。'),
          EXISTING_WITHDRAWAL: good('刚才已经取消过了。'),
          EXISTING_SELF_PERFORMANCE_WITHDRAWAL: good('刚才已经取消过了。'),
          ADOPTION_NOT_FOUND: over(stale),
          SELF_PERFORMANCE_NOT_FOUND: over(stale),
          GENERATION_NOT_CURRENT: over(stale),
          ADOPTION_MISMATCH: over(stale),
          OCCURRENCES_FORMED: over('照这份委托已经算出供应商成本了，取消不了。先到委托里把那几笔成本作废，再来取消。'),
          INPUT_NOT_ACCEPTED: over(stale),
          WITHDRAWAL_UNDECIDED: again,
          SELF_PERFORMANCE_WITHDRAWAL_UNDECIDED: again,
        },
        problems,
      ),
  };
}
export function closeJob(segment: string, at: string): ShipmentJob {
  return {
    key: `close/${segment}`,
    name: segment,
    content: { segment, at },
    run: async (pressed) =>
      read(
        await post('segment-closures', { segment, closedAt: at || pressed }),
        {
          SEGMENT_CLOSED: good('关了。'),
          SEGMENT_ALREADY_CLOSED: good('这一段已经关了。'),
          SEGMENT_STILL_ACTIVE: over('刚又有货上来，关不了。刷新看看。'),
          SEGMENT_NOT_FOUND: over('没有这一段。刷新看看。'),
          INPUT_NOT_ACCEPTED: '没有关成：时间不能早于货离开的时间，也不能晚于现在。',
          SEGMENT_CLOSE_UNDECIDED: again,
        },
        problems,
      ),
  };
}
export function stopJob(segment: string, object: string, basis: string, at: string, nameOf: NameOf): ShipmentJob {
  const request = { segment, object, basis: basis.trim() };
  return {
    key: `stop/${object}`,
    name: nameOf(object),
    content: { ...request, at },
    run: async (pressed) =>
      read(
        await post('participation-terminations', { ...request, endedAt: at || pressed }),
        {
          PARTICIPATION_ENDED: good('记下了，不再算在这一段上。'),
          PARTICIPATION_ALREADY_ENDED: good('这件货已经离开这一段了。'),
          OBJECT_NOT_IN_SEGMENT: over('这件货没上过这一段。刷新看看。'),
          NO_ACTIVE_PARTICIPATION: over('这件货已经不在这一段上了。刷新看看。'),
          PARTICIPATION_END_NOT_WIRED: over('这一步系统还没接上，请告诉管系统的同事。'),
          SEGMENT_NOT_FOUND: over('没有这一段。刷新看看。'),
          CONTROL_FACT_NOT_FOUND: '找不到你写的那份决定。核对编号再按。',
          INPUT_NOT_ACCEPTED: '没有记下：时间不能早于货上这一段的时间，也不能晚于现在。',
          PARTICIPATION_END_UNDECIDED: again,
        },
        problems,
      ),
  };
}

// ── 委托 ──

export interface CommissionDraft {
  id: string;
  provider: string;
  /** 哪份协议的哪一版。 */
  agreement: string;
  numbers: string;
  role: string;
  conditions: string;
  liability: string;
  at: string;
}
/** 协议与版本合成一格选：分两格拼得出册上没有的组合。 */
export const agreementValue = (object: string, version: string) => `${object}@${version}`;
export function agreementOf(value: string): { object: string; version: string } {
  const at = value.lastIndexOf('@');
  return { object: value.slice(0, at), version: value.slice(at + 1) };
}
const agreementRefusals = {
  AGREEMENT_NOT_REGISTERED: '系统里没有协议的这一版。换一版。',
  AGREEMENT_NOT_EFFECTIVE: '那时候协议这一版还没生效，或者过期了。换一版，或者改时间。',
  AGREEMENT_TERMINATED: '协议这一版已经终止了。换一版。',
  PROVIDER_MISMATCH: '协议上的供应商不是这一家。换一份协议。',
};
export function commissionIssues(draft: CommissionDraft): Partial<Record<'provider' | 'agreement' | 'numbers' | 'role' | 'conditions' | 'liability', string>> {
  return {
    ...(draft.provider ? {} : { provider: '选委托给哪一家' }),
    ...(draft.agreement ? {} : { agreement: '选照哪份协议' }),
    ...(goodsLinesOf(draft.numbers).length ? {} : { numbers: '填委托它运的货' }),
    ...(draft.role.trim() ? {} : { role: '选它做什么' }),
    ...(draft.conditions.trim() ? {} : { conditions: '填运输条件' }),
    ...(draft.liability.trim() ? {} : { liability: '填货损怎么赔' }),
  };
}
export function commissionJob(draft: CommissionDraft, readers: GoodsNumberReaders): ShipmentJob {
  const { object, version } = agreementOf(draft.agreement);
  const request = { commission: `TC-${draft.id}`, provider: draft.provider, agreement: object, agreementVersion: version, conditions: draft.conditions.trim(), role: draft.role.trim(), responsibility: draft.liability.trim() };
  const numbers = goodsLinesOf(draft.numbers);
  return {
    key: `commission/${draft.id}`,
    content: { ...request, numbers, at: draft.at },
    run: async (pressed) => {
      const goods = await goodsOf(numbers, readers);
      if ('text' in goods) return goods;
      return read(
        await post('transport-commission-submissions', { ...request, members: goods.objects, submittedAt: draft.at || pressed }),
        {
          COMMISSION_SUBMITTED: good(`委托登好了，${goods.objects.length} 件。货交给它以后，把那一段定成照这份委托运。`),
          EXISTING_COMMISSION: good('这份委托已经登过了，没有再登一次。'),
          COMMISSION_CONFLICT: over('这份委托刚才已经登过，内容和现在的不一样。到「委托」里看看登成了什么。'),
          ...agreementRefusals,
          INPUT_NOT_ACCEPTED: incomplete,
          COMMISSION_UNDECIDED: again,
        },
        problems,
      );
    },
  };
}
export interface RevisionDraft {
  id: string;
  agreement: string;
  /** 从什么时候起照新的一版算；空着就从现在起。 */
  from: string;
  /** 凭哪份审批单或者邮件；没有的照这一次的编号记。 */
  slip: string;
}
const decisionOf = (slip: string, id: string) => slip.trim() || `DEC-${id}`;
export function reviseJob(commission: string, draft: RevisionDraft): ShipmentJob {
  const { object, version } = agreementOf(draft.agreement);
  const request = { commission, successorAgreementObject: object, successorAgreementVersion: version, basis: decisionOf(draft.slip, draft.id) };
  return {
    key: `revise/${commission}`,
    content: { ...request, from: draft.from },
    run: async (pressed) =>
      read(
        await post('transport-commission-agreement-revisions', { ...request, appliesFrom: draft.from || pressed }),
        {
          COMMISSION_AGREEMENT_REVISED: good('换好了。从那时候起照新的一版算，没算出来的成本系统会再算一次；已经算出来的不动。'),
          EXISTING_REVISION: good('刚才已经这样换过了。'),
          REVISION_CONFLICT: over(stale),
          COMMISSION_NOT_FOUND: over('没有这份委托。刷新看看。'),
          AGREEMENT_OBJECT_MISMATCH: '只能换到同一份协议的另一版。换别的协议要另外提交一份委托。',
          APPLIES_BEFORE_SUBMISSION: '不能早于委托发出的时间。',
          ...agreementRefusals,
          INPUT_NOT_ACCEPTED: incomplete,
          REVISION_UNDECIDED: again,
        },
        problems,
      ),
  };
}
/** 算错了的一笔成本作废；原来那一笔照样留着。 */
export function voidCostJob(head: { occurrence: string; version: string }, slip: string, id: string): ShipmentJob {
  const request = { occurrence: head.occurrence, version: head.version, basis: decisionOf(slip, id) };
  return {
    key: `void/${head.occurrence}`,
    content: request,
    run: async () =>
      read(
        await post('charge-occurrence-invalidations', request),
        {
          OCCURRENCE_INVALIDATED: good('作废了，结算那边跟着冲掉。要照现在的协议重算的，再按「重算」。'),
          EXISTING_INVALIDATION: good('刚才已经作废过了。'),
          OCCURRENCE_ALREADY_INVALIDATED: good('这一笔已经作废了。'),
          OCCURRENCE_NOT_FOUND: over('没有这一笔。刷新看看。'),
          VERSION_NOT_CURRENT: over(stale),
          INPUT_NOT_ACCEPTED: over(stale),
          INVALIDATION_UNDECIDED: again,
        },
        problems,
      ),
  };
}
const recostRefusals: Readonly<Record<string, string>> = {
  MEMBERS_ALREADY_COVERED: '这几件货已经算在另一笔成本里了。先把那一笔作废。',
  SCOPE_ALREADY_CHARGED: '这一段已经整段算过一笔了。先把那一笔作废。',
  OBJECT_NOT_PARTICIPATING: '有的货不在这一段上了。',
  PARTICIPATION_NOT_ENDED: '货还没运完，运完再算。',
  OBJECT_NOT_IN_COMMISSION: '有的货不在委托上。',
  PROCUREMENT_CONTEXT_MISSING: '这一段还没定照哪份委托运。',
  PROCUREMENT_CONTEXT_CONFLICT: '和这一段用的委托对不上。',
};
/** 作废以后照同一段货再算一次：系统不会自己把作废的长回来。 */
export function recostJob(segment: string, head: { occurrence: string; objects: readonly string[]; journey: string }): ShipmentJob {
  const request = { reason: 'ACTUAL_FULFILLMENT', segment, objects: head.objects, journey: head.journey };
  const why = (body: { detail?: string }) => over(recostRefusals[body.detail ?? ''] ?? '没有算成：这一段的记录对不上，请告诉管系统的同事。');
  return {
    key: `recost/${head.occurrence}`,
    content: request,
    run: async () =>
      read<{ outcome: string; detail?: string }>(
        await post('charge-occurrence-registrations', request),
        {
          REGISTERED: good('重算好了，结算那边会记上新的一笔。'),
          EXISTING: good('刚才已经重算过了。'),
          CONFLICT: why,
          NOT_APPLICABLE: over('这一段没有供应商成本，不用算。'),
          NOT_CHARGED: over('协议写明运完不收费，不用算。'),
          NOT_CONFIGURED: over(`${uncostedWhy('NOT_CONFIGURED')}。先给委托换一版协议。`),
          AGREEMENT_NOT_REGISTERED: over('系统里没有委托用的那一版协议。先给委托换一版协议。'),
          AGREEMENT_NOT_EFFECTIVE: over(`${uncostedWhy('AGREEMENT_NOT_EFFECTIVE')}。先给委托换一版协议。`),
          AGREEMENT_TERMINATED: over(`${uncostedWhy('AGREEMENT_TERMINATED')}。先给委托换一版协议。`),
          PROVIDER_MISMATCH: over('协议上的供应商和委托的不是同一家。'),
          INPUT_NOT_ACCEPTED: why,
          UNDECIDED: again,
        },
        problems,
      ),
  };
}

// ── 订舱 ──

export interface AnswerDraft {
  id: string;
  outcome: string;
  quantity: string;
  why: string;
  at: string;
  slip: string;
}
export function answerIssues(draft: AnswerDraft): Partial<Record<'outcome' | 'quantity' | 'why' | 'slip', string>> {
  return {
    ...(draft.outcome ? {} : { outcome: '选承运商怎么答的' }),
    ...(draft.outcome === 'ACCEPTED' && !/^[1-9]\d*$/.test(draft.quantity.trim()) ? { quantity: '填订到多少，要是大于零的整数' } : {}),
    ...(draft.outcome && draft.outcome !== 'ACCEPTED' && !draft.why.trim() ? { why: '写一句承运商怎么说的' } : {}),
    ...(draft.slip.trim() ? {} : { slip: '填凭哪封邮件或者哪次通话' }),
  };
}
export function answerJob(booking: string, draft: AnswerDraft): ShipmentJob {
  // 先候补、后来又订到了是两份答复：换了答法就换一个编号，同一份断了再按还是同一个。
  const request = { booking, answer: `BKA-${draft.id}-${draft.outcome}`, outcome: draft.outcome, ...(draft.outcome === 'ACCEPTED' ? { quantity: Number(draft.quantity) } : { basis: draft.why.trim() }), original: draft.slip.trim() };
  return {
    key: `answer/${booking}`,
    content: { ...request, at: draft.at },
    run: async (pressed) =>
      read(
        await post('booking-answer-manual-entries', { ...request, decidedAt: draft.at || pressed }),
        {
          BOOKING_ANSWERED: good('承运商的答复记下了。'),
          EXISTING_ANSWER: good('这份答复已经记过了。'),
          ANSWER_CONFLICT: over('这个订舱已经有定论了，没有改。刷新看看。'),
          BOOKING_NOT_FOUND: over('没有这个订舱。刷新看看。'),
          INPUT_NOT_ACCEPTED: '没有记下：时间不能早于订舱，也不能晚于现在；订到的数量不能超过订的。改好再登。',
          COMMISSION_UNDECIDED: again,
        },
        problems,
      ),
  };
}
export const goodsText = (objects: readonly string[]) => objects.map(parcelNoOf).join('\n');
