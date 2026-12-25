import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, LineChart, Pencil, Split } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { seesNoCustomer } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { operatingPage, operatingPlaceHash, operatingPlaceOf, operatingTasks, showOfTask, type OperatingPlace, type OperatingShow, type OperatingTask } from './operating-address';
import { loadAllocations, loadParcels } from './operating-books';
import { rederiveText, taskWords } from './operating-words';
import { AllocationSheet, ParcelSheet } from './OperatingSheets';
import { AllocationsTable, operatingHints, ParcelsTable } from './OperatingTables';

const info = moduleInfoById[operatingPage];
const views: readonly WorkspaceView<OperatingShow>[] = [
  { id: 'parcels', label: '每件毛利', icon: LineChart, title: '一件货收了客户多少、付了供应商多少，赚了还是亏了；算不出来的缺什么' },
  { id: 'allocations', label: '成本分摊', icon: Split, title: '几件货一起的成本，和整票收的客户费用，照规则分到每一件各多少' },
];
const whole = (show: OperatingShow): OperatingPlace => ({ show, task: '', only: '', lack: '' });
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, only, lack }: OperatingPlace, search: string) => JSON.stringify([show, task, only, lack, search]);

/** 经营核算：每件货赚了多少，算不出来的缺什么、去哪里补。只看不改，毛利由系统照费用与成本算。 */
export function OperatingPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  // 金额照币种目录的小数位写，费用项目照目录上的名称写：读回来时重画一次。
  useRefdataNames();
  useFeeItemNames();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<OperatingPlace>(() => operatingPlaceOf(ownHash()));
  const { show, task } = place;
  const [picked, setPicked] = useTabViewState<string | null>('operating.picked', null, false);
  const lastLook = useTabViewRef('operating.look', '');
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const standing = useAnswer(['settlement', 'operating-standing'], () => loadParcels({ pageSize: 20 }));
  const shared = useAnswer(['settlement', 'operating-left'], () => loadAllocations({ pageSize: 20 }));
  const parcels = standing.answer?.kind === 'outcome' ? standing.answer.body : undefined;
  const allocations = shared.answer?.kind === 'outcome' ? shared.answer.body : undefined;
  const countOf = (each: OperatingTask): number => {
    const [counts, value] = each === 'fix' ? [parcels?.facets?.progress, 'TO_FIX'] : each === 'loss' ? [parcels?.facets?.loss, 'true'] : [allocations?.facets?.left, 'true'];
    return counts?.find((count) => count.value === value)?.count ?? 0;
  };
  const unread = [standing, shared].some(({ answer }) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');

  // ── 地址 ──
  const write = (next: OperatingPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', operatingPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: OperatingPlace) => {
    setPlace(to);
    setPicked(null);
    write(to);
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(() => {
    const hash = ownHash();
    if (!hash) return;
    const open = hashQueryValue(hash, 'open');
    setLanding((now) => now + 1);
    goTo(operatingPlaceOf(hash));
    setPicked(open || null);
  });
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一件不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) setPicked(open || null);
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  const pane = useSidePane('operating.split.layout', { open: !!picked, min: 440 });
  useSheetKeys({ sheet: !!picked, blocked: !!menu || helping, onClose: () => setPicked(null), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, shipment, copies, steps }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...steps.map(({ label, run }) => ({ icon: Pencil, label, run })),
      ...(steps.length ? (['separator'] as const) : []),
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => setPicked(id) },
      ...(shipment ? [{ icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) }] : []),
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const table = {
    round,
    search,
    onSearch: setSearch,
    picked,
    onPick: setPicked,
    aside: !!picked,
    blind: seesNoCustomer(held),
    names,
    onMenu,
    place,
    onPlace: (change: Partial<OperatingPlace>) => {
      const to = { ...place, ...change };
      setPlace(to);
      write(to);
    },
    onAll: () => goTo(whole(show)),
    head: (parts: WorkbenchHeadParts, extra: ReactNode) => (
      <ListBar parts={parts} input={searchRef}>
        {task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null}
        {extra}
      </ListBar>
    ),
  };
  const sheet = { names, onClose: () => setPicked(null) };
  const rederive = parcels?.rederive;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<OperatingShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo(whole(next))}
          search={{ ref: searchRef, value: search, label: '检索', title: '运单号、客户包裹号、包裹号都行', placeholder: operatingHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), invalidateAnswers(['settlement'])), busy: standing.fetching }}
        />
        <TaskBar
          tasks={operatingTasks
            .filter((each) => task === each || countOf(each))
            .map((each) => {
              const { text, unit, why } = taskWords[each];
              return { task: each, text: countOf(each) ? `${text} ${countOf(each)} ${unit}` : text, why };
            })}
          task={task}
          onTask={(next) => goTo(next ? { show: showOfTask(next), task: next, only: '', lack: '' } : whole(show))}
        >
          {rederive ? (
            <span role="status" title={rederiveText(rederive)}>
              正在照新的登记重算，已经算了 {rederive.rederived} 件；没算到的还是旧的
            </span>
          ) : null}
          {unread ? <span role="status">有几队的件数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label="详情" refreshing={false} side={picked ? show === 'parcels' ? <ParcelSheet key={picked} id={picked} {...sheet} /> : <AllocationSheet key={picked} id={picked} {...sheet} /> : null}>
          {show === 'parcels' ? <ParcelsTable key={`parcels/${task}/${landing}`} {...table} /> : <AllocationsTable key={`allocations/${task}/${landing}`} {...table} />}
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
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
