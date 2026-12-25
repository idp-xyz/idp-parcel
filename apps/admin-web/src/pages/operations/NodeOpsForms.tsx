import { useId, useRef, useState } from 'react';
import { Ban, CircleHelp, PencilLine, Scale, Truck } from 'lucide-react';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { FormFrame } from '../network/network-fields';
import { usePlaceNames } from '../network/use-place-names';
import { deliveryAuthorizationLinkHash } from '../party/business-parties-address';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { MomentField, momentIssue } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import type { DeliveryHandoverNoteRecord } from './delivery-scope-api';
import { candidatesOf, headOf, lateWeighing, markOf, sizeText, weightText, whyUnknown, type HandlingUnit } from './handling-units';
import { confirmNoteJob, designateJob, noneOfThem, supplementJob, voidJob, weighIssues, weighJob, type HeldElsewhere, type WeighDraft, type WeighTarget } from './node-ops-draft';
import { NodePick, unitName } from './node-ops-parts';
import { namesOfAccounts, openClaims } from './node-ops-queues';
import type { ActualMeasurementRecord } from './records-api';
import { usePartyNames, type NodeOpsNames } from './use-node-ops-names';

// 网点作业页的几张小表单：指定是哪件、补录号码、称重、作废一次称重、确认送货单。

type OwnForm = SheetForm & { names: NodeOpsNames };

// ── 认是谁的 ──

/** 号码对上好几件：看过货，指定是哪一件，或者都不是。 */
export function DesignateForm({ unit, names, ...sheet }: OwnForm & { unit: HandlingUnit }) {
  const [choice, setChoice] = useState('');
  const [basis, setBasis] = useState('');
  const [held, setHeld] = useState<HeldElsewhere | null>(null);
  const [agreed, setAgreed] = useState(false);
  const write = useShipmentWrite({ unsaved: !!choice || !!basis, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const candidates = candidatesOf(unit);
  const numberOf = useParcelNumbers(candidates);
  const nameOf = (parcel: string) => numberOf(parcel).documentNumber ?? `包裹 ${parcelNoOf(parcel)}`;
  const elsewhere = held && held.parcel === choice && held.units.length && !held.entangled.length ? held : null;
  return (
    <FormFrame
      icon={CircleHelp}
      title="指定是哪件"
      intro={[unitName(unit, numberOf), names.place(unit.control.node)].join(' · ')}
      write={{ ...write, busy: write.busy, doing: '正在记…' }}
      submit={choice === noneOfThem ? '都不是' : '就是这件'}
      onSubmit={() => void write.write(!choice || !basis.trim() || (!!elsewhere && !agreed), [designateJob(unit, choice, basis, elsewhere, nameOf, setHeld)])}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">{whyUnknown(unit)}。看过货上的寄收件信息再定。</p>
      <Pick
        label="是哪一件"
        options={[
          ...candidates.map((parcel) => {
            const { documentNumber, customerAccountId, cancelled } = numberOf(parcel);
            return { value: parcel, first: documentNumber ?? parcelNoOf(parcel), second: [documentNumber ? `包裹 ${parcelNoOf(parcel)}` : '', customerAccountId ? names.customer(customerAccountId) : '', cancelled ? '取消了' : ''].filter(Boolean).join(' · ') };
          }),
          { value: noneOfThem, first: '都不是', second: '记下来，这几件以后不再拿来认；再照货上的号补录' },
        ]}
        chosen={choice ? [choice] : []}
        issue={write.tried && !choice ? '选一件，或者选「都不是」' : undefined}
        onChange={([next]) => {
          write.edited();
          setChoice(next);
          setAgreed(false);
        }}
      />
      {elsewhere ? (
        <Note>
          <span className="block">{nameOf(choice)} 现在认在 {elsewhere.units.map(({ unit: tag }) => tag).join('、')} 上。定成这一件以后，那边就没有包裹了，要另外再认。</span>
          <label className="mt-1.5 flex cursor-pointer items-center gap-1.5" data-wrong={write.tried && !agreed ? '' : undefined}>
            <input type="checkbox" checked={agreed} onChange={() => (write.edited(), setAgreed(!agreed))} />
            看过了，那边的不是它
          </label>
        </Note>
      ) : null}
      <Line label="凭什么定的" value={basis} placeholder="如：箱子上的收件人和运单上的对得上" issue={write.tried && !basis.trim() ? '写一句凭什么' : undefined} hint="记在这件货的经过里，以后查得到是谁、凭什么定的。" onChange={(value) => (write.edited(), setBasis(value))} />
    </FormFrame>
  );
}

/** 照货上的号补录，系统马上再认一次。 */
export function SupplementForm({ unit, names, ...sheet }: OwnForm & { unit: HandlingUnit }) {
  const [mark, setMark] = useState('');
  const [basis, setBasis] = useState('');
  const write = useShipmentWrite({ unsaved: !!mark || !!basis, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const numberOf = useParcelNumbers([]);
  const now = markOf(headOf(unit));
  const same = !!mark.trim() && mark.trim() === now;
  const issue = !mark.trim() ? '填货上的号' : same ? '和现在的号一样；要照原来的号再找，用「再核对一次」' : undefined;
  return (
    <FormFrame
      icon={PencilLine}
      title="补录号码"
      intro={[unitName(unit, numberOf), names.place(unit.control.node)].join(' · ')}
      write={{ ...write, busy: write.busy, doing: '正在认…' }}
      submit="补录，再认一次"
      onSubmit={() => void write.write(!!issue || !basis.trim(), [supplementJob(unit, mark, basis, (parcel) => `包裹 ${parcelNoOf(parcel)}`)])}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">
        {whyUnknown(unit)}。{now ? '收货时扫到的号照样留着。' : ''}
      </p>
      <Slot label="货上的号" must issue={write.tried ? issue : undefined}>
        <input autoFocus className={inputClass + ' font-mono'} placeholder="扫条码，或者照面单录" value={mark} data-wrong={write.tried && issue ? '' : undefined} onChange={(event) => (write.edited(), setMark(event.target.value))} />
        <Hint>运单号认不了货，要录贴在货上的：渠道面单上的跟踪号、平台箱标，或者客户自己编的号。</Hint>
      </Slot>
      <Line label="凭什么补的" value={basis} placeholder="如：面单条码糊了，照上面印的号录的" issue={write.tried && !basis.trim() ? '写一句凭什么' : undefined} onChange={(value) => (write.edited(), setBasis(value))} />
    </FormFrame>
  );
}

// ── 称重 ──

const weightUnits = ['KG', 'G', 'LB', 'OZ', 'T'];
const sizeUnits = ['CM', 'MM', 'M', 'IN', 'FT'];
/** 上一次称重填的：同一个人多半接着在同一台秤上称。 */
export interface LastWeighed {
  location: string;
  performedBy: string;
  weightUnit: string;
  dimensionUnit: string;
}
export const noLastWeighed: LastWeighed = { location: '', performedBy: '', weightUnit: 'KG', dimensionUnit: 'CM' };

/** 一件或一袋的毛重与长宽高。不知道在哪个网点称的、或者货已经不在手上了的，要人选网点；后一种还要写当时的时间。 */
export function WeighForm({ target, title, before, last, onLast, names, ...sheet }: OwnForm & { last: LastWeighed; onLast: (last: LastWeighed) => void; target: WeighTarget; title: string; before?: ActualMeasurementRecord }) {
  const [draft, setDraft] = useState<WeighDraft>(() => ({ id: generateReadableId('').slice(1), weight: '', length: '', width: '', height: '', slip: '', at: '', ...last }));
  const [node, setNode] = useState(target.node);
  const places = usePlaceNames();
  const write = useShipmentWrite({
    unsaved: !!(draft.weight || draft.length || draft.width || draft.height || draft.slip || draft.at),
    domain: 'operations',
    onDirty: sheet.onDirty,
    onDone: (...done) => {
      onLast({ location: draft.location.trim(), performedBy: draft.performedBy.trim(), weightUnit: draft.weightUnit, dimensionUnit: draft.dimensionUnit });
      sheet.onDone(...done);
    },
  });
  const issues = weighIssues(draft);
  const late = target.late && !draft.at ? '填当时称的时间' : momentIssue(draft.at, Date.now());
  const shown = (key: keyof typeof issues) => (write.tried ? issues[key] : undefined);
  const set = (change: Partial<WeighDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const number = (key: 'weight' | 'length' | 'width' | 'height', label: string, auto = false) => (
    <input autoFocus={auto} aria-label={label} inputMode="decimal" className={inputClass + ' font-mono'} placeholder={label} value={draft[key]} data-wrong={shown(key === 'weight' ? 'weight' : 'size') ? '' : undefined} onChange={(event) => set({ [key]: event.target.value })} />
  );
  const unit = (key: 'weightUnit' | 'dimensionUnit', label: string, options: readonly string[]) => (
    <select aria-label={label} className={inputClass + ' !w-20 shrink-0'} value={draft[key]} onChange={(event) => set({ [key]: event.target.value })}>
      {options.map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  );
  return (
    <FormFrame
      icon={Scale}
      title={target.late ? lateWeighing.label : before ? '再称一次' : '称重'}
      intro={[title, target.node ? names.place(target.node) : ''].filter(Boolean).join(' · ')}
      write={{ ...write, busy: write.busy, doing: '正在登…' }}
      submit="登称重"
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late || !node, [weighJob({ ...target, node }, draft)])}
      onClose={sheet.onClose}
    >
      {target.late ? <p className="type-body text-idpxyz-text">{target.kind === 'CONSOLIDATION_UNIT' ? '这个袋子已经拆完了' : '这件货已经交出去了'}，照当时的称量单补登。</p> : null}
      {before ? (
        <Note>
          上一次称的是 {weightText(before)}，{sizeText(before)}。上一次称错了的，先到「称重记录」里作废它；两次都作数的，按哪一次算运费看公司定的取法。
        </Note>
      ) : null}
      {target.node && !target.late ? null : (
        <Slot label="在哪个网点称的" must as="div" issue={write.tried && !node ? '选网点' : undefined}>
          <span className="block" data-wrong={write.tried && !node ? '' : undefined}>
            <NodePick places={places} value={node} empty="选网点" label="在哪个网点称的" onChange={(value) => (write.edited(), setNode(value))} />
          </span>
        </Slot>
      )}
      <Slot label="毛重" must as="div" issue={shown('weight')}>
        <span className="flex gap-2">
          {number('weight', '毛重', true)}
          {unit('weightUnit', '重量单位', weightUnits)}
        </span>
      </Slot>
      <Slot label="长×宽×高" must as="div" issue={shown('size')}>
        <span className="flex items-center gap-2">
          {number('length', '长')}
          {number('width', '宽')}
          {number('height', '高')}
          {unit('dimensionUnit', '尺寸单位', sizeUnits)}
        </span>
        <Hint>量最外面的边，凸出来的也算。</Hint>
      </Slot>
      <Line label="在哪称的" value={draft.location} placeholder="如：收货区 2 号秤" issue={shown('location')} onChange={(location) => set({ location })} />
      <Line label="谁称的" value={draft.performedBy} placeholder="称的那个人" issue={shown('performedBy')} onChange={(performedBy) => set({ performedBy })} />
      <Line label="称量单号" value={draft.slip} placeholder="称量单或者磅单上的编号" issue={shown('slip')} onChange={(slip) => set({ slip })} />
      <MomentField label="什么时候称的" must={target.late} hint={target.late ? '照称量单上写的时间' : undefined} value={draft.at} issue={write.tried ? late : undefined} onChange={(at) => set({ at })} />
    </FormFrame>
  );
}

/** 称错了、量错了的作废掉；原来那一行照样留着。 */
export function VoidForm({ measurement, title, last, names, ...sheet }: OwnForm & { last: LastWeighed; measurement: ActualMeasurementRecord; title: string }) {
  const [draft, setDraft] = useState(() => ({ id: generateReadableId('').slice(1), reason: '', performedBy: last.performedBy, slip: '' }));
  const write = useShipmentWrite({ unsaved: !!draft.reason || !!draft.slip, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const set = (change: Partial<typeof draft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const wrong = !draft.reason.trim() || !draft.performedBy.trim() || !draft.slip.trim();
  return (
    <FormFrame icon={Ban} title="作废这一次称重" intro={[title, names.place(measurement.location)].join(' · ')} write={{ ...write, busy: write.busy, doing: '正在作废…' }} submit="作废" onSubmit={() => void write.write(wrong, [voidJob(measurement.sourceId, draft)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">
        作废 {weightText(measurement)}，{sizeText(measurement)} 这一次。作废了就不能恢复，照它算的运费会重算。
      </p>
      <Line label="为什么作废" value={draft.reason} placeholder="如：秤没有归零" issue={write.tried && !draft.reason.trim() ? '写一句为什么' : undefined} onChange={(reason) => set({ reason })} />
      <Line label="谁作废的" value={draft.performedBy} placeholder="发现称错的那个人" issue={write.tried && !draft.performedBy.trim() ? '填谁作废的' : undefined} onChange={(performedBy) => set({ performedBy })} />
      <Line label="作废单号" value={draft.slip} placeholder="写着作废的那张单子的编号" issue={write.tried && !draft.slip.trim() ? '填单子的编号' : undefined} onChange={(slip) => set({ slip })} />
    </FormFrame>
  );
}

// ── 确认送货单 ──

export function ConfirmNoteForm({ note, names, ...sheet }: OwnForm & { note: DeliveryHandoverNoteRecord }) {
  const parties = usePartyNames();
  const open = openClaims(note).map((claim) => claim.customerAccount);
  const claimants = namesOfAccounts(note.claims.map(({ customerAccount }) => customerAccount), names.customer);
  const called = (account: string) => claimants.get(account) ?? account;
  const [chosen, setChosen] = useState<string[]>(open);
  const [picked, setPicked] = useState<string | null>(null);
  const [basis, setBasis] = useState('');
  const [unauthorized, setUnauthorized] = useState<string[]>([]);
  const asked = useRef(new Set<string>());
  const hint = useId();
  const write = useShipmentWrite({ unsaved: picked !== null || !!basis || chosen.length !== open.length, unit: '家', domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  // 送货单上写的就是登过的往来单位，缺省就是它；写的是别的叫法，要人自己选。
  const party = picked ?? (parties.has(note.deliveringParty) ? note.deliveringParty : ([...parties].find(([, name]) => name === note.deliveringParty)?.[0] ?? ''));
  const jobs = open
    .filter((account) => chosen.includes(account))
    .map((account) =>
      confirmNoteJob(note.noteId, account, party, basis, {
        customer: called,
        party: (id) => parties.get(id) ?? id,
        onUnauthorized: (missing) => {
          asked.current.add(missing);
          setUnauthorized([...asked.current]);
        },
      }),
    );
  return (
    <FormFrame
      icon={Truck}
      title="确认是替谁送的"
      intro={[note.documentNumber ?? note.noteId, parties.get(note.deliveringParty) ?? note.deliveringParty].join(' · ')}
      write={{ ...write, busy: write.busy, doing: write.doing || '正在确认…' }}
      submit="确认"
      onSubmit={() => {
        asked.current.clear();
        setUnauthorized([]);
        void write.write(!chosen.length || !party || !basis.trim(), jobs);
      }}
      onClose={sheet.onClose}
    >
      <p id={hint} className="type-body text-idpxyz-text">
        确认了就不能改。单上的客户都确认以后，还没认出来的货系统会照客户自己编的号再认一次。
      </p>
      <Results results={write.results} />
      {unauthorized.length && party ? (
        <Note>
          {unauthorized.map((account) => (
            <a key={account} className={`${linkClass} block !whitespace-normal break-words`} href={deliveryAuthorizationLinkHash({ deliveringParty: party, customerAccount: account, node: note.node, since: note.openedAt })}>
              去登记 {parties.get(party) ?? party} 替 {called(account)} 送货的授权
            </a>
          ))}
        </Note>
      ) : null}
      <Pick label="替哪几家送的" many options={open.map((account) => ({ value: account, first: called(account) }))} chosen={chosen} issue={write.tried && !chosen.length ? '至少勾一家' : undefined} onChange={(next) => (write.edited(), setChosen(next))} />
      <Slot label="送货的单位" must as="div" issue={write.tried && !party ? '选送货的单位' : undefined}>
        <span className="block" data-wrong={write.tried && !party ? '' : undefined}>
          <SearchableSelect options={[...parties].map(([value, name]) => ({ value, label: `${name}（${value}）` }))} value={party} ariaLabel="送货的单位" emptyLabel="选往来单位" onChange={(value) => (write.edited(), setPicked(value))} />
        </span>
        {parties.has(note.deliveringParty) ? null : <Hint>送货单上写的是「{note.deliveringParty}」。</Hint>}
      </Slot>
      <Line label="凭什么确认的" value={basis} placeholder="如：打电话问过客户，是他们叫来送的" issue={write.tried && !basis.trim() ? '写一句凭什么' : undefined} onChange={(value) => (write.edited(), setBasis(value))} />
    </FormFrame>
  );
}
