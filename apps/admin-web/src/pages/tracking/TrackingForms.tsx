import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ListPlus, MapPinned, Plus, Rss, Scale, TimerReset, Trash2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { labelFor } from '../../vocabulary/status';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { Choice, FormFrame, SpanField, useZoneOptions } from '../network/network-fields';
import { goodsNumberReaders } from '../operations/handover-goods';
import { windowOf } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { MomentField, momentIssue, ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Line, Note, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useBoundTenant } from '../use-operator-binding';
import type { ETAPredictionRecord } from '../visibility/eta-predictions';
import { confidences, confidenceWords, statuses } from '../visibility/tracking-rules';
import {
  connectors,
  type EndpointDraft,
  endpointDraftOf,
  endpointIssues,
  endpointJob,
  entriesJob,
  type EntryDraft,
  entryIssues,
  entryLimit,
  type EntryLine,
  entryWrong,
  type EtaDraft,
  etaIssues,
  etaJob,
  linesWith,
  parcelsOnly,
  type RuleDraft,
  ruleDraftOf,
  ruleIssues,
  ruleJob,
  shifts,
  type StartDraft,
  startJob,
  startWays,
  undecided,
  unsureNumber,
  unsureTime,
} from './tracking-draft';
import { linesFrom } from './tracking-paste';
import type { CarrierTraceRecord, TrackingSourceRecord } from './tracking-registers';
import { loadTraces } from './TrackingSheets';
import { anchors, etaSources, etaSourceWord, meanings, ownEventOf, reporterOf, ruleText, startWord, waiting } from './tracking-words';
import { useEtas } from './use-parcel-tracking';

// 物流动态页的几张表单：定从何时起算、录承运商轨迹、登预计到达、登一家来源的规则与接口。

type OwnForm = SheetForm & { names: TransportNames };
/** 一条条的只要在这一屏里分得开，不送出去。 */
let serial = 0;
const newId = () => `line-${(serial += 1)}`;
const useGoodsName = (parcel: string) => {
  const { documentNumber } = useParcelNumbers(parcel ? [parcel] : [])(parcel);
  return documentNumber ?? parcelNoOf(parcel);
};

// ── 定从何时起算 ──

/** 一件货还没定的几条一次列出来，各选各的；已经定过的收在下面，要改才翻开。 */
export function StartForm({ parcel, fact, names, ...sheet }: OwnForm & { parcel: string; /** 从这一条点进来的：定过的也先摆出来。 */ fact?: string }) {
  const { body, failed, retry } = useOnce(() => loadTraces(parcel));
  const [lines, setLines] = useState<Readonly<Record<string, StartDraft>>>({});
  const chosen = Object.entries(lines).filter(([, { way }]) => way);
  const write = useShipmentWrite({ unsaved: chosen.length > 0, unit: '条', domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const name = useGoodsName(parcel);
  const issueOf = ({ way, at }: StartDraft) => (way !== 'other' ? undefined : at ? momentIssue(at, Date.now()) : '填从哪一刻起算');
  const put = (key: string, next: Partial<StartDraft>) => {
    write.edited();
    setLines((now) => ({ ...now, [key]: { ...undecided, ...now[key], ...next } }));
  };
  const open = (body ?? []).filter((trace) => waiting(trace) || trace.fact === fact).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const settled = (body ?? []).filter((trace) => !open.includes(trace));
  const row = (trace: CarrierTraceRecord) => {
    const draft = lines[trace.fact] ?? undecided;
    const issue = write.tried ? issueOf(draft) : undefined;
    const label = `${trace.status}，从何时起算`;
    return (
      <li key={trace.fact} className="space-y-2 rounded-lg border border-idpxyz-border px-3 py-2.5">
        <p className="break-words type-body text-idpxyz-textBright">{trace.status}</p>
        <p className="type-caption leading-5 text-idpxyz-breadcrumb">{`${reporterOf(trace, names.who)}说的时间 ${formatInstant(trace.occurredAt)}${trace.effectiveAt ? ` · 现在从 ${formatInstant(trace.effectiveAt)} 起算，${startWord(trace)}` : ''}`}</p>
        <Choice label={label} options={startWays} value={draft.way} onChange={(way) => put(trace.fact, { way: way === draft.way ? '' : way })} />
        {draft.way === 'other' ? <MomentField label="从哪一刻起算" must value={draft.at} issue={issue} onChange={(at) => put(trace.fact, { at })} /> : null}
      </li>
    );
  };
  const none = write.tried && !chosen.length;
  return (
    <FormFrame
      icon={TimerReset}
      title="定从何时起算"
      intro={name}
      write={{ ...write, doing: write.doing || '正在定…' }}
      submit={body && !body.length ? null : '定下来'}
      onSubmit={() =>
        void write.write(
          !chosen.length || chosen.some(([, draft]) => issueOf(draft)),
          (body ?? []).filter((trace) => lines[trace.fact]?.way).map((trace) => startJob(trace, lines[trace.fact])),
        )
      }
      onClose={sheet.onClose}
    >
      {failed ? <ReadAgain what="这件货的承运商轨迹" retry={retry} /> : !body ? <p className="type-body text-idpxyz-breadcrumb">正在读…</p> : null}
      {open.length ? (
        <>
          <p className="type-body text-idpxyz-text">承运商说的时间，有的是事情发生的时间，有的是它系统记下来的时间。看着单子一条条定，拿不准的先空着。</p>
          <ul aria-label="等定的几条" className="space-y-3" data-wrong={none ? '' : undefined}>
            {open.map(row)}
          </ul>
          {none ? <Wrong>至少定一条</Wrong> : null}
        </>
      ) : body ? (
        <p className="type-body text-idpxyz-breadcrumb">{body.length ? '这件货的都定好了。要改的在下面翻开。' : '这件货没有承运商轨迹。'}</p>
      ) : null}
      {settled.length ? (
        <details>
          <summary className="cursor-pointer type-body text-idpxyz-text">{`改已经定过的（${settled.length} 条）`}</summary>
          <ul aria-label="定过的几条" className="mt-3 space-y-3">
            {settled.map(row)}
          </ul>
        </details>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 录承运商轨迹 ──

const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" aria-label={label} title={label} className="shrink-0 rounded p-1.5 text-idpxyz-breadcrumb hover:bg-idpxyz-hover" onClick={onClick}>
    <Trash2 aria-hidden className="h-3.5 w-3.5" />
  </button>
);
/** 来源可以挑登过的，也可以新写一个。 */
function SourceField({ value, known, issue, onChange }: { value: string; known: readonly string[]; issue?: string; onChange: (value: string) => void }) {
  const list = useId();
  return (
    <Slot label="轨迹来源" must issue={issue}>
      <input className={inputClass + ' font-mono'} list={list} placeholder="给这一家起一个固定的编号，以后都用它" value={value} data-wrong={issue ? '' : undefined} onChange={(event) => onChange(event.target.value)} />
      <datalist id={list}>
        {known.map((each) => (
          <option key={each} value={each} />
        ))}
      </datalist>
      <Hint>从何时起算的规则按来源登；同一家每次写得一样，才接得上</Hint>
    </Slot>
  );
}
/** 从表格复制几行贴进来，自己拆成一条条。 */
function PasteLines({ credential, onLines }: { credential: string; onLines: (lines: EntryLine[]) => void }) {
  const [text, setText] = useState('');
  const [zone, setZone] = useState(currentDisplayTimeZone);
  const zones = useZoneOptions();
  const take = (typed: string) => {
    const lines = linesFrom(typed, zone, newId, credential);
    if (!lines.length) return;
    onLines(lines);
    setText('');
  };
  return (
    <details>
      <summary className="cursor-pointer type-body text-idpxyz-text">从表格里贴几行</summary>
      <div className="mt-3 space-y-3">
        <Slot label="单子上的时间是哪里的钟点" as="div">
          <SearchableSelect options={zones} value={zone} ariaLabel="单子上的时间是哪里的钟点" emptyLabel="选时区" onChange={(next) => setZone(next || currentDisplayTimeZone())} />
          <Hint>先选好再贴；单子上自己写着时区的，照它写的</Hint>
        </Slot>
        <Slot label="贴在这里" as="div">
          <textarea
            rows={3}
            aria-label="贴在这里"
            className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'}
            placeholder="单号、时间、承运商的说法，一行一条"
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
              拆成一条条
            </Button>
          ) : null}
        </Slot>
      </div>
    </details>
  );
}
export interface EntrySeed {
  parcel?: string;
  credential?: string;
  source?: string;
  /** 更正哪一条；只能更正人工录入的。 */
  correct?: CarrierTraceRecord;
}
export function EntryForm({ seed, sources, names: _names, ...sheet }: OwnForm & { seed: EntrySeed; sources: readonly string[] }) {
  const { correct } = seed;
  const [draft, setDraft] = useState<EntryDraft>(() =>
    correct
      ? { source: correct.source, original: '', correctionOf: ownEventOf(correct), lines: [{ key: newId(), credential: correct.credential, at: correct.occurredAt, status: correct.status }] }
      : { source: seed.source ?? (sources.length === 1 ? sources[0] : ''), original: '', lines: [{ key: newId(), credential: seed.credential ?? '', at: '', status: '' }] },
  );
  const touched = useRef(false);
  const write = useShipmentWrite({ unsaved: touched.current, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const name = useGoodsName(seed.parcel ?? '');
  const put = (next: Partial<EntryDraft>) => {
    write.edited();
    touched.current = true;
    setDraft((now) => ({ ...now, ...next }));
  };
  const putLine = (key: string, next: Partial<EntryLine>) => put({ lines: draft.lines.map((line) => (line.key === key ? { ...line, ...next, why: undefined } : line)) });
  const issues = entryIssues(draft, (at) => momentIssue(at, Date.now()));
  const same = correct && draft.lines.every((line) => line.at === correct.occurredAt && line.status.trim() === correct.status);
  const shown = write.tried ? issues : null;
  const last = draft.lines[draft.lines.length - 1]?.credential ?? '';
  return (
    <FormFrame
      icon={ListPlus}
      title={correct ? '更正这一条' : '录承运商轨迹'}
      intro={correct || seed.parcel ? name : '照承运商给的单子录'}
      write={{ ...write, doing: write.doing || '正在录…' }}
      submit={correct ? '换成这一条' : draft.lines.length > 1 ? `录 ${draft.lines.length} 条` : '录进去'}
      onSubmit={() => void write.write(entryWrong(issues) || !!same, [entriesJob(draft, (left) => setDraft((now) => (left.length ? { ...now, lines: left } : now)))])}
      onClose={sheet.onClose}
    >
      {correct ? (
        <p className="type-body text-idpxyz-text">
          承运商单号 <span className="font-mono">{correct.credential}</span>，来源 <span className="font-mono">{correct.source}</span>。原来那一条留着底，物流动态照新的说。
        </p>
      ) : (
        <SourceField value={draft.source} known={sources} issue={shown?.fields.source} onChange={(source) => put({ source })} />
      )}
      <Line label="凭的是哪份单子" value={draft.original} placeholder="邮件、截图或对账表的编号" issue={shown?.fields.original} onChange={(original) => put({ original })} />
      {correct ? null : <PasteLines credential={last} onLines={(added) => put({ lines: linesWith(draft.lines, added) })} />}
      <ol aria-label="录哪几条" className="space-y-3">
        {draft.lines.map((line, index) => {
          const wrong = shown?.lines.get(line.key);
          return (
            <li key={line.key} className="space-y-3 rounded-lg border border-idpxyz-border px-3 py-2.5">
              {draft.lines.length > 1 ? (
                <span className="flex items-center justify-between gap-2 type-body text-idpxyz-breadcrumb">
                  第 {index + 1} 条
                  <Remove label={`去掉第 ${index + 1} 条`} onClick={() => put({ lines: draft.lines.filter((each) => each.key !== line.key) })} />
                </span>
              ) : null}
              {correct ? null : (
                <Slot label="承运商单号" must issue={wrong?.credential ?? unsureNumber(line)}>
                  <input className={inputClass + ' font-mono'} value={line.credential} data-wrong={wrong?.credential ? '' : undefined} onChange={(event) => putLine(line.key, { credential: event.target.value })} />
                </Slot>
              )}
              <MomentField label="承运商说的时间" value={line.at} must={!!correct} issue={wrong?.at ?? unsureTime(line)} hint={correct ? undefined : '单子上没写就空着：只留个底，不进物流动态'} onChange={(at) => putLine(line.key, { at, raw: undefined })} />
              <Line label="承运商怎么说" value={line.status} placeholder="照抄，不用翻译" issue={wrong?.status} onChange={(status) => putLine(line.key, { status })} />
              {line.why ? <Wrong>{line.why}</Wrong> : null}
            </li>
          );
        })}
      </ol>
      {write.tried && same ? <Wrong>和原来一样，没有改</Wrong> : null}
      {shown?.count ? (
        <span data-wrong="">
          <Wrong>{shown.count}</Wrong>
        </span>
      ) : null}
      {correct || draft.lines.length >= entryLimit ? null : (
        <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={() => put({ lines: [...draft.lines, { key: newId(), credential: last, at: '', status: '' }] })}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          再加一条
        </Button>
      )}
    </FormFrame>
  );
}

// ── 登预计到达 ──

const steps = statuses.map((value) => ({ value, label: labelFor(value) }));
const sureness = confidences.map((value) => ({ value, label: confidenceWords(value) }));
export interface EtaSeed {
  parcel?: string;
  /** 换掉哪一条：到哪一步、谁说的都照它。 */
  eta?: ETAPredictionRecord;
}
export function EtaForm({ seed: { parcel = '', eta }, names: _names, ...sheet }: OwnForm & { seed: EtaSeed }) {
  const [draft, setDraft] = useState<EtaDraft>(() => ({ parcel, numbers: '', milestone: eta?.milestone ?? 'DELIVERED', source: eta?.source ?? '', from: '', to: '', confidence: eta?.confidence ?? '', original: '' }));
  const touched = useRef(false);
  const write = useShipmentWrite({ unsaved: touched.current, domain: 'visibility', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const name = useGoodsName(parcel);
  const own = useEtas(parcel ? [parcel] : []).of?.get(parcel) ?? [];
  const before = own.find((each) => each.milestone === draft.milestone && each.source === draft.source);
  const put = (next: Partial<EtaDraft>) => {
    write.edited();
    touched.current = true;
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = etaIssues(draft);
  const shown = write.tried ? issues : {};
  return (
    <FormFrame icon={MapPinned} title={eta ? '重新登预计到达' : '登预计到达'} intro={parcel ? name : '几件一样的，一次登完'} write={{ ...write, doing: write.doing || '正在登…' }} submit="登上去" onSubmit={() => void write.write(Object.keys(issues).length > 0, [etaJob(draft, parcelsOnly(goodsNumberReaders))])} onClose={sheet.onClose}>
      {parcel ? null : (
        <Slot label="哪几件货" must issue={shown.numbers}>
          <textarea rows={3} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'} placeholder="运单号、包裹号或客户件号，一行一个" value={draft.numbers} data-wrong={shown.numbers ? '' : undefined} onChange={(event) => put({ numbers: event.target.value })} />
        </Slot>
      )}
      <Slot label="谁说的" must as="div" issue={shown.source}>
        <Choice label="谁说的" options={etaSources} value={draft.source} wrong={!!shown.source} onChange={(source) => put({ source })} />
        <Hint>两种各记各的，不会互相换掉</Hint>
      </Slot>
      <Slot label="预计到哪一步" must as="div" issue={shown.milestone}>
        <span className="block" data-wrong={shown.milestone ? '' : undefined}>
          <SearchableSelect options={steps} value={draft.milestone} ariaLabel="预计到哪一步" emptyLabel="选一步" onChange={(milestone) => put({ milestone })} />
        </span>
      </Slot>
      {before ? <Note>{`${etaSourceWord(before.source)}，现在登着 ${windowOf(before.rangeFrom, before.rangeTo)} ${labelFor(before.milestone)}。登上去就换成新的，原来的留着底。`}</Note> : null}
      <MomentField label="最早几时到" must value={draft.from} issue={shown.from} hint="只说了一个时间的，前后各放宽一点" onChange={(from) => put({ from })} />
      <MomentField label="最晚几时到" must value={draft.to} issue={shown.to} hint="过了还没到，表里会提出来" onChange={(to) => put({ to })} />
      <Slot label="有多大把握" must as="div" issue={shown.confidence}>
        <span className="block" data-wrong={shown.confidence ? '' : undefined}>
          <SearchableSelect options={sureness} value={draft.confidence} ariaLabel="有多大把握" emptyLabel="选一样" onChange={(confidence) => put({ confidence })} />
        </span>
      </Slot>
      <Line label="凭的是什么" value={draft.original} placeholder="承运商的邮件、通话记录或估算单的编号" issue={shown.original} hint="登了以后客户看不看得到，照展示规则来" onChange={(original) => put({ original })} />
    </FormFrame>
  );
}

// ── 轨迹来源 ──

/** 来源那一格：从一家点进来的不能改，新登的自己写。 */
const SourceOr = ({ fixed, children }: { fixed?: string; children: ReactNode }) => (fixed ? null : <>{children}</>);
export function RuleForm({ row, sources, names: _names, ...sheet }: OwnForm & { row?: TrackingSourceRecord; sources: readonly TrackingSourceRecord[] }) {
  const [draft, setDraft] = useState<RuleDraft>(() => ruleDraftOf(row?.source ?? '', row?.rule));
  const touched = useRef(false);
  const write = useShipmentWrite({ unsaved: touched.current, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  // 新登时写的是一家已经有规则的：就是改它。
  const current = row?.rule ?? sources.find((each) => each.source === draft.source.trim())?.rule;
  const put = (next: Partial<RuleDraft>) => {
    write.edited();
    touched.current = true;
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = ruleIssues(draft, current);
  const shown = write.tried ? issues : {};
  const pending = row?.pending ?? 0;
  return (
    <FormFrame icon={Scale} title={row?.rule ? '改起算规则' : '登起算规则'} intro={row?.source ?? '说清这一家给的时间怎么算'} write={write} submit={current ? '换成新的' : '登上去'} onSubmit={() => void write.write(Object.keys(issues).length > 0, [ruleJob(draft)])} onClose={sheet.onClose}>
      <SourceOr fixed={row?.source}>
        <SourceField value={draft.source} known={sources.map(({ source }) => source)} issue={shown.source} onChange={(source) => put({ source })} />
      </SourceOr>
      {current ? <Note>{`现在是 ${current.version}：${ruleText(current)}。换了以后，原来照它定的不变。`}</Note> : null}
      <Slot label="它给的是什么时间" must as="div" issue={shown.meaning}>
        <Choice label="它给的是什么时间" options={meanings} value={draft.meaning as (typeof meanings)[number]['value'] | ''} wrong={!!shown.meaning} onChange={(meaning) => put({ meaning })} />
        <Hint>问承运商，或者拿几张单子和它系统里的对一对</Hint>
      </Slot>
      <Slot label="从哪一刻起算" must as="div" issue={shown.anchor}>
        <Choice label="从哪一刻起算" options={anchors} value={draft.anchor as (typeof anchors)[number]['value'] | ''} wrong={!!shown.anchor} onChange={(anchor) => put({ anchor })} />
      </Slot>
      <Slot label="要不要挪" must as="div" issue={shown.shift}>
        <Choice label="要不要挪" options={shifts} value={draft.shift} wrong={!!shown.shift} onChange={(shift) => put({ shift })} />
        <Hint>它总是晚报、早报差不多一样久的，才挪</Hint>
      </Slot>
      {draft.shift && draft.shift !== 'none' ? <SpanField label="挪多久" must value={draft.span} issue={shown.span} onChange={(span) => put({ span })} /> : null}
      <Line label="版本号" value={draft.version} issue={shown.version} hint="接着原来的往下排，也可以自己起" onChange={(version) => put({ version })} />
      <p className="type-body text-idpxyz-text">{`登了以后，新收到的照它定，不用一条条来。${pending ? `现在等着的 ${pending} 条不会自己定，还是要一条条定。` : ''}`}</p>
    </FormFrame>
  );
}
export function EndpointForm({ row, sources, names, ...sheet }: OwnForm & { row?: TrackingSourceRecord; sources: readonly TrackingSourceRecord[] }) {
  const tenant = useBoundTenant();
  const [draft, setDraft] = useState<EndpointDraft>(() => endpointDraftOf(row?.source ?? '', tenant, row?.endpoint));
  const touched = useRef(false);
  const write = useShipmentWrite({ unsaved: touched.current, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const kinds = useMemo(() => [...connectors, ...(row?.endpoint && !connectors.some(({ value }) => value === row.endpoint?.kind) ? [{ value: row.endpoint.kind, label: row.endpoint.kind }] : [])], [row]);
  const put = (next: Partial<EndpointDraft>) => {
    write.edited();
    touched.current = true;
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = endpointIssues(draft, tenant);
  const shown = write.tried ? issues : {};
  return (
    <FormFrame icon={Rss} title={row?.endpoint ? '改承运商接口' : '接承运商接口'} intro={row?.source ?? '接上以后，系统自己去问轨迹'} write={write} submit={row?.endpoint ? '换成新的' : '接上'} onSubmit={() => void write.write(Object.keys(issues).length > 0, [endpointJob(draft)])} onClose={sheet.onClose}>
      <SourceOr fixed={row?.source}>
        <SourceField value={draft.source} known={sources.map(({ source }) => source)} issue={shown.source} onChange={(source) => put({ source })} />
      </SourceOr>
      <Slot label="接哪一家" must as="div" issue={shown.kind}>
        <span className="block" data-wrong={shown.kind ? '' : undefined}>
          <SearchableSelect options={kinds} value={draft.kind} ariaLabel="接哪一家" emptyLabel="选一家" onChange={(kind) => put({ kind })} />
        </span>
        <Hint>现在能接的只有 USPS；别家的照单子录</Hint>
      </Slot>
      <Slot label="替哪家承运商的单号去问" must as="div" issue={shown.assigner}>
        <span className="block" data-wrong={shown.assigner ? '' : undefined}>
          <SearchableSelect options={names.carriers} value={draft.assigner} ariaLabel="替哪家承运商的单号去问" emptyLabel="选一家" onChange={(assigner) => put({ assigner })} />
        </span>
        <Hint>面单是跟它出的，单号就是它的</Hint>
      </Slot>
      <Line label="接口地址" value={draft.endpoint} placeholder="https://" issue={shown.endpoint} onChange={(endpoint) => put({ endpoint })} />
      <Line label="凭据变量名" value={draft.credentialVar} issue={shown.credentialVar} hint="这里只写名字；口令由部署的人配在服务器上" onChange={(credentialVar) => put({ credentialVar })} />
      <SpanField label="一个单号隔多久问一次" must value={draft.every} issue={shown.every} onChange={(every) => put({ every })} />
      <SpanField label="一个单号问到什么时候为止" must value={draft.window} issue={shown.window} hint="从单号生效那天算起，过了就不问了" onChange={(window) => put({ window })} />
      <Line label="一次最多问几个单号" value={draft.batch} issue={shown.batch} onChange={(batch) => put({ batch })} />
      <Line label="一次最多等几秒" value={draft.timeout} issue={shown.timeout} hint="60 秒以内" onChange={(timeout) => put({ timeout })} />
    </FormFrame>
  );
}
