import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Ban, Braces, CircleHelp, Copy, Eye, MoreHorizontal, Plus } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationPanel } from '../../components/registration';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, loaderKey, useAnswer } from '../../query/answers';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { treeStep } from '../party/party-network';
import { keysTaken, KeyTable, under, useCopy } from '../party/party-workspace-parts';
import { personOf } from '../party/pending-publications';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { useKept } from '../party/use-party-network';
import { TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { useApprovalEntry, useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { countPendingSeriesEvaluations, registerReferenceSeries, registrationOutcomeLabels, type ReferenceSeriesCoverageRecord, type ReferenceSeriesRecord } from './api';
import { readTextFile } from './file-text';
import { pendingEvaluationsCellOf } from './pending-evaluations';
import { problemNote } from './presentation';
import { pricingAnswersDomain } from './pricing-writes';
import { groupKey, nextToReview, rateGroups, rateKey, rateRows, rateStateOf, rateTasks, type RateRow, type RateTask } from './rate-book';
import { correctionDraft, newDraft, nextDraft, type RateDraft, type RateTurn } from './rate-draft';
import { parseRateTable, type RateLine } from './rate-lines';
import { RateForm } from './RateForm';
import { kindWord, RateSheet } from './RateSheet';
import { RateTree } from './RateTree';
import { everySeriesCoverage, everyVersionOf } from './series-register';
import { valueStandingOf, versionInForce } from './series-values';

const taskWords: Record<RateTask, readonly [string, string]> = {
  review: ['项等复核', '新登的数值要有人对着来源核对，通过以前还按旧的算'],
  gap: ['项没有能用的数', '过期了，或还没有一版通过复核，用到它的单算不出价'],
  returned: ['项退回要改', '复核的人说和来源对不上，更正以后再登一版'],
  due: ['项该登新一期', '来源该公布新的了，现在还按旧的算'],
  unscheduled: ['项没定多久公布一次', '旧了看不出来，也不会提醒'],
};
interface Compose {
  key: number;
  turn: RateTurn;
  initial: RateDraft;
  /** 几行是拖文件带进来的。 */
  given: boolean;
  versions: string[];
}

/**
 * 汇率与燃油费率：一项一行，现在按多少算、旧不旧、该谁办哪一步。来源公布新一期就接着登，换人复核通过才参与计价；
 * 登过的一版不改，错了另登一版更正。
 */
export function ReferenceSeriesPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const operators = useOperatorNames();
  const mayWrite = useMayWriteRegistry();
  const mayReview = useApprovalEntry('/pricing-reference-series-reviews');
  useRefdataNames();
  const data = useKept(everySeriesCoverage, { key: loaderKey(pricingAnswersDomain, everySeriesCoverage) });
  const all = data.body?.series ?? [];
  const asOf = data.body?.asOf ?? '';
  const pending = pendingEvaluationsCellOf(useAnswer([pricingAnswersDomain, 'pending-series-evaluations'], countPendingSeriesEvaluations, { fresh: true }).answer);

  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState<RateTask | ''>('reference-series.task', '', false);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('reference-series.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('reference-series.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('reference-series.selected', null);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  /** 拖着文件悬在哪一行上；空串是悬在页面别处。 */
  const [over, setOver] = useState<string | null>(null);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const serial = useRef(0);
  const person = useCallback((reference: string) => personOf(reference, operators), [operators]);

  // ── 左边 ──
  /** 右栏打开就是定公布周期那一格的那一项。 */
  const [planning, setPlanning] = useState('');
  const said = useCallback((row: ReferenceSeriesCoverageRecord) => `${kindWord(row.kind)}\n${valueStandingOf(row, asOf).label}`, [asOf]);
  const groups = useMemo(() => rateGroups(all, { phrase, task }, said), [data.body, phrase, task, said]);
  const rows = useMemo(() => rateRows(groups, closed), [groups, closed]);
  const row = rows.find((r) => r.key === current);
  const seen = all.find((r) => rateKey(r) === selected);
  const unfolded = groups.some((g) => !closed.has(groupKey(g.rate)));
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set(groups.map((g) => groupKey(g.rate))) : new Set());
    if (fold) setCurrent(groups[0] ? groupKey(groups[0].rate) : null);
  };
  const show = (key: string | null, plan = '') =>
    leave(() => {
      setPlanning(plan);
      setSelected(key);
    });
  const open = (series: ReferenceSeriesCoverageRecord) => {
    setCurrent(rateKey(series));
    show(rateKey(series));
  };
  // 从币种、上线向导带着编号过来，只对得上一项的直接打开。
  const landed = useRef('');
  useEffect(() => {
    if (!data.body || !phrase || landed.current === phrase || data.query.fetching) return;
    landed.current = phrase;
    const own = all.filter((r) => r.seriesId === phrase.trim());
    if (own.length !== 1 || compose) return;
    setTask('');
    open(own[0]);
  }, [data.body, phrase, data.query.fetching]);

  // ── 登记 ──
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  const compile = (turn: RateTurn, initial: RateDraft, versions: readonly ReferenceSeriesRecord[] = [], given = false) =>
    leave(() => {
      const base = turn.kind === 'new' ? null : turn.base;
      if (base) {
        setCurrent(rateKey(base));
        setSelected(rateKey(base));
      }
      setCompose({ key: (serial.current += 1), turn, initial, given, versions: versions.map((v) => v.seriesVersion) });
    });
  const create = (lines: RateLine[] = [], kind: RateDraft['kind'] = '') => compile({ kind: 'new' }, newDraft(kind, lines), [], lines.length > 0);
  /** 接着在用的那一版登；各版没读过的先读一次，同事刚登的也要算进版本号里。 */
  const proceed = async (series: ReferenceSeriesCoverageRecord, lines: RateLine[] = []) => {
    const turn = (serial.current += 1);
    const answer = await everyVersionOf(series);
    if (turn !== serial.current) return;
    const versions = answer.kind === 'outcome' ? answer.body.series : [];
    const base = versionInForce(versions);
    if (!base) return tell('现在不能登下一期', answer.kind === 'outcome' ? '没有在用的那一版，先把等着的办完' : '以前登的没有读到，刷新以后再试');
    if (versions.some((v) => v.reviewCount === 0 && !v.laterApprovedVersion)) return void (data.query.retry(), open(series), tell('新登的还在等复核', '复核完再登下一期，免得漏掉它里面的数'));
    compile({ kind: 'next', base }, nextDraft(base, versions, series.schedule, asOf, lines), versions, lines.length > 0);
  };
  const correct = (base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]) => compile({ kind: 'correct', base }, correctionDraft(base, versions), versions);
  const recorded = (done: { seriesId: string; kind: string }) => {
    settle();
    setTask('');
    if (phrase) {
      landed.current = '';
      setPhrase('');
    }
    setClosed((before) => new Set([...before].filter((key) => key !== groupKey(done.kind))));
    setCurrent(rateKey(done));
    setSelected(rateKey(done));
  };
  const nextOf = (r: RateRow): NextStep | null => {
    if (r.kind === 'group') return null;
    const { series } = r;
    const state = rateStateOf(series);
    const go = () => open(series);
    if (state === 'review') return mayReview ? { label: '核对', title: '对着来源看新登的数值，再通过或退回', run: go } : null;
    if (!mayWrite) return null;
    if (state === 'returned') return { label: '去更正', title: '看退回的原因，改好再登一版', run: go };
    if (state === 'unscheduled') {
      const run = () => {
        setCurrent(r.key);
        show(r.key, r.key);
      };
      return { label: '定周期', title: '来源多久公布一次；定了以后到日子没登会提醒', run };
    }
    if ((state === 'due' || state === 'gap') && series.inForce) return { label: '登下一期', title: '前面各期照旧，只填新的', run: () => void proceed(series) };
    return null;
  };

  // ── 键盘 ──
  const scroll = useTabScroll('reference-series.tree', data.body !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const toggle = (r: RateRow) => {
    setCurrent(r.key);
    if (r.kind !== 'group') return;
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const pick = (r: RateRow) => (r.kind === 'series' ? open(r.series) : toggle(r));
  const openMenu = (r: RateRow, x: number, y: number) => {
    setCurrent(r.key);
    if (r.kind === 'group') return;
    const { series } = r;
    const waiting = rateStateOf(series) === 'review';
    const entries: SupplyMenuEntry[] = [
      { icon: Eye, label: waiting && mayReview ? '核对新登的' : '看每期多少', hint: 'Enter', run: () => open(series) },
      ...(mayWrite && series.inForce && !waiting ? [{ icon: Plus, label: '登下一期', run: () => void proceed(series) }] : []),
      { icon: Copy, label: '复制编号', run: () => copy('编号', series.seriesId) },
    ];
    setMenu({ x, y, label: '可以做的事', entries });
  };
  const moreMenu = (from: HTMLElement) => {
    const [x, y] = under(from);
    setMenu({ x, y, label: '其他登法', entries: [{ icon: Braces, label: '贴 JSON 批量登记', run: () => leave(() => setJson(true)) }] });
  };
  const onKey = (event: KeyboardEvent) => {
    if (!data.body || json || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key.toLowerCase() === 'n' && mayWrite && !compose) return run(() => create());
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (selected) return run(() => leave(() => (setSelected(null), focusStage())));
      return;
    }
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const step = treeStep(rows, current, event.key, Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2));
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正在填时不动它。
      const to = rows.find((r) => r.key === step.focus);
      if (selected && !compose && to?.kind === 'series') show(to.key);
    });
  };
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    if (!activeTab) return;
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [activeTab]);

  // ── 拖文件进来：放在一项上就是它的下一期，放在别处是登一项新的 ──
  const files = (e: DragEvent) => mayWrite && !!data.body && e.dataTransfer.types.includes('Files');
  const placeOf = (e: DragEvent) => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-place]')?.dataset.place : undefined) ?? '';
  const onto = over ? all.find((r) => rateKey(r) === over) : undefined;
  const takeFile = async (file: File | undefined, place: string) => {
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) return tell('这里不读 Excel 文件', '在 Excel 里选中日期、数值两列，复制过来粘贴；或另存成 CSV 再拖进来');
    const text = await readTextFile(file);
    if (text === null) return tell('这个文件读不出来', '在 Excel 里选中日期、数值两列，复制过来粘贴');
    const { lines, skipped } = parseRateTable(text);
    if (!lines.length) return tell('没认出日期和数值', '头一列要是日期，第二列是数值');
    if (skipped.length) addToast({ type: 'warning', title: `有 ${skipped.length} 行没认出来`, message: skipped.slice(0, 3).join('；') });
    const series = all.find((r) => rateKey(r) === place);
    if (!series) return create(lines);
    if (!series.inForce) return tell('放不到这一项', '它还没有在用的数值，先把等着的办完');
    void proceed(series, lines);
  };

  // ── 摆出来 ──
  const pane = useSidePane('reference-series.split.layout', { open: !!seen || !!compose, min: compose ? 500 : 440 });
  const reread = () => {
    data.query.retry();
    // 右栏摆的是各版自己的那一问，只重读列表时，行上写着「等复核」、点开却没有要核对的。
    for (const part of ['series-versions', 'pending-series-evaluations']) invalidateAnswers([pricingAnswersDomain, part]);
  };
  const info = moduleInfoById['reference-series'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, reread, { module: info, endpoint: 'GET /pricing-reference-series-coverage', emptyTitle: '', emptyDescription: '' });
  const blocked = data.answer && data.answer.kind !== 'outcome' ? stateOf(data.answer) : null;
  const failed = data.query.answer && data.query.answer.kind !== 'outcome' ? stateOf(data.query.answer) : null;
  const tasks = rateTasks.flatMap((t) => {
    const n = all.filter((r) => rateStateOf(r) === t).length;
    return n ? [{ task: t, text: `${n} ${taskWords[t][0]}`, why: taskWords[t][1] }] : [];
  });
  const following = nextToReview(all, selected);
  const waitingFor =
    pending.state === 'counted' && pending.total
      ? `有计费在等数值，暂时算不出来：${pending.byKind.map((c) => `${kindWord(c.kind)} ${c.evaluationCount} 笔`).join('，')}`
      : pending.state === 'unavailable' && pending.reason === 'failed'
        ? '有没有计费在等数值，这次没有查到'
        : '';
  const side = compose ? (
    <div key={compose.key} className="flex min-h-0 flex-1 flex-col">
      <RateForm
        turn={compose.turn}
        initial={compose.initial}
        given={compose.given}
        versions={compose.versions}
        taken={new Set(all.map((r) => r.seriesId))}
        onDirty={onDirty}
        onClose={() => leave(focusStage)}
        onDone={recorded}
      />
    </div>
  ) : seen ? (
    <RateSheet
      key={selected + planning}
      row={seen}
      startPlanning={planning === selected}
      {...{ asOf, person, mayWrite, mayReview, onDirty }}
      following={mayReview && following ? { left: following.left, run: () => open(following.row) } : undefined}
      onNext={(base, versions) => compile({ kind: 'next', base }, nextDraft(base, versions, seen.schedule, asOf), versions)}
      onCorrect={correct}
      onStale={data.query.retry}
      onClose={() => show(null)}
    />
  ) : null;
  return (
    <>
      <div
        className={'relative min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (json ? 'hidden' : 'flex')}
        onDragOver={(e) => {
          if (!files(e)) return;
          e.preventDefault();
          setOver(placeOf(e));
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(null);
        }}
        onDropCapture={() => setOver(null)}
        onDrop={(e) => {
          if (!files(e)) return;
          e.preventDefault();
          void takeFile(e.dataTransfer.files[0], placeOf(e));
        }}
      >
        <WorkspaceHead
          title="汇率与燃油费率"
          hint="计价现在按多少算；来源公布新一期就接着登，复核通过才换成新的"
          note={asOf ? <span className="type-body text-idpxyz-breadcrumb">截至 {formatInstant(asOf, { precision: 'minute' })}</span> : undefined}
          search={{
            ref: searchRef,
            value: phrase,
            label: '检索汇率与费率',
            title: '编号、种类、状态都能搜；空格隔开几个词，要同时满足',
            placeholder: '编号、种类或状态',
            onChange: (value) => {
              landed.current = value;
              setPhrase(value);
            },
            onQuit: focusStage,
            onDown: rows.length
              ? () => {
                  setCurrent((rows.find((r) => r.kind === 'series') ?? rows[0]).key);
                  focusStage();
                }
              : undefined,
          }}
          onHelp={() => setHelping(true)}
          refresh={{ run: reread, busy: data.query.fetching, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
        >
          {mayWrite ? (
            <>
              <Button variant="default" className={primaryActionClass} title="登一种还没登过的汇率或费率（N）；已经有的点开它登下一期" onClick={() => create()}>
                <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
                登一项新的
              </Button>
              <Button variant="outline" size="icon" aria-label="其他登法" title="贴 JSON 批量登记" onClick={(e) => moreMenu(e.currentTarget)}>
                <MoreHorizontal aria-hidden className="h-4 w-4" />
              </Button>
            </>
          ) : null}
        </WorkspaceHead>
        {all.length ? (
          <TaskBar {...{ tasks, task }} onTask={setTask} fold={{ unfolded, titles: ['只留种类（Shift + ←）', '每一项都列出来（Shift + →）'], onFold: foldAll }}>
            {data.stale || waitingFor ? (
              <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
                <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
                {data.stale ? '没能刷新，显示的是上一次读到的内容' : waitingFor}
              </span>
            ) : null}
          </TaskBar>
        ) : null}
        <WorkspaceBody pane={pane} label={compose ? '登记' : '详情'} refreshing={data.query.fetching && !!data.body} side={side}>
          {!data.body ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : !all.length ? (
            <EmptyState
              title="还没有登记汇率或燃油费率"
              description={mayWrite ? '价卡里按燃油费率收的、要换币种的费用，都等它登好并复核通过才算得出来。' : '请有登记权限的同事登记；价卡里按燃油费率收的、要换币种的费用，都等它复核通过才算得出来。'}
              action={mayWrite ? <Button onClick={() => create()}>登记第一项</Button> : undefined}
            />
          ) : !rows.length ? (
            <NoResults
              message={phrase ? '没有匹配的汇率或费率' : '这一类已经办完了'}
              search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
              onClear={() => {
                setPhrase('');
                setTask('');
              }}
            />
          ) : (
            <RateTree {...{ rows, current, selected, asOf, nextOf, stageRef, scroll, over }} count={groups.reduce((n, g) => n + g.series.length, 0)} width={pane.listWidth} onPick={pick} onToggle={toggle} onMenu={openMenu} />
          )}
        </WorkspaceBody>
        {over !== null ? (
          <div aria-hidden className={'pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center' + (onto ? '' : ' top-3 items-center rounded-lg border-2 border-dashed border-idpxyz-accent bg-idpxyz-bg opacity-90')}>
            <span className="rounded-lg border border-idpxyz-border bg-idpxyz-bg px-4 py-2 type-title font-semibold text-idpxyz-textBright">{onto ? `放开就接着 ${onto.seriesId} 登` : '放开登一项新的；放到哪一项上，就接着它登'}</span>
          </div>
        ) : null}
      </div>
      {json ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
          <div className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-6 py-3">
            <Button variant="outline" size="sm" onClick={() => leave(() => setJson(false))}>
              返回
            </Button>
            <h1 className="type-title font-semibold text-idpxyz-textBright">贴 JSON 批量登记</h1>
          </div>
          <RegistrationPanel
            moduleId="reference-series"
            title="用 JSON 登记汇率与费率"
            endpoint="POST /pricing-reference-series-registrations"
            snapshotHint="给系统对接或一次导入多期用：贴入整份 JSON 直接登记，格式与命令行导入工具相同，登好以后一样要复核。平时接着登新一期，点开那一项「登下一期」更稳妥。"
            submit={registerReferenceSeries}
            outcomeLabels={registrationOutcomeLabels}
            problemNote={problemNote}
            onUnsavedChange={(unsaved) => onDirty(unsaved)}
          />
        </div>
      ) : null}
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <div className="space-y-5">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键和拖动
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['上下移动', '↑ ↓'],
                ['展开、收起一类', '→ ←'],
                ['打开这一项', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
            {mayWrite ? (
              <>
                <KeyTable title="登" lines={[['登一项新的', 'N']]} />
                <p className="type-body text-idpxyz-text">把 CSV 拖到哪一项上，就接着它登下一期；拖到空白处，登一项新的。在 Excel 里复制日期、数值两列，也能直接粘进表里。</p>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}
