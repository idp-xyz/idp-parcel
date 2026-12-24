import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { BellRing, ClipboardCheck, Eye, List, Undo2 } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import { BookRegister } from '../customs/BookRegister';
import { KnownInput } from '../customs/customs-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import type { SupplyMenuEntry } from '../party/SupplyMenu';
import type { WorkspaceView } from '../party/WorkspaceFrame';
import { useMayWriteRegistry } from '../use-operator-grants';
import { registerVisibilityCatalogue } from './catalogue-api';
import { visibilityAnswersDomain } from './claim-api';
import {
  cellStates,
  cellText,
  cellWords,
  customerKey,
  customerOfKey,
  customerRows,
  customersOf,
  dimensions,
  dimensionWords,
  hoursText,
  mergeShown,
  messageless,
  messagesOf,
  minutesText,
  modes,
  modeWords,
  noticeOf,
  noticePayload,
  sameNotice,
  sameShown,
  sameTold,
  shownEntries,
  shownOf,
  shownText,
  toldAs,
  toldCell,
  toldCustomers,
  toldEntries,
  toldKey,
  toldLike,
  toldLines,
  toldOf,
  toldParts,
  undecided,
  unset,
  withCell,
  wordless,
  contentsOf,
  type CustomerRow,
  type Dimension,
  type Mode,
  type Shown,
  type Told,
} from './disclosure-rules';
import { ShownSheet, ToldSheet } from './DisclosureSheets';
import { queued, runRules, spanText, standingOf, type RuleProgress } from './rule-draft';
import { disclosureLists } from './rule-lists';
import { registerVersion } from './rule-register';
import { RuleForm } from './RuleForm';
import { RuleJsonPanel } from './RuleJsonPanel';
import { CellButton, RuleStage, useStage, type StageTree } from './RuleStage';
import { confidences, confidenceWords, signals, signalWords } from './tracking-rules';
import { readRules } from './read-rules';
import { useDisclosureBooks } from './use-rule-books';
import { useRuleEdits } from './use-rule-edits';

type DisclosureView = 'shown' | 'told' | 'list';
const views: readonly WorkspaceView<DisclosureView>[] = [
  { id: 'shown', label: '查件看得到什么', icon: Eye, title: '每家客户查件时，状态、预计送达、最终结果、备注各显示什么' },
  { id: 'told', label: '出了异常告不告诉', icon: BellRing, title: '出了哪种异常要告诉哪家客户，多久之内告诉到' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一条，一册一册翻' },
];
const listKinds = ['DISCLOSURE_POLICY', 'EXCEPTION_DISCLOSURE_RULE', 'NOTIFICATION_POLICY'] as const;
const quiet = 'text-idpxyz-breadcrumb';
const warn = 'text-[color:var(--ds-status-warning-fg)]';

/** 对客显示与通知：每家客户查件看得到什么，出了异常要不要告诉他、多久之内告诉到。点一格就改，改完一起登。 */
export function DisclosurePoliciesPage() {
  const { addToast } = useToast();
  const mayWrite = useMayWriteRegistry();
  const { data, now, books, accounts, contracts } = useDisclosureBooks();
  const stage = useStage<DisclosureView>('disclosure', views);
  const { view, start } = stage;
  const [listId, setListId] = useTabViewState<(typeof listKinds)[number]>('disclosure.register.book', 'DISCLOSURE_POLICY');
  const [focus, setFocus] = useState<string | undefined>();

  const shownStanding = useMemo(() => standingOf(books?.shown ?? [], now), [books, now]);
  const toldStanding = useMemo(() => standingOf(books?.told ?? [], now), [books, now]);
  const shownHeld = useMemo(() => shownOf(shownStanding.latest), [shownStanding.latest]);
  const toldHeld = useMemo(() => toldOf(toldStanding.latest), [toldStanding.latest]);
  const showing = useRuleEdits('disclosure.shown.edits', books && { version: shownStanding.latest?.version, held: shownHeld, versions: books.shown }, sameShown, mergeShown);
  const telling = useRuleEdits('disclosure.told.edits', books && { version: toldStanding.latest?.version, held: toldHeld, versions: books.told }, sameTold);
  const { held: shown, now: shownNow, edits: shownEdits, changes: shownChanges } = showing;
  const { held: told, now: toldNow, edits: toldEdits, changes: toldChanges } = telling;
  const customers = useMemo(() => customersOf(accounts, contracts, [...shown.keys(), ...toldCustomers(told)], now), [accounts, contracts, shown, told, now]);
  const customerAt = (account: string) => customers.find((c) => c.account === account);
  const nameOf = (account: string) => customerAt(account)?.title ?? account;
  const decided = useMemo<ReadonlySet<string>>(() => (view === 'told' ? toldCustomers(told) : new Set(shown.keys())), [view, told, shown]);
  /** 在用的、排着的两版里，还没写怎么通知的。 */
  const unnoticed = [toldStanding.now, toldStanding.next].filter((version) => version && !noticeOf(books?.notices ?? [], version.version)).map((version) => version!.version);
  const notice = noticeOf(books?.notices ?? [], toldStanding.latest?.version) ?? noticeOf(books?.notices ?? [], toldStanding.now?.version);

  // ── 改 ──
  const setShown = (changes: readonly (readonly [string, Shown | null])[]) => showing.put(changes);
  const setTold = (changes: readonly (readonly [string, Told | null])[]) => telling.put(changes);
  /** 头一回写、还没有文案可沿用：打开右栏，光标直接落到那一格。 */
  const openAt = (account: string, at: string) => {
    setFocus(at);
    stage.open(customerKey(account));
  };
  const chooseShown = (account: string, which: readonly Dimension[], state: string) => {
    let cells = shownNow.get(account) ?? unset;
    for (const dimension of which) cells = withCell(new Map([...shownNow, [account, cells]]), account, dimension, state);
    setShown([[account, cells]]);
    const bare = which.find((dimension) => cells[dimension].state === 'SHOWN' && !cells[dimension].content);
    if (bare) openAt(account, bare);
  };
  const chooseTold = (account: string, which: readonly string[], mode: Mode) => {
    const changes = which.flatMap((signal) => confidences.map((confidence) => toldKey(account, signal, confidence))).map((key): [string, Told] => [key, toldAs(toldNow, key, mode)]);
    setTold(changes);
    const bare = changes.find(([, value]) => value.disclosable && !value.content);
    if (bare) openAt(account, toldParts(bare[0])[1]);
  };
  const like = (from: string, to: string) => {
    if (view === 'told') return setTold(toldLike(toldNow, from, to));
    const cells = shownNow.get(from);
    if (cells) setShown([[to, cells]]);
  };
  const written = view === 'told' ? toldCustomers(toldNow) : new Set(shownNow.keys());
  const othersOf = (account: string) => customers.filter((c) => c.account !== account && written.has(c.account)).map((c) => ({ value: c.account, label: c.name === c.account ? c.name : `${c.name}（${c.account}）` }));

  // ── 左边 ──
  const edited = useMemo<ReadonlySet<string>>(() => (view === 'told' ? new Set([...toldEdits.keys()].map((key) => toldParts(key)[0])) : new Set(shownEdits.keys())), [view, toldEdits, shownEdits]);
  const rows = useMemo(
    () =>
      books && view !== 'list'
        ? customerRows(
            customers,
            decided,
            edited,
            ({ account }) => (view === 'told' ? signals.map((signal) => toldCell(toldNow, account, signal).text).join(' ') : shownText(shownNow.get(account))),
            { phrase: stage.phrase, task: stage.task === 'customer', ended: stage.ended },
          )
        : [],
    [books, view, customers, decided, edited, toldNow, shownNow, stage.phrase, stage.task, stage.ended],
  );
  const columns: readonly { key: string; header: string }[] = view === 'told' ? signals.map((signal) => ({ key: signal, header: signalWords(signal) })) : dimensions.map((dimension) => ({ key: dimension, header: dimensionWords[dimension] }));
  const cellOf = (account: string, key: string) => {
    if (view === 'told') {
      const cell = toldCell(toldNow, account, key);
      const was = toldCell(told, account, key);
      const detail = ({ lines }: typeof cell) => (new Set(lines).size > 1 ? confidences.map((confidence, i) => `${confidenceWords(confidence)}：${lines[i]}`).join('\n') : lines[0]);
      return {
        text: cell.text,
        faint: !cell.mode,
        edited: detail(cell) !== detail(was),
        title: detail(cell),
        was: detail(was),
        entries: modes.filter((mode) => mode !== cell.mode).map((mode): SupplyMenuEntry => ({ icon: ClipboardCheck, label: modeWords[mode], run: () => chooseTold(account, [key], mode) })),
      };
    }
    const dimension = key as Dimension;
    const cell = shownNow.get(account)?.[dimension];
    const was = shown.get(account)?.[dimension];
    return {
      text: cell ? (cellWords[cell.state] ?? cell.state) : '没定',
      faint: !cell,
      edited: (cell && cellText(cell)) !== (was && cellText(was)),
      title: cell ? cellText(cell) : '没定，客户看到「待确认」',
      was: was ? cellText(was) : '没定',
      entries: cellStates.filter((state) => state !== cell?.state).map((state): SupplyMenuEntry => ({ icon: ClipboardCheck, label: cellWords[state], run: () => chooseShown(account, [dimension], state) })),
    };
  };
  const tree: StageTree<CustomerRow> | null =
    view === 'list'
      ? null
      : {
          label: view === 'told' ? '出了异常告不告诉客户' : '客户查件看得到什么',
          heading: '客户',
          rows,
          columns: (width) => columns.map(({ key, header }) => ({ key, header, width: Math.max(view === 'told' ? 88 : 96, Math.min(150, Math.floor((width - 32 - 200 - 72 - columns.length * 12) / columns.length))) })),
          nameWidth: 200,
          endWidth: 72,
          look: (row) => {
            const { account, name, title, gone } = row.customer;
            return {
              kind: 'agreement',
              selectable: true,
              name: (
                <span className={'block min-w-0' + (gone ? ' opacity-70' : '')}>
                  <span className="block truncate font-semibold text-idpxyz-textBright">{name}</span>
                  <span className={'block truncate type-caption leading-4 ' + (row.wanting ? warn : quiet)}>{[name === account ? (row.wanting ? '还没定' : '') : account, gone].filter(Boolean).join('，')}</span>
                </span>
              ),
              cell: (key) => {
                const cell = cellOf(account, key);
                const header = columns.find((column) => column.key === key)!.header;
                return (
                  <CellButton
                    label={`${title}，${header}`}
                    text={cell.text}
                    tone={cell.faint ? quiet : ''}
                    edited={cell.edited}
                    title={cell.title + (cell.edited ? `\n原来：${cell.was}` : '')}
                    onClick={mayWrite ? (at) => (stage.setCurrent(row.key), stage.menuAt(at, header, cell.entries)) : undefined}
                  />
                );
              },
              next: mayWrite && row.wanting ? { label: '去定', title: '定这家客户的', run: () => (stage.setCurrent(row.key), openAt(account, '')) } : null,
            };
          },
          menuOf: (row) => {
            const { account } = row.customer;
            const held = view === 'told' ? toldCustomers(toldNow).has(account) : shownNow.has(account);
            return [
              { icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) },
              ...(mayWrite
                ? ([
                    'separator',
                    ...(view === 'told'
                      ? modes.map((mode): SupplyMenuEntry => ({ icon: ClipboardCheck, label: `哪种异常都${modeWords[mode]}`, run: () => chooseTold(account, signals, mode) }))
                      : cellStates.map((state): SupplyMenuEntry => ({ icon: ClipboardCheck, label: `四样都${cellWords[state]}`, run: () => chooseShown(account, dimensions, state) }))),
                    ...(held
                      ? ([
                          'separator',
                          {
                            icon: Undo2,
                            label: '去掉这家客户定的',
                            hint: view === 'told' ? '出了异常不能再告诉他' : '四样都写待确认',
                            run: () => (view === 'told' ? setTold([...toldNow.keys()].filter((key) => toldParts(key)[0] === account).map((key) => [key, null])) : setShown([[account, null]])),
                          },
                        ] as const)
                      : []),
                  ] as const)
                : []),
            ];
          },
          drag: mayWrite
            ? {
                hint: '放到另一家客户上，那一家就照它的来',
                lift: (row) => (written.has(row.customer.account) ? row.customer.title : null),
                placeOf: (key) => key,
                judge: (source, target) => {
                  const [from, to] = [customerOfKey(source), customerOfKey(target)];
                  return { text: `「${nameOf(to)}」照「${nameOf(from)}」的来`, run: () => (like(from, to), stage.setCurrent(target)) };
                },
              }
            : undefined,
        };

  // ── 登 ──
  const lines = useMemo(() => toldLines(toldChanges), [toldChanges]);
  const landed = (said: string, note?: string) => {
    stage.settle();
    addToast(note ? { type: 'warning', title: '上一次就登上了', message: note } : { type: 'success', title: said });
    data.refresh();
  };
  const formShared = { onDirty: stage.onDirty, onClose: () => stage.leave(() => undefined) };
  const form = (): ReactNode => {
    if (stage.form?.id === 'shown')
      return (
        <RuleForm
          {...formShared}
          title="登记客户看得到什么"
          intro={showing.version ? `照 ${showing.version} 改，别的都不动` : '头一版'}
          lines={shownChanges.map((change) => ({
            key: change.key,
            label: nameOf(change.key),
            before: change.before ? shownText(change.before, change.after) : '没定',
            after: change.after ? shownText(change.after, change.before) : '去掉，四样都写待确认',
            clash: showing.clashes.has(change.key),
            drop: () => showing.drop([change.key]),
          }))}
          gaps={dimensions.flatMap((dimension) => {
            const bare = wordless(shownNow, dimension);
            return bare.length
              ? [
                  {
                    id: dimension,
                    label: `「${dimensionWords[dimension]}」用哪份文案`,
                    placeholder: '如 状态说明-V1',
                    known: contentsOf(shownNow, dimension),
                    count: bare.length,
                    fill: (content: string) =>
                      showing.put((all) =>
                        bare.flatMap((account): [string, Shown][] => {
                          const cells = all.get(account);
                          return cells?.[dimension].state === 'SHOWN' ? [[account, { ...cells, [dimension]: { state: 'SHOWN', ...(content ? { content } : {}) } }]] : [];
                        }),
                      ),
                  },
                ]
              : [];
          })}
          dated={{ versions: books!.shown, hint: '已经在走的货，等下一条动态来了才照新的显示；签收完的不再变' }}
          go={async (when) => (shownNow.size ? showing.sending(() => registerVersion({ kind: 'DISCLOSURE_POLICY', what: '客户看得到什么', seen: showing.version, entries: shownEntries(shownNow), ...when, pressed: showing.pressed })) : { issue: '至少要留一家客户' })}
          onDone={(note) => landed('客户看得到什么登好了', note)}
        />
      );
    return (
      <ToldForm
        {...formShared}
        lines={lines.map((line) => ({
          key: line.keys[0],
          label: `${nameOf(line.customer)}，${signalWords(line.signal)}${line.confidence ? `，${confidenceWords(line.confidence)}` : ''}`,
          before: line.before,
          after: line.after,
          clash: line.keys.some((key) => telling.clashes.has(key)),
          drop: () => telling.drop(line.keys),
        }))}
        gaps={[...new Set([...toldNow.keys()].map((key) => toldParts(key)[1]))].flatMap((signal) => {
          const bare = messageless(toldNow, signal);
          return bare.length
            ? [
                {
                  id: signal,
                  label: `「${signalWords(signal)}」告诉客户用哪份文案`,
                  placeholder: '如 派送失败通知-V1',
                  known: messagesOf(toldNow, signal),
                  count: bare.length,
                  fill: (content: string) =>
                    telling.put((all) =>
                      bare.flatMap((key): [string, Told][] => {
                        const value = all.get(key);
                        return value?.disclosable ? [[key, { disclosable: true, autoRelease: value.autoRelease, ...(content ? { content } : {}) }]] : [];
                      }),
                    ),
                },
              ]
            : [];
        })}
        latest={telling.version}
        versions={books!.told}
        notice={notice}
        latestNotice={noticeOf(books!.notices, toldStanding.latest?.version)}
        unnoticed={unnoticed}
        register={async (when) => (toldNow.size ? registerVersion({ kind: 'EXCEPTION_DISCLOSURE_RULE', what: '异常告不告诉客户', seen: telling.version, entries: toldEntries(toldNow), ...when, pressed: telling.pressed }) : { issue: '至少要留一家客户', version: '' })}
        sending={telling.sending}
        onDone={(note) => landed('登好了', note)}
      />
    );
  };

  // ── 右栏 ──
  const close = () => stage.open(null);
  const sheet = (): ReactNode => {
    const customer = stage.selected && view !== 'list' ? customerAt(customerOfKey(stage.selected)) : undefined;
    if (!books || !customer) return null;
    const { account } = customer;
    const shared = { customer, others: othersOf(account), focus, onLike: (from: string) => like(from, account), actions: [], onClose: close };
    return view === 'told' ? <ToldSheet {...shared} told={toldNow} held={told} onChange={mayWrite ? setTold : null} /> : <ShownSheet {...shared} shown={shownNow} held={shown} onChange={mayWrite ? (cells) => setShown([[account, cells]]) : null} />;
  };
  const inner = stage.form ? form() : sheet();
  const side = inner ? (
    <div key={stage.form ? `form ${stage.form.key}` : `${view} ${stage.selected}`} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;

  // ── 摆出来 ──
  const wanting = undecided(customers, decided).length;
  const standing = view === 'told' ? toldStanding : shownStanding;
  const note = books ? (
    <span className={standing.now ? quiet : warn}>
      {standing.now ? `在用 ${standing.now.version}，${spanText(standing.now.effectiveFrom, standing.next ? undefined : standing.now.effectiveTo)}` : standing.latest ? '现在没有在用的' : view === 'told' ? '还没定过，出了异常不能告诉客户' : '还没定过，客户查件四样都写「待确认」'}
      {queued(standing)}
      {view === 'told' && toldStanding.latest ? (
        <>
          {'；'}
          <span className={unnoticed.length ? warn : ''}>{unnoticed.length ? '还没定怎么通知' : notice ? `${labelFor(notice.channel)}通知，${minutesText(notice.minutes)}` : ''}</span>
          {mayWrite && stage.form?.id !== 'told' ? (
            <button type="button" className={linkClass + ' ml-1.5'} aria-label={unnoticed.length ? '定怎么通知' : '改怎么通知'} onClick={() => start('told')}>
              {unnoticed.length ? '去定' : '改'}
            </button>
          ) : null}
        </>
      ) : null}
      {accounts === null || contracts === null ? <span className={warn}>{accounts === null ? '；没有读到客户账户，只列得出写过的' : '；没有读到客户合同，哪几家还没定说不准'}</span> : null}
    </span>
  ) : null;
  return (
    <RuleStage<DisclosureView, CustomerRow>
      stage={stage}
      moduleId="disclosure-policies"
      title="对客显示与通知"
      hint="每家客户查件看得到什么，出了异常要不要告诉他、多久之内告诉到"
      search={{ title: view === 'list' ? '在这本册里找' : '客户名称、编码、怎么定的都能搜', placeholder: view === 'list' ? disclosureLists[listId].keyword : '客户' }}
      data={{ ...data, ready: data.ready && !!books }}
      tasks={
        wanting
          ? [{ task: 'customer', text: view === 'told' ? `${wanting} 家客户还没定告不告诉` : `${wanting} 家客户还没定看得到什么`, why: view === 'told' ? '有合同在用，出了异常不能告诉他们' : '有合同在用，他们查件时四样都写「待确认」' }]
          : []
      }
      ended={{ count: customers.filter((c) => c.gone && !edited.has(c.account)).length, title: '账户停用了、或客户账户里没有的' }}
      note={note}
      edits={[
        ...(shownChanges.length ? [{ id: 'shown', what: toldChanges.length ? '查件看得到什么' : undefined, count: shownChanges.length, busy: showing.busy, onRegister: () => start('shown'), onDrop: () => showing.drop() }] : []),
        ...(toldChanges.length ? [{ id: 'told', what: shownChanges.length ? '告不告诉' : undefined, count: lines.length, busy: telling.busy, onRegister: () => start('told'), onDrop: () => telling.drop() }] : []),
      ]}
      mayWrite={mayWrite}
      tree={tree}
      blank={<p className={'px-6 py-8 type-body ' + quiet}>{accounts === null ? '没有读到客户账户，也还没定过哪家客户。' : '还没有客户账户。先到「客户与合同」给客户开账户。'}</p>}
      list={(frame, aside) => (
        <BookRegister key={listId} books={disclosureLists} domain={visibilityAnswersDomain} title="对客显示与通知" moduleId="disclosure-policies" viewKey="disclosure-policies" id={listId} onBook={setListId} search={stage.phrase} onSearch={stage.setPhrase} nameOf={nameOf} aside={aside} frame={frame} editOf={() => undefined} />
      )}
      side={side}
      sideLabel={stage.form ? '登记' : '详情'}
      json={() => <RuleJsonPanel back="返回对客显示与通知" moduleId="disclosure-policies" kinds={listKinds} onDirty={stage.onDirty} onClose={() => stage.leave(() => (stage.setJson(false), data.refresh()))} />}
      keys={[['改一格', '点一下'], ['照另一家客户的来', '把那一家拖过来'], ['一次改整行', '右键']]}
    />
  );
}

/**
 * 登「告不告诉」连同怎么通知。通知是跟着哪一版走的：出了新的一版就要跟着再登一条，漏了这一步，新版一起用就没有时限可照。
 * 只补在用那一版缺的通知时不出新版。
 */
function ToldForm({
  latest,
  versions,
  notice,
  latestNotice,
  unnoticed,
  register,
  sending,
  ...rest
}: Pick<Parameters<typeof RuleForm>[0], 'lines' | 'gaps' | 'onDirty' | 'onClose' | 'onDone'> & {
  latest: string | undefined;
  versions: NonNullable<Parameters<typeof RuleForm>[0]['dated']>['versions'];
  /** 照着填的那一份；`latestNotice` 是最近一版自己写的。 */
  notice: ReturnType<typeof noticeOf>;
  latestNotice: ReturnType<typeof noticeOf>;
  unnoticed: readonly string[];
  register: (when: { at: string; now: boolean; approvedBy: string }) => Promise<{ issue: string; version: string; note?: string }>;
  /** 连同怎么通知一起办完，才算登好。 */
  sending: (send: () => Promise<{ issue: string; version?: string; note?: string }>) => Promise<{ issue: string; note?: string }>;
}) {
  const [channel, setChannel] = useState<string | null>(null);
  const [hours, setHours] = useState<string | null>(null);
  const progress = useRef<RuleProgress>(new Map());
  const heldHours = notice?.minutes ? hoursText(notice.minutes) : '';
  const via = (channel ?? notice?.channel ?? 'EMAIL').trim();
  const text = (hours ?? heldHours).trim();
  const minutes = /^\d{1,5}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 60) : 0;
  const wanted = { channel: via, minutes };
  /** 写过的通知改不了，要改就得跟着新的一版。 */
  const renew = rest.lines.length > 0 || (latestNotice !== null && !sameNotice(latestNotice, wanted));
  const wrong = !via || minutes <= 0;
  const idle = !renew && !unnoticed.length;
  return (
    <RuleForm
      {...rest}
      title={rest.lines.length ? '登记异常告不告诉客户' : '怎么通知客户'}
      intro={rest.lines.length ? (latest ? `照 ${latest} 改，别的都不动` : '头一版') : '要告诉客户的，用什么通知、多久之内要告诉到'}
      dated={renew ? { versions } : undefined}
      extraWrong={wrong}
      submit="登记"
      go={async (when) => {
        if (idle) return { issue: '和现在的一样，不用登' };
        return sending(async () => {
          const landed = renew ? await register(when) : { issue: '', version: '' };
          if (landed.issue) return landed;
          const targets = [...unnoticed.filter((each) => each !== landed.version), ...(landed.version ? [landed.version] : [])];
          const issue = await runRules(
            targets.map((version) => ({
              what: '怎么通知',
              key: `${version} ${via} ${minutes}`,
              refused: { VERSION_NOT_OVERWRITABLE: `刚有人先定了 ${version} 怎么通知，对着看一眼再登` },
              post: () => registerVisibilityCatalogue('NOTIFICATION_POLICY', noticePayload(version, wanted, when.approvedBy)),
              landed: async () => {
                const read = await readRules('NOTIFICATION_POLICY');
                return read.kind === 'outcome' ? sameNotice(noticeOf(read.body, version), wanted) : null;
              },
            })),
            progress.current,
            when.going,
          );
          return { ...landed, issue };
        });
      }}
    >
      {(tried) => (
        <>
          <Slot label="用什么通知" must issue={tried && !via ? '要填' : undefined}>
            <KnownInput id="notice-channel" label="用什么通知" value={channel ?? notice?.channel ?? 'EMAIL'} known={['EMAIL']} nameOf={labelFor} wrong={tried && !via} placeholder="如 EMAIL" onChange={setChannel} />
            <Hint>出了异常，先由人在「异常案件」里判断要不要告诉客户，再照这里的发。渠道由系统管理员接通；没接通之前打电话或发邮件，回「异常案件」记「已电话或邮件通知客户」</Hint>
          </Slot>
          <Slot label="多少小时之内告诉到" must issue={tried && minutes <= 0 ? '写大于零的小时数，如 72' : undefined}>
            <input className={inputClass + ' !w-28'} inputMode="decimal" aria-label="多少小时之内告诉到" placeholder="如 72" value={hours ?? heldHours} data-wrong={tried && minutes <= 0 ? '' : undefined} onChange={(e) => setHours(e.target.value)} />
            <Hint>从判断要告诉客户那一刻算起，到发出去、或者记下已经通知为止</Hint>
          </Slot>
        </>
      )}
    </RuleForm>
  );
}
