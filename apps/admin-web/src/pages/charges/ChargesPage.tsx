import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, Pencil, Receipt, Truck } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { mayCallEntry, mayMakeDecision, seesNoCustomer } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, linkClass, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { listSettlementCharges, listSettlementParameters, registryConditions, type CustomerChargeRecord } from '../settlement/api';
import { customerChargeStallNote, customerChargeStallsOf, settlementStallsHash } from '../settlement/charge-stalls';
import { feeItemLabel } from '../settlement/fee-item-names';
import { SETTLEMENT_PARAMETERS_TAB_PARAM } from '../settlement/parameters-address';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { AdjustForm, ConfirmForm } from './ChargeForms';
import type { ChargeAct, Hands } from './charges-acts';
import { chargePlaceHash, chargePlaceOf, chargesPage, chargeTasks, progressOfTask, type ChargePlace, type ChargeShow, type ChargeTask } from './charges-address';
import { taskWords } from './charges-words';
import { ChargeSheet, CostSheet } from './ChargeSheets';
import { chargeHints, ChargesTable, CostsTable } from './ChargesTables';

const info = moduleInfoById[chargesPage];
const views: readonly WorkspaceView<ChargeShow>[] = [
  { id: 'charges', label: '客户费用', icon: Receipt, title: '每一票该向客户收多少，确认了没有，出账了没有' },
  { id: 'costs', label: '预期成本', icon: Truck, title: '照供应商协议估出来要付多少；只作预估，不进对账单' },
];
const whole = (show: ChargeShow): ChargePlace => ({ show, task: '', only: '' });
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, only }: ChargePlace, search: string) => JSON.stringify([show, task, only, search]);
/** 收费比例与确认条件都登在结算参数的这一签。 */
const parametersHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, 'confirmation');

type OpenForm = { kind: 'confirm'; ids: readonly string[] } | { kind: 'adjust'; id: string };
const noTicks: ReadonlyMap<string, CustomerChargeRecord> = new Map();

/** 客户费用。每一票该收多少、卡在哪、出账了没有，和估着要付给供应商多少，在一处看；下一步的键就在行上。 */
export function ChargesPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const feeItemNames = useFeeItemNames();
  useRefdataNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<ChargePlace>(() => chargePlaceOf(ownHash()));
  const { show, task, only } = place;
  const [picked, setPicked] = useTabViewState<string | null>('charges.picked', null, false);
  // 只看哪个费用项目。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [feeItem, setFeeItem] = useTabViewState('charges.fee-item', '', false);
  const lastLook = useTabViewRef('charges.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [ticked, setTicked] = useState(noTicks);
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

  const standing = useAnswer(['settlement', 'charge-progress'], () => listSettlementCharges(registryConditions('customer-charge', { pageSize: 20 })));
  const parameters = useAnswer(['settlement', 'charge-stalls'], () => listSettlementParameters());
  const facets = standing.answer?.kind === 'outcome' ? standing.answer.body.facets?.progress : undefined;
  const countOf = (each: ChargeTask) => facets?.find(({ value }) => value === progressOfTask[each])?.count ?? 0;
  const unread = standing.answer && standing.answer.kind !== 'outcome' && standing.answer.kind !== 'notGranted';
  const stalls = parameters.answer?.kind === 'outcome' ? customerChargeStallsOf(parameters.answer.body.rows) : [];
  const stalled = customerChargeStallNote(stalls);

  // ── 地址 ──
  const write = (next: ChargePlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', chargePlaceHash(window.location.hash, next));
    noted.current();
  };
  const untick = () => setTicked(noTicks);
  const goTo = (to: ChargePlace) =>
    leave(() => {
      // 两张表的费用项目各是各的：换看法就不带着。
      if (to.show !== show) setFeeItem('');
      setPlace(to);
      setPicked(null);
      untick();
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = chargePlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setFeeItem('');
      untick();
      setPlace(to);
      write(to);
      setPicked(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一笔不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) {
      setFeeItem('');
      setPicked(open || null);
    }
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
  const act = (next: ChargeAct, { charge }: CustomerChargeRecord) => {
    if (next === 'confirm') return openForm({ kind: 'confirm', ids: [charge] }, charge);
    if (next === 'adjust') return openForm({ kind: 'adjust', id: charge }, charge);
    window.location.hash = parametersHash;
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    const sheet = {
      names,
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onDone: (message: string) => {
        guard.settle();
        untick();
        refreshed();
        addToast({ type: 'success', title: open.kind === 'confirm' ? '确认好了' : '登好了', message, duration: message.length > 40 ? 6_000 : undefined });
      },
    };
    return open.kind === 'confirm' ? <ConfirmForm key={key} {...sheet} ids={open.ids} onLanded={(done) => setTicked((now) => (done.some((charge) => now.has(charge)) ? new Map([...now].filter(([charge]) => !done.includes(charge))) : now))} /> : <AdjustForm key={key} {...sheet} id={open.id} />;
  };
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, onClose: () => setPicked(null) };
    return show === 'charges' ? <ChargeSheet key={id} {...look} hands={hands} onAct={act} /> : <CostSheet key={id} {...look} onOpen={(version) => setPicked(version)} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('charges.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setPicked(null)), onHelp: () => setHelping(true) });

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, { id, shipment, copies, steps }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...steps.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(steps.length ? (['separator'] as const) : []),
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) },
      ...(shipment ? [{ icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) }] : []),
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const feeItems = [...new Set([...feeItemNames.keys(), ...(feeItem ? [feeItem] : [])])].map((value) => ({ value, label: feeItemLabel(value, feeItemNames) }));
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
      untick();
      write(to);
    },
    feeItem,
    feeItems,
    onFeeItem: (next: string) => (untick(), setFeeItem(next)),
    onAll: () => goTo(whole(show)),
    stalled,
  };
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {ticked.size ? (
        <span role="group" aria-label="勾着的" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
          {`勾了 ${ticked.size} 笔`}
          <Button type="button" size="sm" className={primaryActionClass} title="看一遍合计，一起确认" onClick={() => openForm({ kind: 'confirm', ids: [...ticked.keys()] })}>
            一起确认
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={untick}>
            不勾了
          </Button>
        </span>
      ) : task ? (
        <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span>
      ) : null}
      {extra}
    </ListBar>
  );
  const onTick = (rows: readonly (readonly [string, CustomerChargeRecord])[], on: boolean) =>
    setTicked((now) => {
      const next = new Map(now);
      for (const [key, row] of rows) if (on) next.set(key, row);
      else next.delete(key);
      return next;
    });

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<ChargeShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo(whole(next))}
          search={{ ref: searchRef, value: search, label: '检索', title: '运单号、包裹号、客户都行', placeholder: chargeHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: standing.fetching }}
        />
        <TaskBar
          tasks={chargeTasks.filter((each) => task === each || countOf(each)).map((each) => ({ task: each, text: countOf(each) ? `${taskWords[each].text} ${countOf(each)} 笔` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: 'charges', task: next, only: '' } : whole(show))}
        >
          {stalled ? (
            <a className={linkClass} href={settlementStallsHash} title={stalled}>
              {`${stalls.length} 笔停着没算出来`}
            </a>
          ) : null}
          {unread ? <span role="status">有几队的笔数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {show === 'costs' ? <CostsTable key={`costs/${landing}`} {...table} head={bar} /> : <ChargesTable key={`charges/${task}/${landing}`} {...table} onAct={act} ticked={ticked} onTick={onTick} head={bar} />}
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
