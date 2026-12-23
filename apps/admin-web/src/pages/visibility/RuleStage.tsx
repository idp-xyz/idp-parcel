// 「追踪规则」「对客显示与通知」「索赔范围与申请人」共用的那一套：层级视图、拖动、右键、键盘、右栏，和「先在页上改、改完一起登」那一条。没有整版要登的页（如扫描设备）也用它，改动那一条就不出。
// 每页自己只给：有哪些行、一行怎么写、能做什么。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Ban, Braces, CircleHelp, MoreHorizontal } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchHeadParts } from '../../templates';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { treeStep } from '../party/party-network';
import { DragCard, keysTaken, KeyTable, under } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { registrationGroup, useUnsavedGuard } from '../party/unsaved-guard';
import { useDropDrag } from '../party/use-drop-drag';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { WorkspaceTree, type LineLook, type TreeColumn, type TreePlace } from '../party/WorkspaceTree';

/** 一页此刻看着什么、右栏里开着什么。`list` 是翻册子的那种看法，没有树。 */
export function useStage<View extends string>(name: string, views: readonly WorkspaceView<View>[]) {
  const [view, setView] = useTabViewState<View>(`${name}.view`, views[0].id);
  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState(`${name}.task`, '', false);
  const [ended, setEnded] = useTabViewState(`${name}.ended`, false, false);
  const [turned, setTurned] = useTabViewState<ReadonlySet<string>>(`${name}.turned`, () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>(`${name}.row`, null, false);
  const [selected, setSelected] = useTabViewState<string | null>(`${name}.selected`, null, false);
  const [form, setForm] = useState<{ id: string; key: number } | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const guard = useLeaveGuard(() => {
    setForm(null);
    setJson(false);
  });
  const serial = useRef(0);
  const { leave } = guard;
  const changeView = (next: View) =>
    leave(() => {
      setView(next);
      setTask('');
      setCurrent(null);
      setSelected(null);
    });
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    const next = now ? hashQueryValue(now, 'show') : '';
    if (!views.some((v) => v.id === next)) return;
    window.history.replaceState(window.history.state, '', hashWithQueryValue(now, 'show', ''));
    if (next !== view) changeView(next as View);
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);
  return {
    name,
    views,
    view,
    changeView,
    phrase,
    setPhrase,
    task,
    setTask,
    ended,
    setEnded,
    turned,
    setTurned,
    current,
    setCurrent,
    selected,
    setSelected,
    /** 正填着的不能悄悄换掉。 */
    open: (key: string | null) => leave(() => setSelected(key)),
    form,
    start: (id: string) => leave(() => setForm({ id, key: (serial.current += 1) })),
    json,
    setJson,
    menu,
    setMenu,
    menuAt: (at: Element, label: string, entries: SupplyMenuEntry[]) => {
      const [x, y] = under(at);
      setMenu({ x, y, label, entries });
    },
    ...guard,
  };
}
export type Stage<View extends string> = ReturnType<typeof useStage<View>>;

export interface PendingEdits {
  id: string;
  /** 改的是哪本册；一页只有一本能改时不用说。 */
  what?: string;
  count: number;
  /** 正在登：结果出来以前不能再登一次，也撤不回来。 */
  busy: boolean;
  onRegister: () => void;
  onDrop: () => void;
}
export interface StageTree<Row extends TreePlace> {
  label: string;
  heading: string;
  rows: readonly Row[];
  columns: (width: number) => readonly TreeColumn[];
  nameWidth?: number;
  endWidth?: number;
  look: (row: Row) => LineLook;
  menuOf: (row: Row) => SupplyMenuEntry[];
  /** `lift` 答出拿起来的叫什么；`placeOf` 把压着的那一行换成真正的落点。 */
  drag?: { hint: string; lift: (row: Row) => string | null; placeOf: (key: string) => string | null; judge: (source: string, place: string) => { text: string; run: () => void } | null };
}

/** 登进这页要读的几册怎么样了。 */
export interface StageData {
  ready: boolean;
  blocked: ApiResult<unknown> | null;
  failed: ApiResult<unknown> | null;
  stale: boolean;
  refreshing: boolean;
  refresh: () => void;
}

/** 点一下就改的一格。没有权限的只写字。 */
export function CellButton({ text, tone = '', title, edited, label, onClick }: { text: string; tone?: string; title?: string; edited?: boolean; /** 读屏软件要连同哪一行哪一列念。 */ label: string; onClick?: (at: Element) => void }) {
  const ink = edited ? 'font-semibold text-[color:var(--ds-status-info-fg)]' : tone;
  if (!onClick)
    return (
      <span className={'block min-w-0 truncate type-body ' + ink} title={title}>
        {text}
      </span>
    );
  return (
    <button type="button" tabIndex={-1} className={`block w-full min-w-0 truncate rounded border px-2 py-0.5 text-left type-body hover:border-idpxyz-accent ${edited ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border bg-idpxyz-bg'} ${ink}`} title={title} aria-label={`${label}：${text}${edited ? '（改过，还没登记）' : ''}`} onClick={(e) => onClick(e.currentTarget)}>
      {text}
    </button>
  );
}

export function RuleStage<View extends string, Row extends TreePlace>({
  stage,
  moduleId,
  title,
  hint,
  search,
  data,
  tasks,
  ended,
  note,
  edits,
  mayWrite,
  actions,
  blind,
  endpoint = 'GET /visibility-catalogues',
  tree,
  blank,
  body,
  list,
  side,
  sideLabel,
  json,
  keys,
}: {
  stage: Stage<View>;
  moduleId: string;
  title: string;
  hint: string;
  search: { title: string; placeholder: string } | null;
  data: StageData;
  tasks: readonly { task: string; text: string; why: string }[];
  ended?: { count: number; title: string; word?: string };
  note?: ReactNode;
  edits: readonly PendingEdits[];
  mayWrite: boolean;
  /** 页头上直接办的那几件。 */
  actions?: ReactNode;
  /** 登的权和看的权是分开授的：没有授予看、照样能登的人，拿这一句换掉「没有授予」。 */
  blind?: string;
  endpoint?: string;
  tree: StageTree<Row> | null;
  /** 一条都没有、也没在筛的时候摆什么。 */
  blank?: ReactNode;
  /** 不是树也不是册子的那种看法。 */
  body?: ReactNode;
  list?: (frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode, aside: boolean) => ReactNode;
  side: ReactNode;
  sideLabel: string;
  json: () => ReactNode;
  keys: readonly (readonly [string, string])[];
}) {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { phrase, setPhrase, task, setTask, setTurned, current, setCurrent, selected, setSelected, form, menu, setMenu, leave, asking } = stage;
  const [helping, setHelping] = useState(false);
  const [dropping, setDropping] = useState<PendingEdits | null>(null);
  useUnsavedGuard(registrationGroup(stage.name), edits.length > 0);
  const scroll = useTabScroll(`${stage.name}.${stage.view}.tree`, data.ready);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const rows = tree?.rows ?? [];
  const row = rows.find((r) => r.key === current);
  const folds = rows.filter((r) => r.open !== undefined);
  const unfolded = folds.some((r) => r.open);
  /** `turned` 记的是和平时相反的那几行。 */
  const turn = (keys: readonly string[]) =>
    setTurned((before) => {
      const after = new Set(before);
      for (const key of keys) if (!after.delete(key)) after.add(key);
      return after;
    });
  const foldAll = (fold: boolean) => {
    turn(folds.filter((r) => r.open === fold).map((r) => r.key));
    if (fold && row?.level) setCurrent([...rows.slice(0, rows.indexOf(row))].reverse().find((r) => r.level === 0)?.key ?? null);
  };
  const pick = (r: Row) => {
    setCurrent(r.key);
    stage.open(r.key);
  };
  const toggle = (r: Row) => {
    setCurrent(r.key);
    if (r.open !== undefined) turn([r.key]);
  };
  const close = () => (form ? leave(focusStage) : (setSelected(null), focusStage()));

  // ── 拖 ──
  const spec = tree?.drag;
  const drag = useDropDrag<string, string, { tone: 'go'; text: string; run: () => void }>({
    scrollRef: scroll.ref,
    sticky: { top: 32 },
    skip: 'button,a,input',
    placeOf: (x, y) => {
      const key = document.elementFromPoint(x, y)?.closest<HTMLElement>('[role="treegrid"] [data-key]')?.dataset.key;
      return key ? (spec?.placeOf(key) ?? null) : null;
    },
    keyOf: (place) => place ?? '',
    judge: (source, place) => {
      const verdict = source === place ? null : spec?.judge(source, place);
      return verdict ? { tone: 'go', ...verdict } : null;
    },
    onDrop: ({ run }) => run(),
  });
  const look = (r: Row): LineLook => {
    const line = tree!.look(r);
    const name = spec?.lift(r) ?? null;
    const place = drag.view ? (spec?.placeOf(r.key) ?? null) : null;
    const verdict = place && drag.verdictAt(place);
    return {
      ...line,
      lift: name === null ? undefined : { start: (e) => drag.start(e, r.key, name), held: drag.view?.source === r.key },
      drop: verdict ? verdict.tone + (drag.view?.over === place ? ' over' : '') : undefined,
    };
  };

  // ── 键盘 ──
  const onKey = (event: KeyboardEvent) => {
    if (stage.json || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || dropping || asking || drag.view) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    if (event.key === '/' && search) return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key === 'Escape') return form || (selected && tree) ? run(close) : undefined;
    if (!tree || !data.ready) return;
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const step = treeStep(rows, current, event.key, Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2));
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle as Row);
      setCurrent(step.focus);
      focusStage();
      if (selected && !form) setSelected(step.focus);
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

  const pane = useSidePane(`${stage.name}.split.layout`, { open: !!side, min: 440 });
  const stateOf = (answer: ApiResult<unknown> | null) =>
    answer ? catalogueViewState<unknown>(answer as Parameters<typeof catalogueViewState>[0], 0, data.refresh, { module: moduleInfoById[moduleId], endpoint, emptyTitle: '', emptyDescription: '' }) : null;
  const blocked = stateOf(data.blocked);
  const failed = stateOf(data.failed);
  const filtered = !!phrase.trim() || !!task;

  const head = (
    <WorkspaceHead
      {...{ title, hint }}
      views={stage.views.length > 1 ? stage.views : undefined}
      view={stage.view}
      onView={stage.changeView}
      search={search && {
        ref: searchRef,
        value: phrase,
        label: `检索${title}`,
        title: search.title,
        placeholder: search.placeholder,
        onChange: setPhrase,
        onQuit: tree ? focusStage : undefined,
        onDown: rows.length
          ? () => {
              setCurrent(rows[0].key);
              focusStage();
            }
          : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: data.refresh, busy: data.refreshing, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
    >
      {actions}
      {mayWrite && (data.ready || blind) ? (
        <Button
          variant="outline"
          size="icon"
          aria-label="其他登法"
          title="逐册登记、贴 JSON"
          onClick={(e) => stage.menuAt(e.currentTarget, '其他登法', [{ icon: Braces, label: '逐册登记、贴 JSON', run: () => leave(() => stage.setJson(true)) }])}
        >
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      ) : null}
    </WorkspaceHead>
  );
  const pending = edits.length ? (
    <div role="group" aria-label="没登记的改动" className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b border-idpxyz-border bg-[color:var(--ds-status-info-bg-subtle)] px-6 py-2 type-body text-idpxyz-textBright">
      {edits.map((e) => (
        <span key={e.id} className="inline-flex items-center gap-2">
          {`${e.what ?? ''}改了 ${e.count} 处，登记以后才算数`}
          <Button size="sm" variant="default" className={primaryActionClass} disabled={form?.id === e.id || e.busy} onClick={e.onRegister}>
            登记
          </Button>
          <Button size="sm" variant="ghost" disabled={e.busy} title={e.busy ? '正在登，撤不回来了' : undefined} onClick={() => setDropping(e)}>
            放弃
          </Button>
        </span>
      ))}
    </div>
  ) : null;
  const stale = data.stale ? (
    <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
      <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
      没能刷新，显示的是上一次读到的内容
    </span>
  ) : null;
  const main = !data.ready ? (
    blind && mayWrite && data.blocked?.kind === 'notGranted' ? (
      <p className="px-6 py-8 type-body text-idpxyz-text">{blind}</p>
    ) : (
      <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
    )
  ) : list && !tree && !body ? (
    list(
      (parts, filters) => (
        <>
          {head}
          {pending}
          <ListBar parts={parts} input={searchRef}>
            {filters}
          </ListBar>
        </>
      ),
      !!side,
    )
  ) : body ? (
    body
  ) : rows.length || !filtered ? (
    !rows.length && blank ? (
      blank
    ) : (
      <WorkspaceTree<Row>
        {...{ scroll, stageRef, current, look }}
        label={tree!.label}
        heading={tree!.heading}
        rows={rows}
        columns={tree!.columns(pane.listWidth)}
        nameWidth={tree!.nameWidth}
        endWidth={tree!.endWidth}
        selected={form ? null : selected}
        onPick={pick}
        onToggle={toggle}
        onMenu={(r, x, y) => {
          setCurrent(r.key);
          setMenu({ x, y, label: '可以做的事', entries: tree!.menuOf(r) });
        }}
      />
    )
  ) : (
    <NoResults
      message={phrase ? '没有匹配的' : '这一类已经办完了'}
      search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
      onClear={() => {
        setPhrase('');
        setTask('');
      }}
    />
  );
  const listing = data.ready && !!list && !tree && !body;
  return (
    <>
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (stage.json ? 'hidden' : 'flex')}>
        {listing ? null : (
          <>
            {head}
            {data.ready && !body ? (
              <TaskBar
                tasks={tasks}
                task={task}
                onTask={(next) => (setTask(next), setCurrent(null))}
                ended={ended ? { on: stage.ended, count: ended.count, title: ended.title, word: ended.word, onChange: stage.setEnded } : undefined}
                fold={folds.length ? { unfolded, titles: ['全部收起（Shift + ←）', '全部展开（Shift + →）'], onFold: foldAll } : undefined}
              >
                {note}
                {stale}
              </TaskBar>
            ) : null}
            {pending}
          </>
        )}
        <WorkspaceBody pane={pane} label={sideLabel} refreshing={data.refreshing && data.ready} side={side}>
          {main}
        </WorkspaceBody>
      </div>
      {stage.json ? json() : null}
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {spec ? <DragCard drag={drag} hint={spec.hint} /> : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-5">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['上下移动', '↑ ↓'],
                ['展开、收起', '→ ←'],
                ['打开', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
            {mayWrite && keys.length ? <KeyTable title="改" lines={keys.map(([what, how]): [string, string] => [what, how])} /> : null}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={dropping !== null}
        tone="warning"
        title="放弃没登记的改动？"
        message={`改过的 ${dropping?.count ?? 0} 处都改回原样。`}
        confirmLabel="放弃"
        cancelLabel="留着"
        onConfirm={() => {
          dropping?.onDrop();
          setDropping(null);
          if (form?.id === dropping?.id) stage.settle();
        }}
        onCancel={() => setDropping(null)}
      />
      {stage.dialog}
    </>
  );
}
