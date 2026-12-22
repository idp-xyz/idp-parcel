import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CalendarClock, Check, CircleAlert, LoaderCircle, PencilLine, Plus, WalletCards, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { readMasterRules } from '../document-numbering/master-api';
import type { MasterRule } from '../document-numbering/master-codes';
import { currentDisplayTimeZone } from '../moment';
import { listCurrencyEnablements } from '../reference-data/api';
import { enableCurrenciesHint, enabledCodesFromAnswer, enabledCurrencyOptions, notEnabledNote } from '../reference-data/enabled-codes';
import { currencyLabel } from '../refdata-names';
import { useApprovalEntry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { approvalRuleMissingWords, readApprovalDutyRule } from './approval-duty-rule';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { fieldProblemText } from './field-problem-text';
import { dayText, untilText } from './party-network';
import { inputClass, linkClass, outline, Sheet } from './party-workspace-parts';
import { labelOf } from './presentation';
import { fetchPublicationVocabulary, previewCommercialPublication, previewOutcomeLabels } from './publication-draft-api';
import { pendingPublicationsHash, problemsByField } from './publication-draft-flow';
import { SearchableSelect, selectClass, useLoaded, type PickerOption } from './PublicationFormFields';
import { useChargeScopes } from './ReferenceSuggestions';
import {
  addFees,
  addItem,
  alsoAmendable,
  alsoMissing,
  changedItems,
  comingCodes,
  contractSpan,
  dayEnd,
  dayStart,
  finalDay,
  firstDay,
  itemWords,
  methodCodesOf,
  numberOf,
  occupied,
  payerWords,
  problemKeyOf,
  sameAsContract,
  settlementPayloadOf,
  settleProblems,
  startDraft,
  yieldsOf,
  type SettleDraft,
  type SettleItem,
  type SettleProblems,
  type SettleStart,
} from './settle-form';
import { finished, newJob, runJobs, unanswered, waitsForStart, type Job } from './settle-run';
import { companiesFor, companyOfEntity, methodName, readyToPublish, type Cover, type Fee } from './settlement-cover';
import { publicationGroup, useUnsavedGuard } from './unsaved-guard';

const loadVocabulary = () => fetchPublicationVocabulary('SETTLEMENT_POLICY');
const ruleIn = (answer: Awaited<ReturnType<typeof readMasterRules>>): MasterRule | null => (answer.kind === 'outcome' && answer.body.rules.find((r) => r.kind === 'SETTLEMENT_POLICY')) || null;
const methodHints: Record<string, string> = { PREPAID: '接单前先冻结客户的预付款', TERMS: '先发货后付款，接单时看信用额度' };

/** 这一项办完没有；起点还没到的，批准了就算办到头。 */

/**
 * 「定怎么结」：一张表单填一份合同的几项费用，核对以后一项一份地提交；有批准权的可以接着批准、发布，改结法的还让旧版让位。
 * 填什么、核什么的规则在 settle-form.ts，提交以后的每一步在 settle-run.ts。预填只算一次，填着的时候列表会重读，不能跟着变。
 */
export function SettleForm({
  cover,
  start,
  scopeName,
  onDirty,
  onClose,
  onDone,
  onStart,
}: {
  cover: Cover;
  start: SettleStart;
  scopeName: (scope: string) => string;
  /** 有没有没办完的；`running` 是正在一项一项往下办。 */
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 几项都办到头了。办到一半表单被关掉时另给 `closed`，`left` 是还有几项没办到头。 */
  onDone: (jobs: readonly Job[], closed?: { left: number }) => void;
  /** 这一项已经定过：改去改那一条。 */
  onStart: (start: SettleStart) => void;
}) {
  const zone = currentDisplayTimeZone();
  const [first] = useState(() => startDraft(cover, start, Date.now(), zone));
  const [draft, setDraft] = useState(first);
  const [custom, setCustom] = useState(false);
  const [tried, setTried] = useState(false);
  const [remote, setRemote] = useState<SettleProblems>({});
  const [alarm, setAlarm] = useState('');
  const publishing = start.kind === 'publish';
  const [phase, setPhase] = useState<'fill' | 'review' | 'run'>(publishing ? 'review' : 'fill');
  const [versions, setVersions] = useState<ReadonlyMap<string, string>>(new Map());
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [busy, setBusy] = useState(false);
  /** 点的是「发布」还是「只提交审批」：断了再试，照点的那一样接着办，不多走一步。 */
  const [toPublish, setToPublish] = useState(publishing);
  const [nudge, setNudge] = useState(0);
  /** 几行费用动过没有：没动过的换合同时照新合同重填。 */
  const touched = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const rules = useMasterRules(true);
  const rule = rules.answer === null ? undefined : ruleIn(rules.answer);
  const vocabulary = useLoaded(loadVocabulary);
  const methods = vocabulary?.kind === 'outcome' ? methodCodesOf(vocabulary.body.sets) : vocabulary === null ? undefined : null;
  const names = useRefdataNames();
  const enabled = enabledCodesFromAnswer(useLoaded(listCurrencyEnablements, { fresh: true }));
  const used = useChargeScopes();
  const duty = useLoaded(readApprovalDutyRule, { fresh: true });
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  const approval = duty?.kind === 'outcome' ? duty.body : null;
  // 自己交的自己批得了，才接着批准、发布、让旧版让位。规则没读到时照有没有批准权来，批不了服务端会说。
  const closes = mayApprove && !(approval && (!approval.registered || approval.rule?.requiresDistinctSubjects));
  const waiting = approval && !approval.registered ? approvalRuleMissingWords : `提交以后${approval?.rule?.requiresDistinctSubjects ? '要换一位同事' : '等有审批权的同事'}批准，批过了再回来发布，才算数。`;

  const contract = draft ? cover.contracts.get(draft.contractKey) : undefined;
  const own = useMemo(() => new Set(jobs.map((j) => j.objectId).filter(Boolean)), [jobs]);
  const local = draft ? settleProblems(cover, draft, { needsCode: rule === null, closes, own }) : {};
  const issue = (key: string) => (tried ? (local[key] ?? remote[key]) : remote[key]);
  const unsaved = !!draft && (phase === 'run' ? busy || jobs.some((j) => j.stage === 'ready') : JSON.stringify(draft) !== JSON.stringify(first));
  useUnsavedGuard(publicationGroup('SETTLEMENT_POLICY'), unsaved);
  const report = useRef(onDirty);
  report.current = onDirty;
  const running = busy && phase === 'run';
  useEffect(() => report.current(unsaved, running), [unsaved, running]);
  useEffect(() => () => report.current(false, false), []);
  useEffect(() => {
    if (!nudge) return;
    const wrong = form.current?.querySelector<HTMLElement>('[data-wrong]');
    (wrong?.matches('input,select,button') ? wrong : wrong?.querySelector<HTMLElement>('input,select,button'))?.focus();
  }, [nudge]);

  if (!draft)
    return (
      <Sheet icon={WalletCards} title="定怎么结" intro="" onClose={onClose}>
        <p className="type-body text-idpxyz-text">这一项刚被改过，关掉以后在左边重新选。</p>
      </Sheet>
    );

  const amending = draft.mode === 'amend';
  const revising = draft.items.some((i) => i.draft);
  const edit = (next: SettleDraft) => {
    setRemote({});
    setAlarm('');
    setDraft(next);
  };
  const patch = (change: Partial<SettleDraft>) => edit({ ...draft, ...change });
  const patchItem = (id: string, change: Partial<SettleItem>) => {
    touched.current = true;
    patch({ items: draft.items.map((i) => (i.id === id ? { ...i, ...change } : i)) });
  };
  const pickContract = (contractKey: string) => {
    const next = startDraft(cover, { kind: 'new', contractKey }, Date.now(), zone);
    if (!next) return;
    setCustom(false);
    // 接着上一版的那几行是照原来那份合同带的，换了合同就不能再接。
    edit(touched.current ? { ...next, items: draft.items.map((i) => ({ ...i, from: undefined })) } : next);
  };
  const add = (fees: readonly Fee[]) => patch(addFees(draft, fees));

  const send = changedItems(draft);
  const priorOf = (item: SettleItem) => jobs.find((j) => j.item.id === item.id);
  const codes = comingCodes(send, rule, priorOf);
  const check = async () => {
    setTried(true);
    setAlarm('');
    rules.retry();
    if (Object.keys(local).length || !contract?.record) return setNudge((n) => n + 1);
    setBusy(true);
    const answers = await Promise.all(
      send.map(async (item) => {
        const prior = priorOf(item);
        const objectId = numberOf(item, prior);
        const kept = item.draft?.version ?? (objectId && prior?.objectId === objectId ? prior.version : '');
        // 系统排的号到提交时才取，预告的那个说不定刚被别人领走，不拿它去问有没有审批稿。
        const numbering = kept || !objectId ? null : await readCommercialVersionNumbering('SETTLEMENT_POLICY', objectId);
        const version = kept || (numbering?.kind === 'outcome' ? numbering.body.nextVersion : 'v1');
        return { item, version, numbering, preview: await previewCommercialPublication(settlementPayloadOf(contract, draft, item, objectId || (codes.get(item.id) ?? ''), version)) };
      }),
    );
    if (!live.current) return;
    setBusy(false);
    const found: SettleProblems = {};
    let stopped = '';
    for (const { item, numbering, preview } of answers) {
      if (numbering?.kind === 'outcome' && numbering.body.replacesPendingDraft) found[item.id + '.chargeScope'] = '已经有一份审批稿，先把它批了或改掉';
      else if (numbering?.kind === 'outcome' && !item.from && item.code.trim() && numbering.body.takenVersions.length) found[item.id + '.code'] = '这个编号已经用过，换一个';
      if (preview.kind !== 'outcome') {
        stopped ||= unanswered(preview, '核对');
        continue;
      }
      const { outcome, problems, cause } = preview.body;
      const lines = Object.entries(problemsByField(problems));
      for (const [path, [line]] of lines) found[problemKeyOf(item, path)] ??= fieldProblemText(line).text;
      if (outcome !== 'PREVIEWED' && !lines.length) stopped ||= cause ? fieldProblemText(cause).text : labelOf(previewOutcomeLabels, outcome);
    }
    setRemote(found);
    setAlarm(stopped);
    if (Object.keys(found).length) return setNudge((n) => n + 1);
    if (stopped) return;
    setVersions(new Map(answers.map((a) => [a.item.id, a.version])));
    setJobs((before) => [
      ...before.filter((j) => j.stage !== 'ready'),
      ...send.map((item) =>
        newJob(
          {
            item,
            payload: (objectId, version) => settlementPayloadOf(contract, draft, item, objectId, version),
            yields: yieldsOf(cover, draft, item),
            reference: draft.reference,
            startsAt: settlementPayloadOf(contract, draft, item, '', '').effectiveStartsAt,
          },
          priorOf(item),
        ),
      ),
    ]);
    setPhase('review');
  };
  const run = async (publish: boolean, of: readonly Job[] = jobs) => {
    setPhase('run');
    setBusy(true);
    setToPublish(publish);
    setJobs(of);
    const coding = { rule: rule ?? null, reread: async () => ruleIn(await readMasterRules()) };
    const put = (job: Job) => {
      if (live.current) setJobs((all) => all.map((j) => (j.item.id === job.item.id ? job : j)));
    };
    const after = await runJobs(of, publish, coding, put, () => live.current);
    const left = after.filter((j) => !finished(j, publish, Date.now())).length;
    if (!live.current) return onDone(after, { left });
    setBusy(false);
    if (!left) {
      report.current(false, false);
      onDone(after);
    }
  };
  /** 回去改：已经交上去的几项不再回到表单上。 */
  const back = () => {
    const done = new Set(jobs.filter((j) => j.stage !== 'ready').map((j) => j.item.id));
    if (done.size) setDraft({ ...draft, items: draft.items.filter((i) => !done.has(i.id)) });
    setPhase('fill');
  };

  const title = publishing ? '发布' : revising ? '改审批稿' : draft.renew ? '续期' : amending ? '改结法' : '定怎么结';
  const intro = contract ? [payerWords(cover, draft), [contract.objectId, contract.version].filter(Boolean).join(' ')].join(' · ') : '选一份合同，写明每项费用是预付还是账期';
  const shell = (children: ReactNode) => (
    <Sheet icon={draft.renew ? CalendarClock : amending || revising ? PencilLine : WalletCards} title={title} intro={draft.legalEntity && draft.counterparty ? intro : contract ? `${contract.objectId} ${contract.version}` : intro} onClose={onClose}>
      {children}
    </Sheet>
  );

  if (phase === 'run') return shell(<Running {...{ cover, draft, jobs, busy, versions, toPublish }} onRun={() => void run(toPublish)} onBack={back} onClose={onClose} />);
  if (publishing) {
    const [item] = draft.items;
    const olds = yieldsOf(cover, draft, item);
    const publish = (e: FormEvent) => {
      e.preventDefault();
      setTried(true);
      if (olds.length && !draft.reference.trim()) return setNudge((n) => n + 1);
      const payload = (objectId: string, version: string) => settlementPayloadOf(contract!, draft, item, objectId, version);
      void run(true, [{ ...newJob({ item, payload, yields: olds, reference: draft.reference, startsAt: item.draft!.startsAt }), stage: 'approved', digests: item.draft!.digests }]);
    };
    return shell(
      <form ref={form} className="space-y-4" noValidate onSubmit={publish}>
        <ul className="rounded-lg border border-idpxyz-border">
          <ItemLines {...{ cover, draft, item }} closes code={item.draft!.objectId} version={item.draft!.version} />
        </ul>
        {olds.length ? <Reference value={draft.reference} issue={tried && !draft.reference.trim() ? '写明凭什么改' : undefined} onChange={(reference) => patch({ reference })} /> : null}
        <p className="type-body text-idpxyz-text">发布以后接单就按它结，不能撤回；要改就再出一版。</p>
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
  }
  if (phase === 'review') {
    const later = send.some((i) => itemWords(cover, draft, i, Date.now()).later);
    const publish = later ? '提交并批准' : '提交并发布';
    return shell(
      <div className="space-y-4">
        <ul className="rounded-lg border border-idpxyz-border">
          {send.map((item) => (
            <ItemLines key={item.id} {...{ cover, draft, item, closes }} code={codes.get(item.id)} version={versions.get(item.id)} />
          ))}
        </ul>
        <p className="type-body text-idpxyz-text">{!closes ? waiting : later ? '还没到开始的那天：先提交并批准，到那天再发布。' : '发布以后接单就按它结，不能撤回；要改就再出一版。'}</p>
        <Footer>
          <Button type="button" variant="outline" className={outline + ' mr-auto'} onClick={() => setPhase('fill')}>
            返回修改
          </Button>
          <Button type="button" variant={closes ? 'outline' : 'default'} className={closes ? outline : primaryActionClass + ' type-body'} onClick={() => void run(false)}>
            {closes ? '只提交审批' : '提交审批'}
          </Button>
          {closes ? (
            <Button type="button" variant="default" className={primaryActionClass + ' type-body'} onClick={() => void run(true)}>
              {publish}
            </Button>
          ) : null}
        </Footer>
      </div>,
    );
  }

  const missing = alsoMissing(cover, draft);
  const amendable = alsoAmendable(cover, draft);
  const already = jobs.filter((j) => j.stage !== 'ready').length;
  const needsReference = closes && send.some((i) => yieldsOf(cover, draft, i).length > 0);
  return shell(
    <form
      ref={form}
      className="space-y-5"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!busy) void check();
      }}
    >
      {already ? <p className="type-body text-idpxyz-text">已经提交的 {already} 项不用再填，这里是还没成的。</p> : null}
      {amending || revising ? null : (
        <Parties {...{ cover, draft, contractKey: draft.contractKey, scopeName, issue }} fixed={already > 0} onContract={pickContract} onChange={(change) => patch(change)} />
      )}

      <section>
        <h3 className="type-section font-semibold text-idpxyz-textBright">{draft.renew ? '要续的费用' : '每项费用怎么结'}</h3>
        {methods === null ? (
          <p role="alert" className="mb-2 type-body text-idpxyz-danger">
            没读到有哪几种结算方式，暂时定不了。关掉再打开试试。
          </p>
        ) : (
          <p className="mb-2 type-body text-idpxyz-breadcrumb">{(methods ?? []).flatMap((m) => (methodHints[m] ? [`${methodName(m)}：${methodHints[m]}`] : [])).join('。')}</p>
        )}
        {draft.items.map((item) => (
          <ItemCard
            key={item.id}
            {...{ cover, draft, item, methods: methods ?? [], used, rule, issue }}
            currencies={enabled ? enabledCurrencyOptions(enabled, names) : null}
            code={codes.get(item.id)}
            taken={occupied(cover, draft, item, own)}
            onChange={(change) => patchItem(item.id, change)}
            onRemove={
              draft.items.length > 1
                ? () => {
                    touched.current = true;
                    patch({ items: draft.items.filter((i) => i.id !== item.id) });
                  }
                : undefined
            }
            onStart={onStart}
          />
        ))}
        {issue('items') ? <Wrong>{issue('items')}</Wrong> : null}
        {enabled?.length === 0 ? <p className="mt-2 type-body text-[color:var(--ds-status-warning-fg)]">公司还没有启用任何币种，{enableCurrenciesHint}。</p> : null}
        {revising ? null : (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            {amending ? null : (
              <button
                type="button"
                className={linkClass}
                onClick={() => {
                  touched.current = true;
                  patch(addItem(draft));
                }}
              >
                <Plus aria-hidden className="h-3.5 w-3.5" />
                再加一项费用
              </button>
            )}
            {missing.length ? (
              <button type="button" className={linkClass} onClick={() => add(missing)}>
                {missing.length === 1 ? `${missing[0].chargeScope}也还没定，一起定` : `另外 ${missing.length} 项也还没定，一起定`}
              </button>
            ) : null}
            {amendable.length ? (
              <button type="button" className={linkClass} onClick={() => add(amendable)}>
                {amendable.length === 1 ? `${amendable[0].chargeScope}也一起${draft.renew ? '续' : '改'}` : `这份合同的其他 ${amendable.length} 项也一起${draft.renew ? '续' : '改'}`}
              </button>
            ) : null}
          </div>
        )}
      </section>

      {contract ? <Period {...{ cover, draft, zone, custom, issue }} onCustom={setCustom} onChange={patch} /> : null}

      {needsReference ? <Reference value={draft.reference} issue={issue('reference')} onChange={(reference) => patch({ reference })} /> : null}

      <Footer>
        {alarm ? (
          <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
            {alarm}
          </span>
        ) : null}
        <Button type="button" variant="outline" className={outline} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy || rule === undefined || duty === null || !methods}>
          {busy ? '正在核对…' : '核对'}
        </Button>
      </Footer>
    </form>,
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="sticky bottom-0 z-[1] flex items-center justify-end gap-2 border-t border-idpxyz-border bg-idpxyz-bg py-3">{children}</div>;
const Wrong = ({ children }: { children: ReactNode }) => <span className="mt-1 block type-body text-idpxyz-danger">{children}</span>;
function Slot({ label, must, issue, as: As = 'label', children }: { label: string; must?: boolean; issue?: string; as?: 'label' | 'div'; children: ReactNode }) {
  return (
    <As className="block min-w-0">
      <span className="mb-1 block type-body text-idpxyz-text">
        {label}
        {must ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
      </span>
      {children}
      {issue ? <Wrong>{issue}</Wrong> : null}
    </As>
  );
}

/** 旧版让位要留的凭据。 */
const Reference = ({ value, issue, onChange }: { value: string; issue?: string; onChange: (value: string) => void }) => (
  <Slot label="凭什么改" must issue={issue}>
    <input className={inputClass} placeholder="如补充协议编号" value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
    <span className="mt-1 block type-body text-idpxyz-breadcrumb">现在这一条从新的开始那天起让位，凭据留在记录里。</span>
  </Slot>
);

/** 哪份合同、由我们哪家公司、和谁结。选了合同，后两样多半已经带出来了。 */
function Parties({
  cover,
  draft,
  contractKey,
  scopeName,
  fixed,
  issue,
  onContract,
  onChange,
}: {
  cover: Cover;
  draft: SettleDraft;
  contractKey: string;
  scopeName: (scope: string) => string;
  /** 已经交上去几项：剩下的只能还是这份合同。 */
  fixed: boolean;
  issue: (key: string) => string | undefined;
  onContract: (key: string) => void;
  onChange: (change: Partial<SettleDraft>) => void;
}) {
  const { book } = cover;
  const contracts = cover.customers.flatMap((customer) =>
    customer.contracts.flatMap((c): PickerOption[] => (c.record && (c.stage === 'now' || c.stage === 'later') ? [{ value: c.key, label: `${customer.short} · ${c.objectId} ${c.version} · ${scopeName(c.record.scope)}` }] : [])),
  );
  const contract = cover.contracts.get(contractKey);
  const companies = contract ? companiesFor(cover, contract).choices : [];
  const payers = book.units.filter((u) => u.status !== 'DEACTIVATED').map((u) => ({ value: u.id, label: `${u.name}（${u.id}）` }));
  return (
    <section className="space-y-3">
      <Slot label="客户合同" must issue={issue('contract')} as="div">
        <div data-wrong={issue('contract') ? '' : undefined}>
          <SearchableSelect ariaLabel="客户合同" options={contracts} value={contractKey} disabled={fixed} onChange={onContract} />
        </div>
      </Slot>
      {contract ? (
        <div className="grid grid-cols-2 gap-3">
          <Slot label="由我们哪家公司结" must issue={issue('legalEntity')} as="div">
            <div data-wrong={issue('legalEntity') ? '' : undefined}>
              <SearchableSelect
                ariaLabel="由我们哪家公司结"
                options={companies.map((id) => ({ value: id, label: `${companyOfEntity(book, id)?.short ?? id}（${id}）` }))}
                value={draft.legalEntity}
                onChange={(legalEntity) => onChange({ legalEntity })}
              />
            </div>
          </Slot>
          <Slot label="和谁结" must issue={issue('counterparty')} as="div">
            <div data-wrong={issue('counterparty') ? '' : undefined}>
              <SearchableSelect ariaLabel="和谁结" options={payers} value={draft.counterparty} onChange={(counterparty) => onChange({ counterparty })} />
            </div>
          </Slot>
        </div>
      ) : null}
    </section>
  );
}

function Methods({ value, methods, wrong, label, onChange }: { value: string; methods: readonly string[]; wrong: boolean; label: string; onChange: (method: string) => void }) {
  return (
    <span role="group" aria-label={label} className="st-seg" data-wrong={wrong ? '' : undefined}>
      {methods.map((m) => (
        <button key={m} type="button" aria-pressed={value === m} title={methodHints[m]} onClick={() => onChange(m)}>
          {methodName(m)}
        </button>
      ))}
    </span>
  );
}

function ItemCard({
  cover,
  draft,
  item,
  methods,
  used,
  rule,
  currencies,
  code,
  taken,
  issue,
  onChange,
  onRemove,
  onStart,
}: {
  cover: Cover;
  draft: SettleDraft;
  item: SettleItem;
  methods: readonly string[];
  used: readonly PickerOption[];
  rule: MasterRule | null | undefined;
  /** 启用范围没读到是 null：改成手填，收不收由服务端说。 */
  currencies: readonly PickerOption[] | null;
  code?: string;
  /** 这一项已经定过，或者有一份在审批。 */
  taken?: Fee;
  issue: (key: string) => string | undefined;
  onChange: (change: Partial<SettleItem>) => void;
  onRemove?: () => void;
  onStart: (start: SettleStart) => void;
}) {
  const listId = useId();
  const [ownCode, setOwnCode] = useState(false);
  const wrong = (field: string) => issue(`${item.id}.${field}`);
  const old = item.from?.record;
  const fixed = draft.mode === 'amend' || !!item.draft;
  const name = item.chargeScope.trim() || '这一项';
  const remove = onRemove ? (
    <button type="button" className="sw-icon !h-6 !w-6" aria-label={`去掉${name}`} title="去掉这一项" onClick={onRemove}>
      <X aria-hidden className="h-3.5 w-3.5" />
    </button>
  ) : null;
  const strange = !fixed && item.chargeScope.trim() && used.length > 0 && !used.some((o) => o.value === item.chargeScope.trim());
  const lines = ['chargeScope', 'method', 'currency', 'code'].flatMap((field) => (field === 'chargeScope' && taken ? [] : (wrong(field) ?? [])));
  return (
    <div className="st-item" role="group" aria-label={name}>
      {fixed ? (
        <>
          <div className="st-line" data-fixed="">
            <span className="min-w-0">
              <span className="block truncate type-value font-medium text-idpxyz-textBright">
                {item.chargeScope} <span className="font-normal text-idpxyz-text">{currencyLabel(item.currency)}</span>
              </span>
              <span className="block truncate font-mono type-caption leading-4 text-idpxyz-breadcrumb">{[item.draft?.objectId ?? old?.objectId, item.draft?.version].filter(Boolean).join(' ')}</span>
            </span>
            <span className="flex items-center gap-1">
              <Methods label={`${name}怎么结`} value={item.method} methods={methods} wrong={!!wrong('method')} onChange={(method) => onChange({ method })} />
              {remove}
            </span>
          </div>
          {old && draft.mode === 'amend' ? (
            <p className="mt-1.5 type-body text-idpxyz-breadcrumb">
              现在是{methodName(old.method)}，{dayText(old.effectiveStartsAt)} 起，{Number.isFinite(item.from!.endsAt) ? untilText(new Date(item.from!.endsAt).toISOString()) : '不定到期日'}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <div className="st-line">
            <span className="min-w-0">
              <input
                aria-label="哪项费用"
                className={inputClass}
                placeholder="哪项费用，如运费"
                list={used.length ? listId : undefined}
                value={item.chargeScope}
                data-wrong={wrong('chargeScope') || taken ? '' : undefined}
                onChange={(e) => onChange({ chargeScope: e.target.value })}
              />
              {used.length ? (
                <datalist id={listId}>
                  {used.map((o) => (
                    <option key={o.value} value={o.value} label={o.label} />
                  ))}
                </datalist>
              ) : null}
            </span>
            <Methods label={`${name}怎么结`} value={item.method} methods={methods} wrong={!!wrong('method')} onChange={(method) => onChange({ method })} />
            <span data-wrong={wrong('currency') ? '' : undefined}>
              {currencies ? (
                <SearchableSelect ariaLabel={`${name}的币种`} emptyLabel="币种" options={currencies} value={item.currency} unknownNote={notEnabledNote} onChange={(currency) => onChange({ currency })} />
              ) : (
                <input aria-label={`${name}的币种`} className={inputClass + ' font-mono'} placeholder="如 CNY" value={item.currency} onChange={(e) => onChange({ currency: e.target.value.toUpperCase() })} />
              )}
            </span>
            {remove}
          </div>
          {taken ? <Taken fee={taken} onStart={onStart} /> : null}
          {strange && !taken ? <p className="mt-1.5 type-body text-[color:var(--ds-status-warning-fg)]">别处还没有用过这个名字。它要和合同、接单依据写得一模一样，先看看是不是写错了。</p> : null}
          {old ? (
            <p className="mt-1.5 type-body text-idpxyz-breadcrumb">
              合同上一版是{methodName(old.method)}，接着 {old.objectId} 出新版
            </p>
          ) : rule === null || ownCode ? (
            <label className="mt-2 flex items-center gap-2 type-body text-idpxyz-text">
              编号
              <input
                aria-label={`${name}的编号`}
                className={inputClass + ' !w-44 font-mono'}
                placeholder={rule ? `空着自动排，${code ?? ''}` : '给这一条起个编号'}
                value={item.code}
                data-wrong={wrong('code') ? '' : undefined}
                onChange={(e) => onChange({ code: e.target.value })}
              />
            </label>
          ) : (
            <p className="mt-1.5 flex items-center gap-2 type-body text-idpxyz-breadcrumb">
              <span>
                编号 <span className="font-mono">{code}</span>，提交时自动排
              </span>
              {rule?.allowManual ? (
                <button type="button" className={linkClass} onClick={() => setOwnCode(true)}>
                  自己填
                </button>
              ) : null}
            </p>
          )}
        </>
      )}
      {lines.map((line) => (
        <Wrong key={line}>{line}</Wrong>
      ))}
    </div>
  );
}

/** 这一项已经定过：说清现在是什么，给去改它的路。 */
function Taken({ fee, onStart }: { fee: Fee; onStart: (start: SettleStart) => void }) {
  const over = fee.term && (fee.state === 'over' || fee.term.stage === 'past');
  const waiting = fee.draft;
  return (
    <p className="mt-1.5 type-body text-idpxyz-danger">
      {waiting ? `这一项有一份${waiting.status === 'APPROVED' ? '待发布的' : '审批稿'} ${waiting.objectId} ${waiting.version}${fee.why ? '，' + fee.why : ''}` : `这一项定过了，${over ? '已经到期' : '现在是' + methodName(fee.term!.record.method)}`}
      {waiting && readyToPublish(waiting, Date.now()) === false ? null : (
        <button type="button" className={linkClass + ' ml-2'} onClick={() => onStart(waiting ? { kind: waiting.status === 'APPROVED' ? 'publish' : 'revise', feeKey: fee.key } : { kind: over ? 'renew' : 'amend', feeKeys: [fee.key] })}>
          {waiting ? (waiting.status === 'APPROVED' ? '发布它' : '改这份审批稿') : over ? '给它续期' : '改这一条'}
        </button>
      )}
    </p>
  );
}

function Period({ cover, draft, zone, custom, issue, onCustom, onChange }: { cover: Cover; draft: SettleDraft; zone: string; custom: boolean; issue: (key: string) => string | undefined; onCustom: (custom: boolean) => void; onChange: (change: Partial<SettleDraft>) => void }) {
  const contract = cover.contracts.get(draft.contractKey)!;
  const now = Date.now();
  const span = contractSpan(contract, now);
  const untilContract = span.endsAt ? untilText(span.endsAt) : '不定到期日';
  const day = (label: string, key: 'startsAt' | 'endsAt', value: string, put: (day: string) => string, note?: string) => (
    <Slot label={label} issue={issue(key)}>
      <input type="date" max="9999-12-30" className={inputClass} value={value} data-wrong={issue(key) ? '' : undefined} onChange={(e) => onChange({ [key]: put(e.target.value) })} />
      {note ? <span className="mt-1 block type-body text-idpxyz-breadcrumb">{note}</span> : null}
    </Slot>
  );
  const starts = day('从哪天起', 'startsAt', firstDay(draft.startsAt, zone), (d) => dayStart(d, zone));
  if (draft.mode === 'amend') {
    // 都已经到期的没有「和现在的一样」可选。
    const keep = draft.items.some((i) => i.from && i.from.stage !== 'past');
    const choice = custom ? 'day' : draft.endsAt === null ? 'keep' : draft.endsAt === span.endsAt ? 'contract' : 'day';
    return (
      <section>
        <div className="grid grid-cols-2 gap-3">
          {starts}
          <Slot label="到哪天" issue={choice === 'day' ? undefined : issue('endsAt')}>
            <select
              className={selectClass}
              value={choice}
              data-wrong={choice !== 'day' && issue('endsAt') ? '' : undefined}
              onChange={(e) => {
                onCustom(e.target.value === 'day');
                if (e.target.value === 'keep') onChange({ endsAt: null });
                else if (e.target.value === 'contract') onChange({ endsAt: span.endsAt });
                else onChange({ endsAt: draft.endsAt ?? span.endsAt });
              }}
            >
              {keep ? <option value="keep">和现在的一样</option> : null}
              <option value="contract">跟合同一样</option>
              <option value="day">另选一天</option>
            </select>
            {choice === 'contract' ? <span className="mt-1 block type-body text-idpxyz-breadcrumb">{untilContract}</span> : null}
          </Slot>
        </div>
        {choice === 'day' ? <div className="mt-3 grid grid-cols-2 gap-3"><span />{day('最后一天（含）', 'endsAt', finalDay(draft.endsAt ?? '', zone), (d) => dayEnd(d, zone), '空着就是不定到期日')}</div> : null}
      </section>
    );
  }
  const follows = !custom && sameAsContract(draft, contract, now);
  return (
    <section>
      <label className="flex items-start gap-2 type-value text-idpxyz-text">
        <input
          type="checkbox"
          className="mt-1 h-3.5 w-3.5"
          checked={follows}
          onChange={(e) => {
            onCustom(!e.target.checked);
            if (e.target.checked) onChange(contractSpan(contract, Date.now()));
          }}
        />
        <span>
          有效期跟合同一样
          <span className="block type-body text-idpxyz-breadcrumb">
            {follows && Date.parse(contract.record?.effectiveStartsAt ?? '') > now ? `合同 ${dayText(contract.record!.effectiveStartsAt)} 才开始，这里从现在起先定好，` : `${dayText(span.startsAt)} 起，`}
            {untilContract}
          </span>
        </span>
      </label>
      {follows ? null : (
        <div className="mt-3 grid grid-cols-2 gap-3">
          {starts}
          {day('最后一天（含）', 'endsAt', finalDay(draft.endsAt ?? '', zone), (d) => dayEnd(d, zone), '空着就是不定到期日')}
        </div>
      )}
      {follows && (issue('startsAt') || issue('endsAt')) ? <Wrong>{issue('startsAt') ?? issue('endsAt')}</Wrong> : null}
    </section>
  );
}

function ItemLines({ cover, draft, item, code, version, closes, children }: { cover: Cover; draft: SettleDraft; item: SettleItem; code?: string; version?: string; closes?: boolean; children?: ReactNode }) {
  const words = itemWords(cover, draft, item, Date.now());
  const before = [words.before, words.olds ? (closes ? `旧版 ${words.olds} 从那天起让位` : `旧版 ${words.olds} 到发布时让位，那时写明凭什么改`) : ''].filter(Boolean).join('；');
  return (
    <li className="sw-list-item !items-start !px-3 !py-2.5">
      <span className="min-w-0 flex-1">
        <span className="block type-value font-medium text-idpxyz-textBright">{words.title}</span>
        <span className="block type-body text-idpxyz-text">{words.period}</span>
        {before && !children ? <span className="block type-body text-idpxyz-text">{before}</span> : null}
        {children}
      </span>
      <span className="shrink-0 pt-0.5 font-mono type-body text-idpxyz-breadcrumb">{[code, version].filter(Boolean).join(' ')}</span>
    </li>
  );
}

const stageWords = (job: Job, now: number): string => {
  if (job.stage === 'ready') return job.busy ? '正在提交…' : '等着提交';
  if (job.stage === 'submitted') return job.busy ? '正在批准…' : '已提交，等批准';
  if (job.stage === 'approved') return job.busy ? '正在发布…' : waitsForStart(job, now) ? `已批准，${dayText(job.startsAt)} 才能发布` : '已批准，还没发布';
  if (job.stage === 'published') return job.busy && job.yields.length ? '已发布，正在让旧版让位…' : job.yields.length ? '已发布，旧版还没让位' : '已发布';
  return '已发布';
};
/** 提交以后逐项说到哪了；哪一项卡住，写明原因，从那一步接着办。 */
function Running({
  cover,
  draft,
  jobs,
  busy,
  versions,
  toPublish,
  onRun,
  onBack,
  onClose,
}: {
  cover: Cover;
  draft: SettleDraft;
  jobs: readonly Job[];
  busy: boolean;
  versions: ReadonlyMap<string, string>;
  toPublish: boolean;
  onRun: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const now = Date.now();
  const unsent = jobs.filter((j) => j.stage === 'ready').length;
  // 卡在别处才办得了的（等别人批、审批稿被改过），再点一次也没用。
  const again = jobs.filter((j) => !j.elsewhere && !finished(j, toPublish, now)).length;
  const away = jobs.find((j) => j.elsewhere);
  return (
    <div className="space-y-4">
      <ul className="rounded-lg border border-idpxyz-border" aria-label="办到哪了">
        {jobs.map((job) => (
          <ItemLines key={job.item.id} {...{ cover, draft, item: job.item }} code={job.objectId} version={job.version || versions.get(job.item.id)}>
            <span role="status" className={'mt-0.5 flex items-start gap-1.5 type-body ' + (job.issue ? 'text-idpxyz-danger' : 'text-idpxyz-text')}>
              {job.busy ? (
                <LoaderCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-idpxyz-breadcrumb" />
              ) : job.issue ? (
                <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : job.stage !== 'ready' ? (
                <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-success-fg)]" />
              ) : null}
              <span className="min-w-0">
                {job.issue && job.stage !== 'ready' ? stageWords({ ...job, busy: false }, now) + '。' : ''}
                {job.issue || stageWords(job, now)}
              </span>
            </span>
          </ItemLines>
        ))}
      </ul>
      {away && !busy ? (
        <a className={linkClass} href={pendingPublicationsHash(jobs.filter((j) => j.elsewhere).length === 1 ? away.objectId : '')}>
          去「待批准发布」接着办
        </a>
      ) : null}
      <Footer>
        {unsent && !busy ? (
          <Button type="button" variant="outline" className={outline + ' mr-auto'} onClick={onBack}>
            回去改
          </Button>
        ) : null}
        <Button type="button" variant="outline" className={outline} onClick={onClose}>
          {busy ? '停下' : again ? '先这样' : '好了'}
        </Button>
        {again || busy ? (
          <Button type="button" variant="default" className={primaryActionClass + ' type-body'} disabled={busy} onClick={onRun}>
            {busy ? '正在办…' : `再试${again > 1 ? `这 ${again} 项` : '一次'}`}
          </Button>
        ) : null}
      </Footer>
    </div>
  );
}
