import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ClipboardCheck, Eye, Grid2x2, List, Milestone, Radio, Siren, Undo2 } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { labelFor } from '../../vocabulary/status';
import { useTabViewState } from '../../templates/workspace-view-state';
import { BookRegister } from '../customs/BookRegister';
import { Choice } from '../network/network-fields';
import { linkClass } from '../party/party-workspace-parts';
import type { SupplyMenuEntry } from '../party/SupplyMenu';
import { unanswered } from '../party/publication-run';
import { Hint, Slot } from '../party/PublicationRun';
import type { WorkspaceView } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { useMayWriteRegistry } from '../use-operator-grants';
import { registerVisibilityCatalogue } from './catalogue-api';
import { visibilityAnswersDomain } from './claim-api';
import { queued, refusal, spanText, standingOf } from './rule-draft';
import { trackingLists } from './rule-lists';
import { registerVersion } from './rule-register';
import { RuleForm } from './RuleForm';
import { RuleJsonPanel } from './RuleJsonPanel';
import { CellButton, RuleStage, useStage, type StageTree } from './RuleStage';
import {
  confidences,
  confidenceWords,
  factRowKey,
  factWords,
  handlingKey,
  handlingParts,
  handlingWords,
  isSelfReported,
  looseOf,
  mappingEntries,
  mappingOf,
  outcomes,
  outcomeWords,
  sameHandling,
  selfReported,
  signalKey,
  signalRows,
  signalWords,
  sourceWords,
  statuses,
  statusKey,
  statusRows,
  teamless,
  teamsOf,
  triageEntries,
  triageOf,
  unsorted,
  usualPlaces,
  type Handling,
  type SelfReported,
  type SignalRow,
  type StatusRow,
} from './tracking-rules';
import { FactSheet, SignalSheet, StatusSheet } from './TrackingSheets';
import { readRules } from './read-rules';
import { useTrackingBooks } from './use-rule-books';
import { useRuleEdits } from './use-rule-edits';

type TrackingView = 'facts' | 'signals' | 'list';
const views: readonly WorkspaceView<TrackingView>[] = [
  { id: 'facts', label: '物流状态', icon: Milestone, title: '各环节报上来的动态，归成客户看到的哪个状态' },
  { id: 'signals', label: '异常处理', icon: Grid2x2, title: '出了哪种异常、有多大把握，自动立案还是交给人看' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一条，一册一册翻' },
];
const bookNames = { mapping: '状态归类', triage: '异常处理' } as const;
const listKinds = ['MILESTONE_MAPPING', 'TRIAGE_RULE', 'CONFLICT_SIGNAL_RULE', 'DEPARTURE_GATE_SIGNAL_RULE'] as const;
const same = (one: string, other: string) => one === other;
const quiet = 'text-idpxyz-breadcrumb';
const warn = 'text-[color:var(--ds-status-warning-fg)]';
type AnyRow = StatusRow | SignalRow;

/** 追踪规则：报上来的动态归成客户看到的哪个状态，出了异常自动立案还是交给人看。拖一下、点一格就改，改完一起登。 */
export function TrackingJudgmentRulesPage() {
  const { addToast } = useToast();
  const mayWrite = useMayWriteRegistry();
  const { data, now, books, customs } = useTrackingBooks();
  const stage = useStage<TrackingView>('tracking', views);
  const { view, start } = stage;
  const [listId, setListId] = useTabViewState<(typeof listKinds)[number]>('tracking.register.book', 'MILESTONE_MAPPING');
  const [focus, setFocus] = useState<string | undefined>();

  const mapped = useMemo(() => standingOf(books?.mappings ?? [], now), [books, now]);
  const triaged = useMemo(() => standingOf(books?.triage ?? [], now), [books, now]);
  const mappingHeld = useMemo(() => mappingOf(mapped.latest), [mapped.latest]);
  const triageHeld = useMemo(() => triageOf(triaged.latest), [triaged.latest]);
  const facting = useRuleEdits('tracking.fact.edits', books && { version: mapped.latest?.version, held: mappingHeld, versions: books.mappings }, same);
  const casing = useRuleEdits('tracking.case.edits', books && { version: triaged.latest?.version, held: triageHeld, versions: books.triage }, sameHandling);
  const { held: mapping, now: mappingNow, edits: factEdits, changes: factChanges } = facting;
  const { held: triage, now: triageNow, changes: caseChanges } = casing;
  /** 旧后端不给「交给哪个团队」：照着改会把团队改没，只能重写一遍。 */
  const teamKnown = teamless(triage).length === 0;
  const ruleOf = (signal: SelfReported) => (signal === 'SOURCE_FACT_CONFLICT' ? books?.conflict[0] : books?.departure[0]);

  // ── 改 ──
  const place = (fact: string, status: string) => {
    facting.put([[fact, status || null]]);
    // 拖过去的跟着落到新的那一组，展开着给人看见。
    stage.setTurned((before) => new Set([...before].filter((key) => key !== statusKey(status))));
    stage.setCurrent(factRowKey(fact));
  };
  const handle = (changes: readonly (readonly [string, Handling | null])[]) => casing.put(changes);
  const choose = (signal: string, all: readonly string[], outcome: string) => {
    const team = teamsOf(triageNow)[0];
    handle(all.map((confidence) => [handlingKey(signal, confidence), { outcome, ...(outcome === 'AUTO_ESTABLISH' && team ? { team } : {}) }]));
    if (outcome !== 'AUTO_ESTABLISH' || team) return;
    // 头一回用自动立案，还没有团队可沿用：打开右栏，光标直接落到那一格。
    setFocus(all[0]);
    stage.open(signalKey(signal));
  };

  // ── 左边 ──
  const facts = useMemo(() => (books && view === 'facts' ? statusRows(mapping, factEdits, { phrase: stage.phrase, task: stage.task === 'fact' ? 'fact' : '', customs }, stage.turned) : []), [books, view, mapping, factEdits, stage.phrase, stage.task, customs, stage.turned]);
  const cases = useMemo(() => (books && view === 'signals' ? signalRows(triageNow, stage.phrase).filter((row) => stage.task !== 'report' || (isSelfReported(row.signal) && !ruleOf(row.signal))) : []), [books, view, triageNow, stage.phrase, stage.task]);
  const placeEntries = (fact: string, status: string): SupplyMenuEntry[] => [
    ...[...new Set<string>([...statuses, ...mappingNow.values()])].filter((each) => each !== status).map((each) => ({ icon: Milestone, label: `归到「${labelFor(each)}」`, run: () => place(fact, each) })),
    ...(status ? (['separator', { icon: Undo2, label: '不归类', run: () => place(fact, '') }] as const) : []),
  ];
  const outcomeEntries = (signal: string, all: readonly string[], now?: string): SupplyMenuEntry[] => outcomes.filter((outcome) => outcome !== now).map((outcome) => ({ icon: ClipboardCheck, label: outcomeWords[outcome], run: () => choose(signal, all, outcome) }));
  const reportStep = (signal: string): NextStep | null => (mayWrite && isSelfReported(signal) && books && !ruleOf(signal) ? { label: '开始自动报', title: '系统发现了就自己报成一条异常', run: () => start(`report ${signal}`) } : null);

  const factTree: StageTree<StatusRow> = {
    label: '动态归成哪个状态',
    heading: '物流状态',
    rows: facts,
    columns: (width) => [{ key: 'what', header: '哪个环节报的', width: Math.max(200, Math.floor((width - 104) * 0.58)) }],
    nameWidth: 260,
    endWidth: 104,
    look: (row) =>
      row.kind === 'status'
        ? {
            kind: 'group',
            selectable: true,
            spaced: true,
            folds: row.open !== undefined,
            name: <b className="block truncate font-semibold text-idpxyz-textBright">{row.status ? labelFor(row.status) : '没归类'}</b>,
            words: <span className={'block truncate type-body ' + quiet}>{row.status ? (row.count ? `${row.count} 种动态归到这里` : '还没有动态归到这里') : `${row.count} 种动态，报上来也不改状态`}</span>,
            next: null,
          }
        : {
            kind: 'agreement',
            selectable: true,
            name: (
              <span className="flex min-w-0 items-center gap-2">
                <Radio aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
                <span className="block truncate text-idpxyz-textBright">{factWords(row.fact)}</span>
              </span>
            ),
            words: (
              <span className="block truncate type-body text-idpxyz-text">
                {sourceWords(row.fact)}
                {row.was === undefined ? null : <span className="ml-3 text-[color:var(--ds-status-info-fg)]">原来：{row.was ? labelFor(row.was) : '没归类'}</span>}
                {row.needed ? <span className={'ml-3 ' + warn}>没归类，货走到这一步客户看不出来</span> : null}
              </span>
            ),
            next: mayWrite && row.needed ? { label: '归类', title: '选归成哪个状态', run: () => (stage.setCurrent(row.key), stage.open(row.key)) } : null,
          },
    menuOf: (row) =>
      row.kind === 'status' ? [{ icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) }] : [{ icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) }, ...(mayWrite ? (['separator', ...placeEntries(row.fact, row.status)] as const) : [])],
    drag: mayWrite
      ? {
          hint: '放到一个状态上，就归成它',
          lift: (row) => (row.kind === 'fact' ? factWords(row.fact) : null),
          placeOf: (key) => {
            const row = facts.find((r) => r.key === key);
            return row ? statusKey(row.status) : null;
          },
          judge: (source, target) => {
            const fact = source.slice(factRowKey('').length);
            const status = target.slice(statusKey('').length);
            if ((mappingNow.get(fact) ?? '') === status) return null;
            return { text: status ? `归成「${labelFor(status)}」` : '不归类', run: () => place(fact, status) };
          },
        }
      : undefined,
  };
  const caseTree: StageTree<SignalRow> = {
    label: '异常怎么处理',
    heading: '哪种异常 · 有多大把握',
    rows: cases,
    columns: (width) => confidences.map((confidence) => ({ key: confidence, header: confidenceWords(confidence), width: Math.max(92, Math.min(150, Math.floor((width - 200 - 112 - 92) / 4))) })),
    nameWidth: 200,
    endWidth: 116,
    look: (row) => {
      const rule = isSelfReported(row.signal) ? ruleOf(row.signal) : undefined;
      return {
        kind: 'agreement',
        selectable: true,
        name: (
          <span className="block min-w-0">
            <span className="block truncate font-semibold text-idpxyz-textBright">{signalWords(row.signal)}</span>
            <span className={'block truncate type-caption leading-4 ' + (isSelfReported(row.signal) && !rule ? warn : quiet)}>{isSelfReported(row.signal) ? (rule ? `系统自己报，算「${confidenceWords(rule.confidence)}」` : '系统还没开始自己报') : '人登记'}</span>
          </span>
        ),
        cell: (confidence) => {
          const key = handlingKey(row.signal, confidence);
          const now = triageNow.get(key);
          const edited = !(now ? triage.has(key) && sameHandling(now, triage.get(key)!) : !triage.has(key));
          return (
            <CellButton
              label={`${signalWords(row.signal)}，${confidenceWords(confidence)}`}
              text={now ? (outcomeWords[now.outcome] ?? now.outcome) : '没定'}
              tone={now ? '' : quiet}
              edited={edited}
              title={`${handlingWords(now, teamKnown)}${now ? '' : triaged.now ? '，来了先由人看' : '，来了不会立案'}${edited ? `\n原来：${handlingWords(triage.get(key), teamKnown)}` : ''}`}
              onClick={mayWrite ? (at) => (stage.setCurrent(row.key), stage.menuAt(at, `${confidenceWords(confidence)}时怎么处理`, outcomeEntries(row.signal, [confidence], now?.outcome))) : undefined}
            />
          );
        },
        next: reportStep(row.signal),
      };
    },
    menuOf: (row) => {
      const step = reportStep(row.signal);
      return [
        { icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) },
        ...(step ? [{ icon: Siren, label: step.label, run: step.run }] : []),
        ...(mayWrite ? (['separator', ...outcomes.map((outcome) => ({ icon: ClipboardCheck, label: `四种把握都${outcome === 'MANUAL_REVIEW' ? '由人看' : outcomeWords[outcome]}`, run: () => choose(row.signal, confidences, outcome) }))] as const) : []),
      ];
    },
  };

  // ── 登 ──
  const landed = (said: string, note?: string) => {
    stage.settle();
    addToast(note ? { type: 'warning', title: '上一次就登上了', message: note } : { type: 'success', title: said });
    data.refresh();
  };
  const formShared = { onDirty: stage.onDirty, onClose: () => stage.leave(() => undefined) };
  const form = (): ReactNode => {
    const id = stage.form?.id ?? '';
    if (id === 'mapping')
      return (
        <RuleForm
          {...formShared}
          title="登记状态归类"
          intro={facting.version ? `照 ${facting.version} 改，别的都不动` : '头一版'}
          lines={factChanges.map((change) => ({
            key: change.key,
            label: `${factWords(change.key)}（${sourceWords(change.key)}）`,
            before: change.before ? labelFor(change.before) : '没归类',
            after: change.after ? labelFor(change.after) : '不归类',
            clash: facting.clashes.has(change.key),
            drop: () => facting.drop([change.key]),
          }))}
          dated={{ versions: books!.mappings, first: 'start' }}
          go={async (when) => (mappingNow.size ? facting.sending(() => registerVersion({ kind: 'MILESTONE_MAPPING', what: '状态归类', seen: facting.version, entries: mappingEntries(mappingNow), ...when, pressed: facting.pressed })) : { issue: '至少要归好一种动态' })}
          onDone={(note) => landed('状态归类登好了', note)}
        />
      );
    if (id === 'triage') {
      const bare = teamless(triageNow);
      return (
        <RuleForm
          {...formShared}
          title="登记异常处理"
          intro={casing.version ? `照 ${casing.version} 改，别的都不动` : '头一版'}
          lines={caseChanges.map((change) => {
            const [signal, confidence] = handlingParts(change.key);
            return {
              key: change.key,
              label: `${signalWords(signal)}，${confidenceWords(confidence)}`,
              before: handlingWords(change.before, teamKnown),
              after: handlingWords(change.after),
              clash: casing.clashes.has(change.key),
              drop: () => casing.drop([change.key]),
            };
          })}
          gaps={
            bare.length
              ? [
                  {
                    id: 'team',
                    label: '自动立案的交给哪个团队',
                    placeholder: '如 异常处理组',
                    known: teamsOf(triageNow),
                    count: bare.length,
                    fill: (team) => casing.put((all) => bare.filter((key) => all.get(key)?.outcome === 'AUTO_ESTABLISH').map((key) => [key, { outcome: 'AUTO_ESTABLISH', ...(team ? { team } : {}) }])),
                  },
                ]
              : []
          }
          dated={{ versions: books!.triage }}
          go={(when) => casing.sending(() => registerVersion({ kind: 'TRIAGE_RULE', what: '异常处理', seen: casing.version, entries: triageEntries(triageNow), ...when, pressed: casing.pressed }))}
          onDone={(note) => landed('异常处理登好了', note)}
        />
      );
    }
    const signal = id.replace(/^report /, '');
    return isSelfReported(signal) ? <ReportForm key={signal} signal={signal} {...formShared} onDone={() => landed(`「${signalWords(signal)}」开始自动报了`)} /> : null;
  };

  // ── 右栏 ──
  const close = () => stage.open(null);
  const sheet = (): ReactNode => {
    const { selected } = stage;
    if (!books || !selected || view === 'list') return null;
    const onPlace = mayWrite ? place : null;
    if (selected.startsWith(factRowKey(''))) {
      const fact = selected.slice(factRowKey('').length);
      const status = mappingNow.get(fact) ?? '';
      return <FactSheet fact={fact} status={status} was={factEdits.has(fact) ? (mapping.get(fact) ?? '') : undefined} needed={unsorted(mappingNow, customs).includes(fact)} versions={books.mappings} onPlace={onPlace && ((next) => onPlace(fact, next))} actions={[]} onClose={close} />;
    }
    if (selected.startsWith(signalKey(''))) {
      const signal = selected.slice(signalKey('').length);
      const step = reportStep(signal);
      return (
        <SignalSheet
          signal={signal}
          triage={triageNow}
          held={triage}
          teamKnown={teamKnown}
          inUse={!!triaged.now}
          rule={isSelfReported(signal) ? ruleOf(signal) : undefined}
          focus={focus}
          onHandle={mayWrite ? (confidence, next) => handle([[handlingKey(signal, confidence), next]]) : null}
          actions={step ? [{ label: step.label, title: step.title, main: true, run: step.run }] : []}
          onClose={close}
        />
      );
    }
    const status = selected.slice(statusKey('').length);
    const every = facts.length ? [...new Set([...facts.flatMap((row) => (row.kind === 'fact' ? [row.fact] : [])), ...mappingNow.keys()])] : [...mappingNow.keys()];
    return <StatusSheet status={status} facts={every.filter((fact) => (mappingNow.get(fact) ?? '') === status)} loose={looseOf(mappingNow)} onPlace={onPlace} onOpen={(fact) => stage.open(factRowKey(fact))} actions={[]} onClose={close} />;
  };
  const inner = stage.form ? form() : sheet();
  const side = inner ? (
    <div key={stage.form ? `form ${stage.form.key}` : stage.selected} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;

  // ── 摆出来 ──
  const missing = unsorted(mapping, customs).length;
  const silent = books ? (Object.keys(selfReported) as SelfReported[]).filter((signal) => !ruleOf(signal)).length : 0;
  const tasks = !books
    ? []
    : view === 'facts'
      ? missing
        ? [{ task: 'fact', text: `${missing} 种主要动态没归类`, why: '收货、出发、到达、签收、退运这几步没归类，客户看不出货走到哪儿了' }]
        : []
      : silent
        ? [{ task: 'report', text: `${silent} 种异常系统还没开始自己报`, why: '前后说法对不上、放行检查拦下的货，系统发现得了，还没开' }]
        : [];
  const standing = view === 'facts' ? mapped : triaged;
  const note = books ? (
    <span className={standing.now ? quiet : warn}>
      {standing.now ? `在用 ${standing.now.version}，${spanText(standing.now.effectiveFrom, standing.next ? undefined : standing.now.effectiveTo)}` : standing.latest ? '现在没有在用的' : view === 'facts' ? '还没定过，报上来的动态都不改状态' : '还没定过，异常来了不会立案'}
      {queued(standing)}
      {view === 'facts' && mayWrite && unsorted(mappingNow, customs).length ? (
        <button type="button" className={linkClass + ' ml-2'} title="还没归类的先照同行常见的归上，已经归好的不动；看过、改过再登记" onClick={() => facting.put(usualPlaces(mappingNow, factEdits))}>
          照常见的归
        </button>
      ) : null}
    </span>
  ) : null;
  return (
    <RuleStage<TrackingView, AnyRow>
      stage={stage}
      moduleId="tracking-judgment-rules"
      title="追踪规则"
      hint="报上来的动态归成客户看到的哪个状态，出了异常自动立案还是交给人看"
      search={{ title: view === 'list' ? '在这本册里找' : view === 'facts' ? '状态、动态、环节都能搜' : '异常、处理方式、团队都能搜', placeholder: view === 'list' ? trackingLists[listId].keyword : view === 'facts' ? '状态、动态或环节' : '异常或处理方式' }}
      data={{ ...data, ready: data.ready && !!books }}
      tasks={tasks}
      note={note}
      edits={[
        ...(factChanges.length ? [{ id: 'mapping', what: caseChanges.length ? bookNames.mapping : undefined, count: factChanges.length, busy: facting.busy, onRegister: () => start('mapping'), onDrop: () => facting.drop() }] : []),
        ...(caseChanges.length ? [{ id: 'triage', what: factChanges.length ? bookNames.triage : undefined, count: caseChanges.length, busy: casing.busy, onRegister: () => start('triage'), onDrop: () => casing.drop() }] : []),
      ]}
      mayWrite={mayWrite}
      tree={view === 'facts' ? (factTree as unknown as StageTree<AnyRow>) : view === 'signals' ? (caseTree as unknown as StageTree<AnyRow>) : null}
      list={(frame, aside) => (
        <BookRegister key={listId} books={trackingLists} domain={visibilityAnswersDomain} title="追踪规则" moduleId="tracking-judgment-rules" viewKey="tracking-rules" id={listId} onBook={setListId} search={stage.phrase} onSearch={stage.setPhrase} aside={aside} frame={frame} editOf={() => undefined} />
      )}
      side={side}
      sideLabel={stage.form ? '登记' : '详情'}
      json={() => <RuleJsonPanel back="返回追踪规则" moduleId="tracking-judgment-rules" kinds={listKinds} onDirty={stage.onDirty} onClose={() => stage.leave(() => (stage.setJson(false), data.refresh()))} />}
      keys={[['改归类', '把动态拖到一个状态上'], ['改怎么处理', '点一格'], ['一次改四种把握', '右键']]}
    />
  );
}

/** 让系统自己报一种异常。每家公司只有一条，登了不能改，所以单独问一遍。 */
function ReportForm({ signal, onDirty, onClose, onDone }: { signal: SelfReported; onDirty: (dirty: boolean, running: boolean) => void; onClose: () => void; onDone: () => void }) {
  const [confidence, setConfidence] = useState('SOURCE_CONFIRMED');
  const asked = useRef(false);
  const kind = selfReported[signal];
  return (
    <RuleForm
      title={`${signalWords(signal)}：开始自动报`}
      intro={signal === 'SOURCE_FACT_CONFLICT' ? '几方报的动态对不上、又分不出谁先谁后时，系统自己报一条异常' : '放行检查拦下一次出发时，系统自己报一条异常'}
      lines={[]}
      submit="开始自动报"
      go={async ({ approvedBy }) => {
        if (asked.current) {
          const read = await readRules(kind);
          if (read.kind !== 'outcome') return { issue: '上一次登上了没有，还没查到，请再试一次' };
          if (read.body.length) return { issue: '' };
        }
        asked.current = true;
        const answer = await registerVisibilityCatalogue(kind, { signalKind: signal, version: 'V1', confidence, approvedBy });
        if (answer.kind === 'outcome') asked.current = false;
        return { issue: answer.kind === 'outcome' ? refusal(answer.body, { VERSION_NOT_OVERWRITABLE: '刚有人先开了，关掉这张看一眼就行' }) : unanswered(answer, '登这一条') };
      }}
      {...{ onDirty, onClose, onDone }}
    >
      {() => (
        <Slot label="报上来算多大把握" as="div">
          <Choice label="报上来算多大把握" options={confidences.map((each) => ({ value: each, label: confidenceWords(each) }))} value={confidence} onChange={setConfidence} />
          <Hint>照这个把握去看该怎么处理。登了以后不能改</Hint>
        </Slot>
      )}
    </RuleForm>
  );
}
