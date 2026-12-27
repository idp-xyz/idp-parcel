import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Banknote, CircleHelp, Coins, Copy, Eye, Hourglass, Pencil, Plus, ReceiptText } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { useActingOperator } from '../governance/use-acting-operator';
import { manualSupplierCostDecision, mayCallEntry, mayMakeDecision, supplierBillReceptionDecision } from '../operator-grants';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { listAuditedPayables, listSettlementCharges, listSettlementStatements, registryConditions, type SupplierBillReceptionRecord } from '../settlement/api';
import { fundsHash } from '../settlement/funds-address';
import { parametersHash, supplierRowKey } from '../settlement-parameters/settlement-parameters-address';
import { payableLabel } from '../settlement/supplier-bills';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import type { Settled } from '../shipment-request/shipment-draft';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { ManualCostForm, WithdrawCostForm } from './ManualCostForms';
import { AuditForm, type AuditMode } from './SupplierBillAuditForm';
import { EntryForm, type EntryStart } from './SupplierBillEntryForm';
import { BillSheet, ManualSheet, PayableSheet, WaitingSheet } from './SupplierBillSheets';
import type { BillAct, Hands } from './supplier-bills-acts';
import { billKey, billPlaceHash, billPlaceOf, billTasks, declarationOf, leftViewHash, progressOfTask, showOfTask, supplierBillsPage, type BillPlace, type BillShow, type BillTask } from './supplier-bills-address';
import { billHints, BillsTable, ManualTable, PayablesTable, WaitingTable } from './SupplierBillsTables';
import { taskWords } from './supplier-bills-words';

const info = moduleInfoById[supplierBillsPage];
const views: readonly WorkspaceView<BillShow>[] = [
  { id: 'bills', label: '账单', icon: ReceiptText, title: '供应商发来的账单，和我们算的对不对得上，审到哪了' },
  { id: 'payables', label: '应付', icon: Banknote, title: '审过该付给供应商的，付了没有' },
  { id: 'waiting', label: '等账单', icon: Hourglass, title: '哪些供应商还有成本没收到账单' },
  { id: 'manual', label: '人工登记的成本', icon: Coins, title: '系统照协议算不出来、又真要付的钱，人工登在这里' },
];
const whole = (show: BillShow): BillPlace => ({ show, task: '', only: '' });
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, only }: BillPlace, search: string) => JSON.stringify([show, task, only, search]);
/** 审核人定在结算参数里这家供应商的那一行上。 */
const auditorHash = ({ supplier, legalEntity }: SupplierBillReceptionRecord) => parametersHash({ show: 'suppliers', open: supplierRowKey(supplier, legalEntity) });

type OpenForm = { kind: 'entry'; start: EntryStart } | { kind: 'audit'; mode: AuditMode; bill: string } | { kind: 'cost'; declaration: string } | { kind: 'withdraw'; version: string };
const doneTitles: Readonly<Record<OpenForm['kind'], string>> = { entry: '登好了', audit: '定好了', cost: '登好了', withdraw: '撤下了' };

/** 供应商账单与应付。收到的账单对着我们算好的成本逐行核、逐行审，审过的形成应付、付清为止，在一处办。 */
export function SupplierBillsPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const operators = useOperatorNames();
  const { id: me } = useActingOperator();
  useFeeItemNames();
  useRefdataNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<BillPlace>(() => billPlaceOf(ownHash()));
  const { show, task, only } = place;
  const [picked, setPicked] = useTabViewState<string | null>('supplier-bills.picked', null, false);
  const lastLook = useTabViewRef('supplier-bills.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const hands: Hands = { may: (decision) => mayMakeDecision(held, decision), me, nameOf: (operator) => operatorLabel(operatorOfEvidence(operator), operators) ?? operator, registers: mayCallEntry(held, 'POST /settlement-parameter-registrations') };

  // ── 各队几张 ──
  const bills = useAnswer(['settlement', 'supplier-bill-progress'], () => listSettlementStatements(registryConditions('supplier-bill-reception', { pageSize: 20 })));
  const payables = useAnswer(['settlement', 'payable-progress'], () => listAuditedPayables({ pageSize: 20 }));
  const steps = bills.answer?.kind === 'outcome' ? bills.answer.body.facets?.progress : undefined;
  const settled = payables.answer?.kind === 'outcome' ? payables.answer.body.facets?.settled : undefined;
  const countOf = (each: BillTask) => (each === 'unpaid' ? settled?.find(({ value }) => value === 'false') : steps?.find(({ value }) => value === progressOfTask[each]))?.count ?? 0;
  const unread = [bills, payables].some(({ answer }) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');
  const strays = useAnswer(['settlement', 'supplier-cost-strays'], () => listSettlementCharges(registryConditions('supplier-cost', { pageSize: 20 })), { enabled: show === 'waiting' }).answer;
  const stray = strays?.kind === 'outcome' ? (strays.body.facets?.progress?.find(({ value }) => value === 'SUPPLIER_UNRECORDED')?.count ?? 0) : 0;

  // ── 地址 ──
  const write = (next: BillPlace, hashOf = billPlaceHash) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', hashOf(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: BillPlace) =>
    leave(() => {
      setPlace(to);
      setPicked(null);
      write(to, leftViewHash);
    });
  const openForm = (next: OpenForm, beside?: string) =>
    leave(() => {
      if (beside) setPicked(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  /** 报关批次上点「照账单登一笔」过来的：直接打开登记。 */
  const enterFor = (declaration: string) => (declaration && hands.may(manualSupplierCostDecision) ? setForm({ kind: 'cost', declaration, key: (serial.current += 1) }) : undefined);
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = billPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    const declaration = declarationOf(hash);
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setPlace(to);
      write(to);
      setPicked(open || null);
      enterFor(declaration);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const hash = ownHash();
    const open = hashQueryValue(hash, 'open');
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一张不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) setPicked(open || null);
    enterFor(declarationOf(hash));
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  // ── 右栏 ──
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const refreshed = () => invalidateAnswers(['settlement']);
  const act = (next: BillAct, bill: SupplierBillReceptionRecord) => {
    const key = billKey(bill);
    if (next === 'auditor') return leave(() => void (window.location.hash = auditorHash(bill)));
    if (next === 'again' || next === 'more') return openForm({ kind: 'entry', start: { supplier: bill.supplier, ...(next === 'again' ? { again: key } : { adds: key }) } }, key);
    openForm({ kind: 'audit', mode: next, bill: key }, key);
  };
  const collect = (payable: Parameters<typeof payableLabel>[0]) => leave(() => void (window.location.hash = fundsHash(payableLabel(payable))));
  const done = (open: OpenForm) => (message: string, results: readonly Settled[]) => {
    guard.settle();
    refreshed();
    const opens = results.find((each) => each.opens)?.opens;
    // 登好的那一张接着打开：有审核授权的人看一眼就能审。
    if (opens) {
      const to = whole('bills');
      setSearch('');
      setPlace(to);
      write(to, leftViewHash);
      setPicked(opens);
    }
    addToast({ type: 'success', title: doneTitles[open.kind], message, duration: message.length > 40 ? 6_000 : undefined });
  };
  const again = (start: EntryStart, blank: boolean) => {
    if (blank) guard.settle();
    openForm({ kind: 'entry', start });
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    const sheet = { names, onDirty: guard.onDirty, onClose: () => leave(refreshed), onDone: done(open) };
    switch (open.kind) {
      case 'entry':
        return <EntryForm key={key} {...sheet} start={open.start} onAgain={again} />;
      case 'audit':
        return <AuditForm key={key} {...sheet} hands={hands} bill={open.bill} mode={open.mode} />;
      case 'cost':
        return <ManualCostForm key={key} {...sheet} declaration={open.declaration} />;
      default:
        return <WithdrawCostForm key={key} {...sheet} version={open.version} />;
    }
  };
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, hands, onClose: () => setPicked(null) };
    switch (show) {
      case 'bills':
        return <BillSheet key={id} {...look} onAct={act} />;
      case 'payables':
        return <PayableSheet key={id} {...look} onAct={(_, row) => collect(row)} />;
      case 'waiting':
        return <WaitingSheet key={id} {...look} onAct={(_, { supplier, currency }) => openForm({ kind: 'entry', start: { supplier, currency } })} />;
      default:
        return <ManualSheet key={id} {...look} onAct={(_, { version }) => openForm({ kind: 'withdraw', version })} />;
    }
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('supplier-bills.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setPicked(null)), onHelp: () => setHelping(true) });

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, { id, copies, steps: acts }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...acts.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(acts.length ? (['separator'] as const) : []),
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
    // 账单与应付不分客户，没有「一个客户都没授给」那一说。
    blind: false,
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
    onAll: () => goTo(whole(show)),
    head: bar,
  };
  const enter = show === 'manual' ? (hands.may(manualSupplierCostDecision) ? { label: '登记一笔成本', run: () => openForm({ kind: 'cost', declaration: '' }) } : null) : hands.may(supplierBillReceptionDecision) ? { label: '登记账单', run: () => openForm({ kind: 'entry', start: {} }) } : null;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<BillShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo(whole(next))}
          search={{ ref: searchRef, value: search, label: '检索', title: '账单号、应付单号、供应商、运单号都行', placeholder: billHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: bills.fetching }}
        >
          {enter ? (
            <Button type="button" size="sm" className={primaryActionClass} onClick={enter.run}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {enter.label}
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar
          tasks={billTasks.filter((each) => task === each || countOf(each)).map((each) => ({ task: each, text: countOf(each) ? `${taskWords[each].text} ${countOf(each)} ${taskWords[each].unit}` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: showOfTask(next), task: next, only: '' } : whole(show))}
        >
          {unread ? <span role="status">有几队的数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {show === 'payables' ? (
            <PayablesTable key={`payables/${task}/${landing}`} {...table} onAct={(_, row) => collect(row)} />
          ) : show === 'waiting' ? (
            <WaitingTable key={`waiting/${landing}`} {...table} extra={stray ? <span className="type-body text-idpxyz-breadcrumb">{`另有 ${stray} 笔早先的成本没记是哪家供应商，对不了账单`}</span> : null} onAct={(_, { supplier, currency }) => openForm({ kind: 'entry', start: { supplier, currency } })} />
          ) : show === 'manual' ? (
            <ManualTable key={`manual/${landing}`} {...table} onAct={(_, { version }) => openForm({ kind: 'withdraw', version }, version)} />
          ) : (
            <BillsTable key={`bills/${task}/${landing}`} {...table} onAct={act} />
          )}
        </WorkspaceBody>
      </div>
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
