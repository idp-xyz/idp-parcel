// 定谁付、对付款、扣货、放货四张表单：缺哪格、送出去的内容、各种答复怎么说。纯函数。
import { postMasterData, type ApiResult } from '../catalogue-api';
import { decideInternalRestriction, establishInternalRestriction, registerCustomsConfiguration, registerDutyReconciliation, type CoverageRecord, type DutyPaymentGateRuleRecord, type ExternalResultBody } from './api';
import { stepLabel, type GuardedStep } from './customs-book';
import { payerSteps, type PayerChoice } from './customs-draft';
import { standingOf, type BatchEntry, type DutyBook, type HoldEntry, type HoldItem } from './duty-book';
import { dutyTitle } from './duty-tree';

/** 一张表单要办的一件事：`pressed` 是头一回按下的时刻，没改内容再按还是它，服务端才认得出是同一份。 */
export interface DutyJob {
  content: unknown;
  send: (pressed: string) => Promise<ApiResult<{ outcome: string; undecidedReason?: string }>>;
  /** 办成答空串；没办成说为什么。`again` 是同一个编号刚才交过、没等到答复。 */
  said: (outcome: string, reason: string | undefined, again: boolean) => string;
}
const only = <Key extends string>(issues: Record<Key, string>) => Object.fromEntries(Object.entries(issues).filter(([, issue]) => issue)) as Partial<Record<Key, string>>;
const must = (value: string, say: string) => (value.trim() ? '' : say);
const later = '暂时办不了，过一会儿再试。';
const unaccepted = '没有登上，查一下填的内容再试。';

// —— 定谁付 ——

export interface AssignDraft {
  mode: 'pay' | 'waive';
  duty: string;
  /** 不用付的是哪几笔。海关一笔都还没核时是空的，说的就是整批。 */
  waived: string[];
  /** 谁该付：法律上的那一个，不一定是掏钱的。 */
  obligor: string;
  /** 照哪份文件付，或照哪份文件不用付。 */
  requirement: string;
  /** 交给谁去办。 */
  target: string;
  reason: string;
}
const single = (values: readonly string[]) => (new Set(values).size === 1 ? values[0] : '');
export const partiesOf = (batch: BatchEntry, book: DutyBook) => [...new Set([...(batch.case?.roles ?? []).map((role) => role.party), ...book.records.collaborations.map((row) => row.obligor)])];
export const targetsOf = (book: DutyBook) => [...new Set(book.records.collaborations.map((row) => row.target))];
/** 还能说「不用付」的几笔：没付清、没免过。定过谁付以后海关又免掉、作废的也在里头。 */
export const owing = (batch: BatchEntry) => batch.duties.filter((entry) => entry.duty && !entry.waiver && !entry.spent && entry.state !== 'paid');
export function assignDraftOf(batch: BatchEntry, duty: string | undefined, waive = false): AssignDraft {
  const open = batch.duties.filter((entry) => entry.state === 'unassigned');
  const picked = duty ?? (open.length === 1 ? open[0].duty : '');
  const free = owing(batch).map((entry) => entry.duty);
  const before = batch.duties.find((entry) => entry.duty === picked)?.before;
  // 同一批别的税费都是一个人付的，新的一笔多半也是。
  const told = batch.duties.flatMap((entry) => (entry.told?.duty ? [entry.told] : []));
  return {
    mode: waive ? 'waive' : 'pay',
    duty: picked,
    waived: duty === undefined ? (free.length === 1 ? free : []) : free.filter((one) => one === duty),
    obligor: before?.obligor ?? (single(told.map((row) => row.obligor)) || single((batch.case?.roles ?? []).map((role) => role.party))),
    requirement: '',
    target: before?.target ?? single(told.map((row) => row.target)),
    reason: '',
  };
}
export const assignIssues = (draft: AssignDraft, batch: BatchEntry) =>
  only({
    duty: draft.mode === 'pay' ? must(draft.duty, '选哪一笔税费') : '',
    waived: draft.mode === 'waive' && owing(batch).length && !draft.waived.length ? '至少勾一笔' : '',
    reason: draft.mode === 'waive' ? must(draft.reason, '写上为什么不用付') : '',
    requirement: must(draft.requirement, draft.mode === 'pay' ? '写上照哪份文件付' : '写上哪份文件说不用付'),
    obligor: must(draft.obligor, draft.mode === 'pay' ? '写上谁该付' : '写上这批的纳税人'),
    target: must(draft.target, draft.mode === 'pay' ? '写上交给谁去付' : '写上告诉谁'),
  });
/** 不用付的一笔登一份：没勾的那几笔照样要付。 */
export function assignJobs(batch: BatchEntry, draft: AssignDraft): DutyJob[] {
  const job = (own: { kind: string; dutyRef?: string; noPayBasis?: string }, clash: string): DutyJob => {
    const payload = { ...own, scopeRef: batch.key, obligorRef: draft.obligor.trim(), requirementRef: draft.requirement.trim(), targetRef: draft.target.trim() };
    return {
      content: payload,
      send: () => registerDutyReconciliation('duty-collaboration', payload),
      said: (outcome) => {
        if (outcome === 'COLLABORATION_FORMED' || outcome === 'EXISTING_COLLABORATION') return '';
        if (outcome === 'COLLABORATION_CONTENT_CONFLICT') return `${clash}，和这次填的不一样。登过的不能改，取消后刷新看看。`;
        return outcome === 'UNDECIDED' ? later : unaccepted;
      },
    };
  };
  if (draft.mode === 'pay') return [job({ kind: 'ASSESSED_DUTY', dutyRef: draft.duty }, '这笔税费已经定过谁付')];
  const waive = { kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: draft.reason.trim() };
  if (!owing(batch).length) return [job(waive, '这一批已经登过不用付')];
  return owing(batch).filter((entry) => draft.waived.includes(entry.duty)).map((entry) => job({ ...waive, dutyRef: entry.duty }, `「${dutyTitle(entry)}」已经登过不用付`));
}

// —— 对付款 ——

export interface PayDraft {
  /** 收付款流水的编号；版本取册上现在这一版。 */
  funds: string;
  /** 付清了一下填好三项；别的情形三项分开说。空串是还没选。 */
  clear: '' | 'yes' | 'no';
  coverage: string;
  delta: string;
  validity: string;
  basis: string;
  payer: PayerChoice;
}
export const cleared = { coverage: 'COVERED', delta: 'NO_DELTA', validity: 'VALID' };
export const blankPay: PayDraft = { funds: '', clear: '', coverage: '', delta: '', validity: '', basis: '', payer: '' };
export const axesOf = (draft: PayDraft) => (draft.clear === 'yes' ? cleared : { coverage: draft.coverage, delta: draft.delta, validity: draft.validity });
export function payIssues(draft: PayDraft, asking: boolean) {
  const axes = axesOf(draft);
  return only({
    payer: asking ? must(draft.payer, '选一个') : '',
    funds: must(draft.funds, '选哪一笔付款'),
    clear: must(draft.clear, '选一个'),
    coverage: draft.clear === 'no' ? must(axes.coverage, '选一个') : '',
    delta: draft.clear === 'no' ? must(axes.delta, '选一个') || (axes.coverage === 'COVERED' && axes.delta === 'SHORT' ? '全付上了就不会少付，改一项' : axes.coverage !== 'COVERED' && (axes.delta === 'NO_DELTA' || axes.delta === 'EXCESS') ? '没全付上就是少付了，改一项' : '') : '',
    validity: draft.clear === 'no' ? must(axes.validity, '选一个') : '',
    basis: must(draft.basis, '写上凭什么认定是付的这一笔'),
  });
}
/** 照这样登了，这一批等税费的那几步放不放。没有哪一步等税费时不说。 */
export function payEffect(draft: PayDraft, batch: BatchEntry, rules: readonly DutyPaymentGateRuleRecord[], duty: string): { go: boolean; text: string } | null {
  const { coverage, delta, validity } = axesOf(draft);
  if (!coverage || !delta || !validity) return null;
  const unset = batch.stops.filter((stop) => stop.unset).map((stop) => stepLabel(stop.step, batch.direction)).join('、');
  if (unset) return { go: false, text: `登了以后，${unset}要不要等税费还得先定规则` };
  if (!batch.taxed.length) return null;
  const words = batch.taxed.map((step) => stepLabel(step, batch.direction)).join('、');
  const fits = (check: { coverage: string; delta: string; validity: string } | undefined) =>
    batch.taxed.every((step) => {
      const all = rules.filter((rule) => rule.action === step && rule.boundary === batch.procedure);
      const rule = all.find((one) => one.scope === batch.key) ?? all.find((one) => one.scope === '*');
      return !!rule && !!check && rule.acceptCoverage.includes(check.coverage) && rule.acceptDelta.includes(check.delta) && rule.acceptValidity.includes(check.validity);
    });
  if (!fits({ coverage, delta, validity })) return { go: false, text: `登了以后，${words}还是要等税费` };
  const others = batch.duties.filter((entry) => entry.duty !== duty && entry.state !== 'waived' && !(entry.told && fits(entry.checks[0]))).length;
  return others ? { go: false, text: `这一笔算付清；还有 ${others} 笔没过，${words}仍要等` } : { go: true, text: `登了以后，${words}不再等税费` };
}
export function payJobs(batch: BatchEntry, duty: string, draft: PayDraft, version: string, asking: boolean): DutyJob[] {
  const payload = { dutyRef: duty, fundsRef: draft.funds, fundsVersion: version, scopeRef: batch.key, procedureRef: batch.procedure, ...axesOf(draft), basis: draft.basis.trim() };
  const payer = asking ? payerSteps(batch.procedure, draft.payer) : [];
  return [
    ...payer.map(({ kind, payload: rule }): DutyJob => ({
      content: rule,
      send: () => registerCustomsConfiguration(kind, rule),
      said: (outcome) => (outcome === 'REGISTERED' || outcome === 'EXISTING' ? '' : outcome === 'CONTENT_CONFLICT' ? '「要不要写明是谁付的」刚有人定成了另一样，登过的不能改。取消后重新打开再对。' : unaccepted),
    })),
    {
      content: payload,
      send: () => registerDutyReconciliation('duty-payment-verification', payload),
      said: (outcome, reason) => {
        switch (outcome) {
          case 'DUTY_VERIFICATION_FORMED':
          case 'EXISTING_DUTY_VERIFICATION':
            return '';
          case 'FUNDS_FACT_NOT_RECEIVED':
            return '这笔付款刚登，清关这边还没收到。过一会儿再按一次。';
          case 'COLLABORATION_NOT_FORMED':
            return '这笔税费还没定谁付，先定了再对付款。';
          case 'FUNDS_FACT_PENDING_ASSOCIATION':
            return '凭什么认定是付的这一笔，还没写清楚。';
          case 'UNDECIDED':
            if (reason === 'PAYER_REQUIRED_NOT_PROVIDED') return '这种清关方式要写明是谁付的，这笔付款上没写。先到「收付款核销」更正这一笔、补上付款人，再回来对。';
            if (reason === 'PAYER_REQUIREMENT_NOT_CONFIGURED') return '这种清关方式还没定付款流水上要不要写明付款人，先到「清关设置」定。';
            return later;
          default:
            return unaccepted;
        }
      },
    },
  ];
}

// —— 扣货 ——

export interface HoldDraft {
  by: 'customs' | 'own';
  batch: string;
  /** 整批，或者其中几件。 */
  parcels: string[];
  decision: string;
  steps: GuardedStep[];
  source: string;
  basis: string;
  condition: string;
}
/** 能拿来扣货的海关决定：过程决定、处置决定里没被改掉、没有另一份对不上、也还没拿它扣着的。 */
export function decisionsFor(batch: BatchEntry | undefined, results: readonly ExternalResultBody[]): ExternalResultBody[] {
  if (!batch) return [];
  const standing = standingOf(results);
  const used = new Set(batch.holds.flatMap((hold) => (hold.open.length && hold.regulatory ? [hold.regulatory.decision] : [])));
  return batch.decisions.filter((row) => !standing(row) && !used.has(row.source));
}
export const holdIssues = (draft: HoldDraft) =>
  only({
    batch: must(draft.batch, '选哪一批'),
    decision: draft.by === 'customs' ? must(draft.decision, '选照哪一条决定扣') : '',
    steps: draft.steps.length ? '' : '至少拦一步',
    basis: draft.by === 'own' ? must(draft.basis, '写上为什么扣') : '',
    condition: draft.by === 'own' ? must(draft.condition, '写上怎样才能放') : '',
    source: draft.by === 'own' ? must(draft.source, '写上谁要扣') : '',
  });
const decided = (outcome: string, again: boolean, same: readonly string[], words: Record<string, string>) => {
  if (same.includes(outcome)) return '';
  // 编号是这张表单自己起的，撞上的只会是自己刚才那一次。
  if (/CONTENT_CONFLICT$/.test(outcome)) return again ? '刚才那一次其实已经登上了，按那时候填的算。取消后刷新看看。' : '同一个编号下已经登过别的内容。取消后重新打开再登。';
  return words[outcome] ?? (outcome === 'UNDECIDED' ? later : unaccepted);
};
export function holdJob(draft: HoldDraft, id: string, startsAt: string | undefined): DutyJob {
  if (draft.by === 'customs') {
    const payload = { restrictionId: id, decision: draft.decision, constrains: draft.steps };
    return {
      content: payload,
      send: () => postMasterData('/customs-regulatory-restrictions', payload),
      said: (outcome, _reason, again) => decided(outcome, again, ['ESTABLISHED', 'EXISTING'], { BASIS_NOT_ACCEPTED: '这条海关决定用不了：海关刚改过它，或者有另一份说法对不上。取消后刷新，重新选。' }),
    };
  }
  const scopes = draft.parcels.length ? draft.parcels : [draft.batch];
  const coverage: CoverageRecord[] = scopes.flatMap((scope) => draft.steps.map((action) => ({ scope, action, standing: 'IN_FORCE' })));
  const body = { restrictionId: id, source: draft.source.trim(), basis: draft.basis.trim(), condition: draft.condition.trim(), coverage };
  return {
    content: [body, startsAt],
    send: (pressed) => establishInternalRestriction({ ...body, startedAt: startsAt ?? pressed }),
    said: (outcome, _reason, again) => decided(outcome, again, ['ESTABLISHED', 'EXISTING'], {}),
  };
}

// —— 放货 ——

export interface ReleaseDraft {
  kind: 'RELEASE' | 'CONFIRM';
  /** 放（确认）哪几项，写成「范围 步」。 */
  covers: string[];
  result: string;
  evidence: string;
  authority: string;
}
export const itemKey = (item: Pick<HoldItem, 'scope' | 'step'>) => `${item.step} ${item.scope}`;
/** 凭什么能放海关扣的：同一批、扣了以后才来的全部放行，或者另一条决定。 */
export function releasesFor(hold: HoldEntry, batch: BatchEntry | undefined, results: readonly ExternalResultBody[]): ExternalResultBody[] {
  if (!batch || !hold.regulatory) return [];
  const standing = standingOf(results);
  const since = Date.parse(hold.since);
  const usable = (row: ExternalResultBody) => row.source !== hold.regulatory!.decision && !standing(row) && Date.parse(row.occurredAt ?? '') >= since;
  return [...batch.releases.filter((row) => row.release?.kind === 'FULL'), ...batch.decisions].filter(usable);
}
export const releaseIssues = (draft: ReleaseDraft, by: HoldEntry['by']) =>
  only({
    result: by === 'customs' ? must(draft.result, '选凭哪一条放') : '',
    covers: by === 'own' && !draft.covers.length ? '至少选一项' : '',
    evidence: by === 'own' ? must(draft.evidence, draft.kind === 'RELEASE' ? '写上凭什么放' : '写上凭什么确认') : '',
    authority: by === 'own' ? must(draft.authority, '写上谁批的') : '',
  });
export function releaseJob(hold: HoldEntry, draft: ReleaseDraft, id: string, at: string | undefined): DutyJob {
  if (hold.regulatory) {
    const payload = { restrictionId: hold.id, result: draft.result };
    return {
      content: payload,
      send: () => postMasterData('/customs-regulatory-restriction-releases', payload),
      said: (outcome, _reason, again) =>
        decided(outcome, again, ['RELEASED'], {
          ALREADY_RELEASED: again ? '' : '刚有人放过了。取消后刷新看看。',
          BASIS_NOT_ACCEPTED: '这一条不能拿来放：海关刚改过它，或者有另一份说法对不上。取消后刷新，重新选。',
          NOT_FOUND: '找不到这一条扣货。取消后刷新看看。',
        }),
    };
  }
  const covers = hold.open.filter((item) => draft.covers.includes(itemKey(item))).map((item) => ({ scope: item.scope, action: item.step }));
  const body = { restrictionId: hold.id, decisionId: id, kind: draft.kind, source: hold.internal?.source ?? '', covers, evidence: draft.evidence.trim(), authority: draft.authority.trim() };
  return {
    content: [body, at],
    send: (pressed) => decideInternalRestriction({ ...body, decidedAt: at ?? pressed }),
    said: (outcome, _reason, again) =>
      decided(outcome, again, ['DECIDED', 'DECISION_EXISTING'], {
        NOT_RESPONSIBLE_SOURCE: `这批货是「${hold.internal?.source}」扣的，只有那边能放。`,
        DECISION_REJECTED: '选的几项里有已经放过的，或者时间早于扣货那一刻。取消后刷新看看。',
        NOT_FOUND: '找不到这一条扣货。取消后刷新看看。',
      }),
  };
}

/** 自己起的编号：日子加六位乱码，同一张表单从头到尾用一个。 */
export function newId(prefix: string, now: Date, random: () => number = Math.random): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const tail = Array.from({ length: 6 }, () => letters[Math.floor(random() * letters.length)]).join('');
  return `${prefix}-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${tail}`;
}
export type Landed = Map<number, { content: string; pressed: string; done: boolean }>;
/** 按先后办；全办成答空串，没办成的说停在哪、为什么。办成的不重复办，没等到答复的照原样重交。 */
export async function runDuty(jobs: readonly DutyJob[], pressed: string, landed: Landed, going: () => boolean = () => true): Promise<string> {
  for (const [i, job] of jobs.entries()) {
    if (!going()) return '停下了';
    const content = JSON.stringify(job.content);
    const before = landed.get(i);
    const same = before?.content === content;
    if (same && before.done) continue;
    const at = same ? before.pressed : pressed;
    landed.set(i, { content, pressed: at, done: false });
    const refused = (why: string) => {
      if (before) landed.set(i, before);
      else landed.delete(i);
      return why;
    };
    const answer = await job.send(at);
    switch (answer.kind) {
      case 'outcome': {
        const why = job.said(answer.body.outcome, answer.body.undecidedReason, !!before);
        if (why) return refused(why);
        landed.set(i, { content, pressed: at, done: true });
        continue;
      }
      case 'transport':
      case 'noAnswer':
        return '没有等到答复。再按一次接着登，登过的不会重复。';
      case 'loginRequired':
        return refused('登录过期了，重新登录后再试。');
      case 'notGranted':
        return refused('你没有办这件事的权限，请管理员授予。');
      default:
        return refused('没有办成，刷新以后再试。');
    }
  }
  return '';
}
