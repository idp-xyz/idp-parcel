// 「新增产品」「出新版」「改审批稿」「发布」是同一张表单：叫什么、怎么送、管哪片业务、从哪天起。填什么、核什么在 product-form.ts，提交
// 以后的每一步在 publication-run.ts。
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Package, PencilLine, Plus, Send, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { currentDisplayTimeZone } from '../moment';
import { dayEnd, dayStart, finalDay, firstDay } from './agreement-period';
import { scopeWords, shortForm, type ChannelCover } from './channel-cover';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { DayPair } from './DayPair';
import { DetailRow } from './detail-primitives';
import { deliveryConditionDeclared, deliveryConditionPayloadOf } from './delivery-condition-section';
import { DeliveryConditionFields } from './DeliveryConditionFields';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { fieldProblemText } from './field-problem-text';
import { dayText, untilText } from './party-network';
import { inputClass, linkClass, outline, Sheet } from './party-workspace-parts';
import { labelOf, serviceFormLabels } from './presentation';
import {
  bodyCarries,
  carriedChannels,
  conditionsRoot,
  formCodesOf,
  isBlankReference,
  openProduct,
  problemFieldOf,
  productNumberOf,
  productPayloadOf,
  productProblems,
  productSteps,
  referencePath,
  shownField,
  yieldsTo,
  type BodyCarries,
  type ProductFormDraft,
  type ProductProblems,
  type ProductStart,
  type ReferenceRow,
} from './product-form';
import { fetchPublicationVocabulary, previewCommercialPublication, previewOutcomeLabels } from './publication-draft-api';
import { problemsByField } from './publication-draft-flow';
import { codingOf, finished, newPublication, ruleIn, runJobs, unanswered, type Job } from './publication-run';
import { useLoaded } from './PublicationFormFields';
import { Footer, Hint, Reference, RunList, Slot, useSelfApproval, Wrong } from './PublicationRun';
import { ScopePicker } from './ScopePicker';
import { publicationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

export type ProductJob = Job<ProductFormDraft>;
const loadVocabulary = () => fetchPublicationVocabulary('SERVICE_PRODUCT');

const formHints: Record<string, string> = {
  NETWORK_SERVICE: '自己的网点、干线和派送来送，要排路线',
  LABEL_CHANNEL_SERVICE: '向承运商或渠道商买面单，由它们送；要给它设能走的渠道',
};
export function FormCards({ value, codes = Object.keys(serviceFormLabels), issue, onChange }: { value: string; codes?: readonly string[]; issue?: string; onChange: (form: string) => void }) {
  const name = useId();
  return (
    <fieldset className="min-w-0" data-wrong={issue ? '' : undefined}>
      <legend className="mb-1 type-body text-idpxyz-text">
        服务形态<span className="ml-0.5 text-idpxyz-danger">*</span>
      </legend>
      <div className="grid grid-cols-2 gap-2">
        {codes.map((code) => (
          <label key={code} className={'flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ' + (value === code ? 'border-idpxyz-accent bg-idpxyz-activeItem' : 'border-idpxyz-border hover:bg-idpxyz-hover')}>
            <input type="radio" name={name} className="mt-1 shrink-0" checked={value === code} onChange={() => onChange(code)} />
            <span className="min-w-0">
              <span className="block type-value font-medium text-idpxyz-textBright">{shortForm(code)}</span>
              <span className="block type-body leading-5 text-idpxyz-breadcrumb">{formHints[code] ?? labelOf(serviceFormLabels, code)}</span>
            </span>
          </label>
        ))}
      </div>
      {issue ? <Wrong>{issue}</Wrong> : null}
    </fieldset>
  );
}
export const NameSlot = ({ value, issue, onChange }: { value: string; issue?: string; onChange: (name: string) => void }) => (
  <Slot label="名称" must issue={issue}>
    <input className={inputClass} placeholder="客户和同事看得懂的叫法，如 跨境小包特惠" value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
  </Slot>
);

export function ProductForm({
  cover,
  start,
  onDirty,
  onClose,
  onDone,
}: {
  cover: ChannelCover;
  start: ProductStart;
  /** 有没有没办完的；`running` 是正在一步一步往下办。 */
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 办到头了。办到一半表单被关掉时另给 `closed`，`left` 说还有没有没办到头的。 */
  onDone: (job: ProductJob, closed?: { left: number }) => void;
}) {
  const zone = currentDisplayTimeZone();
  // 打开时认一次：填着的时候列表会重读，人填的不能跟着变。
  const [opening] = useState(() => openProduct(cover, start, Date.now()));
  const [draft, setDraft] = useState(opening?.draft);
  const [ownCode, setOwnCode] = useState(false);
  const [tried, setTried] = useState(false);
  const [remote, setRemote] = useState<ProductProblems>({});
  const [alarm, setAlarm] = useState('');
  const publishing = start.kind === 'publish';
  const [phase, setPhase] = useState<'fill' | 'review' | 'run'>('fill');
  const [job, setJob] = useState<ProductJob | null>(null);
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);
  /** 点的是「发布」还是「只提交审批」：断了再试，照点的那一样接着办。 */
  const [toPublish, setToPublish] = useState(publishing);

  const rules = useMasterRules(true);
  const rule = rules.answer === null ? undefined : ruleIn(rules.answer, 'SERVICE_PRODUCT');
  const vocabulary = useLoaded(loadVocabulary);
  const unread = vocabulary !== null && vocabulary.kind !== 'outcome';
  const codes = vocabulary?.kind === 'outcome' ? formCodesOf(vocabulary.body.sets) : null;
  const { settled: ruled, closes, waiting } = useSelfApproval();

  const unsaved = !!draft && (phase === 'run' ? busy || job?.stage === 'ready' : JSON.stringify(draft) !== JSON.stringify(opening?.draft));
  const { form, live, point, finish } = useSheetForm(publicationGroup('SERVICE_PRODUCT'), { unsaved, running: busy && phase === 'run', onDirty });

  if (!opening || !draft)
    return (
      <Sheet icon={Package} title="服务产品" intro="" onClose={onClose}>
        <p className="type-body text-idpxyz-text">这个产品刚被改过，关掉以后在左边重新选。</p>
      </Sheet>
    );
  const { from, pending } = opening;
  const later = Date.parse(draft.startsAt) > Date.now();
  /** 这一趟就会发布出去：旧版让位、渠道带过来跟着办，要当场写明凭什么改。 */
  const lands = publishing || (closes && !later);
  const objectId = productNumberOf(opening, draft.code, job ?? undefined);
  const carried = opening.objectId ? carriedChannels(cover, opening.objectId, pending?.version) : null;
  const olds = yieldsTo(cover, opening.objectId, draft);
  const inBody: BodyCarries = publishing ? bodyCarries(pending!) : { name: codes !== null, form: codes !== null };
  const local = productProblems(cover, { from, pending, objectId: opening.objectId }, draft, { needsCode: rule === null, closes: lands });
  if (publishing) for (const key of Object.keys(local)) if (!(key === 'reference' || (key === 'name' && !inBody.name) || (key === 'form' && !inBody.form))) delete local[key];
  const issue = (key: string): string | undefined => (tried ? (local[key] ?? remote[key]) : remote[key]);
  const patch = (change: Partial<ProductFormDraft>) => {
    setRemote({});
    setAlarm('');
    setDraft({ ...draft, ...change });
  };
  const needsReference = lands && (olds.length > 0 || (draft.carry && !!carried?.channels.length));

  const jobOf = () =>
    newPublication<ProductFormDraft>(
      {
        id: 'product',
        item: draft,
        kind: 'SERVICE_PRODUCT',
        payload: (id, v) => productPayloadOf(draft, id, v, codes !== null),
        startsAt: draft.startsAt,
        objectId,
        revises: pending?.version ?? '',
        fresh: opening.objectId ? '' : draft.code.trim() ? 'typed' : 'assigned',
        after: productSteps(cover, { objectId: opening.objectId, pending }, draft, inBody),
      },
      job ?? undefined,
    );
  const run = async (publish: boolean, of: ProductJob) => {
    setPhase('run');
    setBusy(true);
    setToPublish(publish);
    setJob(of);
    const [after] = await runJobs([of], publish, codingOf(rule, 'SERVICE_PRODUCT'), (next) => live.current && setJob(next), () => live.current);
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
    if (publishing) return void run(true, { ...jobOf(), stage: 'approved', digests: pending!.digests });
    rules.retry();
    setBusy(true);
    const kept = pending?.version ?? (objectId && job?.objectId === objectId ? job.version : '');
    // 系统排的号到提交时才取，预告的那个说不定刚被别人领走，不拿它去问有没有审批稿。
    const numbering = kept || !objectId ? null : await readCommercialVersionNumbering('SERVICE_PRODUCT', objectId);
    const next = kept || (numbering?.kind === 'outcome' ? numbering.body.nextVersion : 'v1');
    const preview = await previewCommercialPublication(productPayloadOf(draft, objectId || rule?.next || '', next, codes !== null));
    if (!live.current) return;
    setBusy(false);
    const found: ProductProblems = {};
    let stopped = '';
    if (numbering?.kind === 'outcome' && numbering.body.replacesPendingDraft) stopped = `${objectId} 已经有一份审批稿，先把它批了或改掉`;
    else if (numbering?.kind === 'outcome' && !opening.objectId && numbering.body.takenVersions.length) found.code = '这个编号已经用过，换一个';
    if (preview.kind !== 'outcome') stopped ||= unanswered(preview, '核对');
    else {
      const lines = Object.entries(problemsByField(preview.body.problems)).map(([path, [line]]) => [problemFieldOf(path), fieldProblemText(line).text] as const);
      for (const [key, text] of lines) {
        if (shownField(key)) found[key] ??= text;
        else stopped ||= text;
      }
      if (preview.body.outcome !== 'PREVIEWED' && !lines.length) stopped ||= preview.body.cause ? fieldProblemText(preview.body.cause).text : labelOf(previewOutcomeLabels, preview.body.outcome);
    }
    setRemote(found);
    setAlarm(stopped);
    if (found.code) setOwnCode(true);
    if (Object.keys(found).length) return point();
    if (stopped) return;
    setVersion(next);
    setJob(jobOf());
    setPhase('review');
  };

  const title = publishing ? '发布' : pending ? '改审批稿' : from ? '出新版' : '新增产品';
  const known = from?.name ?? cover.products.find((p) => p.objectId === opening.objectId)?.name ?? opening.objectId;
  const intro = pending ? `${known} · ${opening.objectId} ${pending.version}` : from ? `${known} · 现在是 ${from.version}` : '发布以后下单才能选它';
  const shell = (children: ReactNode) => (
    <Sheet icon={publishing ? Send : pending || from ? PencilLine : Package} title={title} intro={intro} onClose={onClose}>
      {children}
    </Sheet>
  );

  if (phase === 'run' && job)
    return shell(
      <RunList
        {...{ busy, toPublish }}
        jobs={[job]}
        render={(j, state) => (
          <li key={j.id} className="sw-list-item !items-start !px-3 !py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block type-value font-medium text-idpxyz-textBright">{j.item.name.trim() || known}</span>
              {state}
            </span>
            <span className="shrink-0 pt-0.5 font-mono type-body text-idpxyz-breadcrumb">{[j.objectId, j.version || version].filter(Boolean).join(' ')}</span>
          </li>
        )}
        onRun={() => void run(toPublish, job)}
        onBack={() => setPhase('fill')}
        onClose={onClose}
      />,
    );

  const facts = (
    <Facts
      {...{ cover, draft }}
      code={[objectId || rule?.next, publishing ? pending?.version : version].filter(Boolean).join(' ')}
      known={{ name: !publishing || inBody.name, form: !publishing || inBody.form }}
      carries={draft.carry && carried?.channels.length ? (lands ? `照 ${carried.version} 的：${carried.channels.map((c) => c.name).join('、')}` : `照 ${carried.version} 的，到发布时带过来`) : ''}
      yields={olds.length ? `${olds.map((p) => p.version).join('、')} ${lands ? '从那天起让位' : '到发布时让位'}` : ''}
    />
  );
  const basis = needsReference ? (
    <Reference value={draft.reference} issue={issue('reference')} placeholder="如产品调整单编号" onChange={(reference) => patch({ reference })}>
      {olds.length ? '旧版让位的凭据，留在记录里。' : '渠道照上一版设上的凭据，留在记录里。'}
    </Reference>
  ) : null;
  const carry = carried?.channels.length && lands ? (
    <label className="flex items-start gap-2 type-value text-idpxyz-text">
      <input type="checkbox" className="mt-1 h-3.5 w-3.5 shrink-0" checked={draft.carry} onChange={(e) => patch({ carry: e.target.checked })} />
      <span className="min-w-0">
        {carried.version} 能走的 {carried.channels.length} 个渠道，照样给它设上
        <span className="block type-body text-idpxyz-breadcrumb">
          {carried.channels.map((c) => c.name).join('、')}
          {carried.stopped.length ? `；${carried.stopped.map((c) => c.name).join('、')} 已经停用，不带` : ''}
        </span>
        {carried.waiting.length ? <span className="block type-body text-[color:var(--ds-status-warning-fg)]">{carried.waiting.map((c) => `「${c.name}」${dayText(new Date(c.startsAt).toISOString())} 才开始用`).join('，')}，这次不带，到那天再给它设上。</span> : null}
        {carried.channels.some((c) => c.stage === 'later') ? <span className="block type-body text-[color:var(--ds-status-warning-fg)]">这些渠道要到 {dayText(new Date(Math.max(...carried.channels.map((c) => c.startsAt))).toISOString())} 才开始用，那之前它没有渠道可走。</span> : null}
      </span>
    </label>
  ) : null;
  if (publishing)
    return shell(
      <form ref={form} className="space-y-4" noValidate onSubmit={(e) => void check(e)}>
        {facts}
        {inBody.name ? null : <NameSlot value={draft.name} issue={issue('name')} onChange={(name) => patch({ name })} />}
        {inBody.form ? null : <FormCards value={draft.form} issue={issue('form')} onChange={(value) => patch({ form: value })} />}
        {carry}
        {basis}
        <p className="type-body text-idpxyz-text">{landWords(draft)}</p>
        <Footer>
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'}>
            发布
          </Button>
        </Footer>
      </form>,
    );
  if (phase === 'review' && job)
    return shell(
      <div className="space-y-4">
        {facts}
        <p className="type-body text-idpxyz-text">
          {!closes ? waiting : later ? '还没到开始的那天：先提交并批准，到那天再发布。' : landWords(draft)}
          {codes || lands ? '' : ' 名称和服务形态要到发布时才登得上，那时会带出来再核一次。'}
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
              {later ? '提交并批准' : '提交并发布'}
            </Button>
          ) : null}
        </Footer>
      </div>,
    );

  const problems = Object.fromEntries(Object.keys({ ...remote, ...local }).flatMap((key) => (issue(key) ? [[key, [issue(key)!]]] : [])));
  const conditionsWrong = Object.keys(problems).some((key) => key.startsWith(conditionsRoot));
  return shell(
    <form ref={form} className="space-y-5" noValidate onSubmit={(e) => void check(e)}>
      <NameSlot value={draft.name} issue={issue('name')} onChange={(name) => patch({ name })} />
      <FormCards value={draft.form} codes={codes ?? undefined} issue={issue('form')} onChange={(value) => patch({ form: value })} />
      <p className="!mt-2 type-body text-idpxyz-breadcrumb">名称和形态发布以后不能改，要换就再出一版。</p>
      <div data-wrong={issue('scope') ? '' : undefined}>
        <ScopePicker
          automatic={rules.answer !== null && ruleIn(rules.answer, 'COMMERCIAL_SCOPE') !== null}
          label="业务范围"
          must
          path="scope"
          problems={problems}
          value={draft.scope}
          locked={busy}
          note="它管哪一片业务。合同、接单规则、价格都按这个范围对上它。"
          onChange={(scope) => patch({ scope })}
        />
      </div>
      <DayPair
        from={firstDay(draft.startsAt, zone)}
        to={finalDay(draft.endsAt, zone)}
        issues={{ from: issue('startsAt'), to: issue('endsAt') }}
        hints={{ from: later ? '到那天才能发布，先把审批走完' : olds.length ? `${olds.map((p) => p.version).join('、')} 从那天起让位` : undefined }}
        onFrom={(day) => patch({ startsAt: dayStart(day, zone) })}
        onTo={(day) => patch({ endsAt: dayEnd(day, zone) })}
      />
      {opening.objectId ? null : rule === null || ownCode || draft.code ? (
        <Slot label="编号" must={rule === null} issue={issue('code')}>
          <input
            className={inputClass + ' font-mono'}
            placeholder={rule ? `空着自动排，${rule.next}` : '给它起一个编号'}
            value={draft.code}
            data-wrong={issue('code') ? '' : undefined}
            onChange={(e) => patch({ code: e.target.value })}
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
      {carry}
      <div data-wrong={conditionsWrong ? '' : undefined}>
        <DeliveryConditionFields root={conditionsRoot} layer="product" draft={draft.conditions} form={{ problems, locked: busy, versionNote: null }} onPatch={(change) => patch({ conditions: { ...draft.conditions, ...change } })} />
      </div>
      <References rows={draft.references} issue={issue} onChange={(references) => patch({ references })} />
      {basis}
      {unread ? (
        <p role="alert" className="type-body text-idpxyz-danger">
          没读到服务端收哪几种服务形态，暂时提交不了。关掉再打开试试。
        </p>
      ) : null}
      <Footer>
        {alarm ? (
          <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
            {alarm}
          </span>
        ) : null}
        <Button type="button" variant="outline" className={outline} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy || rule === undefined || !ruled || vocabulary?.kind !== 'outcome'}>
          {busy ? '正在核对…' : '核对'}
        </Button>
      </Footer>
    </form>,
  );
}

const landWords = (draft: ProductFormDraft) =>
  '发布以后下单就能选它，不能撤回；要改就再出一版。' + (draft.form === 'LABEL_CHANNEL_SERVICE' && !draft.carry ? '接着要给它设能走的渠道，才出得了面单。' : '');

function Facts({ cover, draft, code, known, carries, yields }: { cover: ChannelCover; draft: ProductFormDraft; code: string; known: BodyCarries; carries: string; yields: string }) {
  const references = draft.references.filter((r) => !isBlankReference(r));
  return (
    <dl className="rounded-lg border border-idpxyz-border px-3">
      {known.name && draft.name.trim() ? <DetailRow label="名称">{draft.name}</DetailRow> : null}
      <DetailRow label="编号" mono>
        {code}
      </DetailRow>
      {known.form && draft.form ? <DetailRow label="服务形态">{shortForm(draft.form)}</DetailRow> : null}
      <DetailRow label="业务范围">{scopeWords(cover, draft.scope)}</DetailRow>
      <DetailRow label="有效期">
        {dayText(draft.startsAt)} 起，{untilText(draft.endsAt)}
      </DetailRow>
      {deliveryConditionDeclared(draft.conditions, 'product') ? (
        <DetailRow label="交付条件">
          <DeliveryConditionsCell conditions={{ ...deliveryConditionPayloadOf(draft.conditions, 'product'), declaredAt: '' }} />
        </DetailRow>
      ) : null}
      {references.length ? <DetailRow label="关联的对象">{references.map((r) => `${r.kind.trim()} ${r.objectId.trim()}`).join('、')}</DetailRow> : null}
      {carries ? <DetailRow label="能走的渠道">{carries}</DetailRow> : null}
      {yields ? <DetailRow label="旧版">{yields}</DetailRow> : null}
    </dl>
  );
}

/** 关联别的对象：用得少，点了才摆。类别是开放的词，照人写的送，收不收由服务端说。 */
function References({ rows, issue, onChange }: { rows: readonly ReferenceRow[]; issue: (key: string) => string | undefined; onChange: (rows: ReferenceRow[]) => void }) {
  const put = (at: number, change: Partial<ReferenceRow>) => onChange(rows.map((row, i) => (i === at ? { ...row, ...change } : row)));
  return (
    <section>
      {rows.length ? <h3 className="mb-1 type-value font-medium text-idpxyz-text">关联的其他对象</h3> : null}
      {rows.map((row, i) => {
        const wrong = isBlankReference(row) ? undefined : issue(referencePath(row));
        return (
          <div key={i} className="mb-2" data-wrong={wrong ? '' : undefined}>
            <div className="grid grid-cols-[1fr_1fr_24px] items-center gap-2">
              <input className={inputClass + ' font-mono'} aria-label={`第 ${i + 1} 个关联对象的类别`} placeholder="对象类别" value={row.kind} onChange={(e) => put(i, { kind: e.target.value })} />
              <input className={inputClass + ' font-mono'} aria-label={`第 ${i + 1} 个关联对象的编号`} placeholder="对象编号" value={row.objectId} onChange={(e) => put(i, { objectId: e.target.value })} />
              <button type="button" className="sw-icon !h-6 !w-6" aria-label={`去掉第 ${i + 1} 个关联对象`} title="去掉" onClick={() => onChange(rows.filter((_, at) => at !== i))}>
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </div>
            {wrong ? <Wrong>{wrong}</Wrong> : null}
          </div>
        );
      })}
      <button type="button" className={linkClass} onClick={() => onChange([...rows, { kind: '', objectId: '' }])}>
        <Plus aria-hidden className="h-3.5 w-3.5" />
        {rows.length ? '再关联一个' : '关联别的对象'}
      </button>
      {rows.length ? <Hint>空着的行不提交。</Hint> : null}
    </section>
  );
}
