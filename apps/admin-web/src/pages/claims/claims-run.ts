// 索赔与追偿页那几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。各口认自己那一种授予、各自留痕。

import type { ApiResult } from '../catalogue-api';
import { decideClaimCompensation, type CompensationDecisionPayload } from '../settlement/claim-compensation-api';
import { compensationAnswerText, compensationDecided, decidedAmountText, latestDecision } from '../settlement/claim-compensation-words';
import { decideRecoveryAmount, type RecoveryAmountPayload } from '../settlement/recovery-amount-api';
import { latestAmount, recoveryAmountAnswerText, recoveryAmountDecided } from '../settlement/recovery-amount-words';
import { good, unread, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import {
  concludeClaim,
  describeClaim,
  extendClaimSupplement,
  receiveClaimMaterial,
  recordClaimOnBehalf,
  reviewClaim,
  revokeClaimMaterial,
  ruleClaim,
  screenClaim,
  withdrawClaim,
  type ClaimDecisionResponseBody,
  type ClaimEntryDraft,
  type ClaimHandlingRecord,
  type ClaimHandlingResponseBody,
  type ClaimReceiptResponseBody,
  type ClaimReference,
} from '../visibility/claim-api';
import { claimDecisionText, claimMoved, claimReceiptText, needsSupplementDeadline } from '../visibility/claim-handling';
import {
  closeRecovery,
  describeRecovery,
  openRecovery,
  recordRecoveryAction,
  recordRecoveryResponse,
  setRecoveryDeadline,
  type RecoveryDecisionResponseBody,
  type RecoveryDescriptionRecord,
  type RecoveryOpeningDraft,
  type RecoveryStepReference,
} from '../visibility/recovery-api';
import { recoveryAlreadyOpen, recoveryDecisionText, recoveryRecorded } from '../visibility/recovery-handling';

/** 送出去没等到答复的那几笔，跟着表单走：再按一次撞上册上已有的，认得出是自己那一笔。 */
export type Lost = Set<string>;
async function put<Body>(id: unknown, lost: Lost, send: () => Promise<ApiResult<Body>>, read: (body: Body, again: boolean) => Reading): Promise<Reading & { body?: Body }> {
  const key = JSON.stringify(id);
  const found = await send();
  if (found.kind !== 'outcome') {
    // 没登录、没授予、被拒的都知道没记上；只有断了、没答上来的说不准。
    if (found.kind === 'noAnswer' || found.kind === 'transport') lost.add(key);
    return unread(found);
  }
  return { ...read(found.body, lost.has(key)), body: found.body };
}
/** 办成了的那一句进浮条，句末不带句号。 */
const done = (text: string): Reading => good(text.replace(/。$/, ''));

// ── 索赔 ──

/** 早就有了定论的几种，再按一次也不会变。 */
const settledBefore: readonly string[] = ['SCREEN_ALREADY_RECORDED', 'CONCLUSION_ALREADY_RECORDED', 'CLAIM_ALREADY_WITHDRAWN', 'RULING_NOT_APPLICABLE'];
function readClaim(body: ClaimDecisionResponseBody): Reading {
  const text = claimDecisionText(body);
  if (claimMoved(body.outcome) || body.outcome === 'CLAIM_EXISTING_RESULT') return done(text);
  return { done: false, over: settledBefore.includes(body.outcome) || undefined, text };
}
type Handling = ClaimHandlingResponseBody;
const recordedIn = (now: Handling, action: string, note: string, more: (record: ClaimHandlingRecord) => boolean = () => true) =>
  !!now.records?.some((record) => record.action === action && record.note?.trim() === note.trim() && more(record));
/**
 * 索赔的一步。上一次没等到答复的，先看索赔上有没有自己送的那一笔：有就是办好了，`mine` 交出那一句；没有再送。
 * 期间别人办过的照服务端答的说，不当成自己的。
 */
async function claimStep(id: unknown, claim: ClaimReference, lost: Lost, send: () => Promise<ApiResult<ClaimDecisionResponseBody>>, mine: (now: Handling) => string | undefined, read = readClaim): Promise<Reading & { body?: ClaimDecisionResponseBody; now?: Handling }> {
  if (lost.has(JSON.stringify(id))) {
    const now = await describeClaim(claim);
    if (now.kind !== 'outcome') return unread(now);
    const said = mine(now.body);
    if (said) return { ...good(said), now: now.body };
  }
  return put(id, lost, send, read);
}
// 判断会因为后来又冒出同类的索赔而失效：还在等人裁这一样的，记录里那一笔是以前的。
const judged = (now: Handling, { ruling, reason }: { ruling: string; reason: string }) =>
  recordedIn(now, 'DIMENSION_RULED', reason, (record) => record.ruling === ruling) && !now.checks?.some(({ rulings }) => rulings?.includes(ruling));
const itLanded = '刚才那次没有等到答复，其实已经记上了，详情看办理记录';
const screenedText = (screen: string) => claimDecisionText({ outcome: 'CLAIM_SCREENED', screen }).replace(/。$/, '');

export interface EntryTrail {
  /** 登上的几项，照登的先后。 */
  recorded: ClaimReference[];
}
export const entryJobs = (drafts: readonly ClaimEntryDraft[], nameOf: (parcel: string) => string, lost: Lost, trail: EntryTrail): ShipmentJob[] =>
  drafts.map((draft) => ({
    key: draft.parcel,
    name: nameOf(draft.parcel),
    content: draft,
    run: async () => {
      const found = await put(['entry', draft], lost, () => recordClaimOnBehalf(draft), readClaim);
      const { batch, item } = found.body ?? {};
      if (found.done && batch && item) trail.recorded.push({ batch, item });
      return found;
    },
  }));

export interface ScreenInput {
  /** 系统核不了、由人裁的几件。 */
  rulings: readonly { ruling: string; reason: string }[];
  /** 过了补充期限、再宽限几天的。 */
  extend?: { deadline: string; reason: string };
  /** 材料不齐、规则又算不出补充期限时，由人给的截止时间。 */
  supplementBy?: string;
  /** 这个人能不能按「核资格」；只管裁定的人裁完就停，系统当场重核一遍。 */
  screens: boolean;
}
export interface ScreenTrail {
  /** 裁过了的：断在半路再按一次，不重裁。 */
  ruled: Set<string>;
}
const extendStep = (claim: ClaimReference, deadline: string, reason: string, lost: Lost) =>
  claimStep(['extend', claim, deadline, reason], claim, lost, () => extendClaimSupplement(claim, deadline, reason), ({ claim: now }) => (now?.supplementDeadline && sameTime(now.supplementDeadline, deadline) ? '补充期限已经延到这一天' : undefined));
/** 裁完再核：裁一件系统当场重核一遍，核出结果的就到此为止。`onDeadline` 是核到这里才知道要人给补充期限。 */
export const screenJob = (claim: ClaimReference, input: ScreenInput, { lost, trail, onDeadline }: { lost: Lost; trail: ScreenTrail; onDeadline: () => void }): ShipmentJob => ({
  key: 'screen',
  content: input,
  run: async () => {
    let said: Reading | undefined;
    for (const ruling of input.rulings) {
      const id = JSON.stringify(ruling);
      if (trail.ruled.has(id)) continue;
      const found = await claimStep(['rule', claim, ruling], claim, lost, () => ruleClaim(claim, ruling.ruling, ruling.reason), (now) => (judged(now, ruling) ? '判断已记下' : undefined));
      if (!found.done) return found;
      trail.ruled.add(id);
      said = found;
      const screen = found.now?.claim?.screen;
      if (screen) return good(screenedText(screen));
      const screened = found.body?.screening?.outcome;
      if (screened === 'CLAIM_SCREENED' || screened === 'CLAIM_AWAITING_SUPPLEMENT') return found;
    }
    if (input.extend) {
      return extendStep(claim, input.extend.deadline, input.extend.reason, lost);
    }
    // 判断记下了、资格还没核出结果的，接下来是别人的事：不照搬服务端那句「请给一个截止时间」。
    if (!input.screens) return { done: !!said, text: `${said ? '判断已记下。' : ''}接下来由有「核资格」授予的同事办` };
    return claimStep(['screen', claim, input.supplementBy], claim, lost, () => screenClaim(claim, input.supplementBy), ({ claim: now }) => (now?.screen && now.screen !== 'AWAITING_SUPPLEMENT' ? screenedText(now.screen) : undefined), (body) => {
      if (needsSupplementDeadline(body)) onDeadline();
      const read = readClaim(body);
      return said && !read.done ? { ...read, text: `你的判断记下了。${read.text}` } : read;
    });
  },
});
/** 五件事都过了的几项一起受理。 */
export const acceptJobs = (claims: readonly { ref: ClaimReference; key: string; name: string }[], lost: Lost): ShipmentJob[] =>
  claims.map(({ ref, key, name }) => ({ key, name, content: ['accept', ref], run: () => claimStep(['screen', ref], ref, lost, () => screenClaim(ref), ({ claim }) => (claim?.screen === 'ELIGIBLE' ? screenedText(claim.screen) : undefined)) }));
export const extendJob = (claim: ClaimReference, deadline: string, reason: string, lost: Lost): ShipmentJob => ({ key: 'extend', content: { deadline, reason }, run: () => extendStep(claim, deadline, reason, lost) });

export interface ConclusionInput {
  conclusion: string;
  basis: string;
}
/** 结论记下了、没转给账务的不算办完：同一个结论再送一次就是重新转，原来的结论与记录都不变。 */
const handingOff = (id: unknown) => JSON.stringify(['handoff', id]);
function readHandoff(id: unknown, body: ClaimDecisionResponseBody, own: boolean, lost: Lost): Reading {
  if (!body.handoffPending) return own && body.outcome === 'CONCLUSION_ALREADY_RECORDED' ? good('责任结论记下了，也转给账务了') : readClaim(body);
  // 册上是别人的结论：转没转成不是这张表单的事。
  if (!own && body.outcome === 'CONCLUSION_ALREADY_RECORDED') return readClaim(body);
  lost.add(handingOff(id));
  return { done: false, text: '责任结论记下了，还没有转给账务。再按一次，重新转。' };
}
const concluded = (now: Handling, action: string, { conclusion, basis }: ConclusionInput) => recordedIn(now, action, basis, (record) => record.conclusion === conclusion);
/** `reviewBy` 在规则算不出复核期限时由人给。 */
export const concludeJobs = (claims: readonly { ref: ClaimReference; key: string; name: string; reviewBy?: string }[], input: ConclusionInput, lost: Lost): ShipmentJob[] =>
  claims.map(({ ref, key, name, reviewBy }) => {
    const id = ['conclude', ref, input.conclusion, input.basis, reviewBy];
    let own = false;
    return {
      key,
      name,
      content: id,
      run: () => {
        own ||= lost.has(handingOff(id));
        // 记上了也还要再送：转没转给账务只有再送一次才知道。
        const mine = (now: Handling) => ((own = concluded(now, 'LIABILITY_CONCLUDED', input)), undefined);
        return claimStep(id, ref, lost, () => concludeClaim(ref, input.conclusion, input.basis, reviewBy), mine, (body) => readHandoff(id, body, own, lost));
      },
    };
  });
/** 复核再送一次只会多记一笔「维持」，不会重新转：记上了的不再送，没转成的改走认定那一口去转。 */
export const reviewJob = (ref: ClaimReference, input: ConclusionInput, lost: Lost): ShipmentJob => {
  const id = ['review', ref, input.conclusion, input.basis];
  const mine = (now: Handling) => (now.claim?.conclusion === input.conclusion && concluded(now, 'LIABILITY_REVIEWED', input) ? itLanded : undefined);
  return { key: 'review', content: id, run: () => (lost.has(handingOff(id)) ? put(id, lost, () => concludeClaim(ref, input.conclusion, input.basis), (body) => readHandoff(id, body, true, lost)) : claimStep(id, ref, lost, () => reviewClaim(ref, input.conclusion, input.basis), mine, (body) => readHandoff(id, body, false, lost))) };
};
export const withdrawJob = (ref: ClaimReference, original: string, lost: Lost): ShipmentJob => ({ key: 'withdraw', content: original, run: () => claimStep(['withdraw', ref, original], ref, lost, () => withdrawClaim(ref, original), (now) => (recordedIn(now, 'WITHDRAWN_ON_BEHALF', original) ? itLanded : undefined)) });

const readReceipt = (body: ClaimReceiptResponseBody): Reading => (body.outcome === 'REFUSED' ? { done: false, text: claimReceiptText(body) } : done(claimReceiptText(body)));
export const receiptJobs = (ref: ClaimReference, materials: readonly { material: string; name: string }[], receivedAt: string, lost: Lost): ShipmentJob[] =>
  materials.map(({ material, name }) => ({ key: material, name, content: receivedAt, run: (at) => put(['receive', ref, material], lost, () => receiveClaimMaterial(ref, material, receivedAt || at), readReceipt) }));
/** 收到的时刻原样带回去：撤销靠它指认是哪一笔。 */
export const revokeJob = (ref: ClaimReference, material: string, receivedAt: string, lost: Lost): ShipmentJob => ({ key: 'revoke', content: [material, receivedAt], run: (at) => put(['revoke', ref, material], lost, () => revokeClaimMaterial(ref, material, receivedAt, at), readReceipt) });

// ── 赔付 ──

/** 钱在结算那边定，这边要收到消息才翻到下一步：每隔这么久看一眼，看几次就算了，人可以自己刷新。 */
const lookEvery = 1_000;
const looks = 8;
export type Pause = (ms: number) => Promise<void>;
const sleep: Pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(there: () => Promise<boolean>, pause: Pause): Promise<void> {
  for (let look = 0; look < looks; look += 1) {
    if (await there()) return;
    await pause(lookEvery);
  }
}

export interface CompensationInput {
  key: string;
  name: string;
  payload: CompensationDecisionPayload;
}
/** 索赔那一侧知道了没有：不再停在待核定，记着的就是这次的数。 */
async function claimKnows({ payload }: CompensationInput): Promise<boolean> {
  const answer = await describeClaim({ batch: payload.claimBatch, item: payload.claimItem });
  const claim = answer.kind === 'outcome' ? answer.body.claim : undefined;
  return !!claim && claim.stage !== 'AWAITING_COMPENSATION' && claim.compensation?.amountMinor === (BigInt(payload.goodsMinor) + BigInt(payload.freightMinor)).toString();
}
export const compensationJobs = (inputs: readonly CompensationInput[], lost: Lost, pause: Pause = sleep): ShipmentJob[] => {
  const decided: CompensationInput[] = [];
  return inputs.map((input, at) => ({
    key: input.key,
    name: input.name,
    content: input.payload,
    run: async () => {
      const { payload } = input;
      const found = await put(['compensate', payload], lost, () => decideClaimCompensation(payload), (body, again) => {
        const latest = latestDecision(body.standing?.decisions ?? []);
        const mine = again && latest?.conclusionVersion === payload.conclusionVersion && latest.goodsMinor === payload.goodsMinor && latest.freightMinor === payload.freightMinor && latest.method === payload.method;
        if (body.outcome !== compensationDecided && !mine) return { done: false, text: compensationAnswerText(body) };
        return good(latest ? decidedAmountText(latest) : '核定了');
      });
      if (found.done) decided.push(input);
      // 几项一起核定的，办到最后一项再等：不一项一项地拖。
      if (at === inputs.length - 1) for (const each of decided) await until(() => claimKnows(each), pause);
      return found;
    },
  }));
};

// ── 追偿 ──

export interface MatterStep {
  matter: RecoveryDescriptionRecord;
  name: string;
}
const stepOf = ({ matterId, revision }: RecoveryDescriptionRecord): RecoveryStepReference => ({ matter: matterId, revision });
const same = (left: string | undefined, right: string) => (left ?? '') === right;
const sameTime = (left: string, right: string) => Date.parse(left) === Date.parse(right);
const last = <Item>(items: readonly Item[]): Item | undefined => items[items.length - 1];
/** `mine` 看册上最后那一笔是不是这次送的：没等到答复的那一次其实记上了，再送就会撞上「有人办过」。 */
const recoveryJob = ({ matter, name }: MatterStep, lost: Lost, { content, said, send, mine }: { content: unknown; said: string; send: (step: RecoveryStepReference, at: string) => Promise<ApiResult<RecoveryDecisionResponseBody>>; mine: (now: RecoveryDescriptionRecord, at: string) => boolean }): ShipmentJob => ({
  key: matter.matterId,
  name,
  content,
  run: (at) =>
    put([matter.matterId, content], lost, () => send(stepOf(matter), at), (body, again) =>
      body.outcome === recoveryRecorded || (again && body.matter && mine(body.matter, at)) ? good(said) : { done: false, text: recoveryDecisionText(body, said) },
    ),
});

export interface SubmissionInput {
  kind: string;
  sent: boolean;
  channel: string;
  content: string;
  reference: string;
  /** 空着就是按下去那一刻，下同。 */
  occurredAt: string;
}
export const submissionJobs = (steps: readonly MatterStep[], { kind, sent, occurredAt, ...input }: SubmissionInput, said: string, lost: Lost): ShipmentJob[] => {
  const action = { kind, attempt: 0, milestone: sent ? 'SUBMITTED' : 'SUBMISSION_FAILED', channel: input.channel.trim(), content: input.content.trim(), reference: input.reference.trim() };
  return steps.map((step) =>
    recoveryJob(step, lost, {
      content: { ...action, occurredAt },
      said,
      send: (ref, at) => recordRecoveryAction(ref, { ...action, occurredAt: occurredAt || at }),
      mine: ({ actions }, at) => {
        const latest = last(actions);
        return !!latest && latest.kind === kind && latest.milestone === action.milestone && same(latest.channel, action.channel) && same(latest.content, action.content) && same(latest.reference, action.reference) && sameTime(latest.occurredAt, occurredAt || at);
      },
    }),
  );
};
export const followUpJob = (step: MatterStep, { occurredAt, ...input }: { kind: string; attempt: number; milestone: string; reference: string; occurredAt: string }, said: string, lost: Lost): ShipmentJob => {
  const action = { ...input, reference: input.reference.trim(), channel: '', content: '' };
  return recoveryJob(step, lost, {
    content: { ...action, occurredAt },
    said,
    send: (ref, at) => recordRecoveryAction(ref, { ...action, occurredAt: occurredAt || at }),
    mine: ({ actions }) => actions.some(({ kind, attempt, milestone }) => kind === action.kind && attempt === action.attempt && milestone === action.milestone),
  });
};
export interface AnswerInput {
  answer: string;
  reference: string;
  note: string;
  acceptedMinor: string;
  replyBy: string;
  respondedAt: string;
}
export const answerJob = (step: MatterStep, { respondedAt, ...input }: AnswerInput, said: string, lost: Lost): ShipmentJob => {
  const response = { ...input, reference: input.reference.trim(), note: input.note.trim() };
  return recoveryJob(step, lost, {
    content: { ...response, respondedAt },
    said,
    send: (ref, at) => recordRecoveryResponse(ref, { ...response, respondedAt: respondedAt || at }),
    mine: ({ responses }, at) => {
      const latest = last(responses);
      return !!latest && latest.answer === response.answer && latest.reference === response.reference && sameTime(latest.respondedAt, respondedAt || at);
    },
  });
};
export const deadlineJob = (step: MatterStep, deadline: { kind: string; source: 'ENTERED' | 'EXTENDED'; at: string; metBy: string; basis: string }, said: string, lost: Lost): ShipmentJob =>
  recoveryJob(step, lost, {
    content: deadline,
    said,
    send: (ref) => setRecoveryDeadline(ref, deadline),
    mine: ({ deadlines }) => {
      const latest = last(deadlines);
      return !!latest && latest.kind === deadline.kind && latest.source === deadline.source && sameTime(latest.at, deadline.at);
    },
  });
/** 照协议记下几步的期限：一步接一步，后一步用前一步答回来的次序。断在半路再按一次，记过的不重记。 */
export const agreedDeadlinesJob = ({ matter, name }: MatterStep, kinds: readonly string[], said: string): ShipmentJob => {
  let now = matter;
  const set = new Set<string>();
  const versions = ({ deadlines }: RecoveryDescriptionRecord, kind: string) => deadlines.filter((each) => each.kind === kind && each.source === 'AGREEMENT').length;
  return {
    key: matter.matterId,
    name,
    content: ['agreed', kinds],
    run: async () => {
      for (const kind of kinds) {
        if (set.has(kind)) continue;
        const found = await setRecoveryDeadline(stepOf(now), { kind, source: 'AGREEMENT', at: '', metBy: '', basis: '' });
        if (found.kind !== 'outcome') return unread(found);
        const before = now;
        now = found.body.matter ?? now;
        if (found.body.outcome !== recoveryRecorded && versions(now, kind) <= versions(before, kind)) return { done: false, text: recoveryDecisionText(found.body, said) };
        set.add(kind);
      }
      return good(said);
    },
  };
};
export const closeJobs = (steps: readonly MatterStep[], reason: string, lost: Lost): ShipmentJob[] => steps.map((step) => recoveryJob(step, lost, { content: ['close', reason], said: '结束了', send: (ref) => closeRecovery(ref, reason), mine: ({ closure }) => closure?.reason === reason }));

/** 立上的、或者早就在追的那一项。 */
export interface Opened {
  matter?: RecoveryDescriptionRecord;
}
export const openingJob = (draft: RecoveryOpeningDraft, lost: Lost, opened: Opened): ShipmentJob => ({
  key: 'open',
  content: draft,
  run: () =>
    put(['open', draft], lost, () => openRecovery(draft), (body, again) => {
      if (body.matter) opened.matter = body.matter;
      if (body.outcome === recoveryRecorded || (again && body.outcome === recoveryAlreadyOpen)) return good('接着核定该要多少、向对方提出索赔');
      return { done: false, over: body.outcome === recoveryAlreadyOpen, text: recoveryDecisionText(body, '') };
    }),
});

export const recoveryAmountJob = (payload: RecoveryAmountPayload, lost: Lost, pause: Pause = sleep): ShipmentJob => ({
  key: 'value',
  content: payload,
  run: async () => {
    let sequence = 0;
    const found = await put(['value', payload], lost, () => decideRecoveryAmount(payload), (body, again) => {
      const latest = latestAmount(body.standing?.decisions ?? []);
      const mine = again && latest?.goodsMinor === payload.goodsMinor && latest.freightMinor === payload.freightMinor && latest.currency === payload.currency;
      if (body.outcome !== recoveryAmountDecided && !mine) return { done: false, text: recoveryAmountAnswerText(body) };
      sequence = latest?.sequence ?? 0;
      return done(recoveryAmountAnswerText({ ...body, outcome: recoveryAmountDecided }));
    });
    if (found.done) {
      await until(async () => {
        const answer = await describeRecovery(payload.matter);
        return answer.kind === 'outcome' && (answer.body.matter?.amount?.sequence ?? -1) >= sequence;
      }, pause);
    }
    return found;
  },
});
