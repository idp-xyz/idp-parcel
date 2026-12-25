import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, HandCoins, Pencil, Plus, ReceiptText, Undo2 } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { claimRecordOnBehalfDecision, mayMakeDecision, recoveryClosureDecision, recoveryHandlingDecision, seesNoCustomer } from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { listClaimCompensations } from '../settlement/claim-compensation-api';
import { fundsHash } from '../settlement/funds-address';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { claimsRecoveryConditions, listClaimsRecoveryRecords, type ClaimItemRecord, type RecoveryMatterRecord } from '../visibility/case-api';
import type { ClaimReceiptRecord, ClaimReference } from '../visibility/claim-api';
import { claimKindOptions } from '../visibility/claim-terms';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { useClaimWords } from '../visibility/use-claim-words';
import { ConcludeForm, EntryForm, ExtendForm, MaterialForm, ReviewForm, RevokeForm, ScreenForm, WithdrawForm } from './ClaimForms';
import type { ClaimAct, RecoveryAct } from './claims-acts';
import { claimIdOf, claimPlaceHash, claimPlaceOf, claimsPage, claimTasks, showOfTask, stagesOfTask, type ClaimPlace, type ClaimShow, type ClaimTask } from './claims-address';
import { claimName, taskWords } from './claims-words';
import { ClaimSheet, CompensationSheet, RecoverySheet } from './ClaimSheets';
import { claimHints, ClaimsTable, CompensationsTable, RecoveriesTable } from './ClaimsTables';
import { CompensateForm, ValueForm } from './MoneyForms';
import { AnswerForm, DeadlineForm, EndRecoveryForm, FollowForm, OpeningForm, SubmissionForm, type RecoverySeed } from './RecoveryForms';

const info = moduleInfoById[claimsPage];
const views: readonly WorkspaceView<ClaimShow>[] = [
  { id: 'claims', label: '客户索赔', icon: HandCoins, title: '客户向我方索赔的，每一项走到哪了' },
  { id: 'compensations', label: '赔付', icon: ReceiptText, title: '核定给客户的，给到了没有' },
  { id: 'recoveries', label: '追偿', icon: Undo2, title: '我方向承运商、保险公司这些责任方追的' },
];
const whole = (show: ClaimShow): ClaimPlace => ({ show, task: '', only: '' });
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, only }: ClaimPlace, search: string) => JSON.stringify([show, task, only, search]);

type ClaimFormKind = Exclude<ClaimAct, 'recover'>;
type OneMatterForm = 'value' | 'follow' | 'answer' | 'deadline';
type OpenForm =
  | { kind: 'entry' }
  | { kind: 'open'; seed?: RecoverySeed }
  | { kind: ClaimFormKind | 'claim' | 'notice' | 'close'; ids: readonly string[] }
  | { kind: OneMatterForm; id: string }
  | { kind: 'revoke'; claim: ClaimReference; name: string; receipt: ClaimReceiptRecord };
const doneTitles: Readonly<Record<OpenForm['kind'], string>> = {
  entry: '登好了',
  open: '立好了',
  screen: '核好了',
  material: '登好了',
  extend: '延好了',
  conclude: '记下了',
  review: '记下了',
  compensate: '核定了',
  withdraw: '撤回了',
  revoke: '撤销了',
  value: '核定了',
  claim: '记下了',
  notice: '记下了',
  follow: '记下了',
  answer: '记下了',
  deadline: '记下了',
  close: '结束了',
};
const noTicks: ReadonlyMap<string, never> = new Map<string, never>();
const noKinds: Readonly<Record<string, string>> = {};

/** 索赔与追偿。客户索了什么、该不该赔、赔到没有、从责任方追回来没有，在一处看；下一步的键就在行上，几项一样的勾上一起办。 */
export function ClaimsPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const words = useClaimWords();
  const { terms } = useClaimTerms();
  useRefdataNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<ClaimPlace>(() => claimPlaceOf(ownHash()));
  const { show, task, only } = place;
  const [picked, setPicked] = useTabViewState<string | null>('claims.picked', null, false);
  // 只看哪种索赔、哪种损失。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [kinds, setKinds] = useTabViewState<Readonly<Record<string, string>>>('claims.kinds', noKinds, false);
  const lastLook = useTabViewRef('claims.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [tickedClaims, setTickedClaims] = useState<ReadonlyMap<string, ClaimItemRecord>>(noTicks);
  const [tickedMatters, setTickedMatters] = useState<ReadonlyMap<string, RecoveryMatterRecord>>(noTicks);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const may = (decision: string) => mayMakeDecision(held, decision);

  const claims = useAnswer(['visibility', 'claim-stages'], () => listClaimsRecoveryRecords(claimsRecoveryConditions('claim-item', { pageSize: 20 })));
  const matters = useAnswer(['visibility', 'recovery-stages'], () => listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', { pageSize: 20 })));
  const compensations = useAnswer(['settlement', 'compensation-progress'], () => listClaimCompensations({ pageSize: 20 }));
  const stages = {
    claims: claims.answer?.kind === 'outcome' ? claims.answer.body.facets?.stage : undefined,
    compensations: compensations.answer?.kind === 'outcome' ? compensations.answer.body.facets?.progress : undefined,
    recoveries: matters.answer?.kind === 'outcome' ? matters.answer.body.facets?.stage : undefined,
  };
  const countOf = (each: ClaimTask) => (stages[showOfTask(each)] ?? []).filter(({ value }) => stagesOfTask(each).includes(value)).reduce((total, { count }) => total + count, 0);
  const reads = [claims, matters, compensations];
  const unread = reads.some(({ answer }) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');

  // ── 地址 ──
  const write = (next: ClaimPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', claimPlaceHash(window.location.hash, next));
    noted.current();
  };
  const untick = () => (setTickedClaims(noTicks), setTickedMatters(noTicks));
  const goTo = (to: ClaimPlace, open: string | null = null) =>
    leave(() => {
      setPlace(to);
      setPicked(open);
      untick();
      write(to);
    });
  /** 刚登的、刚立的那一条：看全部，不带着原来搜的和挑的，免得它不在眼前。 */
  const land = (to: ClaimPlace, open: string | null) =>
    leave(() => {
      setSearch('');
      setKinds(noKinds);
      setPlace(to);
      write(to);
      untick();
      setPicked(open);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = claimPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setKinds(noKinds);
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
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一条不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) {
      setKinds(noKinds);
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
  // 赔付与应追偿金额记在账务那边，索赔与追偿走到哪跟着它变：两边一起换新。
  const refreshed = () => (invalidateAnswers(['visibility']), invalidateAnswers(['settlement']));
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key, kind } = open;
    const sheet = {
      names,
      may,
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onDone: (message: string) => {
        guard.settle();
        untick();
        refreshed();
        addToast({ type: 'success', title: doneTitles[kind], message, duration: message.length > 40 ? 6_000 : undefined });
      },
    };
    switch (open.kind) {
      case 'entry':
        return <EntryForm key={key} {...sheet} onRecorded={(recorded) => land(whole('claims'), recorded.length === 1 ? claimIdOf(recorded[0].batch, recorded[0].item) : null)} />;
      case 'open':
        return <OpeningForm key={key} {...sheet} seed={open.seed} onOpened={(matter) => land(whole('recoveries'), matter)} />;
      case 'revoke':
        return <RevokeForm key={key} {...sheet} claim={open.claim} name={open.name} receipt={open.receipt} />;
      case 'value':
        return <ValueForm key={key} {...sheet} id={open.id} />;
      case 'follow':
        return <FollowForm key={key} {...sheet} id={open.id} />;
      case 'answer':
        return <AnswerForm key={key} {...sheet} id={open.id} />;
      case 'deadline':
        return <DeadlineForm key={key} {...sheet} id={open.id} />;
      case 'claim':
      case 'notice':
        return <SubmissionForm key={key} {...sheet} ids={open.ids} claiming={open.kind === 'claim'} onOne={(id) => openForm({ kind: open.kind, ids: [id] }, id)} onFollow={(id) => openForm({ kind: 'follow', id }, id)} />;
      case 'close':
        return <EndRecoveryForm key={key} {...sheet} ids={open.ids} />;
      default: {
        const props = { ...sheet, ids: open.ids, onOne: (id: string) => openForm({ kind: open.kind, ids: [id] }, id) };
        const Form = { screen: ScreenForm, material: MaterialForm, extend: ExtendForm, conclude: ConcludeForm, review: ReviewForm, compensate: CompensateForm, withdraw: WithdrawForm }[open.kind];
        return <Form key={key} {...props} />;
      }
    }
  };

  const seedOf = ({ target, kind, batch, itemId }: ClaimItemRecord): RecoverySeed => ({ parcel: target, kind, claim: { batch, item: itemId } });
  const claimAct = (act: ClaimAct, claim: ClaimItemRecord) => {
    const id = claimIdOf(claim.batch, claim.itemId);
    openForm(act === 'recover' ? { kind: 'open', seed: seedOf(claim) } : { kind: act, ids: [id] }, id);
  };
  const collect = (id: string) => void (window.location.hash = fundsHash(id));
  const recoveryAct = (act: RecoveryAct, { matterId: id }: Pick<RecoveryMatterRecord, 'matterId'>) => {
    if (act === 'collect') return collect(id);
    openForm(act === 'claim' || act === 'notice' || act === 'close' ? { kind: act, ids: [id] } : { kind: act, id }, id);
  };
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, may, onClose: () => setPicked(null) };
    if (show === 'claims') return <ClaimSheet key={id} {...look} onAct={claimAct} onRevoke={(claim, receipt) => openForm({ kind: 'revoke', claim: { batch: claim.batch, item: claim.itemId }, name: claimName(claim), receipt })} />;
    return show === 'compensations' ? <CompensationSheet key={id} {...look} onCollect={collect} /> : <RecoverySheet key={id} {...look} onAct={recoveryAct} />;
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('claims.split.layout', { open: !!side, min: 460 });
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
  const kind = kinds[show] ?? '';
  const table = {
    round,
    search,
    onSearch: setSearch,
    picked,
    onPick: pick,
    aside: !!side,
    blind: seesNoCustomer(held),
    names,
    words,
    may,
    onMenu,
    task,
    only,
    onOnly: (next: string) => {
      const to = { ...place, only: next };
      setPlace(to);
      untick();
      write(to);
    },
    kind,
    kinds: claimKindOptions(terms, kind ? [kind] : []),
    onKind: (next: string) => setKinds((now) => ({ ...now, [show]: next })),
    onAll: () => goTo(whole(show)),
  };
  const ticksOf = <Row,>(ticked: ReadonlyMap<string, Row>, set: (next: (now: ReadonlyMap<string, Row>) => ReadonlyMap<string, Row>) => void) => ({
    ticked,
    onTick: (rows: readonly (readonly [string, Row])[], on: boolean) =>
      set((now) => {
        const next = new Map(now);
        for (const [key, row] of rows) if (on) next.set(key, row);
        else next.delete(key);
        return next;
      }),
  });
  const together = (count: number, keys: readonly { label: string; title: string; run: () => void }[]) => (
    <span role="group" aria-label="勾着的" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
      {`勾了 ${count} ${task ? taskWords[task].unit : '项'}`}
      {keys.map(({ label, title, run }, at) => (
        <Button key={label} type="button" size="sm" variant={at ? 'outline' : 'default'} className={at ? 'text-idpxyz-text' : primaryActionClass} title={title} onClick={run}>
          {label}
        </Button>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={untick}>
        不勾了
      </Button>
    </span>
  );
  const bar = (count: number, keys: Parameters<typeof together>[1]) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {count ? together(count, keys) : task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null}
      {extra}
    </ListBar>
  );
  const tableOf = (): ReactNode => {
    const key = `${show}/${task}/${landing}`;
    if (show === 'compensations') return <CompensationsTable key={key} {...table} onCollect={collect} head={bar(0, [])} />;
    if (show === 'recoveries') {
      const ids = [...tickedMatters.keys()];
      const keys = [
        ...(may(recoveryHandlingDecision) ? [{ label: '一起提出索赔', title: '同一家的几项写在一封函里提的，一起记', run: () => openForm({ kind: 'claim', ids }) }] : []),
        ...(may(recoveryClosureDecision) ? [{ label: '不追了', title: '缘故一样的几项一起结束', run: () => openForm({ kind: 'close', ids }) }] : []),
      ];
      return <RecoveriesTable key={key} {...table} onAct={recoveryAct} {...ticksOf(tickedMatters, setTickedMatters)} head={bar(ids.length, keys)} />;
    }
    const ids = [...tickedClaims.keys()];
    const step = {
      screen: { kind: 'screen' as const, label: '一起受理', title: '五件事都通过的一起受理，别的单独办' },
      conclude: { kind: 'conclude' as const, label: '一起认定', title: '结论和依据一样的几项一起记' },
      compensate: { kind: 'compensate' as const, label: '一起核定', title: '系统算得全的几项照算的核定' },
    }[task === 'screen' || task === 'conclude' ? task : 'compensate'];
    return <ClaimsTable key={key} {...table} onAct={claimAct} {...ticksOf(tickedClaims, setTickedClaims)} head={bar(ids.length, [{ label: step.label, title: step.title, run: () => openForm({ kind: step.kind, ids }) }])} />;
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<ClaimShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo(whole(next))}
          search={{ ref: searchRef, value: search, label: '检索', title: '索赔号、运单号、包裹号都行', placeholder: claimHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: reads.some(({ fetching }) => fetching) }}
        >
          {show === 'recoveries' ? (
            may(recoveryHandlingDecision) ? (
              <Button type="button" size="sm" className={primaryActionClass} title="责任在承运商或别人一方的，立一项向它追" onClick={() => openForm({ kind: 'open' })}>
                <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
                立项追偿
              </Button>
            ) : null
          ) : may(claimRecordOnBehalfDecision) ? (
            <Button type="button" size="sm" className={primaryActionClass} title="客户来电、来信索赔的，照原件登进来" onClick={() => openForm({ kind: 'entry' })}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              登记索赔
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar
          tasks={claimTasks.filter((each) => task === each || countOf(each)).map((each) => ({ task: each, text: countOf(each) ? `${taskWords[each].text} ${countOf(each)} ${taskWords[each].unit}` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: showOfTask(next), task: next, only: '' } : whole(show))}
        >
          {unread ? <span role="status">有几队的件数这次没有读到，刷新再看</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {tableOf()}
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
