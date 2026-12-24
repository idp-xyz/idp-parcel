import { useRef, useState, type MouseEvent } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, FilePenLine, MoreHorizontal, PackagePlus, PackageX, Pencil, Undo2, Warehouse } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers } from '../../query/answers';
import { decodeHashSegment, useAddressKeyword, useTabReturn } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import { mayMakeDecision, seesNoCustomer, shipmentRecordOnBehalfDecision } from '../operator-grants';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, Sheet, under, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { useHeldGrants } from '../use-operator-grants';
import type { ShipmentRequestSummary } from './api';
import { detailOnBehalfActionOf } from './on-behalf';
import { mayOfferSupplement } from './on-behalf-supplement';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import { ShipmentDetail, ShipmentRequestDetailPage } from './ShipmentRequestDetailPage';
import { ShipmentFormSheet } from './ShipmentForms';
import { shipmentStates, type ShipmentStateFilter } from './shipment-request-list';
import { AllShipments, searchHint, TaskShipments, type Picked } from './ShipmentTables';
import { shipmentHash, shipmentPage, shipmentTasks } from './shipment-address';
import { dutyActions, dutyParcel, dutyShipment, dutySince, dutyText, dutyTitle, dutyWaitsFor, mayTake, taskLabel, taskWords, waitedText, type Duty, type DutyAction, type ShipmentForm } from './shipment-tasks';
import { useAddressChoice } from './use-address-choice';
import { useDutyNames } from './use-duty-names';
import { useSheetKeys } from './use-sheet-keys';
import { useShipmentDone } from './use-shipment-done';
import { useShipmentTallies } from './use-shipment-duties';

// 运单（领域：委托查阅）。一处看、一处办：没点「要办的事」时是全部运单，点了哪一枚就换成那一队的货，点一行右边是同一份详情，
// 要登的表单也开在右边。
//
// 两条查询语义红线（CONTEXT.md）：作用域整组由服务端从认证与授权结果裁决，本页不送任何自报身份参数；列表的空结果是正常业务答案，
// 单份的不可见由详情按同一语义呈现。检索词、状态、哪一队都在地址上，保存的视图与别的页带过来的链接认的是同一份。
//
// 收藏的地址是 #/shipment-request-inquiry/<运单号>：第二段放屏上那个号而不是委托标识整串，壳层的标签名、状态栏位置与最近打开都按
// 它写字。这种地址在壳层里是自己的一张标签，里面整页显示同一份详情；列表里点一行不改地址，否则会另开一张标签。
function selectedRefFromHash(): string | null {
  const segments = window.location.hash.replace(/^#\/?/, '').split('/');
  return segments[0] === shipmentPage && segments[1] ? decodeHashSegment(segments[1]) : null;
}

export function ShipmentRequestListPage() {
  const tabReturn = useTabReturn();
  const [detailRef, setDetailRef] = useState<string | null>(selectedRefFromHash);
  // 只认本标签名下的地址：列表与详情是两张标签，藏着的列表若照读详情标签的地址会自己翻成详情。
  useOwnAddressChange(() => setDetailRef(selectedRefFromHash()));
  if (detailRef !== null) return <ShipmentRequestDetailPage key={detailRef} shipmentRef={detailRef} onBack={() => tabReturn.returnTo(shipmentPage)} />;
  return <ShipmentWorkspace />;
}

const info = moduleInfoById[shipmentPage];
const newShipmentHash = '#/shipment-request';

function ShipmentWorkspace() {
  const held = useHeldGrants();
  const may = (decision: string) => mayMakeDecision(held, decision);
  const mayRecord = may(shipmentRecordOnBehalfDecision);
  const [form, setForm] = useState<{ form: ShipmentForm; key: number } | null>(null);
  const serial = useRef(0);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const [search, setSearch] = useAddressKeyword();
  const [picked, setPicked] = useTabViewState<Picked | null>('ShipmentRequestListPage.picked', null, false);
  const [task, setTask] = useAddressChoice('task', shipmentTasks, (apply) =>
    leave(() => {
      apply();
      setPicked(null);
    }),
  );
  const [state, setState] = useAddressChoice('state', shipmentStates);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const { counts, unread, fetching } = useShipmentTallies();
  const done = useShipmentDone();
  const copy = useCopy();
  const searchRef = useRef<HTMLInputElement>(null);

  const changeTask = (next: typeof task) =>
    leave(() => {
      setTask(next);
      setPicked(null);
    });
  const start = (next: ShipmentForm) => leave(() => setForm({ form: next, key: (serial.current += 1) }));
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: Picked | null) => leave(() => (form && !next ? undefined : setPicked(next)));
  const take = (from: Picked, action: DutyAction) => {
    if (action.hash) window.location.hash = action.hash;
    else
      leave(() => {
        setPicked(from);
        setForm(action.form ? { form: action.form, key: (serial.current += 1) } : null);
      });
  };
  const goNew = (hash: string) => {
    window.location.hash = hash;
  };

  const entriesOf = (from: Picked, row: ShipmentRequestSummary | null): SupplyMenuEntry[] => {
    const { duty, shipment } = from;
    const id = shipment ?? '';
    const onBehalf = row && mayRecord ? detailOnBehalfActionOf(row) : null;
    const known = row ?? (duty ? dutyShipment(duty) : null);
    const number = known?.shipmentRequestId ? shipmentDisplayNoOf({ ...known, shipmentRequestId: known.shipmentRequestId }) : '';
    const acts: SupplyMenuEntry[] = [
      ...(duty ? dutyActions(duty).filter((action) => mayTake(duty, action, may)).map((action) => ({ icon: Pencil, label: action.label, run: () => take(from, action) })) : []),
      ...(row && mayRecord && duty?.kind !== 'supplement' && mayOfferSupplement(row) ? [{ icon: FilePenLine, label: '补充资料', run: () => take(from, { label: '', title: '', form: { kind: 'supplement', shipmentRequestId: id } }) }] : []),
      ...(onBehalf ? [{ icon: onBehalf === 'withdraw' ? Undo2 : PackageX, label: onBehalf === 'withdraw' ? '撤回运单' : '取消运单', run: () => take(from, { label: '', title: '', form: { kind: onBehalf, shipmentRequestId: id } }) }] : []),
    ];
    const sees: SupplyMenuEntry[] = [
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(from) },
      ...(shipment ? [{ icon: ExternalLink, label: '单独开一张标签', run: () => goNew(shipmentHash(number || shipment)) }] : []),
      ...(number ? [{ icon: Copy, label: '复制运单号', run: () => copy('运单号', number) }] : []),
      ...(duty && dutyParcel(duty) ? [{ icon: Copy, label: '复制包裹号', run: () => copy('包裹号', dutyParcel(duty)) }] : []),
    ];
    return acts.length ? [...acts, 'separator', ...sees] : sees;
  };
  const onMenu = (event: MouseEvent, from: Picked, row: ShipmentRequestSummary | null) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries: entriesOf(from, row) });
  };

  const side = form ? (
    <ShipmentFormSheet
      key={form.key}
      form={form.form}
      onDirty={guard.onDirty}
      onClose={() => leave(() => undefined)}
      onDone={(said) => {
        guard.settle();
        done(form.form, said);
      }}
    />
  ) : picked?.shipment ? (
    <ShipmentDetail key={picked.shipment} shipmentRef={picked.shipment} onForm={start} onClose={() => setPicked(null)} />
  ) : picked?.duty ? (
    <LooseDuty duty={picked.duty} may={may} onClose={() => setPicked(null)} />
  ) : null;
  const pane = useSidePane('ShipmentRequestListPage.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

  const tasks = shipmentTasks.filter((each) => each === task || (counts[each] ?? 0) > 0).map((each) => ({ task: each, text: taskLabel(each, counts[each]), why: taskWords[each].why }));
  const shared = { search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), onMenu };
  const states: readonly ShipmentStateFilter[] = ['ALL', ...shipmentStates];

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead
          title={info.title}
          hint={info.summary}
          search={{ ref: searchRef, value: search, label: '检索运单', title: '号码输全了才认得出客户给的包裹号、渠道面单号', placeholder: searchHint(task), onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{
            run: () => {
              invalidateAnswers(['shipment-request']);
              invalidateAnswers(['visibility', 'shipment-steps']);
            },
            busy: fetching,
          }}
        >
          {mayRecord ? (
            <>
              <Button type="button" size="sm" variant="default" className={primaryActionClass} title="替客户录一票，直接寄给收件人" onClick={() => goNew(newShipmentHash)}>
                新建运单
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="别的建法"
                title="别的建法"
                onClick={(event) => {
                  const [x, y] = under(event.currentTarget);
                  setMenu({
                    x,
                    y,
                    label: '新建',
                    entries: [
                      { icon: PackagePlus, label: '直接寄给收件人', run: () => goNew(newShipmentHash) },
                      { icon: Warehouse, label: '送平台仓的货件', run: () => goNew('#/fba-shipment') },
                    ],
                  });
                }}
              >
                <MoreHorizontal aria-hidden className="h-4 w-4" />
              </Button>
            </>
          ) : null}
        </WorkspaceHead>
        <TaskBar tasks={tasks} task={task} onTask={changeTask}>
          {unread.length ? <span role="status">{unread.map((each) => taskLabel(each, null)).join('、')}，这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '运单详情'} refreshing={false} side={side}>
          {task ? (
            <TaskShipments
              key={task}
              task={task}
              {...shared}
              may={may}
              onTake={take}
              onAll={() => changeTask('')}
              head={(parts) => (
                <ListBar parts={parts} input={searchRef}>
                  <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span>
                </ListBar>
              )}
            />
          ) : (
            <AllShipments
              {...shared}
              state={state || 'ALL'}
              onState={(next) => setState(next === 'ALL' ? '' : next)}
              create={mayRecord ? { label: '新建运单', onClick: () => goNew(newShipmentHash) } : undefined}
              head={(parts) => (
                <ListBar parts={parts} input={searchRef}>
                  <span role="group" aria-label="运单状态" className="bp-seg type-body">
                    {states.map((code) => (
                      <button key={code} type="button" aria-pressed={(state || 'ALL') === code} onClick={() => setState(code === 'ALL' ? '' : code)}>
                        {code === 'ALL' ? '全部' : labelFor(code)}
                      </button>
                    ))}
                  </span>
                </ListBar>
              )}
            />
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
                ['换上一票、下一票', '↑ ↓'],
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

/** 认不出是哪一票的（集运单元、看不见的包裹）：没有详情可开，只说这件事。 */
function LooseDuty({ duty, may, onClose }: { duty: Duty; may: (decision: string) => boolean; onClose: () => void }) {
  const names = useDutyNames();
  const actions = dutyActions(duty).filter((action) => mayTake(duty, action, may) && action.hash);
  return (
    <>
      <Sheet icon={Eye} title={dutyTitle(duty)} intro={`${parcelNoOf(dutyParcel(duty))} · 等了 ${waitedText(dutySince(duty), Date.now())}`} onClose={onClose}>
        <div className="space-y-3 pb-5 type-body text-idpxyz-text">
          <p>{dutyText(duty, names)}</p>
          <p className="text-idpxyz-breadcrumb">{dutyWaitsFor(duty)}</p>
          <p className="text-idpxyz-breadcrumb">这一件认不出是哪一票：可能是几件并成的集运单元，或者不在你能看到的客户里。</p>
        </div>
      </Sheet>
      {actions.length ? (
        <div className="flex shrink-0 justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
          {actions.map((action) => (
            <a key={action.label} href={action.hash} title={action.title} className="rounded border border-idpxyz-border bg-idpxyz-editor px-3 py-1.5 type-body text-idpxyz-text hover:border-idpxyz-accent">
              {action.label}
            </a>
          ))}
        </div>
      ) : null}
    </>
  );
}
