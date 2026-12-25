import { useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Check, PackagePlus, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { usePlaceNames } from '../network/use-place-names';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { MomentField, momentIssue } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import type { ShipmentJob } from '../shipment-request/shipment-draft';
import { Line, Note, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { listDeliveryHandoverNotes, listDeliveryPreAdvices } from './delivery-scope-api';
import { linesToLand, marksOf, receivedText, receiveKey, receptionIssues, receptionJob, tagOf, type ReceptionClaim, type ReceptionLanding, type ReceptionLine } from './node-ops-draft';
import { NodePick } from './node-ops-parts';
import { usePartyNames, type NodeOpsNames } from './use-node-ops-names';

// 收货登记：选网点，扫货上的号，一行一件；交货的人和收货单号整批填一次。

const claims: readonly { value: ReceptionClaim; label: string }[] = [
  { value: 'RECEIVED', label: '收下了' },
  { value: 'REFUSED', label: '拒收' },
  { value: 'SCAN_ONLY', label: '只扫了号' },
];
/** 上一次收货填的：同一个人多半接着在同一个网点、收同一家送来的。 */
export interface LastReceived {
  node: string;
  deliveredBy: string;
}
const listMost = 200;

export function ReceiveForm({ node: at, last, onLast, names, onReceived, ...sheet }: Omit<SheetForm, 'onDone'> & { last: LastReceived; onLast: (last: LastReceived) => void; /** 顶上筛着的网点。 */ node: string; names: NodeOpsNames; /** 收好了：说一句，只收一件的交回它的内部标签。 */ onReceived: (said: string, tag?: string) => void }) {
  const base = useRef(generateReadableId('').slice(1));
  const serial = useRef(1);
  const newLine = (mark = ''): ReceptionLine => ({ id: `${base.current}-${serial.current++}`, mark, tag: '' });
  const [lines, setLines] = useState<ReceptionLine[]>(() => [newLine()]);
  const [node, setNode] = useState(at || last.node);
  const [claim, setClaim] = useState<ReceptionClaim>('RECEIVED');
  const [deliveredBy, setDeliveredBy] = useState(last.deliveredBy);
  const [slip, setSlip] = useState('');
  const [refusal, setRefusal] = useState('');
  const [moment, setMoment] = useState('');
  const [scope, setScope] = useState<PickerOption | null>(null);
  const [tagging, setTagging] = useState(false);
  const places = usePlaceNames();
  const parties = usePartyNames();
  const partyList = useId();
  const papers = useScopePapers(node, names);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const landings = useRef(new Map<string, ReceptionLanding>());
  const sent = useRef(new Map<string, ShipmentJob>());
  // 刚扫过、还没点验的那几件：记下以后留在表单里，点验好了接着收；没动过就不算有东西没登。
  const [scanned, setScanned] = useState<ReceptionLine[] | null>(null);
  const unsaved = lines !== scanned && (lines.some((line) => line.mark || line.tag) || !!slip || !!refusal || !!moment);
  const write = useShipmentWrite({
    unsaved,
    domain: 'operations',
    onDirty: sheet.onDirty,
    onDone: (said) => {
      onLast({ node, deliveredBy: deliveredBy.trim() });
      const undecided = filled.filter(({ id }) => landings.current.get(id) === 'scanned');
      if (undecided.length) {
        const waiting = undecided.map((line) => ({ ...newLine(line.mark), tag: tagOf(line) }));
        setLines(waiting);
        setScanned(waiting);
        setTagging(true);
        setClaim('RECEIVED');
        return setMoment('');
      }
      const done = filled.map(({ id }) => landings.current.get(id) ?? 'aside');
      onReceived(filled.length === 1 ? said : receivedText(done), filled.length === 1 && claim === 'RECEIVED' ? tagOf(filled[0]) : undefined);
    },
  });
  const filled = linesToLand(lines, claim);
  const [kind, id] = scope?.value.split('|') ?? [];
  const landed = new Set(write.results.filter(({ done }) => done).map(({ key }) => key));
  const isLanded = (line: ReceptionLine) => landed.has(receiveKey(line.id));
  const draft = { node, claim, deliveredBy, slip, refusal, at: moment, scope: scope ? { kind, id } : null };
  const issues = receptionIssues(lines, draft, isLanded);
  const late = momentIssue(moment, Date.now());
  // 登上了的那几件，再按时原样跳过：整批共用的几格后来改了，不能拿新的内容把它们再送一遍。
  const jobOf = (line: ReceptionLine): ShipmentJob => {
    const before = sent.current.get(line.id);
    if (before && isLanded(line)) return before;
    const job = receptionJob(line, draft, (parcel) => `包裹 ${parcelNoOf(parcel)}`, (id, landing) => landings.current.set(id, landing));
    sent.current.set(line.id, job);
    return job;
  };
  const wrong = issues.lines.size > 0 || !!issues.node || !!issues.deliveredBy || !!issues.slip || !!issues.refusal || !!late;
  const shown = <Key extends 'node' | 'deliveredBy' | 'slip' | 'refusal'>(key: Key) => (write.tried ? issues[key] : undefined);

  // 选好的那一张一直留着：断了网重读没读到，或者刚好被别人收掉，都不能悄悄变成没有单据。
  const offered = scope && !papers.options.some(({ value }) => value === scope.value) ? [scope, ...papers.options] : papers.options;

  const focus = (line: ReceptionLine) => setTimeout(() => inputs.current.get(line.id)?.focus());
  const edit = (id: string, change: Partial<ReceptionLine>) => {
    write.edited();
    setLines((now) => now.map((line) => (line.id === id ? { ...line, ...change } : line)));
  };
  // 扫码枪扫完一个会自己按回车：落到下一行接着扫，光标已经在的空行就用它。
  const next = (id: string) => {
    const at = lines.findIndex((line) => line.id === id);
    if (!lines[at].mark.trim()) return;
    const following = lines[at + 1];
    if (following) return focus(following);
    const line = newLine();
    setLines([...lines, line]);
    focus(line);
  };
  const paste = (event: ClipboardEvent<HTMLInputElement>, id: string) => {
    const marks = marksOf(event.clipboardData.getData('text'));
    if (marks.length < 2) return;
    event.preventDefault();
    write.edited();
    const have = new Set(lines.filter((line) => line.id !== id).map((line) => line.mark.trim()));
    const added = marks.filter((mark) => !have.has(mark)).map((mark) => newLine(mark));
    const at = lines.findIndex((line) => line.id === id);
    const kept = lines[at].mark.trim() ? [lines[at]] : [];
    setLines([...lines.slice(0, at), ...kept, ...added, ...lines.slice(at + 1)]);
  };
  const remove = (id: string) => {
    write.edited();
    setLines((now) => (now.length === 1 ? [newLine()] : now.filter((line) => line.id !== id)));
  };

  return (
    <FormFrame
      icon={PackagePlus}
      title="收货登记"
      intro={filled.length > 1 ? `${filled.length} 件` : '照收货单，把收到的货登进来'}
      write={{ ...write, busy: write.busy, doing: write.doing || '正在登…' }}
      submit={claim === 'REFUSED' ? '登拒收' : claim === 'SCAN_ONLY' ? '记下扫过' : filled.length > 1 ? `收下这 ${filled.length} 件` : '收下'}
      onSubmit={() => void write.write(wrong, filled.map(jobOf))}
      onClose={sheet.onClose}
    >
      {lines === scanned ? (
        <Note good>记下扫过了，货还没有接进来。点验好了，在这里接着按「收下」。要晚点再点验的，把内部标签写在货上，到时候填同一个标签，才接得上这一次。</Note>
      ) : (
        <Results results={write.results} />
      )}
      <Slot label="哪个网点收的" must as="div" issue={shown('node')}>
        <span className="block" data-wrong={shown('node') ? '' : undefined}>
          <NodePick
            places={places}
            value={node}
            empty="选网点"
            label="哪个网点收的"
            onChange={(value) => {
              write.edited();
              setNode(value);
              setScope(null);
            }}
          />
        </span>
      </Slot>
      <Slot label="收下没有" as="div">
        <Choice label="收下没有" options={claims} value={claim} onChange={(value) => (write.edited(), setClaim(value))} />
        {claim === 'SCAN_ONLY' ? <Hint>还没点验，货不算收进来；点验以后要用同一个内部标签再登「收下了」。</Hint> : null}
      </Slot>
      <Slot label="货上的号" must={claim !== 'REFUSED'} as="div">
        <ul className="space-y-2">
          {lines.map((line, index) => {
            const issue = write.tried ? issues.lines.get(line.id) : undefined;
            return (
              <li key={line.id}>
                <span className="flex items-center gap-2">
                  <input
                    ref={(element) => void (element ? inputs.current.set(line.id, element) : inputs.current.delete(line.id))}
                    aria-label={`第 ${index + 1} 件货上的号`}
                    className={inputClass + ' font-mono'}
                    placeholder={index ? '' : claim === 'REFUSED' ? '没有号的可以空着' : '扫条码，或者照面单录'}
                    value={line.mark}
                    readOnly={isLanded(line)}
                    data-wrong={issue ? '' : undefined}
                    onChange={(event) => edit(line.id, { mark: event.target.value })}
                    onPaste={(event) => paste(event, line.id)}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      next(line.id);
                    }}
                  />
                  {tagging ? <input aria-label={`第 ${index + 1} 件的内部标签`} className={inputClass + ' !w-56 shrink-0 font-mono'} placeholder="不填自动编" value={line.tag} readOnly={isLanded(line)} onChange={(event) => edit(line.id, { tag: event.target.value })} /> : null}
                  {isLanded(line) ? (
                    <span title="这一件登上了" className="shrink-0 p-1">
                      <Check role="img" aria-label={`第 ${index + 1} 件登上了`} className="h-3.5 w-3.5" style={{ color: 'var(--ds-status-success-fg)' }} />
                    </span>
                  ) : lines.length > 1 || line.mark || line.tag ? (
                    <button type="button" aria-label={`去掉第 ${index + 1} 件`} className="shrink-0 rounded p-1 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={() => remove(line.id)}>
                      <X aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </span>
                {issue ? <Wrong>{issue}</Wrong> : null}
              </li>
            );
          })}
        </ul>
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-idpxyz-text"
            onClick={() => {
              const line = newLine();
              setLines([...lines, line]);
              focus(line);
            }}
          >
            再加一件
          </Button>
          <label className="flex cursor-pointer items-center gap-1.5 type-body text-idpxyz-text">
            <input type="checkbox" checked={tagging} onChange={() => setTagging(!tagging)} />
            自己填内部标签
          </label>
        </span>
        <Hint>一件一行，扫完自动到下一行；也可以一次贴一串号。</Hint>
      </Slot>
      {claim === 'REFUSED' ? <Line label="为什么拒收" value={refusal} placeholder="如：外箱破了，里面的东西露出来了" issue={shown('refusal')} onChange={(value) => (write.edited(), setRefusal(value))} /> : null}
      <Slot label="谁送来的" must issue={shown('deliveredBy')}>
        <input className={inputClass} list={partyList} placeholder="如：客户自己送，或者送货单位的名称" value={deliveredBy} data-wrong={shown('deliveredBy') ? '' : undefined} onChange={(event) => (write.edited(), setDeliveredBy(event.target.value))} />
        <datalist id={partyList}>
          {[...new Set(parties.values())].map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </Slot>
      <Line label="收货单号" value={slip} placeholder="纸质收货单或者送货单上的编号" issue={shown('slip')} hint="以后对不上时，照它翻纸质单子。" onChange={(value) => (write.edited(), setSlip(value))} />
      {node ? (
        <Slot label="照哪张单据送来的" as="div">
          <SearchableSelect options={offered} value={scope?.value ?? ''} ariaLabel="照哪张单据送来的" emptyLabel="没有单据" onChange={(value) => (write.edited(), setScope(offered.find((option) => option.value === value) ?? null))} />
          <Hint>{papers.failed ? '送货单和预报没有读到，先空着也能收。' : `货上只有客户自己编的号时，选了送货单或预报才认得出是谁的。${papers.cut ? `单据太多，送货单和预报各只列了 ${listMost} 张。` : ''}`}</Hint>
        </Slot>
      ) : null}
      <MomentField label="什么时候收的" value={moment} issue={write.tried ? late : undefined} onChange={(value) => (write.edited(), setMoment(value))} />
      {write.results.some((result) => result.over) ? <Note>有几件已经有了定论，再按也不会变；去掉那几行，或者关掉。</Note> : null}
    </FormFrame>
  );
}

/** 这个网点上能拿来认货的单据：没撤回的预报，和还在收的送货单。 */
function useScopePapers(node: string, names: NodeOpsNames): { options: PickerOption[]; failed: boolean; cut: boolean } {
  const parties = usePartyNames();
  const { answer } = useAnswer(['operations', 'scope-papers', node], async () => {
    const [notes, advices] = await Promise.all([
      listDeliveryHandoverNotes({ selectors: { node }, filters: { closed: ['false'] }, pageSize: listMost }),
      listDeliveryPreAdvices({ selectors: { node }, filters: { withdrawn: ['false'] }, pageSize: listMost }),
    ]);
    if (notes.kind !== 'outcome') return notes;
    if (advices.kind !== 'outcome') return advices;
    return { ...notes, body: { notes: notes.body.handoverNotes, advices: advices.body.preAdvices, cut: !!notes.body.page.next || !!advices.body.page.next } };
  }, { enabled: !!node });
  return useMemo(() => {
    if (answer?.kind !== 'outcome') return { options: [], failed: answer !== null, cut: false };
    const { notes, advices, cut } = answer.body;
    return {
      failed: false,
      cut,
      options: [
        ...notes.map((note) => ({ value: `DELIVERY_HANDOVER_NOTE|${note.noteId}`, label: ['送货单', note.documentNumber ?? note.noteId, parties.get(note.deliveringParty) ?? note.deliveringParty, `${formatInstant(note.openedAt)} 开的`].join(' · ') })),
        ...advices.map((advice) => ({ value: `DELIVERY_PRE_ADVICE|${advice.preAdviceId}`, label: ['预报', advice.documentNumber ?? advice.preAdviceId, names.customer(advice.customerAccount), `预计 ${formatInstant(advice.expectedArrivalAt)} 到`].join(' · ') })),
      ],
    };
  }, [answer, parties, names]);
}
