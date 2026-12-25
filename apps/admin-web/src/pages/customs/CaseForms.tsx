import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleSlash, FilePlus2, IdCard, Inbox, Plus, ScanLine, Send, Ship, Stamp, Trash2, UserRoundCheck, Undo2, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { labelFor } from '../../vocabulary/status';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { Choice, FormFrame, useZoneOptions } from '../network/network-fields';
import { goodsLinesOf, goodsNumberReaders, resolveGoods } from '../operations/handover-goods';
import { GoodsList } from '../operations/SegmentSheet';
import type { TransportNames } from '../operations/use-transport-names';
import { customsManualLodgementDecision, customsResultEntryDecision, releaseGateVerificationDecision } from '../operator-grants';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { countryLabel } from '../refdata-names';
import { MomentField, ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Pick, Results, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import type { ShipmentJob } from '../shipment-request/shipment-draft';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { closureReasonProblem } from './admission-closure';
import type { AdmissionJudgementBody, CustomsCaseBody, ExternalManifestReferenceBody, ExternalResultBody } from './api';
import { blankEstablish, blankRole, establishDraftOf, authorityFor, authorityOptions, establishGaps, partyOptions, roleOptions, type EstablishDraft, type EstablishSources, type Pending, type RoleDraft } from './case-establish';
import {
  allSettled,
  blankResult,
  credentialIssues,
  credentialJob,
  establishIssues,
  itemDraftOf,
  itemIssues,
  itemOf,
  manifestIssues,
  manifestStep,
  resultDraftOf,
  resultIssues,
  resultStep,
  roleIssue,
  settleJob,
  type CredentialDraft,
  type ItemDraft,
  type ManifestDraft,
  type ResultDraft,
} from './case-draft';
import { activeUnits, caseNumberOf, closeRow, declareRow, gatePassed, gatesSet, guardedActions, liveUnits, receiptRows, rolesKnown, settled, targetsKnown, type CloseRow, type CloseState, type DeclareRow } from './case-plan';
import { emptyReceipt, parseReceipts, receiptBlank, receiptDoubt, receiptGaps, receiptNow, type ReceiptEntry, type ReceiptShared } from './case-receipts';
import { closeSteps, declareSteps, establishStep, gateSteps, handlingStep, receiptSteps, revokeStep, stepsJob, type Progresses } from './case-run';
import { basisText, layerOptions, resultTitle } from './case-words';
import { itemWords } from './CaseSheets';
import { KnownInput } from './customs-fields';
import { chosenAgreementNote, handlingChoiceOf, handlingOptions, handlingPayloadOf, handlingText, lastHandlingChoice, unstatedUnitsAlike, type BrokerAgreementChoice, type HandlingChoice } from './declaration-handling';
import { loadCaseBooks, type CaseBooks } from './use-case-books';

// 清关单页的几张表单。申报、登回执、关单这三张一张单与几张单是同一份：几张一起办时，要人单独看的那几张点出来不混在里面。

type OwnForm = SheetForm & { names: TransportNames; may: (decision: string) => boolean };
type Brokers = readonly BrokerAgreementChoice[] | null;
const area = inputClass.replace('h-8 ', 'py-1.5 leading-5 ');
const card = 'space-y-3 rounded-lg border border-idpxyz-border px-3 py-2.5';
const useJobs = (sheet: OwnForm, unsaved: boolean, unit = '张') => useShipmentWrite({ unsaved, unit, domain: 'customs', onDirty: sheet.onDirty, onDone: sheet.onDone });
/** 改过才算没存。 */
function useTouched<Draft>(first: () => Draft) {
  const [draft, setDraft] = useState<Draft>(first);
  const touched = useRef(false);
  return {
    draft,
    touched,
    put: (next: Partial<Draft>) => {
      touched.current = true;
      setDraft((now) => ({ ...now, ...next }));
    },
  };
}
/** 哪几步已经办成了，跟着表单走：断在半路再按一次，不从头来。 */
const useLanded = () => useRef<Progresses>(new Map()).current;
const Reading = () => <p className="type-body text-idpxyz-breadcrumb">正在读…</p>;
const Known = ({ label, value, known, nameOf, issue, hint, must = true, placeholder, onChange }: { label: string; value: string; known: readonly string[]; nameOf?: (text: string) => string; issue?: string; hint?: string; must?: boolean; placeholder?: string; onChange: (value: string) => void }) => {
  const id = useId();
  return (
    <Slot label={label} must={must} issue={issue}>
      <KnownInput id={id} label={label} value={value} known={known} nameOf={nameOf} wrong={!!issue} placeholder={placeholder} onChange={onChange} />
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
};
const PickOne = ({ label, options, value, issue, hint, empty, must = true, onChange }: { label: string; options: readonly { value: string; label: string }[]; value: string; issue?: string; hint?: ReactNode; empty: string; must?: boolean; onChange: (value: string) => void }) => (
  <Slot label={label} must={must} as="div" issue={issue}>
    <span className="block" data-wrong={issue ? '' : undefined}>
      <SearchableSelect options={[...options]} value={value} ariaLabel={label} emptyLabel={empty} onChange={onChange} />
    </span>
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
/** 不和别的一起办的几张：各说各的缘故，点开单独办。 */
function Apart({ rows }: { rows: readonly { key: string; name: string; why: string; one?: () => void }[] }) {
  if (!rows.length) return null;
  return (
    <div role="status" className={card}>
      <p className="type-body text-idpxyz-text">{`这 ${rows.length} 张要单独办，这次不带它们：`}</p>
      <ul aria-label="要单独办的" className="space-y-1.5">
        {rows.map(({ key, name, why, one }) => (
          <li key={key} className="flex items-start justify-between gap-3 type-body">
            <span className="min-w-0 break-words">
              <span className="font-mono text-idpxyz-textBright">{name}</span>
              <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{why}</span>
            </span>
            {one ? (
              <button type="button" className={linkClass + ' shrink-0'} onClick={one}>
                单独办
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
/** 单子还没读到时的那一屏。 */
const Loading = ({ icon, title, onClose, children }: { icon: LucideIcon; title: string; onClose: () => void; children: ReactNode }) => (
  <FormFrame icon={icon} title={title} intro="" write={{ form: { current: null }, busy: false, alarm: '' }} submit={null} onSubmit={() => undefined} onClose={onClose}>
    {children}
  </FormFrame>
);
/** 点了名的几张没全读回来：说一声，不当成都办了。 */
const Unseen = ({ count }: { count: number }) => (count > 0 ? <Note>{`有 ${count} 张没读到，这次不带它们：不在你能看到的范围里。`}</Note> : null);
const useCaseGoods = (records: readonly CustomsCaseBody[]) => useParcelNumbers(records.flatMap(({ parcels }) => parcels.map(({ parcel }) => parcel)));
/** 单子重新读过再办；没读到、找不到的说一声。 */
function useBooks(ids: readonly string[], wants: { prepared?: boolean; gates?: boolean } = {}) {
  const { body, failed, retry } = useOnce(() => loadCaseBooks(ids, wants));
  return { books: body, wait: failed ? <ReadAgain what="这几张清关单" retry={retry} /> : !body ? <Reading /> : !body.records.length ? <p className="type-body text-idpxyz-breadcrumb">没有这张清关单，或者上面的货不在你能看到的范围里。</p> : null };
}

// ── 建单 ──

const directions = [
  { value: 'EXPORT', label: '出口' },
  { value: 'IMPORT', label: '进口' },
] as const;
const lineKey = (line: { jurisdiction: string; procedure: string }) => JSON.stringify([line.jurisdiction, line.procedure]);
interface EstablishProps extends OwnForm {
  /** 空的是照运单号自己建一张。 */
  row?: Pending;
  sources: EstablishSources;
}
export function EstablishForm({ row, sources, names, may: _may, ...sheet }: EstablishProps) {
  const only = row?.candidates.length === 1 ? row.candidates[0] : undefined;
  const { draft, touched, put } = useTouched<EstablishDraft>(() => (row ? establishDraftOf(row, only, sources) : blankEstablish));
  const [numbers, setNumbers] = useState('');
  const write = useJobs({ ...sheet, names, may: _may }, touched.current, '张');
  const numberOf = useParcelNumbers(row?.parcels ?? []);
  const edit = (next: Partial<EstablishDraft>) => {
    write.edited();
    put(next);
  };
  const line = { jurisdiction: draft.jurisdiction, procedure: draft.procedure };
  // 辖区或报法换了，授权依据跟着重认：留着原来的就会把别处的备案交出去。
  const relined = (next: { jurisdiction: string; procedure: string }) => draft.roles.map((role) => ({ ...role, authority: authorityFor(sources, role, next, new Date()) }));
  const lines = row ? row.candidates.map(({ jurisdiction, procedure }) => ({ jurisdiction, procedure })) : sources.requirementRules.filter(({ direction, required }) => required && (!draft.direction || direction === draft.direction)).map(({ jurisdiction, procedure }) => ({ jurisdiction, procedure }));
  const pickLine = (key: string) => {
    const [jurisdiction = '', procedure = ''] = key ? (JSON.parse(key) as string[]) : [];
    if (row && key) return edit(establishDraftOf(row, { jurisdiction, procedure }, sources));
    edit({ jurisdiction, procedure, roles: relined({ jurisdiction, procedure }) });
  };
  const putRole = (at: number, next: Partial<RoleDraft>) =>
    edit({
      roles: draft.roles.map((role, index) => {
        if (index !== at) return role;
        const changed = { ...role, ...next };
        return 'authority' in next ? changed : { ...changed, authority: authorityFor(sources, changed, line, new Date()) };
      }),
    });
  const issues = establishIssues({ ...draft, parcels: row ? draft.parcels : numbers.trim() ? ['?'] : [] });
  const shown = write.tried ? issues : {};
  const parties = partyOptions(sources);
  const watch = row ? establishGaps({ ...row, candidates: only ? row.candidates : [] }, draft, sources.allCasesRead, countryLabel).filter((why) => !why.endsWith('参与方没有可照的') && !why.startsWith('关务义务')) : [];
  const landed = useLanded();
  const name = row ? row.documentNumber || parcelNoOf(row.parcels[0]) : '';
  const job = (): ShipmentJob => {
    if (row) return stepsJob('establish', name, [establishStep(draft)], '建好了', landed);
    return {
      key: 'establish',
      content: { draft, numbers },
      run: async (at) => {
        const found = await resolveGoods(goodsLinesOf(numbers), { ...goodsNumberReaders, units: async () => [] });
        if (found.kind === 'unavailable') return { done: false, stop: true, text: '这次没有读到货号，再按一次。' };
        if (found.goods.problems.length) return { done: false, text: found.goods.problems.join('') };
        return stepsJob('establish', '', [establishStep({ ...draft, parcels: found.goods.objects })], '建好了', landed).run(at);
      },
    };
  };
  return (
    <FormFrame icon={FilePlus2} title="建清关单" intro={row ? `${name} · ${labelFor(row.direction)} · ${countryLabel(row.country)}` : '照运单号建一张'} write={{ ...write, doing: write.doing || '正在建…' }} submit="建单" onSubmit={() => void write.write(Object.keys(issues).length > 0, [job()])} onClose={sheet.onClose}>
      {watch.map((why) => (
        <Note key={why}>{why}</Note>
      ))}
      {row ? (
        <Slot label={`货（${row.parcels.length} 件）`} as="div">
          <GoodsList objects={row.parcels} numberOf={numberOf} />
        </Slot>
      ) : (
        <>
          <Slot label="哪几件货" must issue={shown.parcels ? '填运单号或包裹号' : undefined}>
            <textarea rows={3} className={area + ' font-mono'} placeholder="运单号、包裹号或客户件号，一行一个" value={numbers} data-wrong={shown.parcels ? '' : undefined} onChange={(event) => (write.edited(), (touched.current = true), setNumbers(event.target.value))} />
            <Hint>同一票的几件建在一张上，分开建第二张建不上</Hint>
          </Slot>
          <Slot label="出口还是进口" must as="div" issue={shown.direction}>
            <Choice label="出口还是进口" options={directions} value={draft.direction} wrong={!!shown.direction} onChange={(direction) => edit({ direction, jurisdiction: '', procedure: '' })} />
          </Slot>
        </>
      )}
      {!only ? (
        <PickOne
          label="向哪个海关、怎么报"
          options={lines.map((each) => ({ value: lineKey(each), label: `${each.jurisdiction} · ${each.procedure}` }))}
          value={draft.jurisdiction ? lineKey(line) : ''}
          empty="选一种报法"
          issue={shown.jurisdiction || shown.procedure ? '选一种报法' : undefined}
          hint={lines.length ? '这里列的是「清关设置」里定了要立清关单的' : '「清关设置」里还没有要立清关单的报法'}
          onChange={pickLine}
        />
      ) : (
        <p className="type-body text-idpxyz-text">{`向 ${draft.jurisdiction} 报，走 ${draft.procedure}。`}</p>
      )}
      <Line label="这一次申报叫什么" value={draft.obligation} issue={shown.obligation} hint="同一海关、同一报法下不能重名，一般是报法加运单号；建好以后改不了" onChange={(obligation) => edit({ obligation })} />
      <Slot label="谁当什么" must as="div">
        <Hint>照这个客户上一张带的，核对一遍：建好以后改不了</Hint>
        <ol aria-label="参与方" className="mt-2 space-y-3">
          {draft.roles.map((role, at) => {
            const wrong = write.tried ? roleIssue(role) : {};
            const known = authorityOptions(sources, role, line, new Date());
            return (
              <li key={at} className={card}>
                <span className="flex items-end gap-2">
                  <span className="min-w-0 flex-1">
                    <Known label="当什么" value={role.role} known={roleOptions(sources)} issue={wrong.role} onChange={(value) => putRole(at, { role: value })} />
                  </span>
                  {draft.roles.length > 1 ? (
                    <button type="button" aria-label={`去掉第 ${at + 1} 个`} title="去掉" className="mb-1 shrink-0 rounded p-1.5 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => edit({ roles: draft.roles.filter((_, index) => index !== at) })}>
                      <Trash2 aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </span>
                <PickOne label="哪一家" options={parties} value={role.party} empty="选一家" issue={wrong.party} onChange={(party) => putRole(at, { party })} />
                <Known label="凭什么" value={role.authority} known={known.map(({ value }) => value)} nameOf={(value) => known.find((each) => each.value === value)?.label ?? value} issue={wrong.authority} hint={known.length > 1 && !role.authority ? '有几个用得上，选一个' : '海关备案号、报关委托书编号'} onChange={(authority) => putRole(at, { authority })} />
              </li>
            );
          })}
        </ol>
        <Button type="button" size="sm" variant="outline" className="mt-2 text-idpxyz-text" onClick={() => edit({ roles: [...draft.roles, blankRole] })}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          再加一个
        </Button>
      </Slot>
    </FormFrame>
  );
}
/** 几票一起建：照带出来的建，带不齐的点出来单独建。 */
export function EstablishManyForm({ rows, sources, onOne, ...sheet }: OwnForm & { rows: readonly Pending[]; sources: EstablishSources; onOne: (row: Pending) => void }) {
  const write = useJobs(sheet, false, '票');
  const landed = useLanded();
  const plan = useMemo(() => rows.map((row) => ({ row, draft: establishDraftOf(row, row.candidates.length === 1 ? row.candidates[0] : undefined, sources) })).map((each) => ({ ...each, gaps: establishGaps(each.row, each.draft, sources.allCasesRead, countryLabel) })), [rows, sources]);
  const ready = plan.filter(({ gaps }) => !gaps.length);
  const nameOf = (row: Pending) => row.documentNumber || parcelNoOf(row.parcels[0]);
  return (
    <FormFrame icon={FilePlus2} title={ready.length ? `一起建 ${ready.length} 张清关单` : '建清关单'} intro="照各客户上一张的写法建" write={{ ...write, doing: write.doing || '正在建…' }} submit={ready.length ? `建 ${ready.length} 张` : null} onSubmit={() => void write.write(false, ready.map(({ row, draft }) => stepsJob(row.key, nameOf(row), [establishStep(draft)], '建好了', landed)))} onClose={sheet.onClose}>
      <Apart rows={plan.filter(({ gaps }) => gaps.length).map(({ row, gaps }) => ({ key: row.key, name: nameOf(row), why: gaps.join('；'), one: () => onOne(row) }))} />
      {ready.length ? (
        <ul aria-label="这次建的" className="space-y-3">
          {ready.map(({ row, draft }) => (
            <li key={row.key} className={card}>
              <p className="type-body">
                <span className="font-mono text-idpxyz-textBright">{nameOf(row)}</span>
                <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`${labelFor(row.direction)} · ${draft.jurisdiction} · ${draft.procedure} · ${row.parcels.length} 件 · ${draft.obligation}`}</span>
                {draft.roles.map(({ role, party, authority }) => (
                  <span key={`${role}|${party}`} className="block type-caption leading-5 text-idpxyz-breadcrumb">{`${role}：${sheet.names.who(party)}，凭 ${authority}`}</span>
                ))}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 申报 ──

interface CasesProps extends OwnForm {
  ids: readonly string[];
  brokers: Brokers;
  /** 几张里挑一张出来单独办。 */
  onOne: (id: string) => void;
}
export function DeclareForm({ ids, brokers, onOne, ...sheet }: CasesProps) {
  const { books, wait } = useBooks(ids, { prepared: true });
  return books?.records.length ? (
    <DeclareBody {...sheet} {...{ books, brokers, onOne }} />
  ) : (
    <Loading icon={Send} title="申报" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
interface DeclareDraft {
  basis: string;
  target: string;
  handling: HandlingChoice;
  members: string[];
  dossier: string;
  roles: string;
}
function DeclareBody({ books: { records, past, preparedOf, unseen }, brokers, onOne, ...sheet }: OwnForm & { books: CaseBooks; brokers: Brokers; onOne: (id: string) => void }) {
  const rows = records.map((record) => ({ record, row: declareRow(record, past, preparedOf) }));
  const open = rows.flatMap(({ row }) => (row && !row.gaps.length ? [row] : []));
  const [one] = records.length === 1 ? open : [];
  const { draft, touched, put } = useTouched<DeclareDraft>(() => ({ basis: '', target: one?.target ?? '', handling: one?.handling ?? '', members: one?.members ?? [], dossier: one?.dossier ?? '', roles: one?.roles ?? '' }));
  const write = useJobs(sheet, touched.current);
  const landed = useLanded();
  const numberOf = useCaseGoods(records);
  const edit = (next: Partial<DeclareDraft>) => {
    write.edited();
    put(next);
  };
  // 单办的照表单上的，空着就是不写；几张一起办的，空着才照各单自己带出来的。
  const rowOf = (row: DeclareRow): DeclareRow => (one ? { ...row, members: draft.members, dossier: draft.dossier, roles: draft.roles, target: draft.target, handling: draft.handling } : { ...row, target: draft.target.trim() || row.target, handling: draft.handling || row.handling });
  const plans = open.map((row) => ({ row, ...declareSteps(rowOf(row), draft, sheet.may) }));
  const reaches = plans.some(({ rest }) => !rest);
  const needsBasis = open.some(({ ready }) => !ready);
  const untargeted = open.filter((row) => !rowOf(row).target.trim());
  const issues = {
    basis: needsBasis && !draft.basis.trim() ? '填资料核对单的编号' : undefined,
    target: reaches && untargeted.length ? '填从哪里报' : undefined,
    members: one && !draft.members.length ? '至少报一件' : undefined,
    dossier: one && !draft.dossier.trim() ? '填资料编号' : undefined,
    roles: one && !draft.roles.trim() ? '填参与方编号' : undefined,
  };
  const shown = write.tried ? issues : ({} as typeof issues);
  const note = chosenAgreementNote(draft.handling, brokers);
  const doing = plans.filter(({ steps }) => steps.length);
  const [stop] = plans.flatMap(({ rest }) => rest || []);
  const brokerName = (choice: HandlingChoice) => (choice ? (handlingOptions(brokers ?? []).find(({ value }) => value === choice)?.label ?? choice.slice(choice.indexOf('/') + 1)) : '先不写由谁报关');
  return (
    <FormFrame
      icon={Send}
      title={records.length > 1 && open.length ? `一起申报 ${open.length} 张` : '申报'}
      intro={one ? `${one.number} · ${one.record.jurisdiction} · ${one.record.procedure}` : '核对资料、授权、提交，一次办完'}
      write={{ ...write, doing: write.doing || '正在报…' }}
      submit={doing.length ? (reaches ? (doing.length > 1 ? `申报 ${doing.length} 张` : '申报') : doing[0].steps[doing[0].steps.length - 1].label) : null}
      onSubmit={() =>
        void write.write(
          Object.values(issues).some(Boolean),
          doing.map(({ row, steps, rest }) => stepsJob(row.key, row.number, steps, rest ? `办到「${steps[steps.length - 1].label}」了，${rest}` : '申报提交好了，接下来递给海关', landed)),
        )
      }
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} />
      <Apart rows={records.length > 1 ? rows.flatMap(({ record, row }) => (!row ? [{ key: record.case, name: caseNumberOf(record), why: '都报过了' }] : row.gaps.length ? [{ key: record.case, name: row.number, why: row.gaps.join('；'), one: () => onOne(record.case) }] : [])) : []} />
      {records.length === 1 && !one ? <Note>{rows[0].row?.gaps.join('；') || '这张单上的货都报过了。'}</Note> : null}
      {one?.replaces ? <Note>{`批次 ${one.replaces} 撤销了，这次用 ${one.unit} 重报，换掉它；原来那一批留着底。`}</Note> : null}
      {one ? (
        one.members.length > 1 ? (
          <Pick label={`这一批报哪几件（${one.unit}）`} many options={one.members.map((parcel) => ({ value: parcel, first: numberOf(parcel).documentNumber ?? parcelNoOf(parcel), second: numberOf(parcel).documentNumber ? `包裹 ${parcelNoOf(parcel)}` : undefined, numbers: [parcelNoOf(parcel)] }))} chosen={draft.members} issue={shown.members} onChange={(members) => edit({ members })} />
        ) : (
          <Slot label={`报哪一件（${one.unit}）`} as="div">
            <GoodsList objects={one.members} numberOf={numberOf} />
          </Slot>
        )
      ) : open.length ? (
        <ul aria-label="这次报的" className="space-y-2">
          {plans.map(({ row }) => (
            <li key={row.key} className="type-body">
              <span className="font-mono text-idpxyz-textBright">{row.number}</span>
              <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{[`${row.members.length} 件`, ...(reaches ? [rowOf(row).target ? `走 ${rowOf(row).target}` : '还没填从哪里报', brokerName(rowOf(row).handling)] : []), row.replaces ? `换掉撤销了的 ${row.replaces}` : '', row.ready ? '前面的办过了，接着办' : ''].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {open.length ? (
        <>
          {needsBasis ? <Line label="资料核对单" value={draft.basis} placeholder="申报要素核对过的那张单子的编号" issue={shown.basis} hint={open.length > 1 ? '这几张共用一份' : '按下去就是说：资料齐了，可以照它报'} onChange={(basis) => edit({ basis })} /> : <Note good>资料核对过了，接着办后面的。</Note>}
          {reaches ? (
            <>
              <Known label="从哪里报" value={draft.target} known={targetsKnown(past)} issue={shown.target} must={!!one || untargeted.length > 0} placeholder={open.length > 1 && !untargeted.length ? '空着就照各单上次的' : '单一窗口、报关行的系统'} onChange={(target) => edit({ target })} />
              <PickOne label="由谁报关" must={false} options={handlingOptions(brokers ?? [])} value={draft.handling} empty={open.length > 1 ? '照各单上次的' : '先不写'} hint={note?.text ?? (brokers ? '写了以后，海关放行了系统照协议算报关费' : '没读到供应商协议，只能选本公司自己报')} onChange={(handling) => edit({ handling })} />
              {one ? (
                <details>
                  <summary className="cursor-pointer type-body text-idpxyz-text">资料和参与方的编号</summary>
                  <div className="mt-3 space-y-4">
                    <Line label="申报资料的编号" value={draft.dossier} issue={shown.dossier} hint="提交以后这一份不能改" onChange={(dossier) => edit({ dossier })} />
                    <Line label="参与方材料的编号" value={draft.roles} issue={shown.roles} onChange={(roles) => edit({ roles })} />
                  </div>
                </details>
              ) : null}
            </>
          ) : null}
          {stop ? <p className="type-body text-idpxyz-text">{`你办到这一步为止，${stop}。`}</p> : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 递交与海关回执 ──

function PasteReceipts({ onPaste }: { onPaste: (text: string, zone: string) => string[] }) {
  const [text, setText] = useState('');
  const [zone, setZone] = useState(currentDisplayTimeZone);
  const [problems, setProblems] = useState<string[]>([]);
  const zones = useZoneOptions();
  const take = (typed: string) => {
    const wrong = onPaste(typed, zone);
    setProblems(wrong);
    if (!wrong.length) setText('');
    else setText(typed);
  };
  return (
    <details>
      <summary className="cursor-pointer type-body text-idpxyz-text">把回执清单贴进来</summary>
      <div className="mt-3 space-y-3">
        <PickOne label="清单上的时间是哪里的钟点" must={false} options={zones} value={zone} empty="选时区" hint="先选好再贴；清单上自己写着时区的，照它写的" onChange={(next) => setZone(next || currentDisplayTimeZone())} />
        <Slot label="贴在这里" as="div">
          <textarea
            rows={3}
            aria-label="贴在这里"
            className={area + ' font-mono'}
            placeholder="单号、受理号、递交、受理、放行，一行一张；带表头的照表头认"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData('text');
              if (text || !pasted.trim()) return;
              event.preventDefault();
              take(pasted);
            }}
          />
          {text.trim() ? (
            <Button type="button" size="sm" variant="outline" className="mt-2 text-idpxyz-text" onClick={() => take(text)}>
              填到各张上
            </Button>
          ) : null}
        </Slot>
        {problems.length ? (
          <ul role="status" aria-label="没认出来的" className="space-y-1 type-body text-idpxyz-danger">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
export function ReceiptForm({ ids, onOne, brokers: _brokers, ...sheet }: CasesProps) {
  const { books, wait } = useBooks(ids);
  return books?.records.length ? (
    <ReceiptBody {...sheet} {...{ books, onOne }} />
  ) : (
    <Loading icon={Inbox} title="录海关回执" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function ReceiptBody({ books: { records, past, unseen }, onOne, may, ...sheet }: OwnForm & { books: CaseBooks; onOne: (id: string) => void }) {
  const many = records.length > 1;
  const all = records.flatMap((record) => receiptRows(record, past));
  const rows = all.filter(({ alone }) => !many || !alone);
  const mayLodge = may(customsManualLodgementDecision);
  const mayResult = may(customsResultEntryDecision);
  const { draft, touched, put } = useTouched<{ shared: ReceiptShared; entries: ReadonlyMap<string, ReceiptEntry> }>(() => ({ shared: { original: '', role: '' }, entries: new Map() }));
  const write = useJobs({ may, ...sheet }, touched.current);
  const landed = useLanded();
  const { shared, entries } = draft;
  const share = (next: Partial<ReceiptShared>) => (write.edited(), put({ shared: { ...shared, ...next } }));
  const entryOf = (key: string) => entries.get(key) ?? emptyReceipt;
  // 手改过的就不再是清单上那一行的原文了。
  const enter = (key: string, next: Partial<ReceiptEntry>) => (write.edited(), put({ entries: new Map(entries).set(key, { ...entryOf(key), raw: '', ...next }) }));
  const now = Date.now();
  const plans = new Map(rows.map((row) => [row.key, receiptNow(row, entryOf(row.key), may)]));
  const nowOf = (key: string) => plans.get(key)?.entry ?? emptyReceipt;
  const filled = rows.filter(({ key }) => !receiptBlank(nowOf(key)) || (!many && rows.length === 1));
  const gapsOf = (row: (typeof rows)[number]) => receiptGaps(row, nowOf(row.key), { original: shared.original.trim(), role: shared.role.trim() }, now).filter((gap) => gap !== '填所凭原件' && gap !== '填发出机构');
  const unheard = !shared.role.trim() && filled.some(({ key, role }) => !role && (nowOf(key).acceptedAt || nowOf(key).releasedAt));
  const wrong = !shared.original.trim() || unheard || !filled.length || filled.some((row) => gapsOf(row).length);
  // 又贴一份就换掉上一份填的：上一份贴错了单子，留着会混在里面一起记。手填的不动。
  const onPaste = (text: string, zone: string) => {
    const { entries: read, problems } = parseReceipts(text, rows, zone);
    write.edited();
    if (read.size) put({ entries: new Map([...[...entries].filter(([, { raw }]) => raw === ''), ...read]) });
    return problems;
  };
  return (
    <FormFrame
      icon={Inbox}
      title={rows.every(({ sent }) => !sent) && !mayResult ? '登递交' : '录海关回执'}
      intro={many ? `${rows.length} 批，有回执的填，没有的空着` : rows.length ? `${caseNumberOf(records[0])} · ${rows[0].unit}` : caseNumberOf(records[0])}
      write={{ ...write, doing: write.doing || '正在记…' }}
      submit={rows.length ? (filled.length > 1 ? `记 ${filled.length} 批` : '记下来') : null}
      onSubmit={() => void write.write(wrong, filled.map((row) => stepsJob(row.key, row.number, receiptSteps(row, nowOf(row.key), shared), plans.get(row.key)?.skipped ? `记好了，${plans.get(row.key)?.skipped}` : '记好了', landed)))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} />
      <Apart rows={many ? all.filter(({ alone }) => alone).map((row) => ({ key: row.key, name: row.number, why: row.alone, one: () => onOne(row.record.case) })) : []} />
      {!rows.length ? <Note>这几张都没有在等的：没提交申报，或者海关已经全部放行了。</Note> : null}
      {rows.length ? (
        <>
          <Line label="凭的是哪份回执" value={shared.original} placeholder="回执单、邮件或对账表的编号" issue={write.tried && !shared.original.trim() ? '填凭的是哪份' : undefined} onChange={(original) => share({ original })} />
          {mayResult ? <Known label="谁发的" value={shared.role} known={rolesKnown(past)} must={unheard} placeholder={rows.every(({ role }) => role) ? '空着就照上次的' : '海关、单一窗口、报关行'} issue={write.tried && unheard ? '填是谁发的' : undefined} onChange={(role) => share({ role })} /> : null}
          {many || rows.length > 1 ? <PasteReceipts onPaste={onPaste} /> : null}
          <ol aria-label="各批的回执" className="space-y-3">
            {rows.map((row) => {
              const entry = entryOf(row.key);
              const gaps = write.tried && filled.includes(row) ? gapsOf(row) : [];
              const waiting = !row.sent && !mayLodge;
              const skipped = plans.get(row.key)?.skipped;
              const doubt = receiptDoubt(row, nowOf(row.key));
              const from = shared.role.trim() || row.role;
              return (
                <li key={row.key} className={card}>
                  <p className="type-body">
                    <span className="font-mono text-idpxyz-textBright">{row.number}</span>
                    <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{[row.unit, row.sent ? (row.accepted ? '海关受理了，等放行' : '递过了，等受理') : `${formatInstant(row.fixedAt)} 提交的，还没递`, ...(mayResult && from ? [`答复记成 ${from} 发的`] : [])].join(' · ')}</span>
                  </p>
                  {row.alone ? <Note>{row.alone}</Note> : null}
                  {waiting ? (
                    <p className="type-body text-idpxyz-breadcrumb">{`还没记过递交，要由有「${labelFor(customsManualLodgementDecision)}」授予的同事先登。`}</p>
                  ) : (
                    <>
                      {!row.sent ? <MomentField label="几时递给海关的" must value={entry.lodgedAt} hint="照回执单上的写" onChange={(lodgedAt) => enter(row.key, { lodgedAt })} /> : null}
                      <Slot label="受理号">
                        <input className={inputClass + ' font-mono'} value={entry.number} onChange={(event) => enter(row.key, { number: event.target.value.trim() })} />
                      </Slot>
                      {mayResult && !row.accepted ? <MomentField label="海关几时受理" value={entry.acceptedAt} hint="还没受理就空着" onChange={(acceptedAt) => enter(row.key, { acceptedAt })} /> : null}
                      {mayResult ? <MomentField label="海关几时全部放行" value={entry.releasedAt} hint="还没放行就空着；只放了一部分的、附条件的，用「录别的答复」" onChange={(releasedAt) => enter(row.key, { releasedAt })} /> : null}
                    </>
                  )}
                  {skipped && !waiting ? <p className="type-body text-idpxyz-breadcrumb">{skipped}。</p> : null}
                  {doubt ? <Note>{doubt}</Note> : null}
                  {gaps.length ? (
                    <span className="block" data-wrong="">
                      <Wrong>{gaps.join('；')}</Wrong>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {write.tried && !filled.length ? <Wrong>至少填一批要新记的</Wrong> : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 录别的答复、更正 ──

const kinds = [
  { value: 'FULL', label: '全部放行' },
  { value: 'PARTIAL', label: '部分放行' },
  { value: 'CONDITIONAL', label: '附条件放行' },
] as const;
export function ResultForm({ caseId, unitId, correct, onClose, ...sheet }: OwnForm & { caseId: string; unitId: string; correct?: ExternalResultBody }) {
  const { books, wait } = useBooks([caseId]);
  const [picked, setPicked] = useState(unitId);
  const record = books?.records[0];
  const units = record ? liveUnits(record).filter(({ submission }) => submission) : [];
  const unit = record?.units.find((each) => each.unit === picked) ?? units[0];
  const { draft, touched, put } = useTouched<ResultDraft>(() => (correct ? resultDraftOf(correct) : blankResult));
  const write = useJobs({ onClose, ...sheet }, touched.current, '条');
  const landed = useLanded();
  const edit = (next: Partial<ResultDraft>) => {
    write.edited();
    put(next);
  };
  const issues = resultIssues(draft, Date.now(), correct);
  const shown = write.tried ? issues : {};
  const past = books?.past ?? [];
  const said = unit?.results.find(({ role }) => role)?.role;
  return (
    <FormFrame icon={Inbox} title={correct ? '更正这条答复' : '录别的答复'} intro={record ? caseNumberOf(record) : ''} write={{ ...write, doing: write.doing || '正在记…' }} submit={unit ? (correct ? '换成这一条' : '记下来') : null} onSubmit={() => unit && void write.write(Object.keys(issues).length > 0, [stepsJob('result', '', [resultStep(draft, unit, correct)], correct ? '更正好了' : '记好了', landed)])} onClose={onClose}>
      {wait}
      {record && !unit ? <Note>这张单还没提交过申报，海关没有东西可答。</Note> : null}
      {unit ? (
        <>
          {correct ? <Note>{`原来记的是「${resultTitle(correct)}」${correct.occurredAt ? `，${formatInstant(correct.occurredAt)}` : ''}。换掉以后原来那条留着底，不再作数。`}</Note> : null}
          {!correct && units.length > 1 ? <PickOne label="哪一批" options={units.map(({ unit: name, members }) => ({ value: name, label: `${name}（${members.length} 件）` }))} value={unit.unit} empty="选一批" onChange={(next) => (write.edited(), setPicked(next))} /> : null}
          <PickOne label="海关说的是哪一种" options={layerOptions} value={draft.layer} empty="选一种" issue={shown.layer} onChange={(layer) => edit({ layer, kind: layer === 'RELEASE_RESULT' ? draft.kind : '', condition: layer === 'RELEASE_RESULT' ? draft.condition : '' })} />
          {draft.layer === 'RELEASE_RESULT' ? (
            <Slot label="放到什么程度" must as="div" issue={shown.kind}>
              <Choice label="放到什么程度" options={kinds} value={draft.kind as (typeof kinds)[number]['value'] | ''} wrong={!!shown.kind} onChange={(kind) => edit({ kind })} />
            </Slot>
          ) : null}
          {draft.kind === 'CONDITIONAL' ? <Line label="附了什么条件" value={draft.condition} placeholder="例如：补交原产地证明后提货" issue={shown.condition} onChange={(condition) => edit({ condition })} /> : null}
          <Words label="海关怎么说" value={draft.said} placeholder="照回执抄，不用翻译" issue={shown.said} onChange={(text) => edit({ said: text })} />
          <Known label="谁发的" value={draft.role} known={rolesKnown([...past, ...(record ? [record] : [])])} issue={shown.role} hint={!draft.role && said ? `这张单上次是 ${said}` : undefined} onChange={(role) => edit({ role })} />
          <MomentField label="回执上的时间" must value={draft.at} issue={shown.at} hint="海关那边发生的时间，不是收到的时间" onChange={(at) => edit({ at })} />
          <Slot label="受理号">
            <input className={inputClass + ' font-mono'} value={draft.number} onChange={(event) => edit({ number: event.target.value })} />
            <Hint>回执上有就填</Hint>
          </Slot>
          <Line label="凭的是哪份回执" value={draft.original} placeholder="回执单、邮件的编号" issue={shown.original} onChange={(original) => edit({ original })} />
          {shown.same ? (
            <span className="block" data-wrong="">
              <Wrong>{shown.same}</Wrong>
            </span>
          ) : null}
        </>
      ) : null}
    </FormFrame>
  );
}

// ── 关单 ──

const states: readonly { value: CloseState; label: string }[] = [
  { value: 'CONCLUDED', label: '了结了' },
  { value: 'HANDED_OVER', label: '交给别人办' },
  { value: 'UNRESOLVED', label: '还没了结' },
  { value: 'CONFLICT', label: '说法不一' },
];
export function CloseForm({ ids, onOne, brokers: _brokers, ...sheet }: CasesProps) {
  const { books, wait } = useBooks(ids, { gates: true });
  return books?.records.length ? (
    <CloseBody {...sheet} {...{ books, onOne }} />
  ) : (
    <Loading icon={Stamp} title="关单" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
const doneHow = (row: CloseRow, who: (id: string) => string) => row.items.map(({ obligation, basis, handedTo }) => `${obligation}：${handedTo ? `交给 ${who(handedTo)}` : `凭 ${basisText(basis, row.record)}`}`).concat(row.held.length ? [`登过 ${row.held.length} 项`] : []);
function CloseBody({ books: { records, past, gates, unseen }, onOne, may, names, ...sheet }: OwnForm & { books: CaseBooks; onOne: (id: string) => void }) {
  const many = records.length > 1;
  const rows = records.map((record) => ({ record, row: closeRow(record, past, gates, names.who) }));
  const [one] = many ? [] : rows.flatMap(({ row }) => row ?? []);
  const ready = many ? rows.flatMap(({ row }) => (row && !row.alone && !row.gaps.length ? [row] : [])) : [];
  const { draft, touched, put } = useTouched<{ items: ItemDraft[]; without: boolean }>(() => ({
    without: false,
    items: one ? [...one.held.filter(({ state }) => !settled(state)).map((item) => ({ ...itemDraftOf(item.obligation, { ...item, state: item.state as CloseState }), at: '', floor: item.appliesFrom })), ...one.items.map((item) => itemDraftOf(item.obligation, item))] : [],
  }));
  const serial = useRef(0);
  const write = useJobs({ may, names, ...sheet }, touched.current);
  const landed = useLanded();
  const numberOf = useCaseGoods(one ? [one.record] : []);
  const now = Date.now();
  const putItem = (key: string, next: Partial<ItemDraft>) => (write.edited(), put({ items: draft.items.map((item) => (item.key === key ? { ...item, ...next } : item)) }));
  const all = one ? draft.items : [];
  const close = !!one && allSettled(all) && (!one.left.length || draft.without);
  const nothing = !!one && !all.length && !one.held.length;
  const wrong = all.some((item) => Object.keys(itemIssues(item, all, now)).length) || nothing;
  const mayCheck = may(releaseGateVerificationDecision);
  const checks = (many ? ready : one ? [one] : []).flatMap((row) => row.checks);
  const jobs = (): ShipmentJob[] =>
    many
      ? ready.map((row) => stepsJob(row.key, row.number, closeSteps(row, row.items, true, may), '关好了', landed))
      : one
        ? [stepsJob(one.key, one.number, closeSteps(one, all.map(itemOf), close, may), close ? '关好了' : '核对登好了，还有没了结的，先不关', landed)]
        : [];
  return (
    <FormFrame icon={Stamp} title={ready.length ? `一起关 ${ready.length} 张` : '关单'} intro={one ? (one.releasedAt ? `${one.number} · 海关 ${formatInstant(one.releasedAt)} 放行` : one.number) : '核对完就关'} write={{ ...write, doing: write.doing || '正在关…' }} submit={many ? (ready.length ? `关 ${ready.length} 张` : null) : one ? (close ? '关单' : '先登核对') : null} onSubmit={() => void write.write(wrong, jobs())} onClose={sheet.onClose}>
      <Apart rows={many ? rows.flatMap(({ record, row }) => (!row ? [{ key: record.case, name: caseNumberOf(record), why: '已经关了' }] : row.alone ? [{ key: record.case, name: row.number, why: row.alone, one: () => onOne(record.case) }] : [])) : []} />
      {!many && !one ? <Note>这张单已经关了。</Note> : null}
      {one?.alone ? <Note>{one.alone}</Note> : null}
      {one?.left.length ? (
        <Slot label="没报的货" as="div">
          <GoodsList objects={one.left} numberOf={numberOf} />
          <label className="mt-2 flex items-start gap-2 type-body text-idpxyz-text">
            <input type="checkbox" className="mt-1" checked={draft.without} onChange={(event) => (write.edited(), put({ without: event.target.checked }))} />
            <span className="min-w-0">{`这 ${one.left.length} 件不报了，不等它们，照样关单`}</span>
          </label>
        </Slot>
      ) : null}
      {many && ready.length ? (
        <ul aria-label="这次关的" className="space-y-2">
          {ready.map((row) => (
            <li key={row.key} className="type-body">
              <span className="font-mono text-idpxyz-textBright">{row.number}</span>
              <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{doneHow(row, names.who).join('；')}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {one ? (
        <>
          {one.held.some(({ state }) => settled(state)) ? (
            <Slot label="登过的核对" as="div">
              <ul className="space-y-1 type-body text-idpxyz-text">
                {one.held.filter(({ state }) => settled(state)).map(({ obligation, state }) => (
                  <li key={obligation}>{`${obligation}：${itemWords[state]}`}</li>
                ))}
              </ul>
            </Slot>
          ) : null}
          <ol aria-label="要核对的" className="space-y-3">
            {all.map((item) => {
              const issue = write.tried ? itemIssues(item, all, now) : {};
              return (
                <li key={item.key} className={card}>
                  {item.floor ? (
                    <p className="type-body text-idpxyz-textBright">{`${item.obligation}（上次没了结，这次说清楚）`}</p>
                  ) : (
                    <span className="flex items-end gap-2">
                      <span className="min-w-0 flex-1">
                        <Line label="核对的是什么" value={item.obligation} placeholder="申报、放行、税费、单证归档…" issue={issue.obligation} onChange={(obligation) => putItem(item.key, { obligation })} />
                      </span>
                      <button type="button" aria-label={`去掉「${item.obligation || '这一项'}」`} title="去掉" className="mb-1 shrink-0 rounded p-1.5 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => (write.edited(), put({ items: draft.items.filter(({ key }) => key !== item.key) }))}>
                        <Trash2 aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  )}
                  <PickOne label="现在怎样" options={states} value={item.state} empty="选一样" onChange={(state) => putItem(item.key, { state: (state || 'UNRESOLVED') as CloseState })} />
                  {item.state === 'HANDED_OVER' ? <PickOne label="交给谁" options={names.carriers} value={item.handedTo} empty="选一家" issue={issue.handedTo} onChange={(handedTo) => putItem(item.key, { handedTo })} /> : null}
                  {item.state === 'CONFLICT' ? <Words label="说法不一的是哪几样" value={item.between} placeholder="一行写一样" issue={issue.between} onChange={(between) => putItem(item.key, { between })} /> : null}
                  {one.record.units.some(({ results }) => results.some(({ source }) => source === item.basis)) ? (
                    <Slot label="凭什么" as="div">
                      <span className="flex items-start justify-between gap-3 type-body text-idpxyz-text">
                        <span className="min-w-0">{basisText(item.basis, one.record)}</span>
                        <button type="button" className={linkClass + ' shrink-0'} onClick={() => putItem(item.key, { basis: '' })}>
                          另填
                        </button>
                      </span>
                    </Slot>
                  ) : (
                    <Line label="凭什么" value={item.basis} placeholder="回执、税单、交接函的编号" issue={issue.basis} onChange={(basis) => putItem(item.key, { basis })} />
                  )}
                  <MomentField label="从何时起算" must value={item.at} issue={issue.at} hint={item.floor ? `要晚于上次登的 ${formatInstant(item.floor)}` : '回执或凭据上的时间'} onChange={(at) => putItem(item.key, { at })} />
                </li>
              );
            })}
          </ol>
          {write.tried && nothing ? (
            <span className="block" data-wrong="">
              <Wrong>至少核对一项</Wrong>
            </span>
          ) : null}
          <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={() => (write.edited(), put({ items: [...draft.items, { ...itemDraftOf(`new-${(serial.current += 1)}`), at: one.releasedAt }] }))}>
            <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
            再核对一项
          </Button>
          {!close ? <p className="type-body text-idpxyz-text">{allSettled(all) ? '还有货没报，这次只登核对，不关单。' : '还有没了结的，这次只登核对，不关单。'}</p> : null}
        </>
      ) : null}
      {checks.length && (many || close) ? <p className="type-body text-idpxyz-text">{mayCheck ? `关之前先查 ${[...new Set(checks.map(({ action }) => labelFor(action)))].join('、')}放不放，没过就停在那里。` : '货到各步能不能走不在这里查：你没有放行检查的授予，货走到那一步时系统还会查。'}</p> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 查放不放 ──

export function GateForm({ caseId, ...sheet }: OwnForm & { caseId: string }) {
  const { books, wait } = useBooks([caseId], { gates: true });
  const record = books?.records[0];
  const answered = record ? activeUnits(record).filter(({ submission }) => submission) : [];
  const checks = answered.flatMap(({ unit, procedure }) => guardedActions(unit, procedure, books?.gates ?? []).map((action) => ({ unit, action, procedure })));
  const set = answered.every(({ unit, procedure }) => gatesSet(unit, procedure, books?.gates ?? []));
  const [off, setOff] = useState<readonly string[]>([]);
  const write = useJobs(sheet, false, '步');
  const keyOf = ({ unit, action }: { unit: string; action: string }) => `${unit}|${action}`;
  const chosen = checks.filter((check) => !off.includes(keyOf(check)));
  // 查过的再查一次也算新的一次：缘故办好了就是要照现在的再看。
  const run = () => void write.write(!chosen.length, chosen.map((check) => stepsJob(keyOf(check), checks.length > 1 ? `${labelFor(check.action)}${record && liveUnits(record).length > 1 ? `（${check.unit}）` : ''}` : '', gateSteps([check]), gatePassed(record && liveUnits(record).find(({ unit }) => unit === check.unit)), new Map())));
  return (
    <FormFrame icon={ScanLine} title="查放不放" intro={record ? caseNumberOf(record) : ''} write={{ ...write, doing: write.doing || '正在查…' }} submit={checks.length ? '查' : null} onSubmit={run} onClose={sheet.onClose}>
      {wait}
      {record && !set ? <Note>这种报法还没定哪一步要等放行，货走到要查的那一步会被拦下。先到「清关设置」里定。</Note> : null}
      {record && set && !checks.length ? <Note>这种报法定过了，各步都不用等放行。有没有被扣着，到「税费与扣货」里看。</Note> : null}
      {checks.length ? <Pick label="查哪几步" many unit="步" options={checks.map((check) => ({ value: keyOf(check), first: labelFor(check.action), second: check.unit }))} chosen={chosen.map(keyOf)} issue={write.tried && !chosen.length ? '至少选一步' : undefined} onChange={(on) => (write.edited(), setOff(checks.map(keyOf).filter((key) => !on.includes(key))))} /> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 撤销就绪、由谁报关 ──

export function RevokeForm({ unit, name, ...sheet }: OwnForm & { unit: string; name: string }) {
  const { draft, touched, put } = useTouched(() => ({ cause: '' }));
  const write = useJobs(sheet, touched.current, '批');
  const landed = useLanded();
  const issue = write.tried && !draft.cause.trim() ? '写一句为什么撤' : undefined;
  return (
    <FormFrame icon={Undo2} title="撤销资料就绪" intro={`${name} · ${unit}`} write={{ ...write, doing: write.doing || '正在撤…' }} submit="撤销" onSubmit={() => void write.write(!draft.cause.trim(), [stepsJob('revoke', '', [revokeStep(unit, draft.cause)], '撤销了', landed)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">撤了以后这一批就不能再递了。资料改好了，从这张单上重新申报，会换一个批次号，这一批留着底。</p>
      <Words label="为什么撤" value={draft.cause} placeholder="例如：品名改了，要重新核对" issue={issue} onChange={(cause) => (write.edited(), put({ cause }))} />
    </FormFrame>
  );
}
export function HandlingForm({ caseId, unitId, brokers, ...sheet }: OwnForm & { caseId: string; unitId: string; brokers: Brokers }) {
  const { books, wait } = useBooks([caseId]);
  const record = books?.records[0];
  const unit = record?.units.find((each) => each.unit === unitId);
  const current = handlingChoiceOf(unit?.handling);
  const suggested = record && unit && !current ? lastHandlingChoice(books?.past ?? [], record, unit) : '';
  const alike = record && unit && !current ? unstatedUnitsAlike(books?.past ?? [], record, unit) : [];
  const { draft, touched, put } = useTouched<{ choice: HandlingChoice | null; reason: string; together: boolean }>(() => ({ choice: null, reason: '', together: false }));
  const write = useJobs(sheet, touched.current, '批');
  const landed = useLanded();
  const choice = draft.choice ?? (current || suggested);
  const changing = !!current && choice !== current;
  const options = handlingOptions(brokers ?? []);
  const listed = !choice || options.some(({ value }) => value === choice);
  const note = chosenAgreementNote(choice, brokers);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const issues = { choice: !choice ? '选由谁报关' : current && !changing ? '和现在一样，没有改' : undefined, reason: changing && !draft.reason.trim() ? '写一句为什么改' : undefined };
  const jobs = () =>
    [unitId, ...(draft.together ? alike : [])].flatMap((name): ShipmentJob[] => {
      const payload = handlingPayloadOf(name, choice, changing ? draft.reason : '');
      return payload ? [stepsJob(name, name, [handlingStep(payload)], '写好了', landed)] : [];
    });
  return (
    <FormFrame icon={UserRoundCheck} title="这一批由谁报关" intro={record ? `${caseNumberOf(record)} · ${unitId}` : unitId} write={{ ...write, doing: write.doing || '正在写…' }} submit={unit ? (current ? '换成这一家' : '写上') : null} onSubmit={() => void write.write(!!issues.choice || !!issues.reason, jobs())} onClose={sheet.onClose}>
      {wait}
      {unit ? (
        <>
          {current ? <p className="type-body text-idpxyz-text">{`现在是：${handlingText(unit.handling, brokers)}。`}</p> : null}
          <PickOne label="由谁报关" options={listed ? options : [{ value: choice, label: choice.slice(choice.indexOf('/') + 1) }, ...options]} value={choice} empty="选一家" issue={write.tried ? issues.choice : undefined} hint={note?.text ?? (brokers === null ? '没读到供应商协议，只能选本公司自己报' : suggested && choice === suggested ? '照这条线上次写的带出来的，核对一下' : '海关放行以后，系统照这份协议算报关费')} onChange={(next) => edit({ choice: next })} />
          {changing ? <Line label="为什么改" value={draft.reason} placeholder="例如：原来那家临时报不了" issue={write.tried ? issues.reason : undefined} hint="照原来那一家算出的报关费会撤下，照新选的重算" onChange={(reason) => edit({ reason })} /> : null}
          {alike.length ? (
            <label className="flex items-start gap-2 type-body text-idpxyz-text">
              <input type="checkbox" className="mt-1" checked={draft.together} onChange={(event) => edit({ together: event.target.checked })} />
              <span className="min-w-0">
                {`这条线上还有 ${alike.length} 批没写，也这样写`}
                <span className="block break-all font-mono type-caption leading-5 text-idpxyz-breadcrumb">{alike.slice(0, 10).join('、') + (alike.length > 10 ? ' 等' : '')}</span>
              </span>
            </label>
          ) : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 放行检查收起来 ──

export function SettleForm({ row, ...sheet }: OwnForm & { row: AdmissionJudgementBody }) {
  const { draft, touched, put } = useTouched(() => ({ reason: '' }));
  const write = useJobs(sheet, touched.current, '件');
  const numberOf = useParcelNumbers([row.object]);
  const issue = closureReasonProblem(draft.reason) ?? undefined;
  return (
    <FormFrame icon={CircleSlash} title="这件不用管了" intro={`${numberOf(row.object).documentNumber ?? parcelNoOf(row.object)} · ${labelFor(row.intent)}`} write={{ ...write, doing: write.doing || '正在记…' }} submit="收起来" onSubmit={() => void write.write(!!issue, [settleJob(row, draft.reason)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">只从「货走不了」里收起来，不是放行，也不解除扣货；这件货下次再走，照常要查。记了不能撤。</p>
      <Words label="为什么不用管" value={draft.reason} placeholder="例如：货已经退回，单子也核对过了" issue={write.tried ? issue : undefined} onChange={(reason) => (write.edited(), put({ reason }))} />
    </FormFrame>
  );
}

// ── 舱单、监管凭证 ──

export function ManifestForm({ row, sources, names, ...sheet }: OwnForm & { row?: ExternalManifestReferenceBody; sources: EstablishSources }) {
  const { draft, touched, put } = useTouched<ManifestDraft>(() => ({ manifest: row?.manifest ?? '', version: '', procedure: row?.procedure ?? '', direction: (row?.direction as ManifestDraft['direction']) ?? '', scope: row?.scope ?? '', carrier: row?.carrier ?? '', original: '' }));
  const write = useJobs({ names, ...sheet }, touched.current, '份');
  const landed = useLanded();
  const edit = (next: Partial<ManifestDraft>) => (write.edited(), put(next));
  const issues = manifestIssues(draft, row);
  const shown = write.tried ? issues : {};
  const procedures = [...new Set(sources.requirementRules.filter(({ direction }) => !draft.direction || direction === draft.direction).map(({ procedure }) => procedure))].sort();
  return (
    <FormFrame icon={Ship} title={row ? '换舱单版本' : '录舱单'} intro={row ? `${row.manifest} · ${names.who(row.carrier)}` : '承运商报给海关的那一份'} write={{ ...write, doing: write.doing || '正在录…' }} submit={row ? '换上去' : '录进去'} onSubmit={() => void write.write(Object.keys(issues).length > 0, [stepsJob('manifest', '', [manifestStep(draft, !!row)], row ? '换好了' : '录好了', landed)])} onClose={sheet.onClose}>
      {row ? (
        <p className="type-body text-idpxyz-text">
          现在是 <span className="font-mono">{row.version}</span> 版。
        </p>
      ) : (
        <>
          <Line label="舱单号" value={draft.manifest} issue={shown.manifest} onChange={(manifest) => edit({ manifest })} />
          <PickOne label="哪家承运商" options={names.carriers} value={draft.carrier} empty="选一家" issue={shown.carrier} onChange={(carrier) => edit({ carrier })} />
          <Slot label="出口还是进口" must as="div" issue={shown.direction}>
            <Choice label="出口还是进口" options={directions} value={draft.direction} wrong={!!shown.direction} onChange={(direction) => edit({ direction })} />
          </Slot>
          <Known label="怎么报" value={draft.procedure} known={procedures} issue={shown.procedure} hint="和清关单上写的一样，才对得上" onChange={(procedure) => edit({ procedure })} />
        </>
      )}
      <Line label="版本" value={draft.version} placeholder="照承运商给的写，不要自己编" issue={shown.version} onChange={(version) => edit({ version })} />
      <Line label="管哪些货" value={draft.scope} placeholder="报关批次号，或舱单上写的范围" issue={shown.scope} hint="写报关批次号，系统才对得上是哪一批" onChange={(scope) => edit({ scope })} />
      <Line label="凭的是哪份材料" value={draft.original} placeholder="舱单截图、邮件的编号" issue={shown.original} onChange={(original) => edit({ original })} />
    </FormFrame>
  );
}
export function CredentialForm({ sources, names, ...sheet }: OwnForm & { sources: EstablishSources }) {
  const { draft, touched, put } = useTouched<CredentialDraft>(() => ({ credential: '', issuer: '', holder: '', procedure: '', from: '', to: '', uses: '' }));
  const write = useJobs({ names, ...sheet }, touched.current, '个');
  const edit = (next: Partial<CredentialDraft>) => (write.edited(), put(next));
  const issues = credentialIssues(draft);
  const shown = write.tried ? issues : {};
  const issuers = [...new Set(sources.credentials.map(({ issuer }) => issuer))].sort();
  const procedures = [...new Set([...sources.requirementRules, ...sources.credentials].map(({ procedure }) => procedure))].sort();
  return (
    <FormFrame icon={IdCard} title="登监管凭证" intro="海关备案、许可证这些有期限的证件" write={{ ...write, doing: write.doing || '正在登…' }} submit="登上去" onSubmit={() => void write.write(Object.keys(issues).length > 0, [credentialJob(draft)])} onClose={sheet.onClose}>
      <Line label="凭证号" value={draft.credential} issue={shown.credential} onChange={(credential) => edit({ credential })} />
      <Known label="谁发的" value={draft.issuer} known={issuers} placeholder="海关、商务主管部门" issue={shown.issuer} onChange={(issuer) => edit({ issuer })} />
      <PickOne label="谁持有" options={names.carriers} value={draft.holder} empty="选一家" issue={shown.holder} onChange={(holder) => edit({ holder })} />
      <Known label="用在哪种报法上" value={draft.procedure} known={procedures} issue={shown.procedure} hint="和清关单上写的一样，建单时才带得出来" onChange={(procedure) => edit({ procedure })} />
      <MomentField label="从哪天起有效" must value={draft.from} issue={shown.from} hint="照证件写" onChange={(from) => edit({ from })} />
      <MomentField label="到哪天为止" must value={draft.to} issue={shown.to} hint="过了这一刻就不再带到清关单上" onChange={(to) => edit({ to })} />
      <Slot label="能用几次" issue={shown.uses}>
        <input inputMode="numeric" className={inputClass} value={draft.uses} data-wrong={shown.uses ? '' : undefined} onChange={(event) => edit({ uses: event.target.value })} />
        <Hint>原件没写就空着</Hint>
      </Slot>
      <Note>登了不能改。续期或换号的，照新的证件再登一个。</Note>
    </FormFrame>
  );
}
