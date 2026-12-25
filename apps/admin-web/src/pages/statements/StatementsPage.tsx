import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, Eye, Pencil, ReceiptText, Wallet } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { mayCallEntry, mayMakeDecision, seesNoCustomer } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { listSettlementStatements, registryConditions } from '../settlement/api';
import { fundsHash } from '../settlement/funds-address';
import { SETTLEMENT_PARAMETERS_TAB_PARAM } from '../settlement/parameters-address';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import type { Settled } from '../shipment-request/shipment-draft';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { DisputeForm, IssueForm, ResolveForm, VoidForm } from './StatementForms';
import { StatementPaper } from './StatementPaper';
import { AccountSheet, StatementSheet } from './StatementSheets';
import { statementPublicationDecision, type Hands, type StatementAct } from './statements-acts';
import { progressOfTask, leftViewHash, statementPlaceHash, statementPlaceOf, statementsPage, statementTasks, type StatementPlace, type StatementShow, type StatementTask } from './statements-address';
import { statementHints, StatementsTable, UnbilledTable } from './StatementsTables';
import { taskWords } from './statements-words';

const info = moduleInfoById[statementsPage];
const views: readonly WorkspaceView<StatementShow>[] = [
  { id: 'statements', label: '对账单', icon: ReceiptText, title: '发给客户的单，收了多少，客户有没有不认的' },
  { id: 'unbilled', label: '待出账', icon: Wallet, title: '哪些客户账户还有钱没上单，下一张几时出' },
];
const whole = (show: StatementShow): StatementPlace => ({ show, task: '', only: '' });
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, only }: StatementPlace, search: string) => JSON.stringify([show, task, only, search]);
/** 截单时点登在结算参数的这一签。 */
const parametersHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, 'confirmation');

type OpenForm = { kind: 'issue'; account: string } | { kind: 'void' | 'dispute'; statement: string } | { kind: 'resolve'; statement: string; dispute?: string };
const doneTitles: Readonly<Record<OpenForm['kind'], string>> = { issue: '出好了', void: '作废好了', dispute: '登好了', resolve: '办好了' };

/** 对账单。发给客户的每一张收了多少、有没有不认的，和哪些账户还有钱没上单，在一处看；下一步的键就在行上。 */
export function StatementsPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  useFeeItemNames();
  useRefdataNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<StatementPlace>(() => statementPlaceOf(ownHash()));
  const { show, task, only } = place;
  const [picked, setPicked] = useTabViewState<string | null>('statements.picked', null, false);
  const lastLook = useTabViewRef('statements.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  /** 正看着给客户的哪一份。 */
  const [paper, setPaper] = useState<string | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const hands: Hands = { may: (decision) => mayMakeDecision(held, decision), registers: mayCallEntry(held, 'POST /settlement-parameter-registrations') };

  const standing = useAnswer(['settlement', 'statement-progress'], () => listSettlementStatements(registryConditions('customer-statement', { pageSize: 20 })));
  const facets = standing.answer?.kind === 'outcome' ? standing.answer.body.facets?.progress : undefined;
  const countOf = (each: StatementTask) => facets?.find(({ value }) => value === progressOfTask[each])?.count ?? 0;
  const unread = standing.answer && standing.answer.kind !== 'outcome' && standing.answer.kind !== 'notGranted';

  // ── 地址 ──
  const write = (next: StatementPlace, hashOf = statementPlaceHash) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', hashOf(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: StatementPlace) =>
    leave(() => {
      setPlace(to);
      setPicked(null);
      write(to, leftViewHash);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = statementPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setPaper(null);
      setPlace(to);
      write(to);
      setPicked(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一张不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) setPicked(open || null);
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  // ── 右栏 ──
  const openForm = (next: OpenForm, beside?: string) =>
    leave(() => {
      if (beside) setPicked(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const refreshed = () => invalidateAnswers(['settlement']);
  const act = (next: StatementAct, { statementNumber: statement }: { statementNumber: string }) => {
    if (next === 'paper') return leave(() => setPaper(statement));
    if (next === 'collect') return void (window.location.hash = fundsHash(statement));
    openForm({ kind: next, statement }, statement);
  };
  const done = (open: OpenForm) => (message: string, results: readonly Settled[]) => {
    guard.settle();
    refreshed();
    const opens = results.find((each) => each.opens)?.opens;
    // 出好的那一张接着打开：核一眼，再打印给客户。
    if (opens) {
      const to = whole('statements');
      setSearch('');
      setPlace(to);
      write(to, leftViewHash);
      setPicked(opens);
    }
    addToast({ type: 'success', title: doneTitles[open.kind], message, duration: message.length > 40 ? 6_000 : undefined });
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    const sheet = { names, onDirty: guard.onDirty, onClose: () => leave(refreshed), onDone: done(open) };
    switch (open.kind) {
      case 'issue':
        return <IssueForm key={key} {...sheet} account={open.account} />;
      case 'void':
        return <VoidForm key={key} {...sheet} statement={open.statement} />;
      case 'dispute':
        return <DisputeForm key={key} {...sheet} statement={open.statement} />;
      default:
        return <ResolveForm key={key} {...sheet} statement={open.statement} dispute={open.dispute} />;
    }
  };
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, hands, onClose: () => setPicked(null) };
    return show === 'statements' ? (
      <StatementSheet key={id} {...look} onAct={act} onResolve={({ statementNumber }, dispute) => openForm({ kind: 'resolve', statement: statementNumber, dispute })} onAgain={hands.may(statementPublicationDecision) ? (account) => openForm({ kind: 'issue', account }) : null} />
    ) : (
      <AccountSheet key={id} {...look} onAct={(next, { account }) => (next === 'issue' ? openForm({ kind: 'issue', account }) : void (window.location.hash = parametersHash))} />
    );
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('statements.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side || !!paper, blocked: !!menu || helping || guard.asking, onClose: () => (paper ? setPaper(null) : form ? leave(refreshed) : setPicked(null)), onHelp: () => setHelping(true) });

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, { id, copies, steps }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...steps.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(steps.length ? (['separator'] as const) : []),
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) },
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null}
      {extra}
    </ListBar>
  );
  const table = {
    round,
    search,
    onSearch: setSearch,
    picked,
    onPick: pick,
    aside: !!side,
    blind: seesNoCustomer(held),
    names,
    hands,
    onMenu,
    task,
    only,
    onOnly: (next: string) => {
      const to = { ...place, only: next };
      setPlace(to);
      write(to);
    },
    onAll: () => goTo(whole('statements')),
    head: bar,
  };

  return (
    <>
      <div className={`min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ${paper ? 'hidden' : 'flex'}`}>
        <WorkspaceHead<StatementShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo(whole(next))}
          search={{ ref: searchRef, value: search, label: '检索', title: '单号、客户、运单号都行', placeholder: statementHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: standing.fetching }}
        />
        <TaskBar
          tasks={statementTasks.filter((each) => task === each || countOf(each)).map((each) => ({ task: each, text: countOf(each) ? `${taskWords[each].text} ${countOf(each)} 张` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: 'statements', task: next, only: '' } : whole(show))}
        >
          {unread ? <span role="status">有几队的张数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {show === 'unbilled' ? (
            <UnbilledTable key={`unbilled/${landing}`} {...table} onAct={(next, { account }) => (next === 'issue' ? openForm({ kind: 'issue', account }, account) : void (window.location.hash = parametersHash))} />
          ) : (
            <StatementsTable key={`statements/${task}/${landing}`} {...table} onAct={act} />
          )}
        </WorkspaceBody>
      </div>
      {paper ? <StatementPaper key={paper} number={paper} names={names} onClose={() => setPaper(null)} /> : null}
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {guard.dialog}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['换上一行、下一行', '↑ ↓'],
                ['检索', '/'],
                ['更多操作', '右键'],
                ['关闭右栏', 'Esc'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
