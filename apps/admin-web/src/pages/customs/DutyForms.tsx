// 「税费与扣货」右栏里的四张表单：定谁付、对付款、扣货、放货。
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Hand, PackageCheck, Receipt, Wallet } from 'lucide-react';
import { invalidateAnswers, loaderKey } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { startNow, type Start } from '../network/network-draft';
import { Choice, FormFrame, momentText, readWall, StartField } from '../network/network-fields';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { registrationGroup } from '../party/unsaved-guard';
import { useKept } from '../party/use-party-network';
import { useSheetForm } from '../party/WorkspaceFrame';
import { listSettlementFundsApplications, type ExternalFundsFactRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { casesHash } from './cases-address';
import { stepLabel, stepsOf } from './customs-book';
import type { PayerChoice } from './customs-draft';
import { KnownInput, PayerField } from './customs-fields';
import type { DutyVerificationRecord } from './api';
import {
  assignDraftOf,
  assignIssues,
  assignJobs,
  axesOf,
  blankPay,
  decisionsFor,
  holdIssues,
  holdJob,
  itemKey,
  newId,
  owing,
  partiesOf,
  payEffect,
  payIssues,
  payJobs,
  releaseIssues,
  releaseJob,
  releasesFor,
  runDuty,
  targetsOf,
  type AssignDraft,
  type DutyJob,
  type HoldDraft,
  type Landed,
  type PayDraft,
  type ReleaseDraft,
} from './duty-draft';
import { checkState, coverageWords, deltaWords, stateWords, validityWords, type BatchEntry, type DutyBook, type DutyEntry, type HoldEntry } from './duty-book';
import { batchNote, batchTitle, dutyKey, dutyTitle, holdKey, holdReason, holdTitle, sourceText } from './duty-tree';
import { everyPage } from './every-page';
import { customsAnswersDomain } from './use-customs-book';

/** 海关核的税、作的决定都录在清关单上：直接打开这一批的那一张。 */
const caseHref = (batch: BatchEntry | undefined) => casesHash({ open: batch?.case?.case });
const everyFunds = () => everyPage((after) => listSettlementFundsApplications({ pageSize: 200 }, after), (body) => body.facts);
/** 登过的收付款；没读到是空。 */
export function useFunds(): { facts: ExternalFundsFactRecord[] | null; pending: boolean; retry: () => void } {
  const read = useKept(everyFunds, { key: loaderKey('settlement', everyFunds) });
  return { facts: read.body, pending: read.answer === null || (read.body === null && read.query.fetching), retry: read.query.retry };
}
export const fundsText = (row: ExternalFundsFactRecord) => `${labelFor(row.kind)} ${formatMoney(row.amount, row.currency)}，${momentText(row.occurredAt)}（${row.fact}）`;

export interface DutyFormProps {
  book: DutyBook;
  nameOf: (reference: string) => string;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 办完落到哪一行、说什么。 */
  onDone: (key: string, said: string) => void;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const mark = (issue?: string) => (issue ? '' : undefined);
/** 打开时那一份：填到一半别人改了册子，眼前的不换。没得选、要先去别的页录的那几种，录好回来就照新的来。 */
function useOpened<Value>(now: Value, waiting: (value: Value) => boolean): Value {
  const [held, setHeld] = useState(now);
  if (held === now || !waiting(held)) return held;
  setHeld(now);
  return now;
}

function useDutyWrite({ unsaved, onDirty, onDone }: { unsaved: boolean; onDirty: DutyFormProps['onDirty']; onDone: () => void }) {
  const [state, setState] = useState({ busy: false, alarm: '', tried: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('customs-duty'), { unsaved, running: state.busy, onDirty });
  const landed = useRef<Landed>(new Map());
  const running = useRef(false);
  const stop = (alarm: string) => setState({ busy: false, alarm, tried: true });
  const write = async (wrong: boolean, jobs: readonly DutyJob[]) => {
    if (running.current) return;
    if (wrong) {
      stop('');
      return point();
    }
    running.current = true;
    setState({ busy: true, alarm: '', tried: true });
    const issue = await runDuty(jobs, new Date().toISOString(), landed.current, () => live.current);
    running.current = false;
    if (!live.current) return;
    if (issue) {
      invalidateAnswers([customsAnswersDomain]);
      return stop(issue);
    }
    finish();
    onDone();
  };
  return { ...state, form, write, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}

const Note = ({ good, children }: { good?: boolean; children: ReactNode }) => {
  const Icon = good ? CircleCheck : CircleAlert;
  const tone = good ? 'success' : 'warning';
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border px-3 py-2 type-body text-idpxyz-text" style={{ borderColor: `var(--ds-status-${tone}-border)` }}>
      <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: `var(--ds-status-${tone}-fg)` }} />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
};
/** 在几条里选一条，或者勾几条：每条两行字，点哪儿都行。 */
function Pick({ label, options, chosen, many, wrong, onChange }: { label: string; options: readonly { value: string; first: string; second?: string }[]; chosen: readonly string[]; many?: boolean; wrong?: boolean; onChange: (chosen: string[]) => void }) {
  return (
    <span role={many ? 'group' : 'radiogroup'} aria-label={label} className="block space-y-1.5" data-wrong={wrong ? '' : undefined}>
      {options.map((option) => (
        <label key={option.value} className={'flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 type-body ' + (chosen.includes(option.value) ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border')}>
          <input type={many ? 'checkbox' : 'radio'} name={label} className="mt-1" checked={chosen.includes(option.value)} onChange={(e) => onChange(many ? options.map((o) => o.value).filter((v) => (v === option.value ? e.target.checked : chosen.includes(v))) : [option.value])} />
          <span className="min-w-0">
            <span className="block break-words text-idpxyz-text">{option.first}</span>
            {option.second ? <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{option.second}</span> : null}
          </span>
        </label>
      ))}
    </span>
  );
}
/** 勾几项。 */
function Checks({ label, options, chosen, wrong, onChange }: { label: string; options: readonly { value: string; label: string }[]; chosen: readonly string[]; wrong?: boolean; onChange: (chosen: string[]) => void }) {
  return (
    <span role="group" aria-label={label} className="flex flex-wrap gap-x-4 gap-y-1.5" data-wrong={wrong ? '' : undefined}>
      {options.map((option) => (
        <label key={option.value} className="inline-flex cursor-pointer items-center gap-1.5 type-body text-idpxyz-text">
          <input type="checkbox" checked={chosen.includes(option.value)} onChange={(e) => onChange(e.target.checked ? options.map((o) => o.value).filter((v) => v === option.value || chosen.includes(v)) : chosen.filter((v) => v !== option.value))} />
          {option.label}
        </label>
      ))}
    </span>
  );
}

export function AssignForm({ batch, duty, waive, book, nameOf, onDirty, onClose, onDone }: DutyFormProps & { batch: BatchEntry; duty?: string; /** 打开就是「不用付」。 */ waive?: boolean }) {
  const base = useOpened(book.byKey.get(batch.key) ?? batch, (now) => !owing(now).length);
  const [initial] = useState(() => assignDraftOf(base, duty, waive));
  const [draft, setDraft] = useState(initial);
  const open = base.duties.filter((entry) => entry.state === 'unassigned');
  const free = owing(base);
  // 海关一笔都还没核的，「不用付」说的是整批，一批登一次；核下来了就逐笔说。
  const assessed = base.duties.some((entry) => entry.duty);
  const waivable = free.length > 0 || (!assessed && !base.duties.length);
  const both = waivable && (open.length > 0 || !assessed);
  const pay = both ? draft.mode === 'pay' : !waivable || open.length > 0;
  const filled: AssignDraft = { ...draft, mode: pay ? 'pay' : 'waive' };
  const write = useDutyWrite({
    unsaved: !same(draft, initial),
    onDirty,
    onDone: () => (pay ? onDone(dutyKey(base.key, draft.duty), '定好了谁付') : onDone(dutyKey(base.key, free.length ? draft.waived[0] : ''), !free.length ? '登好了，这一批不用付税' : draft.waived.length > 1 ? `登好了，这 ${draft.waived.length} 笔不用付` : '登好了，这一笔不用付')),
  });
  const patch = (change: Partial<AssignDraft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const issues = assignIssues(filled, base);
  const none = pay && !open.length;
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const before = open.find((entry) => entry.duty === draft.duty)?.before;
  const named = (value: string) => (nameOf(value.trim()) === value.trim() ? '' : nameOf(value.trim()));
  const lineOf = (entry: DutyEntry) => ({ value: entry.duty, first: dutyTitle(entry), second: [entry.result?.rawSemantics ? sourceText(entry.duty) : '', entry.result ? `${momentText(entry.result.occurredAt ?? entry.result.recordedAt)} 核的` : '', entry.before ? '海关改过' : '', entry.told ? `${stateWords[entry.state].label}，定的 ${nameOf(entry.told.obligor)}付` : ''].filter(Boolean).join('，') });
  return (
    <FormFrame icon={Receipt} title={both ? '定要不要付税、谁付' : pay ? '定税费谁付' : '登记不用付'} intro={`${batchTitle(base)}，${batchNote(base)}`} write={write} submit={none ? null : pay ? '登记谁付' : '登记不用付'} onClose={onClose} onSubmit={() => void write.write(Object.keys(issues).length > 0, assignJobs(base, filled))}>
      {both ? (
        <Slot label={assessed ? '要不要付' : '这一批要不要付税'} as="div">
          <Choice
            label={assessed ? '要不要付' : '这一批要不要付税'}
            options={[
              { value: 'pay', label: '要付' },
              { value: 'waive', label: '不用付' },
            ]}
            value={draft.mode}
            onChange={(mode) => patch({ mode })}
          />
        </Slot>
      ) : null}
      {none ? (
        <Note>
          {assessed ? '海关核下来的税费都定过谁付、或者登过不用付了。' : '海关核了多少税还没录进来。'}
          要付的，先到
          <a className={linkClass} href={caseHref(base)}>
            清关单
          </a>
          里录入海关核定的税费，再回来定谁付。
        </Note>
      ) : (
        <>
          {pay ? (
            <Slot label="哪一笔税费" must as="div" issue={see.duty}>
              <Pick label="哪一笔税费" options={open.map(lineOf)} chosen={[draft.duty]} wrong={!!see.duty} onChange={([value]) => {
                const last = base.duties.find((entry) => entry.duty === value)?.before;
                patch({ duty: value, ...(last ? { obligor: last.obligor, target: last.target } : {}) });
              }} />
              {before ? <Hint>海关改过这笔税费，谁付照上一份带好了；付款要按新的再对一次</Hint> : null}
            </Slot>
          ) : (
            <>
              {free.length ? (
                <Slot label="哪几笔不用付" must as="div" issue={see.waived}>
                  <Pick many label="哪几笔不用付" options={free.map(lineOf)} chosen={draft.waived} wrong={!!see.waived} onChange={(waived) => patch({ waived })} />
                  <Hint>没勾的照样要付；海关以后再核下来的，另外再定</Hint>
                </Slot>
              ) : null}
              <Slot label="为什么不用付" must issue={see.reason}>
                <input className={inputClass} placeholder={free.length ? '如 海关作废了这份税单' : '如 货值低于起征点'} value={draft.reason} data-wrong={mark(see.reason)} onChange={(e) => patch({ reason: e.target.value })} />
                {free.length ? null : <Hint>说的是整批；以后海关又核下来的，另外再定</Hint>}
              </Slot>
            </>
          )}
          <Slot label={pay ? '照哪份文件付' : '哪份文件说不用付'} must issue={see.requirement}>
            <input className={inputClass} placeholder={pay ? '如 税款缴款书的编号' : '如 免税通知的编号'} value={draft.requirement} data-wrong={mark(see.requirement)} onChange={(e) => patch({ requirement: e.target.value })} />
          </Slot>
          <Slot label={pay ? '谁该付' : '这批的纳税人'} must issue={see.obligor}>
            <KnownInput id="obligors" label={pay ? '谁该付' : '这批的纳税人'} known={partiesOf(base, book)} nameOf={nameOf} placeholder="如 我们的公司主体，或收件人" value={draft.obligor} wrong={!!see.obligor} onChange={(obligor) => patch({ obligor })} />
            {see.obligor ? null : <Hint>{named(draft.obligor) || '税法上该付的那一方，不一定是掏钱的那一方'}</Hint>}
          </Slot>
          <Slot label={pay ? '交给谁去付' : '告诉谁'} must issue={see.target}>
            <KnownInput id="targets" label={pay ? '交给谁去付' : '告诉谁'} known={targetsOf(book)} nameOf={nameOf} placeholder="如 财务，或报关行" value={draft.target} wrong={!!see.target} onChange={(target) => patch({ target })} />
            {named(draft.target) && !see.target ? <Hint>{named(draft.target)}</Hint> : null}
          </Slot>
          <Hint>{pay ? '登了就不能改；海关改了税费，再按新的定一次' : '登了就不能改；以后又要付了，等海关另核一份再定'}</Hint>
        </>
      )}
    </FormFrame>
  );
}

const optionsOf = (words: Record<string, string>) => Object.entries(words).map(([value, label]) => ({ value, label }));

export function PayForm({ batch, duty, book, onDirty, onClose, onDone }: DutyFormProps & { batch: BatchEntry; duty: DutyEntry }) {
  const [base] = useState(batch);
  const [entry] = useState(duty);
  const [records] = useState(book.records);
  const last = entry.checks[0];
  const [initial] = useState<PayDraft>(() => (last ? { ...blankPay, funds: last.funds, basis: last.basis } : blankPay));
  const [draft, setDraft] = useState(initial);
  const write = useDutyWrite({ unsaved: !same(draft, initial), onDirty, onDone: () => onDone(dutyKey(base.key, entry.duty), checkState(axesOf(draft) as Pick<DutyVerificationRecord, 'coverage' | 'delta' | 'validity'>) === 'paid' ? '付款对好了，这一笔付清了' : '记下来了，这一笔还没付清') });
  const patch = (change: Partial<PayDraft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const { facts, pending, retry } = useFunds();
  const asking = !!records.payers && !records.payers.some((row) => row.procedure === base.procedure);
  const issues = payIssues(draft, asking);
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const paid = useMemo(() => [...(facts ?? [])].sort((a, b) => Number(b.kind === 'PAYMENT_CONFIRMED') - Number(a.kind === 'PAYMENT_CONFIRMED') || Date.parse(b.occurredAt) - Date.parse(a.occurredAt)), [facts]);
  const fact = paid.find((row) => row.fact === draft.funds);
  const effect = payEffect(draft, base, records.rules, entry.duty);
  const axis = (key: 'coverage' | 'delta' | 'validity', label: string, words: Record<string, string>) => (
    <Slot label={label} must as="div" issue={see[key]}>
      <span className="block" data-wrong={mark(see[key])}>
        <SearchableSelect ariaLabel={label} options={optionsOf(words)} value={draft[key]} onChange={(value) => patch({ [key]: value })} />
      </span>
    </Slot>
  );
  return (
    <FormFrame icon={Wallet} title="对付款" intro={`${dutyTitle(entry)}，${batchTitle(base)}`} write={write} submit="登记核对" onClose={onClose} onSubmit={() => void write.write(Object.keys(issues).length > 0 || !fact, fact ? payJobs(base, entry.duty, draft, fact.version, asking) : [])}>
      <Slot label="是哪一笔付款" must as="div" issue={see.funds ?? (write.tried && !fact && draft.funds ? '这笔付款现在读不到，重新选一笔' : undefined)}>
        <span className="block" data-wrong={mark(write.tried && !fact ? 'x' : undefined)}>
          {pending ? (
            <Hint>正在读收付款…</Hint>
          ) : facts === null ? (
            <Note>
              收付款没有读到。
              <button type="button" className={linkClass} onClick={retry}>
                再读一次
              </button>
            </Note>
          ) : paid.length ? (
            <SearchableSelect ariaLabel="是哪一笔付款" options={paid.map((row) => ({ value: row.fact, label: fundsText(row) }))} value={draft.funds} onChange={(funds) => patch({ funds })} />
          ) : (
            <Hint>还没有登过收付款</Hint>
          )}
        </span>
        <Hint>
          没有这一笔？先到
          <a className={linkClass} href="#/settlement-application">
            收付款核销
          </a>
          登上，再回来对
        </Hint>
        {fact && fact.kind !== 'PAYMENT_CONFIRMED' ? <Note>这一笔是「{labelFor(fact.kind)}」，不是付出去的钱，核一下是不是选错了。</Note> : null}
      </Slot>
      <Slot label="付清了吗" must as="div" issue={see.clear}>
        <Choice
          label="付清了吗"
          options={[
            { value: 'yes', label: '付清了' },
            { value: 'no', label: '没付清，或说不准' },
          ]}
          value={draft.clear as 'yes' | 'no'}
          wrong={!!see.clear}
          onChange={(clear) => patch({ clear })}
        />
        {draft.clear === 'yes' ? <Hint>全付上了，不多不少，这笔钱作数</Hint> : null}
      </Slot>
      {draft.clear === 'no' ? (
        <>
          {axis('coverage', '付上多少', coverageWords)}
          {axis('delta', '差多少', deltaWords)}
          {axis('validity', '这笔钱作不作数', validityWords)}
        </>
      ) : null}
      <Slot label="凭什么认定付的就是这一笔" must issue={see.basis}>
        <input className={inputClass} placeholder="如 缴款书编号和银行回单一致" value={draft.basis} data-wrong={mark(see.basis)} onChange={(e) => patch({ basis: e.target.value })} />
        <Hint>金额一样、日子相近都不算，要有写着这笔税费的凭证</Hint>
      </Slot>
      {asking ? <PayerField must wrong={!!see.payer} value={draft.payer} onChange={(payer: PayerChoice) => patch({ payer })} /> : null}
      {effect ? <Note good={effect.go}>{effect.text}</Note> : null}
    </FormFrame>
  );
}

/** 哪些扣货你能登。 */
export interface HoldRights {
  customs: boolean;
  own: boolean;
}
export function HoldForm({ batch, free, decision, rights, book, onDirty, onClose, onDone }: DutyFormProps & { batch?: BatchEntry; /** 批次只是先替人选上，还能换。 */ free?: boolean; decision?: string; rights: HoldRights }) {
  const [id] = useState(() => newId('HOLD', new Date()));
  const [initial] = useState<HoldDraft>(() => ({ by: decision || !rights.own ? 'customs' : 'own', batch: batch?.key ?? '', parcels: [], decision: decision ?? '', steps: [], source: '', basis: '', condition: '' }));
  const [draft, setDraft] = useState(initial);
  const [start, setStart] = useState<Start>(startNow);
  const write = useDutyWrite({ unsaved: !same(draft, initial) || start.mode === 'at', onDirty, onDone: () => onDone(holdKey(draft.batch, `${draft.by}:${id}`), '扣下了') });
  const patch = (change: Partial<HoldDraft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const own = draft.by === 'own';
  const none = (from: DutyBook) => !own && !!draft.batch && !decisionsFor(from.byKey.get(draft.batch), from.records.results).length;
  const opened = useOpened(book, none);
  const held = opened.byKey;
  const entry = held.get(draft.batch);
  const usable = decisionsFor(entry, opened.records.results);
  const at = start.mode === 'at' ? (readWall(start.at) ?? undefined) : undefined;
  const late = own && start.mode === 'at' ? (!at ? '填一个时间' : Date.parse(at) > Date.now() ? '还没到的时间不能填' : '') : '';
  const issues = holdIssues(draft);
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const steps = stepsOf(entry?.direction ?? 'IMPORT', 2);
  const candidates = [...held.values()].filter((one) => one.live).sort((a, b) => Number(b.open) - Number(a.open) || Date.parse(b.unit!.formedAt) - Date.parse(a.unit!.formedAt)).map((one) => ({ value: one.key, label: [batchTitle(one), one.waybill && `运单 ${one.waybill}`].filter(Boolean).join('，') }));
  const sources = [...new Set((book.records.internal ?? []).map((row) => row.source))];
  return (
    <FormFrame icon={Hand} title="扣货" intro={entry ? `${batchTitle(entry)}，${batchNote(entry)}` : '哪一批、谁要扣、拦在哪几步'} write={write} submit={none(opened) ? null : '扣下'} onClose={onClose} onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [holdJob(draft, id, at)])}>
      {rights.customs && rights.own ? (
        <Slot label="谁要扣" as="div">
          <Choice
            label="谁要扣"
            options={[
              { value: 'own', label: '我们自己' },
              { value: 'customs', label: '海关' },
            ]}
            value={draft.by}
            onChange={(by) => patch({ by })}
          />
        </Slot>
      ) : null}
      {batch && !free ? null : (
        <Slot label="哪一批" must as="div" issue={see.batch}>
          <span className="block" data-wrong={mark(see.batch)}>
            <SearchableSelect ariaLabel="哪一批" options={candidates} value={draft.batch} onChange={(value) => patch({ batch: value, parcels: [], decision: '', steps: draft.steps.filter((step) => stepsOf(held.get(value)?.direction ?? 'IMPORT', 2).includes(step)) })} />
          </span>
        </Slot>
      )}
      {own && entry && entry.parcels.length > 1 ? (
        <Slot label="扣哪几件" as="div">
          <Checks label="扣哪几件" options={entry.parcels.map((parcel) => ({ value: parcel, label: parcel }))} chosen={draft.parcels} onChange={(parcels) => patch({ parcels })} />
          <Hint>一件都不勾就是整批扣</Hint>
        </Slot>
      ) : null}
      {!own && entry ? (
        usable.length ? (
          <Slot label="照海关的哪一条决定" must as="div" issue={see.decision}>
            <Pick label="照海关的哪一条决定" options={usable.map((row) => ({ value: row.source, first: row.rawSemantics?.trim() || sourceText(row.source), second: [labelFor(row.layer ?? ''), momentText(row.occurredAt ?? row.recordedAt), row.rawSemantics ? sourceText(row.source) : ''].filter(Boolean).join('，') }))} chosen={[draft.decision]} wrong={!!see.decision} onChange={([value]) => patch({ decision: value })} />
            <Hint>从决定上写的时间起扣，扣的是整批</Hint>
          </Slot>
        ) : (
          <Note>
            {entry.decisions.some((row) => entry.torn.has(row.source)) ? '海关对这一批给过两种说法，弄清哪一份作数以前哪一份都不能照着扣。哪一份作数，就按它的原文再录一份、写明更正另一份：先到' : '这一批没有能拿来扣货的海关决定。先到'}
            <a className={linkClass} href={caseHref(entry)}>
              清关单
            </a>
            {entry.decisions.some((row) => entry.torn.has(row.source)) ? '里录。' : '里录入海关的查验或处置决定。'}
          </Note>
        )
      ) : null}
      {none(opened) ? null : (
        <Slot label="拦在哪几步" must as="div" issue={see.steps}>
          <Checks label="拦在哪几步" options={steps.map((step) => ({ value: step, label: stepLabel(step, entry?.direction) }))} chosen={draft.steps} wrong={!!see.steps} onChange={(value) => patch({ steps: value as HoldDraft['steps'] })} />
        </Slot>
      )}
      {own ? (
        <>
          <Slot label="为什么扣" must issue={see.basis}>
            <input className={inputClass} placeholder="如 申报品名和实物不符，待核" value={draft.basis} data-wrong={mark(see.basis)} onChange={(e) => patch({ basis: e.target.value })} />
          </Slot>
          <Slot label="怎样才能放" must issue={see.condition}>
            <input className={inputClass} placeholder="如 客户补上品牌授权书" value={draft.condition} data-wrong={mark(see.condition)} onChange={(e) => patch({ condition: e.target.value })} />
          </Slot>
          <Slot label="哪个部门扣的" must issue={see.source}>
            <KnownInput id="hold-sources" label="哪个部门扣的" known={sources} placeholder="如 合规部" value={draft.source} wrong={!!see.source} onChange={(source) => patch({ source })} />
            {see.source ? null : <Hint>以后只有这个部门能放</Hint>}
          </Slot>
          <StartField label="从何时起扣" words={['现在起', '更早的时间']} value={start} issue={write.tried ? late : ''} onChange={(value) => (write.edited(), setStart(value))} />
        </>
      ) : null}
      <Hint>{own ? '海关放行不会解除公司扣的货，要这边自己放' : '公司那边放了，也不等于海关放了'}</Hint>
    </FormFrame>
  );
}

export function ReleaseForm({ hold, batch, book, onDirty, onClose, onDone }: DutyFormProps & { hold: HoldEntry; batch: BatchEntry }) {
  // 摆在一批底下的只有和它有关的几项；放的时候整条都要看得见。
  const [base] = useState(() => book.holds.get(hold.key) ?? hold);
  const [id] = useState(() => newId('LIFT', new Date()));
  const customs = base.by === 'customs';
  // 同一件货在两批里时，海关的放行录在扣的那一批上。
  const homeOf = (from: DutyBook) => from.byKey.get(base.regulatory?.scope ?? '') ?? batch;
  const usableOf = (from: DutyBook) => releasesFor(base, homeOf(from), from.records.results);
  const opened = useOpened(book, (from) => customs && !usableOf(from).length);
  const usable = usableOf(opened);
  const [initial] = useState<ReleaseDraft>(() => ({ kind: 'RELEASE', covers: base.open.map(itemKey), result: usable.length === 1 ? usable[0].source : '', evidence: '', authority: '' }));
  const [draft, setDraft] = useState(initial);
  const [when, setWhen] = useState<Start>(startNow);
  const write = useDutyWrite({ unsaved: !same(draft, initial) || when.mode === 'at', onDirty, onDone: () => onDone(holdKey(batch.key, base.key), draft.kind === 'RELEASE' ? (draft.covers.length < base.open.length && !customs ? '放了选的几项' : '放了') : '确认了，继续扣着') });
  const patch = (change: Partial<ReleaseDraft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const at = when.mode === 'at' ? (readWall(when.at) ?? undefined) : undefined;
  const late = when.mode === 'at' && !customs ? (!at ? '填一个时间' : Date.parse(at) < Date.parse(base.since) ? `不能早于开始扣的 ${momentText(base.since)}` : Date.parse(at) > Date.now() ? '还没到的时间不能填' : '') : '';
  const issues = releaseIssues(draft, base.by);
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const none = customs && !usable.length;
  const unsure = base.open.some((item) => item.unsure);
  const releasing = draft.kind === 'RELEASE';
  const scoped = new Set(base.items.map((item) => item.scope)).size > 1;
  return (
    <FormFrame icon={PackageCheck} title={unsure ? '放货，或确认要扣' : '放货'} intro={`${holdTitle(base)}：${holdReason(base)}`} write={write} submit={none ? null : releasing ? '放货' : '确认要扣'} onClose={onClose} onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [releaseJob(base, draft, id, at)])}>
      {customs ? (
        none ? (
          <Note>
            海关还没有能拿来放的结果：要扣货以后来的「全部放行」，或者另一条决定；部分放行、附条件放行、两份对不上的都不行。海关给了结果，先到
            <a className={linkClass} href={caseHref(homeOf(opened))}>
              清关单
            </a>
            里录入。
          </Note>
        ) : (
          <Slot label="凭海关的哪一条放" must as="div" issue={see.result}>
            <Pick label="凭海关的哪一条放" options={usable.map((row) => ({ value: row.source, first: row.layer === 'RELEASE_RESULT' ? `全部放行${row.rawSemantics ? `：${row.rawSemantics}` : ''}` : row.rawSemantics?.trim() || sourceText(row.source), second: [labelFor(row.layer ?? ''), momentText(row.occurredAt ?? row.recordedAt), sourceText(row.source)].filter(Boolean).join('，') }))} chosen={[draft.result]} wrong={!!see.result} onChange={([result]) => patch({ result })} />
            {usable.find((row) => row.source === draft.result && row.layer !== 'RELEASE_RESULT') ? <Hint>这是一条决定，不是放行：先看原文，确实说了可以放再选它</Hint> : null}
          </Slot>
        )
      ) : (
        <>
          {unsure ? (
            <Slot label="怎么定" as="div">
              <Choice
                label="怎么定"
                options={[
                  { value: 'RELEASE', label: '放' },
                  { value: 'CONFIRM', label: '确认要扣' },
                ]}
                value={draft.kind}
                onChange={(kind) => patch({ kind, covers: base.open.filter((item) => kind === 'RELEASE' || item.unsure).map(itemKey) })}
              />
            </Slot>
          ) : null}
          {base.open.length > 1 ? (
            <Slot label={releasing ? '放哪几项' : '确认哪几项'} must as="div" issue={see.covers}>
              <Checks label={releasing ? '放哪几项' : '确认哪几项'} options={base.open.map((item) => ({ value: itemKey(item), label: scoped ? `${stepLabel(item.step, batch.direction)} ${item.scope}` : stepLabel(item.step, batch.direction) }))} chosen={draft.covers} wrong={!!see.covers} onChange={(covers) => patch({ covers })} />
              {hold.elsewhere ? <Hint>这一条还扣着别的批次里的货，一起列在这里</Hint> : null}
              {releasing && draft.covers.length < base.open.length && draft.covers.length ? <Hint>没选的几项继续扣着</Hint> : null}
            </Slot>
          ) : null}
          {base.internal ? <Hint>扣的时候说好的：{base.internal.condition}</Hint> : null}
          <Slot label={releasing ? '凭什么放' : '凭什么确认'} must issue={see.evidence}>
            <input className={inputClass} placeholder="如 客户 12 月 20 日补来的授权书" value={draft.evidence} data-wrong={mark(see.evidence)} onChange={(e) => patch({ evidence: e.target.value })} />
          </Slot>
          <Slot label="谁批的" must issue={see.authority}>
            <input className={inputClass} placeholder="如 合规部负责人" value={draft.authority} data-wrong={mark(see.authority)} onChange={(e) => patch({ authority: e.target.value })} />
          </Slot>
          <StartField label={releasing ? '何时放的' : '何时确认的'} words={['现在', '更早的时间']} value={when} issue={write.tried ? late : ''} onChange={(value) => (write.edited(), setWhen(value))} />
          <Hint>按「{base.internal?.source}」登记：谁扣的只有谁能放</Hint>
        </>
      )}
    </FormFrame>
  );
}
