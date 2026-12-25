import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleHelp, Copy, ExternalLink, Eye, IdCard, Inbox, Pencil, Plus, ScanLine, Ship, Stamp } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import {
  customsCaseEstablishmentDecision,
  customsDeclarationSubmissionDecision,
  customsInterfaceCorrectionDecision,
  customsResultEntryDecision,
  externalManifestEntryDecision,
  mayMakeDecision,
  regulatoryCredentialDecision,
  releaseGateVerificationDecision,
  seesNoCustomer,
} from '../operator-grants';
import type { BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { admissionRejudgementNote } from './admission-rejudgement';
import { listCustomsCases, listPendingCaseParcels, listUnadmittedObjects, rejudgeAdmission, stateDeclarationHandling, type AdmissionJudgementBody, type CustomsCaseBody, type DeclarationUnitBody, type ExternalManifestReferenceBody, type ExternalResultBody } from './api';
import type { CaseAct } from './case-acts';
import { pendingCases, pendingOf, type Pending } from './case-establish';
import { taskSteps, taskWords } from './case-words';
import { CloseForm, CredentialForm, DeclareForm, EstablishForm, EstablishManyForm, GateForm, HandlingForm, ManifestForm, ReceiptForm, ResultForm, RevokeForm, SettleForm } from './CaseForms';
import { casesPage, casesPlaceOf, caseTasks, type CasesShow, type CaseTask } from './cases-address';
import { CaseSheet, CheckSheet, CredentialSheet, ManifestSheet, ReceiptSheet } from './CaseSheets';
import { casesHints, CasesTable, ChecksTable, CredentialsTable, ManifestsTable, PendingTable, ReceiptsTable } from './CasesTables';
import { customsChargeNote, handlingChoiceOf, handlingLanded, handlingPayloadOf, handlingRefusalText } from './declaration-handling';
import { useBrokerAgreements } from './use-broker-agreements';
import { useEstablishSources } from './use-case-books';

const info = moduleInfoById[casesPage];
const views: readonly WorkspaceView<CasesShow>[] = [
  { id: 'cases', label: '清关单', icon: Stamp, title: '一张一行：走到哪一步，下一步谁办' },
  { id: 'receipts', label: '海关回执', icon: Inbox, title: '海关和报关行答的每一条' },
  { id: 'checks', label: '放行检查', icon: ScanLine, title: '货走到要等放行的那一步，查过的每一次' },
  { id: 'manifests', label: '舱单', icon: Ship, title: '承运商报给海关的舱单，对上了哪一批' },
  { id: 'credentials', label: '监管凭证', icon: IdCard, title: '海关备案、许可证这些有期限的证件' },
];

interface Place {
  show: CasesShow;
  task: CaseTask | '';
}
const placeHash = (hash: string, { show, task }: Place) => Object.entries({ show: show === 'cases' || task ? '' : show, task, open: '', tab: '', only: '' }).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task }: Place, search: string) => JSON.stringify([show, task, search]);

type OpenForm =
  | { kind: 'establish'; row?: Pending }
  | { kind: 'establishMany'; rows: readonly Pending[] }
  | { kind: CaseAct; ids: readonly string[] }
  | { kind: 'result'; caseId: string; unitId: string; correct?: ExternalResultBody }
  | { kind: 'revoke'; unit: string; name: string }
  | { kind: 'handling'; caseId: string; unitId: string }
  | { kind: 'gate'; caseId: string }
  | { kind: 'settle'; row: AdmissionJudgementBody }
  | { kind: 'manifest'; row?: ExternalManifestReferenceBody }
  | { kind: 'credential' };
const formWords: Readonly<Record<CaseAct, string>> = { declare: '办好了', receipt: '记好了', close: '办好了' };
const togetherWords: Readonly<Partial<Record<CaseTask, { act: CaseAct; label: string }>>> = {
  declare: { act: 'declare', label: '一起申报' },
  lodge: { act: 'receipt', label: '一起登递交' },
  receipt: { act: 'receipt', label: '一起录回执' },
  close: { act: 'close', label: '一起关单' },
};
const noTicks: ReadonlyMap<string, never> = new Map<string, never>();

/** 清关单。哪些货要立单、立了的走到哪一步、海关怎么答的，在一张表上看，下一步的键就在行上；几张一样的勾上一起办。 */
export function CasesPage() {
  const held = useHeldGrants();
  const names = useTransportNames();
  const brokers = useBrokerAgreements();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<Place>(() => casesPlaceOf(ownHash()));
  const { show, task } = place;
  const [picked, setPicked] = useTabViewState<string | null>('cases.picked', null, false);
  // 各张表「只看哪一种」选着的。离开这一页再回来还在；从别处点进来的看的是整张，不带着它。
  const [kinds, setKinds] = useTabViewState<Readonly<Record<string, string>>>('cases.kinds', {}, false);
  const lastLook = useTabViewRef('cases.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [tickedCases, setTickedCases] = useState<ReadonlyMap<string, CustomsCaseBody>>(noTicks);
  const [tickedPending, setTickedPending] = useState<ReadonlyMap<string, Pending>>(noTicks);
  /** 待建单里看的是已经走完、一直没建过单的。 */
  const [ended, setEnded] = useState(false);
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
  const mayEstablish = may(customsCaseEstablishmentDecision);
  const mayResult = may(customsResultEntryDecision);
  const mayDeclare = may(customsDeclarationSubmissionDecision);
  const mayGate = may(releaseGateVerificationDecision);
  const mayManifest = may(externalManifestEntryDecision);
  const mayCredential = may(regulatoryCredentialDecision);
  /** 接口送来的那几条，更正另要一种授予。 */
  const mayCorrect = (result: ExternalResultBody) => mayResult && (!!result.manualEntry || may(customsInterfaceCorrectionDecision));

  const steps = useAnswer(['customs', 'case-steps'], () => listCustomsCases({ pageSize: 20 }));
  const waiting = useAnswer(['customs', 'pending-cases'], listPendingCaseParcels);
  const stuck = useAnswer(['customs', 'stuck-count'], () => listUnadmittedObjects({ pageSize: 20 }));
  const facets = steps.answer?.kind === 'outcome' ? steps.answer.body.facets?.nextStep : undefined;
  const pending = waiting.answer?.kind === 'outcome' ? pendingCases(waiting.answer.body) : [];
  const endedOnes = waiting.answer?.kind === 'outcome' ? pendingOf(waiting.answer.body.endedParcels) : [];
  const counts: Readonly<Partial<Record<CaseTask, number>>> = {
    establish: pending.length,
    stuck: stuck.answer?.kind === 'outcome' ? stuck.answer.body.unadmittedCount : 0,
    ...Object.fromEntries(Object.entries(taskSteps).map(([each, step]) => [each, facets?.find(({ value }) => value === step)?.count ?? 0])),
  };
  const unread = [steps, waiting, stuck].some(({ answer }) => answer && answer.kind !== 'outcome' && answer.kind !== 'notGranted');
  const wantsSources = (task === 'establish' && mayEstablish) || form?.kind === 'establish' || form?.kind === 'establishMany' || form?.kind === 'manifest' || form?.kind === 'credential';
  const { sources, ready } = useEstablishSources(wantsSources, brokers);

  // ── 地址 ──
  const write = (next: Place) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', placeHash(window.location.hash, next));
    noted.current();
  };
  const untick = () => (setTickedCases(noTicks), setTickedPending(noTicks));
  const go = (next: Partial<Place>) =>
    leave(() => {
      const to = { ...place, ...next };
      setPlace(to);
      setPicked(null);
      untick();
      setEnded(false);
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = casesPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setKinds({});
      untick();
      setEnded(false);
      setPlace(to);
      write(to);
      setPicked(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    if (open || lastLook.current !== lookAt(place, search)) setKinds({});
    if (open) setPicked(open);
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
  const refreshed = () => invalidateAnswers(['customs']);
  const done = (title: string, gone = false) => (message: string) => {
    guard.settle();
    untick();
    // 建好的、收起来的不在这一队里了；换成新的一条，原来那一条的详情也对不上了。
    if (gone) setPicked(null);
    addToast({ type: 'success', title, message, duration: message.length > 40 ? 6_000 : undefined });
  };
  const sheet = { names, may, onDirty: guard.onDirty, onClose: () => leave(() => undefined) };
  const single = (kind: CaseAct) => (id: string) => openForm({ kind, ids: [id] }, id);
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    switch (open.kind) {
      case 'establish':
        // 先例没读回就带，会当成没有先例。
        return ready ? <EstablishForm key={open.key} {...sheet} row={open.row} sources={sources} onDone={done('建好了', true)} /> : <p className="p-5 type-body text-idpxyz-breadcrumb">正在读这个客户上一张怎么写的…</p>;
      case 'establishMany':
        return ready ? <EstablishManyForm key={open.key} {...sheet} rows={open.rows} sources={sources} onOne={(row) => openForm({ kind: 'establish', row })} onDone={done('建好了', true)} /> : <p className="p-5 type-body text-idpxyz-breadcrumb">正在读各客户上一张怎么写的…</p>;
      case 'declare':
        return <DeclareForm key={open.key} {...sheet} ids={open.ids} brokers={brokers} onOne={single('declare')} onDone={done(formWords.declare)} />;
      case 'receipt':
        return <ReceiptForm key={open.key} {...sheet} ids={open.ids} brokers={brokers} onOne={single('receipt')} onDone={done(formWords.receipt)} />;
      case 'close':
        return <CloseForm key={open.key} {...sheet} ids={open.ids} brokers={brokers} onOne={single('close')} onDone={done(formWords.close)} />;
      case 'result':
        return <ResultForm key={open.key} {...sheet} caseId={open.caseId} unitId={open.unitId} correct={open.correct} onDone={done(open.correct ? '更正了' : '记好了', show === 'receipts')} />;
      case 'revoke':
        return <RevokeForm key={open.key} {...sheet} unit={open.unit} name={open.name} onDone={done('撤销了')} />;
      case 'handling':
        return <HandlingForm key={open.key} {...sheet} caseId={open.caseId} unitId={open.unitId} brokers={brokers} onDone={done('写好了')} />;
      case 'gate':
        return <GateForm key={open.key} {...sheet} caseId={open.caseId} onDone={done('查过了')} />;
      case 'settle':
        return <SettleForm key={open.key} {...sheet} row={open.row} onDone={done('收起来了', task === 'stuck')} />;
      case 'manifest':
        return <ManifestForm key={open.key} {...sheet} row={open.row} sources={sources} onDone={done(open.row ? '换好了' : '录好了')} />;
      default:
        return <CredentialForm key={open.key} {...sheet} sources={sources} onDone={done('登好了')} />;
    }
  };
  const establish = mayEstablish ? (row?: Pending) => openForm({ kind: 'establish', row }) : undefined;
  const correct = (result: ExternalResultBody) => openForm({ kind: 'result', caseId: result.case ?? '', unitId: result.unit ?? '', correct: result }, show === 'receipts' ? result.source : result.case);

  // ── 点一下就办的 ──
  const asking = useRef(false);
  const once = async (run: () => Promise<void>) => {
    if (asking.current) return;
    asking.current = true;
    await run().finally(() => (asking.current = false));
    refreshed();
  };
  const again = (row: AdmissionJudgementBody) =>
    void once(async () => {
      const answer = await rejudgeAdmission(row.judgement);
      const note = answer.kind === 'outcome' ? admissionRejudgementNote(parcelNoOf(row.object), answer.body) : { tone: 'error' as const, title: feedbackFor(answer, '再查').text };
      addToast({ type: note.tone, title: note.title });
      if (answer.kind !== 'outcome' || !answer.body.judgement) return;
      // 过了的不在这一队里了；没过的又记成新的一次，在右栏摆出来：缘故一项项写在那里。
      if (!answer.body.admits) setPicked(answer.body.judgement);
      else if (picked === row.judgement) setPicked(task === 'stuck' ? null : answer.body.judgement);
    });
  const recharge = (unit: DeclarationUnitBody) =>
    void once(async () => {
      const payload = handlingPayloadOf(unit.unit, handlingChoiceOf(unit.handling));
      if (!payload) return;
      const answer = await stateDeclarationHandling(payload);
      const { charge } = answer.kind === 'outcome' ? answer.body : {};
      const note = charge ? customsChargeNote({ handling: unit.handling, charge: { ...charge, released: true } }) : null;
      const landed = answer.kind === 'outcome' && handlingLanded(answer.body);
      addToast({ type: landed ? (note?.tone === 'warning' ? 'info' : 'success') : 'error', title: landed ? `算过了：${note?.text ?? '等海关全部放行'}` : answer.kind === 'outcome' ? handlingRefusalText(answer.body) : feedbackFor(answer, '再算').text });
    });

  const act = (kind: CaseAct, record: CustomsCaseBody) => openForm({ kind, ids: [record.case] }, record.case);
  const sheetOf = (id: string): ReactNode => {
    const look = { id, names, onClose: () => setPicked(null) };
    if (show === 'receipts') return <ReceiptSheet key={id} {...look} onCorrect={mayResult ? (result) => (mayCorrect(result) ? correct(result) : addToast({ type: 'info', title: '这一条是接口送来的，要有「更正接口送来的海关结果」授予的同事更正' })) : undefined} />;
    if (show === 'checks') return <CheckSheet key={id} {...look} onAgain={mayGate ? again : undefined} onSettle={mayGate ? (row) => openForm({ kind: 'settle', row }) : undefined} />;
    if (show === 'manifests') return <ManifestSheet key={id} {...look} onRevise={mayManifest ? (row) => openForm({ kind: 'manifest', row }) : undefined} />;
    if (show === 'credentials') return <CredentialSheet key={id} {...look} />;
    // 待建单的那几票还没有单子可看：点一行就是建。
    if (task === 'establish') return null;
    return (
      <CaseSheet
        key={id}
        {...look}
        may={may}
        brokers={brokers}
        onAct={act}
        onRevoke={mayDeclare ? (unit, name) => openForm({ kind: 'revoke', unit, name }) : undefined}
        onResult={mayResult ? (record, unit, result) => (!result || mayCorrect(result) ? openForm({ kind: 'result', caseId: record.case, unitId: unit.unit, correct: result }) : addToast({ type: 'info', title: '这一条是接口送来的，要有「更正接口送来的海关结果」授予的同事更正' })) : undefined}
        onHandling={mayDeclare ? (record, unit) => openForm({ kind: 'handling', caseId: record.case, unitId: unit.unit }) : undefined}
        onRecharge={mayDeclare ? recharge : undefined}
        onGate={mayGate ? (record) => openForm({ kind: 'gate', caseId: record.case }) : undefined}
      />
    );
  };
  const side = form ? formOf(form) : picked ? sheetOf(picked) : null;
  const pane = useSidePane('cases.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(() => undefined) : setPicked(null)), onHelp: () => setHelping(true) });

  const onMenu = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault'>, { id, shipment, copies, steps: does }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...does.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(does.length ? (['separator'] as const) : []),
      ...(task === 'establish' ? [] : [{ icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) }]),
      ...(shipment ? [{ icon: ExternalLink, label: '看运单', run: () => void (window.location.hash = shipmentDetailHash(shipment)) }] : []),
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  const kindOf = (of: string) => ({ kind: kinds[of] ?? '', onKind: (kind: string) => setKinds((now) => ({ ...now, [of]: kind })) });
  const sideOf = (of: string) => ({ side: kinds[of] ?? '', onSide: (next: string) => setKinds((now) => ({ ...now, [of]: next })) });
  const table = { round, search, onSearch: setSearch, picked, onPick: pick, aside: !!side, blind: seesNoCustomer(held), names, onMenu };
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
  const together = (count: number, label: string, run: () => void) =>
    count ? (
      <span role="group" aria-label="勾着的" className="flex items-center gap-2 type-body text-idpxyz-text">
        {`勾了 ${count} ${task ? taskWords[task].unit : '张'}`}
        <Button type="button" size="sm" className={primaryActionClass} onClick={run}>
          {label}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={untick}>
          不勾了
        </Button>
      </span>
    ) : null;
  const bar = (first: ReactNode) => (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {first}
      {extra}
    </ListBar>
  );
  const why = task ? <span className="type-body text-idpxyz-breadcrumb">{task === 'establish' && ended ? '货已经走完了，这一侧一直没立过清关单；要补报的补建' : taskWords[task].why}</span> : null;
  const all = () => go({ show, task: '' });
  const tableOf = (): ReactNode => {
    const key = `${show}/${task}/${landing}`;
    if (show === 'cases' && task === 'establish') {
      const rows = ended ? endedOnes : pending;
      return (
        <PendingTable
          key={`${key}/${ended}`}
          {...table}
          answer={waiting.answer}
          retry={waiting.retry}
          rows={rows}
          ended={ended}
          mayEstablish={mayEstablish}
          onPick={(id) => {
            const row = rows.find((each) => each.key === id);
            if (row && establish) establish(row);
          }}
          onEstablish={(row) => establish?.(row)}
          onAll={() => go({ task: '' })}
          {...ticksOf(tickedPending, setTickedPending)}
          extra={
            endedOnes.length || ended ? (
              <Button type="button" size="sm" variant="outline" className="whitespace-nowrap text-idpxyz-text" aria-pressed={ended} onClick={() => leave(() => (untick(), setEnded(!ended)))}>
                {ended ? '回到待建的' : `走完了没建过的 ${endedOnes.length} 票`}
              </Button>
            ) : null
          }
          head={bar(tickedPending.size ? together(tickedPending.size, '一起建单', () => openForm(tickedPending.size === 1 ? { kind: 'establish', row: [...tickedPending.values()][0] } : { kind: 'establishMany', rows: [...tickedPending.values()] })) : why)}
        />
      );
    }
    if (show === 'cases') {
      const both = task ? togetherWords[task] : undefined;
      return <CasesTable key={key} {...table} {...kindOf('cases')} {...sideOf('direction')} task={task} may={may} onAct={act} onAll={() => go({ task: '' })} {...ticksOf(tickedCases, setTickedCases)} extra={null} head={bar(both && tickedCases.size ? together(tickedCases.size, both.label, () => openForm({ kind: both.act, ids: [...tickedCases.keys()] })) : why)} />;
    }
    if (show === 'receipts') return <ReceiptsTable key={key} {...table} {...kindOf('receipts')} {...sideOf('layer')} onCase={(id) => leave(() => (setPlace({ show: 'cases', task: '' }), write({ show: 'cases', task: '' }), setPicked(id)))} head={bar(null)} />;
    if (show === 'checks') return <ChecksTable key={key} {...table} {...kindOf('checks')} stuck={task === 'stuck'} mayCheck={mayGate} onAgain={again} onAll={all} head={bar(why)} />;
    if (show === 'manifests') return <ManifestsTable key={key} {...table} blind={false} onNew={mayManifest ? () => openForm({ kind: 'manifest' }) : undefined} onRevise={mayManifest ? (row) => openForm({ kind: 'manifest', row }) : undefined} head={bar(null)} />;
    return <CredentialsTable key={key} {...table} blind={false} onNew={mayCredential ? () => openForm({ kind: 'credential' }) : undefined} head={bar(null)} />;
  };
  const primary =
    show === 'manifests'
      ? mayManifest && { label: '录舱单', title: '承运商报给海关的舱单，照它给的录', run: () => openForm({ kind: 'manifest' }) }
      : show === 'credentials'
        ? mayCredential && { label: '登凭证', title: '海关备案、许可证这些有期限的证件', run: () => openForm({ kind: 'credential' }) }
        : show === 'cases' && establish && { label: '建清关单', title: '不在「待建单」里的，照运单号自己建一张', run: () => establish() };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<CasesShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => go({ show: next, task: '' })}
          search={{ ref: searchRef, value: search, label: '检索', title: '清关单号、运单号、包裹号都行', placeholder: casesHints[show], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: () => (setRound((now) => now + 1), refreshed()), busy: steps.fetching || waiting.fetching || stuck.fetching }}
        >
          {primary ? (
            <Button type="button" size="sm" className={primaryActionClass} title={primary.title} onClick={primary.run}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {primary.label}
            </Button>
          ) : null}
        </WorkspaceHead>
        <TaskBar
          tasks={caseTasks.filter((each) => task === each || counts[each]).map((each) => ({ task: each, text: counts[each] ? `${taskWords[each].text} ${counts[each]} ${taskWords[each].unit}` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => go(next ? { show: next === 'stuck' ? 'checks' : 'cases', task: next } : { task: '' })}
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
