// 「收付款核销」右栏里的几张表单：核销一笔钱、登一笔、更正、撤销。认下是付哪张单的和核多少一次办完；断了停在原处，再按一次接着办。
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Banknote, CircleAlert, CircleCheck, Pencil, Search, Undo2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import type { RegistrationResponseBody } from '../../components/registration';
import { invalidateAnswers } from '../../query/answers';
import { postMasterData } from '../catalogue-api';
import { KnownInput } from '../customs/customs-fields';
import { newId } from '../customs/duty-draft';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { startNow, type Start } from '../network/network-draft';
import { Choice, FormFrame, momentText, readWall, StartField } from '../network/network-fields';
import { DetailRow } from '../party/detail-primitives';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyMinorScale } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { visibilityAnswersDomain } from '../visibility/claim-api';
import type { ExternalFundsFactRecord, SettlementApplicationRecord } from './api';
import { fundsRegistrationEndpoints, listSettlementFundsApplications } from './api';
import { abs, applicationTitle, docWords, kindWords, moneyText, payableDoc, standing, type DocEntry, type FundsBook, type MoneyEntry } from './funds-book';
import { accountsFor, aimsOf, appliedWords, applyJobs, docsFor, moneyFor, momentIssue, reasons, restWords, roomOf, runFunds, splitOf, wholeText, type Aim, type ApplyDraft, type FundsJob, type Picked, type SentBook } from './funds-draft';
import { fundsReversalEndpoint } from './funds-decisions';
import { fundsCorrectionWarnings, fundsFactVersionAfter, type FundsCorrectionAnswer } from './funds-registrations';
import { majorAmountProblem, majorOfMinor, minorOfMajor } from './money';
import { problemNote } from './presentation';
import { usePaidPayables } from './use-funds-book';

export interface FundsFormProps {
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 办好以后停在哪一行、说一句什么；`warn` 是还要人接着看的。 */
  onDone: (key: string, title: string, said?: string, warn?: string) => void;
}
type Answer = FundsCorrectionAnswer & RegistrationResponseBody;
const send = (path: string, payload: Record<string, unknown>) => postMasterData<Answer>(path, payload);
const earlierNote = '上一次没等到答复的那次其实办成了，照的是上一次填的；这次改的没有办。看看对不对。';
const landedNote = '没等到答复的那次其实办成了，照的是当时填的。';
type Done = (answer: Answer | undefined, note?: string) => void;

/** 一份交上去的在不在册上：这笔钱登的版本、它的映射与核销里有没有那个编号。 */
function onBook(payload: Record<string, unknown>, facts: readonly ExternalFundsFactRecord[]): boolean {
  return facts.some((fact) => {
    if (payload.reversedAt) return fact.applications.some((each) => each.application === payload.applicationRef && !!each.reversedAt);
    if (fact.fact !== payload.factRef) return false;
    if (payload.applicationRef) return fact.applications.some((each) => each.application === payload.applicationRef);
    if (payload.mappingRef) return fact.mappings.some((each) => each.mapping === payload.mappingRef);
    if (payload.corrects) return fact.version === payload.version && fact.amount === String(payload.amountMinor) && (!payload.payerRef || fact.payer === payload.payerRef);
    return fact.kind === payload.kind && fact.amount === String(payload.amountMinor);
  });
}
/** `facts` 是手上的册子：没等到答复的那一份，重读看到了就当办好。`near` 是不在交的内容里时，到哪笔钱上去找。 */
function useFundsWrite({ unsaved, onDirty, facts, near }: { unsaved: boolean; onDirty: FundsFormProps['onDirty']; facts: readonly ExternalFundsFactRecord[]; near?: string }) {
  const [state, setState] = useState({ busy: false, alarm: '', tried: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('funds'), { unsaved: unsaved || state.busy, running: state.busy, onDirty });
  const sent = useRef<SentBook>(new Map());
  const running = useRef(false);
  const last = useRef<{ content: string; done: Done } | null>(null);
  const stop = (alarm: string) => setState({ busy: false, alarm, tried: true });
  const waiting = () => [...sent.current.values()].some((each) => !each.done);
  /** 没等到答复的那一份还在等着弄清：表单要办的那件事，不算前面几步。 */
  const pending = () => [...sent.current.values()].find((each) => each.last && !each.done)?.payload;
  const look = async (payload: Record<string, unknown>) => {
    const q = String(payload.factRef ?? near ?? '');
    const answer = await listSettlementFundsApplications({ q, pageSize: 200 });
    return answer.kind === 'outcome' ? onBook(payload, answer.body.facts) : null;
  };
  const write = async (wrong: boolean, jobsOf: () => readonly FundsJob[], start: Start, done: Done): Promise<void> => {
    if (running.current) return;
    const jobs = jobsOf();
    const content = JSON.stringify([jobs[jobs.length - 1]?.content, start]);
    // 交过没等到答复、内容没动的照样再交：那一次要是办成了，册上的数已经变了，照新的数查就过不去。
    if (wrong && !(waiting() && last.current?.content === content)) {
      stop('');
      return point();
    }
    const prior = last.current;
    last.current = { content, done };
    running.current = true;
    setState({ busy: true, alarm: '', tried: true });
    const { issue, earlier, held, last: answer } = await runFunds<Answer>(jobs, { now: new Date().toISOString(), chosen: start.mode === 'now' ? undefined : (readWall(start.at) ?? undefined) }, sent.current, send, problemNote, () => live.current, look);
    running.current = false;
    if (!live.current) return;
    // 赔付、追偿收了多少跟着变，那两册不在这个域里。
    invalidateAnswers(['settlement', visibilityAnswersDomain]);
    // 上一份没弄清的，等着弄清的还是上一份：册上看到它时照它说。
    if (held && prior) last.current = prior;
    if (issue) return stop(issue);
    finish();
    if (earlier) (prior?.done ?? done)(undefined, earlierNote);
    else done(answer);
  };
  const asked = pending();
  const shown = !state.busy && !!asked && onBook(asked, facts);
  useEffect(() => {
    if (!shown || !last.current) return;
    finish();
    last.current.done(undefined, landedNote);
  }, [shown]);
  return { ...state, form, write, waiting, pending, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}

const Note = ({ tone = 'warning', children }: { tone?: 'success' | 'warning'; children: ReactNode }) => {
  const Icon = tone === 'success' ? CircleCheck : CircleAlert;
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border px-3 py-2 type-body text-idpxyz-text" style={{ borderColor: `var(--ds-status-${tone}-border)` }}>
      <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: `var(--ds-status-${tone}-fg)` }} />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
};
/** 依据：自己写，或者点一下常见的。 */
function BasisField({ label, value, issue, known, placeholder, onChange }: { label: string; value: string; issue?: string; known: readonly string[]; placeholder: string; onChange: (value: string) => void }) {
  return (
    <Slot label={label} must as="div" issue={issue}>
      <input aria-label={label} className={inputClass} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
      <span className="mt-1.5 flex flex-wrap gap-1.5">
        {known.map((text) => (
          <Button key={text} type="button" size="sm" variant="outline" className="h-6 px-2 type-caption" onClick={() => onChange(text)}>
            {text}
          </Button>
        ))}
      </span>
    </Slot>
  );
}
const moneyOption = ({ fact, left }: MoneyEntry) => ({ value: fact.fact, label: `${fact.fact}，${kindWords[fact.kind] ?? fact.kind} ${formatInstant(fact.occurredAt, { timeZone: currentDisplayTimeZone(), precision: 'day' })}，还没核 ${moneyText(left, fact.currency)}` });

const aimWords: Record<Aim, string> = { docs: '核到单上', account: '先记到客户账上', principal: '整笔是代收的货款' };
const returnWords: Record<Aim, string> = { ...aimWords, account: '退给客户的', docs: '供应商退回来的' };
const shownDocs = 60;

export interface ApplyStart {
  money?: string;
  doc?: string;
  account?: string;
}
/** 核销：这笔钱付的是哪几张单、各多少。从单上点进来的先挑用哪笔钱。 */
export function ApplyForm({ from, book, may, onDirty, onClose, onDone }: FundsFormProps & { from: ApplyStart; book: FundsBook; may: { mapping: boolean; application: boolean } }) {
  const names = useRefdataNames();
  const [opened] = useState(book);
  const asked = from.doc ? (book.docs.get(from.doc) ?? opened.docs.get(from.doc)) : undefined;
  const choices = from.money || !asked ? [] : moneyFor(asked, book);
  const [chosen, setChosen] = useState(from.money ?? choices[0]?.key ?? '');
  const money = book.money.get(chosen) ?? opened.money.get(chosen);
  const start0 = (entry: MoneyEntry | undefined): ApplyDraft => {
    // 只有一样授予的，先摆他办得了的那种去处。
    const aims = entry ? aimsOf(entry).sort((a, b) => (may.application ? 0 : Number(a === 'docs') - Number(b === 'docs'))) : [];
    const doc = from.doc ? opened.docs.get(from.doc) : undefined;
    // 照单登钱时改了方向或币种，这笔钱就核不到那张单上了：勾上也看不见，按下去没反应。
    const fits = !!entry && !!doc && [...docsFor(entry, [doc]).near, ...docsFor(entry, [doc]).far].length > 0;
    const mine = entry ? accountsFor(entry, book.accounts).filter((each) => each.party === entry.party) : [];
    return { aim: from.account && aims.includes('account') ? 'account' : fits && aims.includes('docs') ? 'docs' : (aims[0] ?? 'docs'), picks: fits ? [{ key: from.doc!, typed: '' }] : [], account: from.account ?? (mine.length === 1 ? mine[0].account : ''), basis: '' };
  };
  const [first] = useState(() => start0(money));
  const [draft, setDraft] = useState(first);
  const [start, setStart] = useState<Start>(startNow);
  const [find, setFind] = useState('');
  const ids = useRef(new Map<string, string>());
  const refund = money?.fact.kind === 'FUNDS_RETURNED';
  const paid = usePaidPayables(refund);
  const docs = useMemo(() => {
    const all = new Map(opened.docs);
    for (const [key, doc] of book.docs) all.set(key, doc);
    // 打开以后结清了的那几张不再给勾；已经勾上的还留着，说清要去掉。
    for (const key of opened.docs.keys()) if (!book.docs.has(key) && !draft.picks.some((pick) => pick.key === key)) all.delete(key);
    if (refund) for (const row of paid ?? []) all.set(payableDoc(row).key, payableDoc(row));
    return all;
  }, [opened, book, paid, refund, draft.picks]);
  const unsaved = JSON.stringify({ ...draft, start }) !== JSON.stringify({ ...first, start: startNow });
  const facts = useMemo(() => [...book.money.values()].map((each) => each.fact), [book]);
  const write = useFundsWrite({ unsaved, onDirty, facts });
  const patch = (change: Partial<ApplyDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const idOf = (slot: string) => {
    if (!ids.current.has(slot)) ids.current.set(slot, newId(slot.startsWith('apply ') ? 'FA' : 'FM', new Date()));
    return ids.current.get(slot)!;
  };
  if (!money) {
    return (
      <FormFrame icon={Banknote} title="核销" intro={asked ? `${docWords[asked.kind]} ${asked.title}` : ''} write={write} submit={null} onSubmit={() => undefined} {...{ onClose }}>
        <Note>{asked ? '没有能核这张单的钱。先登一笔收付款，再来核。' : '没有找到这笔钱，刷新以后再试。刷新了还没有，就是它还没认到你看得见的客户，请看得见全部客户的人来核。'}</Note>
      </FormFrame>
    );
  }
  const { fact } = money;
  const aims = aimsOf(money);
  const { near, far } = docsFor(money, docs.values());
  const gone = new Set(refund ? [] : draft.picks.filter((pick) => !book.docs.has(pick.key)).map((pick) => pick.key));
  const split = splitOf(money, draft.picks, docs, names, gone);
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = (doc: DocEntry) => `${docWords[doc.kind]}\n${doc.title}\n${doc.ref}\n${doc.note}\n${doc.account}\n${book.nameOf(doc.party)}\n${moneyText(abs(doc.left), doc.currency)}\n${moneyText(abs(doc.left), doc.currency).replace(/,/g, '')}`.toLowerCase();
  const ticked = (doc: DocEntry) => draft.picks.some((pick) => pick.key === doc.key);
  const listed = (words.length ? [...near, ...far].filter((doc) => words.every((word) => text(doc).includes(word))) : near.length ? [...near, ...far.filter(ticked)] : far);
  const shown = [...listed.filter(ticked), ...listed.filter((doc) => !ticked(doc))].slice(0, shownDocs);
  // 勾上的排到前面会跳：没在检索、也没多到要截的时候照原样排。
  const rows = listed.length <= shownDocs ? listed : shown;
  const accounts = accountsFor(money, book.accounts);
  const see = write.tried;
  const at = momentIssue(start.mode, readWall(start.at), fact.occurredAt, Date.now(), { early: `不能早于这笔钱${kindWords[fact.kind] ?? ''}的时间 ${momentText(fact.occurredAt)}` });
  const issues = {
    docs: draft.aim === 'docs' ? split.issue : '',
    account: draft.aim === 'account' && !accounts.some((each) => each.account === draft.account) ? '选记到哪个账户' : '',
    basis: draft.basis.trim() ? '' : '写一句凭什么这么认',
    at,
  };
  const wrong = !!(issues.docs || issues.account || issues.basis || issues.at) || (draft.aim === 'docs' && split.shares.some((share) => share.issue));
  const allowed = draft.aim === 'docs' ? may.mapping && may.application : may.mapping;
  const rest = draft.aim === 'docs' ? restWords(money, split) : null;
  const nothing = !aims.length && !write.waiting();
  const submit = () => write.write(wrong, () => applyJobs(money, draft, split, idOf), start, (_, note) => onDone(money.key, '核好了', appliedWords(money, draft, split), note));
  const setPick = (change: (picks: readonly Picked[]) => readonly Picked[]) => patch({ picks: change(draft.picks) });
  const fill = (doc: DocEntry, typed: string) => setPick((picks) => picks.map((pick) => (pick.key === doc.key ? { key: pick.key, typed } : pick)));
  return (
    <FormFrame
      icon={Banknote}
      title={asked && !from.money ? `核销${docWords[asked.kind]} ${asked.title}` : `核销 ${fact.fact}`}
      intro={`${kindWords[fact.kind] ?? fact.kind} ${moneyText(BigInt(fact.amount), fact.currency)}，还没核 ${moneyText(money.left, fact.currency)}`}
      write={write}
      submit={nothing || !allowed ? null : draft.aim === 'docs' ? '核销' : draft.aim === 'account' ? '记到账上' : '登成代收货款'}
      onSubmit={() => void submit()}
      {...{ onClose }}
    >
      {choices.length > 1 ? (
        <Slot label="用哪笔钱核" as="div">
          <SearchableSelect
            ariaLabel="用哪笔钱核"
            options={choices.map(moneyOption)}
            value={fact.fact}
            onChange={(value) => {
              const next = choices.find((each) => each.fact.fact === value);
              if (!next) return;
              write.edited();
              setChosen(next.key);
              setDraft((now) => ({ ...start0(next), basis: now.basis }));
            }}
          />
        </Slot>
      ) : null}
      {nothing ? <Note>这笔钱没有要核的了。</Note> : !allowed ? <Note>{draft.aim === 'docs' ? '核销要「资金映射」和「核销」两项授予，你的账号不全。' : '要有「资金映射」这项授予。'}请管理员在「操作者与授予」里加。</Note> : null}
      {aims.length > 1 ? (
        <Slot label={refund ? '是哪边的退款' : '这笔钱怎么算'} as="div">
          <Choice label={refund ? '是哪边的退款' : '这笔钱怎么算'} options={aims.map((aim) => ({ value: aim, label: (refund ? returnWords : aimWords)[aim] }))} value={draft.aim} onChange={(aim) => patch({ aim })} />
          {draft.aim === 'account' ? <Hint>{refund ? '客户的余额减掉这么多，不用再核到单上' : '算客户的预付款，以后出了对账单再拿它抵'}</Hint> : draft.aim === 'principal' ? <Hint>替客户代收的，整笔保管，不能再核到单上</Hint> : null}
        </Slot>
      ) : null}
      {draft.aim === 'account' ? (
        <Slot label="记到哪个账户" must as="div" issue={see ? issues.account : ''}>
          <span className="block" data-wrong={see && issues.account ? '' : undefined}>
            {accounts.length ? <SearchableSelect ariaLabel="记到哪个账户" options={accounts.map((each) => ({ value: each.account, label: `${book.nameOf(each.party)}，${each.account}，${book.nameOf(each.entity)}` }))} value={draft.account} emptyLabel="选一个客户账户" onChange={(account) => patch({ account })} /> : <Note>还没有 {fact.currency} 的应收结算账户，先到「结算参数」登一个。</Note>}
          </span>
        </Slot>
      ) : null}
      {draft.aim === 'docs' ? (
        <Slot label={refund ? '退的是哪笔应付' : fact.kind === 'PAYMENT_CONFIRMED' ? '付的是哪几张单' : '收的是哪几张单'} must as="div" issue={see ? issues.docs : ''}>
          <span className="block space-y-2" data-wrong={see && issues.docs ? '' : undefined}>
            {near.length + far.length > 6 || (near.length && far.length) ? (
              <span className="relative block">
                <Search aria-hidden className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-idpxyz-breadcrumb" />
                <input aria-label="找单" data-shortcut="" className={inputClass + ' !pl-8'} placeholder={near.length && far.length ? '找单号、金额，也找得到别家的' : '找单号、金额、往来单位'} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
              </span>
            ) : null}
            {rows.length ? (
              <span role="group" aria-label="能核的单" className="block space-y-1.5">
                {rows.map((doc) => {
                  const share = split.shares.find((each) => each.doc.key === doc.key);
                  const away = doc.party !== money.party && !!book.nameOf(doc.party);
                  return (
                    <span key={doc.key} data-doc={doc.ref} className={'flex items-start gap-2 rounded-lg border px-3 py-2 type-body ' + (share ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border')}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                        <input type="checkbox" className="mt-1" checked={!!share} onChange={(e) => setPick((picks) => (e.target.checked ? [...picks, { key: doc.key, typed: '' }] : picks.filter((pick) => pick.key !== doc.key)))} />
                        <span className="min-w-0">
                          <span className="block break-words text-idpxyz-textBright">{`${docWords[doc.kind]} ${doc.title}`}</span>
                          <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{[away ? book.nameOf(doc.party) : '', doc.note, doc.kind === 'STATEMENT' ? doc.account : '', refund ? `付过 ${moneyText(doc.done, doc.currency)}` : doc.left < 0n ? `退给客户 ${moneyText(-doc.left, doc.currency)}` : `还差 ${moneyText(doc.left, doc.currency)}`].filter(Boolean).join('，')}</span>
                          {share?.issue && (see || share.text.trim() || gone.has(doc.key)) ? <span className="block text-idpxyz-danger">{share.issue}</span> : null}
                        </span>
                      </label>
                      {share ? (
                        <span className="w-28 shrink-0">
                          <input
                            inputMode="decimal"
                            aria-label={`${doc.title} ${share.back ? '抵多少' : '核多少'}`}
                            title={share.back ? '这一张是反过来的：抵掉以后，能核别的单的钱多出这么多' : `最多 ${moneyText(roomOf(fact, doc), doc.currency)}`}
                            className={inputClass + ' text-right font-mono'}
                            value={share.text}
                            data-wrong={see && share.issue ? '' : undefined}
                            autoFocus
                            onChange={(e) => fill(doc, e.target.value)}
                          />
                          <span className="mt-0.5 flex items-center justify-end gap-2 type-caption text-idpxyz-breadcrumb">
                            {share.back ? '抵回来' : null}
                            {share.text === wholeText(fact, doc, names) ? null : (
                              <button type="button" className={linkClass} aria-label={`${doc.title} 全额`} onClick={() => fill(doc, wholeText(fact, doc, names))}>
                                全额
                              </button>
                            )}
                          </span>
                        </span>
                      ) : null}
                    </span>
                  );
                })}
              </span>
            ) : (
              <Hint>{words.length ? '没有匹配的单' : refund ? '没有付过的应付' : `没有 ${fact.currency} 的、还没结清的单`}</Hint>
            )}
            {listed.length > rows.length ? <Hint>{`只列了 ${rows.length} 张，还有 ${listed.length - rows.length} 张，用上面的检索找`}</Hint> : null}
          </span>
          {fact.kind === 'PAYMENT_CONFIRMED' ? (
            <Hint>
              付税费的不在这里核，到
              <a className="mx-0.5 text-[color:var(--ds-text-link-hover)] hover:underline" href="#/customs-restrictions">
                税费与扣货
              </a>
              核对
            </Hint>
          ) : null}
        </Slot>
      ) : null}
      {draft.aim === 'docs' && split.shares.length && !split.issue && !split.shares.some((share) => share.issue) ? <Note tone={rest?.warn ? 'warning' : 'success'}>{`这次核 ${moneyText(split.used, fact.currency)}，${rest ? rest.text : '这笔钱正好核完'}`}</Note> : null}
      <BasisField label={draft.aim === 'docs' ? '凭什么这么核' : '凭什么这么认'} value={draft.basis} issue={see ? issues.basis : ''} known={reasons(fact)} placeholder="如 回单附言、客户来函编号" onChange={(basis) => patch({ basis })} />
      <StartField label="什么时候核的" words={['现在', '指定时间']} value={start} issue={see ? issues.at : ''} hint={start.mode === 'at' ? '凭证记在这一天所在的月份' : undefined} onChange={(value) => (write.edited(), setStart(value))} />
    </FormFrame>
  );
}

const factKinds = ['RECEIPT_CONFIRMED', 'PAYMENT_CONFIRMED', 'FUNDS_RETURNED', 'PAYMENT_FAILED'] as const;
type FactKind = (typeof factKinds)[number];
export interface FactStart {
  kind?: FactKind;
  currency?: string;
  /** 主单位。 */
  amount?: string;
  payer?: string;
}
/** 登一笔收付款，照银行回单填。 */
export function FactForm({ from, book, sources, payers, onDirty, onClose, onDone, onNext }: FundsFormProps & { from: FactStart; book: FundsBook; /** 登好了，这笔钱还有去处要说的，接着开核销。 */ onNext: (key: string) => void; /** 用过的账户、支付系统，最近的在前。 */ sources: readonly string[]; payers: { others: readonly { id: string; name: string }[]; ours: readonly { id: string; name: string }[] } }) {
  const names = useRefdataNames();
  const [first] = useState(() => ({ kind: from.kind ?? ('RECEIPT_CONFIRMED' as FactKind), fact: '', source: sources[0] ?? '', currency: from.currency ?? [...book.money.values()][0]?.fact.currency ?? '', amount: from.amount ?? '', payer: from.payer ? book.nameOf(from.payer) : '', at: '' }));
  const [draft, setDraft] = useState(first);
  const there = book.money.has(`money|${draft.fact.trim()}`);
  const facts = useMemo(() => [...book.money.values()].map((each) => each.fact), [book]);
  const write = useFundsWrite({ unsaved: JSON.stringify(draft) !== JSON.stringify(first), onDirty, facts });
  const id = useId();
  const patch = (change: Partial<typeof draft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const scale = currencyMinorScale(draft.currency, names);
  const occurred = readWall(draft.at);
  const taken = there && write.pending()?.factRef !== draft.fact.trim();
  const issues = {
    fact: !draft.fact.trim() ? '写回单上的流水号' : taken ? '这个流水号已经登过了；金额登错的用「更正」' : '',
    source: draft.source.trim() ? '' : '写是哪个账户、哪个支付系统的',
    currency: draft.currency ? '' : '选币种',
    amount: draft.currency ? (majorAmountProblem(draft.amount, scale, '金额') ?? '') : draft.amount.trim() ? '' : '填金额',
    at: !occurred ? '选银行记的那个时间' : Date.parse(occurred) > Date.now() ? '还没到这个时间' : '',
  };
  const see = write.tried ? issues : { fact: taken ? issues.fact : '', source: '', currency: '', amount: '', at: '' };
  const out = draft.kind === 'PAYMENT_CONFIRMED' || draft.kind === 'PAYMENT_FAILED';
  const people = out ? payers.ours : payers.others;
  const payer = draft.payer.trim();
  // 挑名称、交编号；和名册对不上的照写的交。
  const named = people.filter((each) => each.name === payer);
  const at: Start = { mode: 'at', at: draft.at };
  const wrong = Object.values(issues).some(Boolean);
  return (
    <FormFrame
      icon={Banknote}
      title="登记收付款"
      intro="照银行回单登，核到哪张单接着再说"
      write={write}
      submit="登记"
      onSubmit={() => {
        const fact = draft.fact.trim();
        const job: FundsJob = {
          slot: 'fact',
          path: fundsRegistrationEndpoints['external-funds-fact'],
          timed: 'occurredAt',
          content: { kind: draft.kind, factRef: fact, sourceRef: draft.source.trim(), currency: draft.currency, amountMinor: Number(minorOfMajor(draft.amount, scale ?? 0) ?? 0n), version: 'v1', ...(payer ? { payerRef: named.length === 1 ? named[0].id : payer } : {}) },
          done: ['FUNDS_FACT_ADOPTED', 'EXISTING_FUNDS_FACT'],
        };
        void write.write(wrong, () => [job], at, (_, note) => {
          onDone(`money|${fact}`, '登好了', undefined, note);
          if (draft.kind !== 'PAYMENT_FAILED') onNext(`money|${fact}`);
        });
      }}
      {...{ onClose }}
    >
      <Slot label="这笔钱是" as="div">
        <Choice label="这笔钱是" options={[{ value: 'RECEIPT_CONFIRMED', label: '收到的' }, { value: 'PAYMENT_CONFIRMED', label: '付出去的' }, { value: 'FUNDS_RETURNED', label: '退回的' }, { value: 'PAYMENT_FAILED', label: '付款没成' }]} value={draft.kind} onChange={(kind) => patch({ kind, payer: '' })} />
        {draft.kind === 'FUNDS_RETURNED' ? <Hint>退给客户的余款，或者供应商退回来的钱。客户付来又被银行退回的，也登成这一种</Hint> : draft.kind === 'PAYMENT_FAILED' ? <Hint>没有钱动过，只留个记录</Hint> : null}
      </Slot>
      <Slot label="银行流水号" must issue={see.fact}>
        <input aria-label="银行流水号" className={inputClass + ' font-mono'} placeholder="回单上的流水号或支付单号" value={draft.fact} data-wrong={see.fact ? '' : undefined} onChange={(e) => patch({ fact: e.target.value })} />
      </Slot>
      <Slot label="金额" must as="div" issue={see.amount || see.currency}>
        <span className="grid grid-cols-[minmax(0,1fr)_11rem] gap-2">
          <input inputMode="decimal" aria-label="金额" className={inputClass + ' font-mono'} placeholder="付出去的也填正数" value={draft.amount} data-wrong={see.amount ? '' : undefined} onChange={(e) => patch({ amount: e.target.value })} />
          <span data-wrong={see.currency ? '' : undefined}>
            <EnabledCurrencyPicker ariaLabel="币种" bare value={draft.currency} onChange={(currency) => patch({ currency })} />
          </span>
        </span>
      </Slot>
      <Slot label={draft.kind === 'RECEIPT_CONFIRMED' ? '到账时间' : draft.kind === 'FUNDS_RETURNED' ? '退回时间' : '付款时间'} must issue={see.at}>
        <input type="datetime-local" aria-label="时间" className={inputClass + ' !w-auto font-mono'} value={draft.at} data-wrong={see.at ? '' : undefined} onChange={(e) => patch({ at: e.target.value })} />
      </Slot>
      <Slot label="付款人" as="div">
        <KnownInput id={`${id}payer`} label="付款人" value={draft.payer} known={[...new Set(people.map((each) => each.name))]} placeholder="可空，回单上的付款方" onChange={(value) => patch({ payer: value })} />
        {payer && people.length && !named.length && draft.kind === 'RECEIPT_CONFIRMED' ? <Hint>不在往来单位里，核销时再认是谁的</Hint> : out ? <Hint>哪家公司付的；付税费的要写</Hint> : null}
      </Slot>
      <Slot label="哪个账户或支付系统" must as="div" issue={see.source}>
        <KnownInput id={`${id}source`} label="哪个账户或支付系统" value={draft.source} known={sources} wrong={!!see.source} placeholder="如 招行基本户" onChange={(source) => patch({ source })} />
      </Slot>
    </FormFrame>
  );
}

/** 更正一笔：改金额，或者补上原来没写的付款人。 */
export function CorrectForm({ money, book, payers, onDirty, onClose, onDone }: FundsFormProps & { money: MoneyEntry; book: FundsBook; payers: { others: readonly { id: string; name: string }[]; ours: readonly { id: string; name: string }[] } }) {
  const names = useRefdataNames();
  // 照打开时看到的那一版改：中途别人先改了，交上去服务端会说。
  const [{ fact }] = useState(money);
  const scale = currencyMinorScale(fact.currency, names);
  const [first] = useState(() => (scale === undefined ? '' : majorOfMinor(BigInt(fact.amount), scale)));
  const [amount, setAmount] = useState(first);
  const [payer, setPayer] = useState('');
  const [start, setStart] = useState<Start>(startNow);
  const version = fundsFactVersionAfter(fact.version);
  const write = useFundsWrite({ unsaved: amount !== first || !!payer || start.mode === 'at', onDirty, facts: [money.fact] });
  const id = useId();
  const people = fact.kind === 'PAYMENT_CONFIRMED' || fact.kind === 'PAYMENT_FAILED' ? payers.ours : payers.others;
  const named = people.filter((each) => each.name === payer.trim());
  const minor = scale === undefined ? null : minorOfMajor(amount, scale);
  const same = minor !== null && minor === BigInt(fact.amount);
  const issues = {
    amount: majorAmountProblem(amount, scale, '金额') ?? (same && !payer.trim() ? (fact.payer ? '金额没有变' : '改金额，或者补付款人，至少一样') : ''),
    at: momentIssue(start.mode, readWall(start.at), fact.correctedAt ?? fact.occurredAt, Date.now(), { early: '不能早于上一次登记的时间' }),
  };
  const applied = BigInt(fact.appliedAmount);
  const over = minor !== null && minor < applied ? applied - minor : 0n;
  return (
    <FormFrame
      icon={Pencil}
      title={`更正 ${fact.fact}`}
      intro={`${kindWords[fact.kind] ?? fact.kind} ${moneyText(BigInt(fact.amount), fact.currency)}`}
      write={write}
      submit="更正"
      onSubmit={() => {
        const job: FundsJob = {
          slot: 'correct',
          path: fundsRegistrationEndpoints['external-funds-fact-correction'],
          timed: 'correctedAt',
          content: { factRef: fact.fact, corrects: fact.version, version, amountMinor: Number(minor ?? 0n), ...(payer.trim() ? { payerRef: named.length === 1 ? named[0].id : payer.trim() } : {}) },
          done: ['FUNDS_FACT_ADOPTED', 'EXISTING_FUNDS_FACT'],
        };
        void write.write(!!(issues.amount || issues.at), () => [job], start, (answer, note) => onDone(money.key, '更正好了', undefined, note ?? (answer && fundsCorrectionWarnings({ ...answer, overAppliedMinor: undefined }, fact.currency, names).join('') || undefined)));
      }}
      {...{ onClose }}
    >
      <Slot label={`正确的金额（${fact.currency}）`} must issue={write.tried ? issues.amount : ''}>
        <input inputMode="decimal" aria-label="正确的金额" className={inputClass + ' font-mono'} value={amount} data-wrong={write.tried && issues.amount ? '' : undefined} onChange={(e) => (write.edited(), setAmount(e.target.value))} />
        <Hint>改完以后的整个金额，不是差多少</Hint>
      </Slot>
      {over > 0n ? <Note>{`已经核掉 ${moneyText(applied, fact.currency)}，改成这个数就核多了 ${moneyText(over, fact.currency)}：更正以后要撤掉核多的那一笔，重新核。`}</Note> : null}
      {fact.payer ? (
        <dl>
          <DetailRow label="付款人">{book.nameOf(fact.payer)}</DetailRow>
        </dl>
      ) : (
        <Slot label="补上付款人" as="div">
          <KnownInput id={`${id}payer`} label="补上付款人" value={payer} known={[...new Set(people.map((each) => each.name))]} placeholder="可空，登的时候没写的" onChange={(value) => (write.edited(), setPayer(value))} />
        </Slot>
      )}
      <StartField label="什么时候更正的" words={['现在', '指定时间']} value={start} issue={write.tried ? issues.at : ''} onChange={(value) => (write.edited(), setStart(value))} />
      <Hint>流水号、币种、收付方向登错了的改不了，按对的另登一笔</Hint>
    </FormFrame>
  );
}

/** 撤掉一次核销。一次核几张单的，一起撤。 */
export function ReverseForm({ money, application, onDirty, onClose, onDone }: FundsFormProps & { money: MoneyEntry; application?: string }) {
  const { fact } = money;
  const [opened] = useState(() => standing(fact));
  const [chosen, setChosen] = useState(application ?? (opened.length === 1 ? opened[0].application : ''));
  const [basis, setBasis] = useState('');
  const [start, setStart] = useState<Start>(startNow);
  const write = useFundsWrite({ unsaved: !!basis || start.mode === 'at' || (opened.length > 1 && !application && !!chosen), onDirty, facts: [fact], near: fact.fact });
  const target: SettlementApplicationRecord | undefined = opened.find((each) => each.application === chosen);
  const issues = {
    chosen: target ? '' : '选撤哪一次',
    basis: basis.trim() ? '' : '写一句为什么撤',
    at: target ? momentIssue(start.mode, readWall(start.at), target.appliedAt, Date.now(), { early: `不能早于核销的时间 ${momentText(target.appliedAt)}` }) : '',
  };
  const see = write.tried ? issues : { chosen: '', basis: '', at: '' };
  return (
    <FormFrame
      icon={Undo2}
      title="撤销核销"
      intro={target ? `${moneyText(BigInt(target.appliedAmount), fact.currency)}，${applicationTitle(fact, target)}` : fact.fact}
      write={write}
      submit={opened.length ? '撤销' : null}
      onSubmit={() =>
        void write.write(Object.values(issues).some(Boolean), () => [{ slot: 'reverse', path: fundsReversalEndpoint, timed: 'reversedAt', content: { applicationRef: chosen, basis: basis.trim() }, done: ['APPLICATION_REVERSED', 'ALREADY_REVERSED'] }], start, (_, note) => onDone(money.key, '撤好了', target && `${moneyText(BigInt(target.appliedAmount), fact.currency)} 回到没核的，单上也跟着加回来`, note))
      }
      {...{ onClose }}
    >
      {!opened.length ? <Note>这笔钱没有核过，或者都撤掉了。</Note> : null}
      {opened.length > 1 ? (
        <Slot label="撤哪一次" must as="div" issue={see.chosen}>
          <span role="radiogroup" aria-label="撤哪一次" className="block space-y-1.5" data-wrong={see.chosen ? '' : undefined}>
            {opened.map((each) => (
              <label key={each.application} className={'flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 type-body ' + (each.application === chosen ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border')}>
                <input type="radio" name="application" className="mt-1" checked={each.application === chosen} onChange={() => (write.edited(), setChosen(each.application))} />
                <span className="min-w-0">
                  <span className="block break-words text-idpxyz-text">{applicationTitle(fact, each)}</span>
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`${moneyText(BigInt(each.appliedAmount), fact.currency)}，${momentText(each.appliedAt)} 核的`}</span>
                </span>
              </label>
            ))}
          </span>
        </Slot>
      ) : null}
      {target && (target.allocations?.length ?? 0) > 1 ? <Note>{`这一次核了 ${target.allocations!.length} 张单，一起撤；其中没错的撤完再核一次。`}</Note> : null}
      <BasisField label="为什么撤" value={basis} issue={see.basis} known={['核错了单', '金额核错了', '银行把这笔钱退回了']} placeholder="如 核错了单" onChange={(value) => (write.edited(), setBasis(value))} />
      <StartField label="什么时候撤的" words={['现在', '指定时间']} value={start} issue={see.at} onChange={(value) => (write.edited(), setStart(value))} />
    </FormFrame>
  );
}
