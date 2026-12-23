// 一份发布稿从表单走到算数：取号、排版本号、提交审批、批准、发布，再办发布以后的几件事（旧版让位、把渠道带过来）。一份一份各走
// 各的，断在哪一步就从哪一步接着走。
//
// 每一步都可能没等到答复，其实已经办成了。再来一次靠同一个取号键、同一个版本号和同一份内容，服务端认得出是同一次，不会办出两份。
import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { assignMasterCode, readMasterRules } from '../document-numbering/master-api';
import { masterIssue, type MasterRule } from '../document-numbering/master-codes';
import { closeCommercialVersion, publicationOutcomeLabels, type VersionClosureMode, type VersionClosureResponseBody } from './api';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { fieldProblemText } from './field-problem-text';
import { dayText } from './party-network';
import { labelOf } from './presentation';
import {
  approveOutcomeLabels,
  approvePublicationDraft,
  publishOutcomeLabels,
  publishPublicationDraft,
  submitOutcomeLabels,
  submitPublicationDraft,
  type CommercialObjectKindName,
  type CommercialPublicationPayload,
} from './publication-draft-api';
import { draftReferenceOf, type DecisionDigests } from './publication-draft-flow';
import { closureCauseText } from './version-closure';

/** 发布以后还要办的一件；`doing` 是正在办时说的，`left` 是没办成时说的，都接在「已发布，」后面。 */
export interface AfterStep {
  doing: string;
  left: string;
  /** 办成了交回空串，没办成交回原因。`startedAt` 是头一次发出的时刻，再来一次照旧：服务端靠它认出是同一次。 */
  /** 和别的几件互不相干：它没成，后面同样互不相干的照旧办。 */
  apart?: boolean;
  run: (at: { objectId: string; version: string; startedAt: string }) => Promise<string>;
}
/** settled：发布了，后面该办的也办了。 */
type JobStage = 'ready' | 'submitted' | 'approved' | 'published' | 'settled';
export interface Job<Item = unknown> {
  id: string;
  item: Item;
  kind: CommercialObjectKindName;
  payload: (objectId: string, version: string) => CommercialPublicationPayload;
  startsAt: string;
  /** 改的是一份还没批的稿：版本号就用它的，不另排。 */
  revises: string;
  /** 新起的一条，编号册上有了就不收：自己填的要换一个，系统取的再取一个。空着是接着原来那条出新版。 */
  fresh: '' | 'typed' | 'assigned';
  /** 批准以后先停下，等人把这件事办了再来发布；空着就接着发。 */
  before?: string;
  /** 提交时定下：发布一落列表就重读，不能跟着变。 */
  after: readonly AfterStep[];
  startedAt: string;
  codeKey: string;
  objectId: string;
  version: string;
  digests?: DecisionDigests;
  stage: JobStage;
  busy: boolean;
  /** 卡在哪；空串就是没有卡住。 */
  issue: string;
  /** 卡住以后得去「待批准发布」接着办。 */
  elsewhere: boolean;
}
type NewJob<Item> = Pick<Job<Item>, 'id' | 'item' | 'kind' | 'payload' | 'startsAt' | 'objectId' | 'revises' | 'fresh' | 'before' | 'after'>;
/** `prior` 是回去改之前的那一次：已经取到的编号、可能已经存上的那一版接着用，不另起一份。 */
export function newPublication<Item>(of: NewJob<Item>, prior?: Job<Item>): Job<Item> {
  return {
    ...of,
    codeKey: prior?.codeKey ?? crypto.randomUUID(),
    version: of.revises || (prior?.objectId === of.objectId ? prior.version : ''),
    startedAt: '',
    stage: 'ready',
    busy: false,
    issue: '',
    elsewhere: false,
  };
}

/** 没形成业务答复时怎么说。`doing` 是正在办的那一步。 */
export function unanswered(answer: Exclude<ApiResult<unknown>, { kind: 'outcome' }>, doing: string): string {
  switch (answer.kind) {
    case 'loginRequired':
      return '登录过期了，请重新登录';
    case 'notGranted':
      return `你没有${doing}的权限`;
    case 'unconfigured':
      return '这个入口还没有开通';
    case 'callerProblem':
      return answer.detail ? fieldProblemText(answer.detail).text : `没能${doing}，请核对内容再试`;
    default:
      return `没等到答复，不确定${doing}成没成，请再试一次`;
  }
}
/** 登记口的一个答复：登上了是空串，没登上说为什么。`conflict` 是同一笔已经登过别的内容时说的。 */
export function registrationIssue(answer: ApiResult<RegistrationResponseBody>, doing: string, conflict: string): string {
  if (answer.kind !== 'outcome') return unanswered(answer, doing);
  const { outcome, cause } = answer.body;
  if (outcome === 'REGISTERED' || outcome === 'ALREADY_REGISTERED') return '';
  // 有的册对同一件事答的是一句修订号：册上已经有了更新的一笔。
  if (outcome === 'CONTENT_CONFLICT' || cause?.startsWith('修订必须连续')) return conflict;
  return cause ? fieldProblemText(cause).text : `没能${doing}，请核对内容再试`;
}
const stuck = <Item>(job: Job<Item>, issue: string, elsewhere = false): Job<Item> => ({ ...job, busy: false, issue, elsewhere });
const moved = <Item>(job: Job<Item>, stage: JobStage): Job<Item> => ({ ...job, stage, busy: false, issue: '', elsewhere: false });

export const ruleIn = (answer: Awaited<ReturnType<typeof readMasterRules>>, kind: string): MasterRule | null => (answer.kind === 'outcome' && answer.body.rules.find((r) => r.kind === kind)) || null;
export interface Coding {
  rule: MasterRule | null;
  /** 取号时规则刚被改过，读回新的。 */
  reread: () => Promise<MasterRule | null>;
}
export const codingOf = (rule: MasterRule | null | undefined, kind: string): Coding => ({ rule: rule ?? null, reread: async () => ruleIn(await readMasterRules(), kind) });
async function coded<Item>(job: Job<Item>, coding: Coding): Promise<{ job: Job<Item>; rule: MasterRule | null; ok: boolean }> {
  if (job.objectId) return { job, rule: coding.rule, ok: true };
  let { rule } = coding;
  for (let turn = 0; turn < 2; turn++) {
    if (!rule) break;
    const answer = await assignMasterCode(rule, job.codeKey);
    if (answer.kind !== 'outcome') return { job: stuck(job, unanswered(answer, '取号')), rule, ok: false };
    if (answer.body.outcome === 'ASSIGNED' && answer.body.code) return { job: { ...job, objectId: answer.body.code }, rule, ok: true };
    if (answer.body.outcome !== 'STALE_RULE') return { job: stuck(job, masterIssue(answer.body) || '没取到编号，请再试一次'), rule, ok: false };
    rule = await coding.reread();
  }
  return { job: stuck(job, '没取到编号，请再试一次'), rule, ok: false };
}

/** 提交审批。撞上这一条已有的一份审批稿就停下：照着存会把别人那份换掉。 */
export async function submitJob<Item>(before: Job<Item>, coding: Coding): Promise<{ job: Job<Item>; rule: MasterRule | null }> {
  const { job, rule, ok } = await coded(before, coding);
  if (!ok) return { job, rule };
  const done = (next: Job<Item>) => ({ job: next, rule });
  let { version } = job;
  if (!version) {
    const numbering = await readCommercialVersionNumbering(job.kind, job.objectId);
    if (numbering.kind !== 'outcome') return done(stuck(job, unanswered(numbering, '提交')));
    const { nextVersion, replacesPendingDraft, takenVersions } = numbering.body;
    if (replacesPendingDraft) return done(stuck(job, `${job.objectId} 已有一份审批稿，先把它批了或改掉`, true));
    if (job.fresh && takenVersions.length) return done(job.fresh === 'typed' ? stuck(job, `编号 ${job.objectId} 已经用过，换一个`) : { ...stuck(job, `编号 ${job.objectId} 已经用过，请再试一次`), objectId: '', codeKey: crypto.randomUUID() });
    version = nextVersion;
  }
  const sent = { ...job, version };
  const answer = await submitPublicationDraft(job.payload(job.objectId, version));
  if (answer.kind !== 'outcome') return done(stuck(sent, unanswered(answer, '提交')));
  const { outcome, cause, contentDigest, shellDigest } = answer.body;
  if (['DRAFT_SUBMITTED', 'DRAFT_REPLAYED', 'DRAFT_REVISED'].includes(outcome) && contentDigest && shellDigest) return done({ ...moved(sent, 'submitted'), digests: { content: contentDigest, shell: shellDigest } });
  // 版本号没用上，下一次重新排。
  return done({ ...stuck(sent, cause ? fieldProblemText(cause).text : labelOf(submitOutcomeLabels, outcome), outcome === 'CONTENT_FIXED'), version: job.revises });
}

const referenceOf = (job: Job) => draftReferenceOf({ kind: job.kind, objectId: job.objectId, version: job.version }, job.digests!);
async function approveJob<Item>(job: Job<Item>): Promise<Job<Item>> {
  const answer = await approvePublicationDraft(referenceOf(job));
  if (answer.kind !== 'outcome') return stuck(job, unanswered(answer, '批准'));
  const { outcome } = answer.body;
  if (outcome === 'DRAFT_APPROVED' || outcome === 'DRAFT_ALREADY_APPROVED') return moved(job, 'approved');
  if (outcome === 'DRAFT_ALREADY_PUBLISHED') return moved(job, 'published');
  return stuck(job, outcome === 'NEEDS_ANOTHER_APPROVER' ? '要换一位同事批准，提交的人不能自己批' : labelOf(approveOutcomeLabels, outcome), true);
}

async function publishJob<Item>(job: Job<Item>): Promise<Job<Item>> {
  const answer = await publishPublicationDraft(referenceOf(job));
  if (answer.kind !== 'outcome') return stuck(job, unanswered(answer, '发布'));
  const { outcome, publication } = answer.body;
  if (outcome === 'DRAFT_PUBLISHED' || outcome === 'DRAFT_ALREADY_PUBLISHED') return moved(job, 'published');
  const why = publication?.cause ?? publication?.pendingCause;
  if (outcome !== 'PUBLICATION_NOT_LANDED' || !publication) return stuck(job, labelOf(publishOutcomeLabels, outcome), true);
  return stuck(job, labelOf(publicationOutcomeLabels, publication.outcome) + (why ? fieldProblemText(why).text : ''), true);
}

/** 旧版让位给刚发布的这一版：起点相同的整版退役，起点更早的截在这一版开始那一刻。 */
export function yieldStep(old: { version: string; scope: string; startsAt: string }, by: { kind: CommercialObjectKindName; startsAt: string; reference: string }): AfterStep {
  const mode: VersionClosureMode = Date.parse(old.startsAt) === Date.parse(by.startsAt) ? 'retirement' : 'cut';
  return {
    doing: '正在让旧版让位…',
    left: '旧版还没让位',
    apart: true,
    run: async ({ objectId, version, startedAt }) => {
      const item = { kind: by.kind, scope: old.scope, objectId, version: old.version, successorVersion: version, reference: by.reference.trim() };
      const answer: ApiResult<VersionClosureResponseBody> = await closeCommercialVersion(mode, mode === 'cut' ? { cuts: [{ ...item, correctedAt: startedAt }] } : { retirements: [item] });
      if (answer.kind === 'outcome' && ['REGISTERED', 'ALREADY_REGISTERED'].includes(answer.body.outcome)) return '';
      return `旧版 ${old.version} 还没让位：` + (answer.kind === 'outcome' ? (answer.body.cause ? closureCauseText(answer.body.cause).text : answer.body.outcome) : unanswered(answer, '让位'));
    },
  };
}

/**
 * 发布以后的几件挨着办：前一件没成就停下，后面的常常要靠它（渠道没带过来就让旧版让位，产品会断）。`apart` 的几件互不相干，一件没成
 * 不耽误另一件：旧版有几个，留下哪一个没让位都会和新版同时算数。
 */
async function followUp<Item>(before: Job<Item>, now: number): Promise<Job<Item>> {
  const job = { ...before, startedAt: before.startedAt || new Date(now).toISOString() };
  const left: AfterStep[] = [];
  let issue = '';
  for (const [i, step] of job.after.entries()) {
    const said = await step.run(job);
    if (!said) continue;
    issue ||= said;
    left.push(step);
    if (step.apart) continue;
    left.push(...job.after.slice(i + 1));
    break;
  }
  return left.length ? { ...stuck(job, issue), after: left } : { ...moved(job, 'settled'), after: [] };
}

/** 起点还没到的，批准以后先停在那里，到那天再发布。 */
export const waitsForStart = (job: Pick<Job, 'startsAt'>, now: number) => Date.parse(job.startsAt) > now;
const waits = (job: Pick<Job, 'startsAt' | 'before'>, now: number) => !!job.before || waitsForStart(job, now);
/**
 * 从眼下这一步接着走到底：批准、发布、发布以后的几件，哪一步没成就停在哪一步。`going` 答不要接着办了，就停在做完的那一步；发布了的
 * 一定接着往下办，停在那里新旧两版会同时算数。
 */
export async function settleJob<Item>(before: Job<Item>, now: number, report: (job: Job<Item>) => void, going: () => boolean = () => true): Promise<Job<Item>> {
  let job = before;
  const step = async (run: (job: Job<Item>) => Promise<Job<Item>>) => {
    report({ ...job, busy: true, issue: '' });
    job = await run(job);
    report(job);
    return !job.issue;
  };
  if (job.stage === 'submitted' && !(going() && (await step(approveJob)))) return job;
  if (job.stage === 'approved' && !(!waits(job, now) && going() && (await step(publishJob)))) return job;
  if (job.stage === 'published') await step((j) => followUp(j, now));
  return job;
}

/** 这一份还有没有要在这里接着办的：只提交的到提交为止；接着发布的，起点没到的停在批准。 */
export const finished = (job: Pick<Job, 'stage' | 'startsAt' | 'before'>, publish: boolean, now: number) => job.stage === 'settled' || (publish ? job.stage === 'approved' && waits(job, now) : job.stage !== 'ready');
/** 几份各从眼下的那一步接着走；一份没成不耽误别的几份。 */
export async function runJobs<Item>(jobs: readonly Job<Item>[], publish: boolean, coding: Coding, report: (job: Job<Item>) => void, going: () => boolean = () => true): Promise<Job<Item>[]> {
  let { rule } = coding;
  const after: Job<Item>[] = [];
  for (const before of jobs) {
    let job = before;
    const put = (next: Job<Item>) => report((job = next));
    if (going() && !finished(job, publish, Date.now())) {
      // 上一回卡住的原因先抹掉，不然会当成这一回又卡住了。
      put({ ...job, busy: true, issue: '', elsewhere: false });
      if (job.stage === 'ready') {
        const sent = await submitJob(job, { ...coding, rule });
        rule = sent.rule;
        put(sent.job);
      }
      if (publish && !job.issue) await settleJob(job, Date.now(), put, going);
    }
    after.push(job);
  }
  return after;
}

export function stageWords(job: Job, now: number): string {
  if (job.stage === 'ready') return job.busy ? '正在提交…' : '等着提交';
  if (job.stage === 'submitted') return job.busy ? '正在批准…' : '已提交，等批准';
  if (job.stage === 'approved') return job.busy ? '正在发布…' : waitsForStart(job, now) ? `已批准，${dayText(job.startsAt)} 才能发布` : job.before ? `已批准，${job.before}` : '已批准，还没发布';
  const [next] = job.stage === 'published' ? job.after : [];
  return next ? '已发布，' + (job.busy ? next.doing : next.left) : '已发布';
}
/** 几份都办到头了，说给人听：办成了几份、接下来等什么。 */
export function doneWords(jobs: readonly Pick<Job, 'stage' | 'startsAt' | 'before'>[], { unit, live }: { unit: string; live: string }): { said: string; next: string } {
  const at = (stage: JobStage) => jobs.filter((j) => j.stage === stage);
  const [submitted, approved, settled] = [at('submitted'), at('approved'), at('settled')];
  return {
    said: [settled.length && `发布了 ${settled.length} ${unit}`, approved.length && `批准了 ${approved.length} ${unit}`, submitted.length && `提交了 ${submitted.length} ${unit}审批`].filter(Boolean).join('，'),
    next: submitted.length ? '批准以后回到这里发布，才算数' : approved[0]?.before ? `${approved[0].before}，点这一行的「发布」` : approved.length ? `批准的到 ${dayText(approved[0].startsAt)} 再回来发布` : live,
  };
}
