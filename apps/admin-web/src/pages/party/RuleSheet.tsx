import { useState, type FormEvent, type ReactNode } from 'react';
import { PencilLine, Send, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { currentDisplayTimeZone } from '../moment';
import { lastDay, wallEnd, wallStart } from './agreement-period';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { DayPair } from './DayPair';
import { DetailRow } from './detail-primitives';
import { fieldProblemText } from './field-problem-text';
import type { KnownVersion } from './known-versions';
import { dayText, untilText } from './party-network';
import { inputClass, linkClass, outline, Sheet } from './party-workspace-parts';
import { labelOf } from './presentation';
import { publicationBodySummary } from './publication-body-summary';
import { previewCommercialPublication, previewOutcomeLabels, type CommercialPublicationPayload, type PublicationDraftRecord } from './publication-draft-api';
import { problemsByField } from './publication-draft-flow';
import { codingOf, finished, newPublication, ruleIn, runJobs, unanswered, yieldStep, type Job } from './publication-run';
import { Footer, Reference, RunList, Slot, useSelfApproval } from './PublicationRun';
import type { NameDirectory } from './ref-links';
import { payloadOfDraft, placed, REFERENCE, rivalsOf, ruleProblems, twinsOf, yieldIssues, type RuleBook, type RuleProblems, type RuleShell } from './rule-form';
import { ScopePicker } from './ScopePicker';
import { publicationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

export type RuleJob = Job<null>;
/** 各册自己的格子收到的东西。 */
export interface RuleFieldsProps<D> {
  draft: D;
  /** 只改点名的几格。照着现有内容改的（表里的一行）给函数：就地登记一个词要等服务端答，等的时候别处还在填。 */
  patch: (change: Partial<D> | ((now: D) => Partial<D>)) => void;
  problems: RuleProblems;
  locked: boolean;
}
interface Finish {
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 办到头了。办到一半表单被关掉时另给 `left`：还剩几件。 */
  onDone: (job: RuleJob, closed?: { left: number }) => void;
}

/** 核对时给人读的几行：外面几格加各册的正文要点。 */
export function RuleFacts({ payload, code, names, yields }: { payload: CommercialPublicationPayload; code: string; names: NameDirectory; yields: readonly KnownVersion[] }) {
  const body = publicationBodySummary(payload, currentDisplayTimeZone(), names);
  return (
    <dl className="rounded-lg border border-idpxyz-border px-3">
      <DetailRow label="编号" mono>
        {code}
      </DetailRow>
      <DetailRow label="业务范围">{names.scopes.get(payload.scope) ?? payload.scope}</DetailRow>
      <DetailRow label="有效期">
        {dayText(payload.effectiveStartsAt)} 起，{untilText(payload.effectiveEndsAt)}
      </DetailRow>
      {body.map((fact) => (
        <DetailRow key={fact.label} label={fact.label}>
          {fact.value}
        </DetailRow>
      ))}
      {yields.length ? <DetailRow label="旧版">{yields.map((v) => v.version).join('、')} 从那天起让位</DetailRow> : null}
    </dl>
  );
}

/**
 * 一条规则的表单：填 → 核对 → 提交。有批准权的接着批准、发布，旧版跟着让位；没有的交上去等人批。`opened` 只在打开时认一次，
 * 填着的时候列表会重读，人填的不能跟着变。
 */
export function RuleSheet<D extends RuleShell>({
  book,
  word,
  icon,
  opened,
  from,
  revising,
  caution,
  known,
  others = [],
  unread = false,
  names,
  codeAs,
  title: asked,
  before,
  lead,
  children,
  onDirty,
  onClose,
  onDone,
}: Finish & {
  book: RuleBook<D>;
  /** 这一册叫什么，例「信用政策」。 */
  word: string;
  icon: LucideIcon;
  opened: D;
  /** 照哪一版出的新版；空着是新起一条。 */
  from?: string;
  /** 改的是哪一份还没批的稿。 */
  revising?: string;
  caution?: string;
  /** 这一册的各版，判让位给谁；null 是还没读到，`unread` 是读不到。 */
  known: readonly KnownVersion[] | null;
  /** 这一册各版的正文，判有没有别的规则管着同一格。 */
  others?: readonly { version: KnownVersion; draft: D }[];
  unread?: boolean;
  names: NameDirectory;
  /** 编号规则里的类别；和发布类别不同名的册才给。 */
  codeAs?: string;
  /** 不叫「新增…」「出新版」的册自己给标题。 */
  title?: string;
  /** 批准以后、发布以前还得先办的事，例「先登签署证据再发布」；空着就一口气发出去。 */
  before?: string;
  /** 摆在业务范围前面的几格：先答了它，后面的才好填。 */
  lead?: (form: RuleFieldsProps<D>) => ReactNode;
  children: (form: RuleFieldsProps<D>) => ReactNode;
}) {
  const zone = currentDisplayTimeZone();
  const [first] = useState(opened);
  const [draft, setDraft] = useState(first);
  const [reference, setReference] = useState('');
  const [ownCode, setOwnCode] = useState(false);
  const [tried, setTried] = useState(false);
  const [remote, setRemote] = useState<RuleProblems>({});
  const [alarm, setAlarm] = useState('');
  const [phase, setPhase] = useState<'fill' | 'review' | 'run'>('fill');
  const [job, setJob] = useState<RuleJob | null>(null);
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const [toPublish, setToPublish] = useState(false);

  const coded = codeAs ?? book.kind;
  const rules = useMasterRules(true);
  const rule = rules.answer === null ? undefined : ruleIn(rules.answer, coded);
  const { settled: ruled, closes, waiting } = useSelfApproval();
  const fresh = !from && !revising;
  const unsaved = phase === 'run' ? busy || job?.stage === 'ready' : reference.trim() !== '' || JSON.stringify(draft) !== JSON.stringify(first);
  const { form, live, point, finish } = useSheetForm(publicationGroup(book.kind), { unsaved, running: busy && phase === 'run', onDirty });

  const later = Date.parse(book.payload(draft, zone).effectiveStartsAt) > Date.now();
  /** 这一趟就会发布出去：旧版让位跟着办，要当场写明凭什么改。 */
  const pauses = later || !!before;
  const lands = closes && !pauses;
  const rivals = fresh ? [] : rivalsOf(known ?? [], draft, zone);
  // 不拦：把那一条收掉以后这一条就是唯一的，先后由人定。
  const twins = [...new Set(twinsOf(book, others, draft, zone).map((v) => v.objectId))];
  const clash = twins.length ? `${twins.join('、')} 管的是同一格，两条同时在用时系统选不出用哪条。要换规则就去那一条上出新版，或先把它收掉。` : '';
  /** 旧版有哪几版没读到就不能往下走：漏了让位，两版会同时算数。 */
  const blind = !fresh && known === null;
  const local = ruleProblems(book, draft, { zone, needsCode: fresh && rule === null, rivals, lands, reference });
  const problems: RuleProblems = tried ? { ...remote, ...local } : remote;
  const issue = (path: string) => (problems[path]?.[0] ? fieldProblemText(problems[path][0]).text : undefined);
  const patch: RuleFieldsProps<D>['patch'] = (change) => {
    setRemote({});
    setAlarm('');
    setDraft((now) => ({ ...now, ...(typeof change === 'function' ? change(now) : change) }));
  };
  const payloadOf = (objectId: string, v: string) => book.payload((book.mirror ?? ((d: D) => d))({ ...draft, objectId, version: v }), zone);
  // 回去改之前已经取到的编号接着用；自己改过编号的照改过的来。
  const objectId = draft.objectId.trim() || (fresh ? (job?.objectId ?? '') : '');

  const jobOf = (): RuleJob => {
    const startsAt = payloadOf('', '').effectiveStartsAt;
    return newPublication<null>(
      {
        id: 'rule',
        item: null,
        kind: book.kind,
        payload: payloadOf,
        startsAt,
        objectId,
        before,
        revises: revising ?? '',
        fresh: !fresh ? '' : draft.objectId.trim() ? 'typed' : 'assigned',
        after: rivals.map((old) => yieldStep({ version: old.version, scope: old.scope ?? draft.scope, startsAt: old.effectiveStartsAt }, { kind: book.kind, startsAt, reference })),
      },
      job ?? undefined,
    );
  };
  const run = async (publish: boolean, of: RuleJob) => {
    setPhase('run');
    setBusy(true);
    setToPublish(publish);
    setJob(of);
    const [after] = await runJobs([of], publish, codingOf(rule, coded), (next) => live.current && setJob(next), () => live.current);
    const left = Number(!finished(after, publish, Date.now()));
    if (!live.current) return onDone(after, { left });
    setBusy(false);
    if (left) return;
    finish();
    onDone(after);
  };
  const check = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setAlarm('');
    if (Object.keys(local).length) return point();
    rules.retry();
    setBusy(true);
    const kept = revising ?? (objectId && job?.objectId === objectId ? job.version : '');
    // 系统排的号到提交时才取，预告的那个说不定刚被别人领走，不拿它去问有没有审批稿。
    const numbering = kept || !objectId ? null : await readCommercialVersionNumbering(book.kind, objectId);
    const next = kept || (numbering?.kind === 'outcome' ? numbering.body.nextVersion : 'v1');
    const preview = await previewCommercialPublication(payloadOf(objectId || rule?.next || '', next));
    if (!live.current) return;
    setBusy(false);
    let found: RuleProblems = {};
    let stopped = '';
    if (numbering?.kind === 'outcome' && numbering.body.replacesPendingDraft) stopped = `${objectId} 已经有一份审批稿，先把它批了或改掉`;
    else if (numbering?.kind === 'outcome' && fresh && numbering.body.takenVersions.length) found.objectId = ['这个编号已经用过，换一个'];
    if (preview.kind !== 'outcome') stopped ||= unanswered(preview, '核对');
    else {
      const { found: theirs, loose } = placed(book, draft, problemsByField(preview.body.problems), fresh);
      found = { ...theirs, ...found };
      if (loose.length) stopped ||= [...new Set(loose.map((line) => fieldProblemText(line).text))].join('；');
      if (preview.body.outcome !== 'PREVIEWED' && !Object.keys(found).length) stopped ||= preview.body.cause ? fieldProblemText(preview.body.cause).text : labelOf(previewOutcomeLabels, preview.body.outcome);
    }
    setRemote(found);
    setAlarm(stopped);
    if (found.objectId) setOwnCode(true);
    if (Object.keys(found).length) return point();
    if (stopped) return;
    setVersion(next);
    setJob(jobOf());
    setPhase('review');
  };

  const title = revising ? '改审批稿' : (asked ?? (from ? '出新版' : `新增${word}`));
  const intro = revising ? `${first.objectId} ${revising}` : from ? `${first.objectId} · 照 ${from} 改` : '发布以后不能改，要改就再出一版';
  const shell = (children: ReactNode) => (
    <Sheet icon={fresh ? icon : PencilLine} title={title} intro={intro} onClose={onClose}>
      {children}
    </Sheet>
  );
  const code = [objectId || rule?.next, version].filter(Boolean).join(' ');

  if (phase === 'run' && job) return shell(<OneRun {...{ job, busy, toPublish, word }} code={[job.objectId, job.version || version].filter(Boolean).join(' ')} onRun={() => void run(toPublish, job)} onBack={() => setPhase('fill')} onClose={onClose} />);
  if (phase === 'review' && job)
    return shell(
      <div className="space-y-4">
        <RuleFacts payload={job.payload(objectId || rule?.next || '', version)} yields={lands ? rivals : []} {...{ code, names }} />
        {caution ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">{caution}</p> : null}
        {clash ? <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">{clash}</p> : null}
        <p className="type-body text-idpxyz-text">
          {!closes ? waiting : later ? '还没到开始的那天：先提交并批准，到那天再发布。' : before ? `先提交并批准，${before}。` : '发布以后新接的单就按它算，不能撤回；要改就再出一版。'}
          {!lands && rivals.length ? ` 发布时 ${rivals.map((v) => v.version).join('、')} 让位。` : ''}
        </p>
        <Footer>
          <Button type="button" variant="outline" className={outline + ' mr-auto'} onClick={() => setPhase('fill')}>
            返回修改
          </Button>
          <Button type="button" variant={closes ? 'outline' : 'default'} className={closes ? outline : primaryActionClass + ' type-body'} onClick={() => void run(false, job)}>
            {closes ? '只提交审批' : '提交审批'}
          </Button>
          {closes ? (
            <Button type="button" variant="default" className={primaryActionClass + ' type-body'} onClick={() => void run(true, job)}>
              {pauses ? '提交并批准' : '提交并发布'}
            </Button>
          ) : null}
        </Footer>
      </div>,
    );

  return shell(
    <form ref={form} className="space-y-5" noValidate onSubmit={(e) => void check(e)}>
      {caution ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">{caution}</p> : null}
      {/* 核对的时候格子都锁上：核的是按下那一刻的内容，接着提交的也是它。 */}
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
        {lead?.({ draft, patch, problems, locked: busy })}
        <div data-wrong={issue('scope') ? '' : undefined}>
          <ScopePicker
            automatic={rules.answer !== null && ruleIn(rules.answer, 'COMMERCIAL_SCOPE') !== null}
            label="业务范围"
            must
            path="scope"
            problems={{ scope: issue('scope') ? [issue('scope')!] : [] }}
            value={draft.scope}
            locked={busy}
            onChange={(scope) => patch({ scope } as Partial<D>)}
          />
        </div>
        <DayPair
          from={draft.effectiveStartsAt.slice(0, 10)}
          to={draft.effectiveEndsAt ? lastDay(draft.effectiveEndsAt) : ''}
          issues={{ from: issue('effectiveStartsAt'), to: issue('effectiveEndsAt') }}
          hints={{ from: later ? '到那天才能发布，先把审批走完' : rivals.length ? `${rivals.map((v) => v.version).join('、')} 从那天起让位` : undefined }}
          onFrom={(day) => patch({ effectiveStartsAt: wallStart(day, first.effectiveStartsAt) } as Partial<D>)}
          onTo={(day) => patch({ effectiveEndsAt: wallEnd(day, first.effectiveEndsAt) } as Partial<D>)}
        />
        {!fresh ? null : rule === null || ownCode || draft.objectId ? (
          <Slot label="编号" must={rule === null} issue={issue('objectId')}>
            <input
              className={inputClass + ' font-mono'}
              placeholder={rule ? `空着自动排，${rule.next}` : '给它起一个编号'}
              value={draft.objectId}
              data-wrong={issue('objectId') ? '' : undefined}
              onChange={(e) => patch({ objectId: e.target.value } as Partial<D>)}
            />
          </Slot>
        ) : rule ? (
          <p className="flex items-center gap-2 type-body text-idpxyz-breadcrumb">
            <span>
              编号 <span className="font-mono">{objectId || rule.next}</span>，提交时自动排
            </span>
            {rule.allowManual ? (
              <button type="button" className={linkClass} onClick={() => setOwnCode(true)}>
                自己填
              </button>
            ) : null}
          </p>
        ) : null}
        {children({ draft, patch, problems, locked: busy })}
        {clash ? <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">{clash}</p> : null}
        {lands && rivals.length ? (
          <Reference value={reference} issue={issue(REFERENCE)} placeholder="如补充协议、调整单编号" onChange={setReference}>
            旧版让位的凭据，留在记录里。
          </Reference>
        ) : null}
        {blind && unread ? (
          <p role="alert" className="type-body text-idpxyz-danger">
            没读到它的其他版本，不知道该让哪一版让位，暂时提交不了。刷新以后再试。
          </p>
        ) : null}
      </fieldset>
      <Footer>
        {alarm ? (
          <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
            {alarm}
          </span>
        ) : null}
        <Button type="button" variant="outline" className={outline} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy || rule === undefined || !ruled || blind}>
          {busy ? '正在核对…' : '核对'}
        </Button>
      </Footer>
    </form>,
  );
}

const OneRun = ({ job, busy, toPublish, word, code, onRun, onBack, onClose }: { job: RuleJob; busy: boolean; toPublish: boolean; word: string; code: string; onRun: () => void; onBack: () => void; onClose: () => void }) => (
  <RunList
    {...{ busy, toPublish, onRun, onBack, onClose }}
    jobs={[job]}
    render={(j, state) => (
      <li key={j.id} className="sw-list-item !items-start !px-3 !py-2.5">
        <span className="min-w-0 flex-1">
          <span className="block type-value font-medium text-idpxyz-textBright">{word}</span>
          {state}
        </span>
        <span className="shrink-0 pt-0.5 font-mono type-body text-idpxyz-breadcrumb">{code}</span>
      </li>
    )}
  />
);

/** 批过了的那一份：核对以后发布，旧版跟着让位。 */
export function RulePublishSheet({
  record,
  word,
  known,
  names,
  extra,
  hold,
  onDirty,
  onClose,
  onDone,
}: Finish & {
  record: PublicationDraftRecord;
  word: string;
  known: readonly KnownVersion[];
  names: NameDirectory;
  /** 发布前要先办好的别的事，摆在正文要点下面。 */
  extra?: ReactNode;
  /** 那件事还没办好：点了发布就停在这里说明，不送出去。 */
  hold?: string;
}) {
  const zone = currentDisplayTimeZone();
  // 发布一落列表就重读：让位给谁照打开时看到的定，不能跟着变。
  const [{ payload, rivals }] = useState(() => {
    const of = payloadOfDraft(record);
    const wall = { objectId: of.objectId, version: of.version, scope: of.scope, effectiveStartsAt: '', effectiveEndsAt: '' };
    const from = Date.parse(of.effectiveStartsAt);
    const to = of.effectiveEndsAt ? Date.parse(of.effectiveEndsAt) : Infinity;
    return {
      payload: of,
      rivals: known.filter((v) => v.objectId === wall.objectId && v.scope === wall.scope && v.status === 'EFFECTIVE' && Date.parse(v.effectiveStartsAt) < to && (v.effectiveEndsAt ? Date.parse(v.effectiveEndsAt) : Infinity) > from),
    };
  });
  const [reference, setReference] = useState('');
  const [tried, setTried] = useState(false);
  const [job, setJob] = useState<RuleJob | null>(null);
  const [busy, setBusy] = useState(false);
  const { form, live, point, finish } = useSheetForm(publicationGroup(record.kind), { unsaved: busy || (!job && reference.trim() !== ''), running: busy, onDirty });
  const early = Date.parse(payload.effectiveStartsAt) > Date.now();
  // 批下来以后同一条规则又发布过别的版：这一份接不上就发不得。
  const { start, end } = yieldIssues(rivals, Date.parse(payload.effectiveStartsAt), payload.effectiveEndsAt ? Date.parse(payload.effectiveEndsAt) : Infinity);
  const stuck = start || end;
  const run = async (of: RuleJob) => {
    setBusy(true);
    setJob(of);
    const [after] = await runJobs([of], true, codingOf(null, record.kind), (next) => live.current && setJob(next), () => live.current);
    const left = Number(!finished(after, true, Date.now()));
    if (!live.current) return onDone(after, { left });
    setBusy(false);
    if (left) return;
    finish();
    onDone(after);
  };
  const wrong = tried && rivals.length > 0 && !reference.trim();
  const publish = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (hold || (rivals.length && !reference.trim())) return point();
    const startsAt = payload.effectiveStartsAt;
    const of = newPublication<null>({
      id: 'rule',
      item: null,
      kind: record.kind,
      payload: () => payload,
      startsAt,
      objectId: record.objectId,
      revises: record.version,
      fresh: '',
      after: rivals.map((old) => yieldStep({ version: old.version, scope: old.scope ?? payload.scope, startsAt: old.effectiveStartsAt }, { kind: record.kind, startsAt, reference })),
    });
    void run({ ...of, stage: 'approved', digests: { content: record.contentDigest, shell: record.shellDigest } });
  };
  const code = `${record.objectId} ${record.version}`;
  return (
    <Sheet icon={Send} title="发布" intro={`${word} · ${code}`} onClose={onClose}>
      {job ? (
        <OneRun {...{ job, busy, word, code }} toPublish onRun={() => void run(job)} onBack={() => setJob(null)} onClose={onClose} />
      ) : (
        <form ref={form} className="space-y-4" noValidate onSubmit={publish}>
          <RuleFacts yields={stuck ? [] : rivals} {...{ payload, code, names }} />
          {extra}
          {rivals.length && !stuck ? (
            <Reference value={reference} issue={wrong ? '写明凭什么改' : undefined} placeholder="如补充协议、调整单编号" onChange={setReference}>
              旧版让位的凭据，留在记录里。
            </Reference>
          ) : null}
          {stuck ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              这一份发布不了：{stuck}。去列表上照在用的那一版重新出一版。
            </p>
          ) : (
            <p role={tried && hold ? 'alert' : undefined} className={`type-body ${tried && hold ? 'text-idpxyz-danger' : 'text-idpxyz-text'}`}>
              {tried && hold ? hold : early ? `${dayText(payload.effectiveStartsAt)} 才开始，到那天再来发布。` : '发布以后新接的单就按它算，不能撤回；要改就再出一版。'}
            </p>
          )}
          <Footer>
            <Button type="button" variant="outline" className={outline} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={early || !!stuck}>
              发布
            </Button>
          </Footer>
        </form>
      )}
    </Sheet>
  );
}
