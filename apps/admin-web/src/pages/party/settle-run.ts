// 一项结法从表单走到算数：取号、排版本号、提交审批、批准、发布，再让旧版让位。一项一份，各走各的，断在哪一步就从哪一步接着走。
//
// 每一步都可能没等到答复，其实已经办成了。再来一次靠同一个取号键、同一个版本号和同一份内容，服务端认得出是同一次，不会办出两份。
import type { ApiResult } from '../catalogue-api';
import { assignMasterCode } from '../document-numbering/master-api';
import { masterIssue, type MasterRule } from '../document-numbering/master-codes';
import { closeCommercialVersion, publicationOutcomeLabels, type VersionClosureMode, type VersionClosureResponseBody } from './api';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { fieldProblemText } from './field-problem-text';
import { labelOf } from './presentation';
import { approveOutcomeLabels, approvePublicationDraft, publishOutcomeLabels, publishPublicationDraft, submitOutcomeLabels, submitPublicationDraft, type CommercialPublicationPayload } from './publication-draft-api';
import { draftReferenceOf, type DecisionDigests } from './publication-draft-flow';
import { numberOf, type SettleItem } from './settle-form';
import type { Term } from './settlement-cover';
import { closureCauseText } from './version-closure';

/** settled：发布了，该让位的旧版也让了，这一项办完。 */
type JobStage = 'ready' | 'submitted' | 'approved' | 'published' | 'settled';
export interface Job {
  item: SettleItem;
  payload: (objectId: string, version: string) => CommercialPublicationPayload;
  /** 发布以后要让位的旧版，提交时定下：发布一落列表就重读，不能跟着变。 */
  yields: readonly Term[];
  reference: string;
  startsAt: string;
  codeKey: string;
  objectId: string;
  version: string;
  digests?: DecisionDigests;
  /** 让位的更正时刻，头一次发出时定下，再来一次照旧：服务端靠它认出是同一次。 */
  correctedAt: string;
  stage: JobStage;
  busy: boolean;
  /** 卡在哪；空串就是没有卡住。 */
  issue: string;
  /** 卡住以后得去「待批准发布」接着办。 */
  elsewhere: boolean;
}
/** `prior` 是这一项回去改之前的那一次：已经取到的编号、可能已经存上的那一版接着用，不另起一份。 */
export function newJob(of: Pick<Job, 'item' | 'payload' | 'yields' | 'reference' | 'startsAt'>, prior?: Job): Job {
  const { item } = of;
  const objectId = numberOf(item, prior);
  return {
    ...of,
    codeKey: prior?.codeKey ?? crypto.randomUUID(),
    objectId,
    version: item.draft?.version ?? (prior?.objectId === objectId ? prior.version : ''),
    correctedAt: '',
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
const stuck = (job: Job, issue: string, elsewhere = false): Job => ({ ...job, busy: false, issue, elsewhere });
const moved = (job: Job, stage: JobStage): Job => ({ ...job, stage, busy: false, issue: '', elsewhere: false });

export interface Coding {
  rule: MasterRule | null;
  /** 取号时规则刚被改过，读回新的。 */
  reread: () => Promise<MasterRule | null>;
}
async function coded(job: Job, coding: Coding): Promise<{ job: Job; rule: MasterRule | null; ok: boolean }> {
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

/** 提交审批。撞上这条政策已有的一份审批稿就停下：照着存会把别人那份换掉。 */
export async function submitJob(before: Job, coding: Coding): Promise<{ job: Job; rule: MasterRule | null }> {
  const { job, rule, ok } = await coded(before, coding);
  if (!ok) return { job, rule };
  const done = (next: Job) => ({ job: next, rule });
  let { version } = job;
  if (!version) {
    const numbering = await readCommercialVersionNumbering('SETTLEMENT_POLICY', job.objectId);
    if (numbering.kind !== 'outcome') return done(stuck(job, unanswered(numbering, '提交')));
    const { nextVersion, replacesPendingDraft, takenVersions } = numbering.body;
    if (replacesPendingDraft) return done(stuck(job, `${job.objectId} 已有一份审批稿，先把它批了或改掉`, true));
    if (!job.item.from && takenVersions.length) return done(job.item.code.trim() ? stuck(job, `编号 ${job.objectId} 已经用过，换一个`) : { ...stuck(job, `编号 ${job.objectId} 已经用过，请再试一次`), objectId: '', codeKey: crypto.randomUUID() });
    version = nextVersion;
  }
  const sent = { ...job, version };
  const answer = await submitPublicationDraft(job.payload(job.objectId, version));
  if (answer.kind !== 'outcome') return done(stuck(sent, unanswered(answer, '提交')));
  const { outcome, cause, contentDigest, shellDigest } = answer.body;
  if (['DRAFT_SUBMITTED', 'DRAFT_REPLAYED', 'DRAFT_REVISED'].includes(outcome) && contentDigest && shellDigest) return done({ ...moved(sent, 'submitted'), digests: { content: contentDigest, shell: shellDigest } });
  // 版本号没用上，下一次重新排。
  return done({ ...stuck(sent, cause ? fieldProblemText(cause).text : labelOf(submitOutcomeLabels, outcome), outcome === 'CONTENT_FIXED'), version: job.item.draft?.version ?? '' });
}

async function approveJob(job: Job): Promise<Job> {
  const answer = await approvePublicationDraft(draftReferenceOf({ kind: 'SETTLEMENT_POLICY', objectId: job.objectId, version: job.version }, job.digests!));
  if (answer.kind !== 'outcome') return stuck(job, unanswered(answer, '批准'));
  const { outcome } = answer.body;
  if (outcome === 'DRAFT_APPROVED' || outcome === 'DRAFT_ALREADY_APPROVED') return moved(job, 'approved');
  if (outcome === 'DRAFT_ALREADY_PUBLISHED') return moved(job, 'published');
  return stuck(job, outcome === 'NEEDS_ANOTHER_APPROVER' ? '要换一位同事批准，提交的人不能自己批' : labelOf(approveOutcomeLabels, outcome), true);
}

async function publishJob(job: Job): Promise<Job> {
  const answer = await publishPublicationDraft(draftReferenceOf({ kind: 'SETTLEMENT_POLICY', objectId: job.objectId, version: job.version }, job.digests!));
  if (answer.kind !== 'outcome') return stuck(job, unanswered(answer, '发布'));
  const { outcome, publication } = answer.body;
  if (outcome === 'DRAFT_PUBLISHED' || outcome === 'DRAFT_ALREADY_PUBLISHED') return moved(job, 'published');
  const why = publication?.cause ?? publication?.pendingCause;
  return stuck(job, outcome === 'PUBLICATION_NOT_LANDED' && publication ? labelOf(publicationOutcomeLabels, publication.outcome) + (why ? '：' + fieldProblemText(why).text : '') : labelOf(publishOutcomeLabels, outcome), true);
}

/** 旧版让位给刚发布的这一版：起点相同的整版退役，起点更早的截在这一版开始那一刻。 */
async function yieldJob(before: Job, now: number): Promise<Job> {
  const job = { ...before, correctedAt: before.correctedAt || new Date(now).toISOString() };
  const left: Term[] = [];
  let issue = '';
  for (const old of job.yields) {
    const mode: VersionClosureMode = old.startsAt === Date.parse(job.startsAt) ? 'retirement' : 'cut';
    const scope = job.payload(job.objectId, job.version).scope;
    const item = { kind: 'SETTLEMENT_POLICY', scope: old.record.scope ?? scope, objectId: job.objectId, version: old.record.version, successorVersion: job.version, reference: job.reference.trim() };
    const answer: ApiResult<VersionClosureResponseBody> = await closeCommercialVersion(mode, mode === 'cut' ? { cuts: [{ ...item, correctedAt: job.correctedAt }] } : { retirements: [item] });
    if (answer.kind === 'outcome' && ['REGISTERED', 'ALREADY_REGISTERED'].includes(answer.body.outcome)) continue;
    left.push(old);
    issue ||= `旧版 ${old.record.version} 还没让位：` + (answer.kind === 'outcome' ? (answer.body.cause ? closureCauseText(answer.body.cause).text : answer.body.outcome) : unanswered(answer, '让位'));
  }
  return left.length ? { ...stuck(job, issue), yields: left } : { ...moved(job, 'settled'), yields: [] };
}

/** 起点还没到的，批准以后先停在那里，到那天再发布。 */
export const waitsForStart = (job: Job, now: number) => Date.parse(job.startsAt) > now;
/**
 * 从眼下这一步接着走到底：批准、发布、让位，哪一步没成就停在哪一步。`going` 答不要接着办了，就停在做完的那一步；发布了的一定接着让旧
 * 版让位，停在那里两版会同时算数。
 */
export async function settleJob(before: Job, now: number, report: (job: Job) => void, going: () => boolean = () => true): Promise<Job> {
  let job = before;
  const step = async (run: (job: Job) => Promise<Job>) => {
    report({ ...job, busy: true, issue: '' });
    job = await run(job);
    report(job);
    return !job.issue;
  };
  if (job.stage === 'submitted' && !(going() && (await step(approveJob)))) return job;
  if (job.stage === 'approved' && !(!waitsForStart(job, now) && going() && (await step(publishJob)))) return job;
  if (job.stage === 'published') await step((j) => yieldJob(j, now));
  return job;
}

/** 这一项还有没有要在这里接着办的：只提交的到提交为止；接着发布的，起点没到的停在批准。 */
export const finished = (job: Job, publish: boolean, now: number) => job.stage === 'settled' || (publish ? job.stage === 'approved' && waitsForStart(job, now) : job.stage !== 'ready');
/** 几项各从眼下的那一步接着走；一项没成不耽误别的几项。 */
export async function runJobs(jobs: readonly Job[], publish: boolean, coding: Coding, report: (job: Job) => void, going: () => boolean = () => true): Promise<Job[]> {
  let { rule } = coding;
  const after: Job[] = [];
  for (const before of jobs) {
    let job = before;
    const put = (next: Job) => report((job = next));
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
