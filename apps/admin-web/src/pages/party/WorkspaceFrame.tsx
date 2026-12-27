import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronsDownUp, ChevronsUpDown, CircleHelp, History, ListFilter, Search, X, type LucideIcon } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useSplitResize } from '@idpxyz/ui-workspace';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import type { WorkbenchHeadParts } from '../../templates';
import { listRatioCap } from '../../templates/workbench';
import { useTabViewRef } from '../../templates/workspace-view-state';
import { outline } from './party-workspace-parts';
import { PartyRefreshButton } from './PartyRefreshButton';
import { Key } from './SupplyMenu';
import { useUnsavedGuard } from './unsaved-guard';

/** 没保存先问：表单报上来有没有没办完的，要换地方时照它先问一句。`close` 是真要离开时收掉表单。 */
export function useLeaveGuard(close: () => void) {
  const now = useRef({ dirty: false, running: false });
  const [asking, setAsking] = useState<{ then: () => void; running: boolean } | null>(null);
  const onDirty = useCallback((dirty: boolean, running = false) => {
    now.current = { dirty, running };
  }, []);
  /** 表单办完了：收掉它，问着的那句也不用问了。 */
  const settle = () => {
    now.current = { dirty: false, running: false };
    setAsking(null);
    close();
  };
  const leave = (then: () => void) => {
    const run = () => {
      settle();
      then();
    };
    if (now.current.dirty) setAsking({ then: run, running: now.current.running });
    else run();
  };
  const dialog = (
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open={asking !== null}
      tone="warning"
      title={asking?.running ? '还在办，停下来？' : '放弃没提交的内容？'}
      message={asking?.running ? '办成了的撤不回来；停下以后，后面的几步不再往下办。' : '填好的内容还没提交，离开后不保留。'}
      confirmLabel={asking?.running ? '停下' : '放弃'}
      cancelLabel={asking?.running ? '接着办' : '继续填写'}
      onConfirm={() => asking?.then()}
      onCancel={() => setAsking(null)}
    />
  );
  return { onDirty, leave, settle, asking: asking !== null, dialog };
}

/**
 * 右栏里的一张表单：没存的报给工作台和浏览器；表单一关 `live` 就是假，办着的几步照它停下。`point` 把光标放到头一处标着 `data-wrong`
 * 的格里；`finish` 是办完了，收表单时不再问「放弃吗」。
 */
export function useSheetForm(group: string, { unsaved, running, onDirty }: { unsaved: boolean; running: boolean; onDirty: (dirty: boolean, running: boolean) => void }) {
  const form = useRef<HTMLFormElement>(null);
  const live = useRef(true);
  const [turn, setTurn] = useState(0);
  const report = useRef(onDirty);
  report.current = onDirty;
  useUnsavedGuard(group, unsaved);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      report.current(false, false);
    };
  }, []);
  useEffect(() => report.current(unsaved, running), [unsaved, running]);
  useEffect(() => {
    if (!turn) return;
    const wrong = form.current?.querySelector<HTMLElement>('[data-wrong]');
    (wrong?.matches('input,select,textarea,button') ? wrong : wrong?.querySelector<HTMLElement>('input,select,textarea,button'))?.focus();
  }, [turn]);
  return { form, live, point: () => setTurn((n) => n + 1), finish: () => report.current(false, false) };
}

/** 左右分栏：宽窄跟着标签记，窄到并不下时右栏盖上来。`min` 是右栏至少要多宽。 */
export function useSidePane(key: string, { open, min }: { open: boolean; min: number }) {
  const split = useSplitResize('horizontal');
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = split.containerRef.current;
    if (!box) return;
    const measure = () => {
      if (box.clientWidth > 0) setWidth(box.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [split.containerRef]);
  const layout = useTabViewRef(key, () => ({ ratio: 58, scrollTop: 0, scrollLeft: 0 }), true);
  const restored = useRef(false);
  useLayoutEffect(() => split.setRatio(layout.current.ratio), [split.setRatio, layout]);
  useLayoutEffect(() => {
    if (!restored.current && split.ratio !== layout.current.ratio) return;
    restored.current = true;
    layout.current.ratio = split.ratio;
  }, [split.ratio, layout]);
  const overlay = width > 0 && width < 860;
  const ratio = Math.min(split.ratio, listRatioCap(width, min));
  return { containerRef: split.containerRef, onHandle: split.handleMouseDown, overlay, ratio, listWidth: open && !overlay ? (width * ratio) / 100 : width };
}

export function WorkspaceBody({ pane, side, label, refreshing, children }: { pane: ReturnType<typeof useSidePane>; side: ReactNode; label: string; refreshing: boolean; children: ReactNode }) {
  return (
    <div ref={pane.containerRef} className="relative flex min-h-0 flex-1">
      {refreshing ? <div aria-hidden className="bp-progress" /> : null}
      <div className="relative flex min-w-0 flex-col" style={{ width: side && !pane.overlay ? pane.ratio + '%' : '100%' }}>
        {children}
      </div>
      {side ? (
        <>
          {pane.overlay ? null : <div className="resize-handle-h" role="separator" aria-orientation="vertical" onMouseDown={pane.onHandle} />}
          <aside data-pane="detail" aria-label={label} className={'bp-side flex min-h-0 min-w-0 flex-col bg-idpxyz-bg ' + (pane.overlay ? 'absolute inset-y-0 right-0 z-20 w-[min(34rem,100%)] border-l border-idpxyz-border shadow-xl' : 'flex-1')}>
            {side}
          </aside>
        </>
      ) : null}
    </div>
  );
}

export interface WorkspaceView<View extends string> {
  id: View;
  label: string;
  icon: LucideIcon;
  title: string;
}
export function WorkspaceHead<View extends string = string>({
  title,
  hint,
  note,
  views,
  view,
  onView,
  search,
  onHelp,
  refresh,
  children,
}: {
  title: string;
  hint?: string;
  /** 标题旁一句整页都要知道的话。 */
  note?: ReactNode;
  /** 只有一种看法的页不给。 */
  views?: readonly WorkspaceView<View>[];
  view?: View;
  onView?: (view: View) => void;
  /** 没什么可搜的那种看法给 null。 */
  search: {
    ref: RefObject<HTMLInputElement | null>;
    value: string;
    label: string;
    title: string;
    placeholder: string;
    onChange: (value: string) => void;
    /** 按下方向键或回车：光标落到搜出来的头一行；不给就没有行可落。 */
    onDown?: () => void;
    /** 空着再按 Esc：光标还给页面。 */
    onQuit?: () => void;
  } | null;
  onHelp: () => void;
  refresh: { run: () => void; busy: boolean; failure?: { message?: string } | null };
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
      <h1 className="type-title font-semibold text-idpxyz-textBright" title={hint}>
        {title}
      </h1>
      {note}
      {views ? (
        <div role="group" aria-label="视图" className="flex max-w-full gap-0.5 overflow-x-auto rounded-md border border-idpxyz-border p-0.5 type-body [&>button]:shrink-0">
          {views.map(({ id, label, icon: Icon, title: why }) => (
            <button key={id} type="button" className="sw-view" aria-pressed={view === id} title={why} onClick={() => onView?.(id)}>
              <Icon aria-hidden className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {search ? (
        <label className="flex h-8 min-w-[10rem] max-w-sm flex-1 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body focus-within:border-idpxyz-accent">
          <Search aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
          <input
            ref={search.ref}
            value={search.value}
            aria-label={search.label}
            title={search.title}
            placeholder={search.placeholder}
            className="min-w-0 flex-1 text-ellipsis bg-transparent text-idpxyz-text outline-none"
            onChange={(e) => search.onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                if (search.value) search.onChange('');
                else if (search.onQuit) search.onQuit();
                else e.currentTarget.blur();
              } else if ((e.key === 'ArrowDown' || e.key === 'Enter') && search.onDown) {
                e.preventDefault();
                search.onDown();
              }
            }}
          />
          {search.value ? (
            <button type="button" aria-label="清空检索" title="清空（Esc）" onClick={() => search.onChange('')}>
              <X aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" />
            </button>
          ) : (
            <Key>/</Key>
          )}
        </label>
      ) : null}
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="ghost" size="icon" className="text-idpxyz-breadcrumb" aria-label="快捷键和拖动说明" title="快捷键和拖动说明（?）" onClick={onHelp}>
          <CircleHelp aria-hidden className="h-4 w-4" />
        </Button>
        <PartyRefreshButton onRefresh={refresh.run} refreshing={refresh.busy} refreshOutcome={refresh.failure ? { ok: false, message: refresh.failure.message } : { ok: true }} />
        {children}
      </div>
    </div>
  );
}

/** 「要办的事」那一条：点一枚就只看那几行，再点一次取消。右边是显示已结束的、全部展开收起。什么都没得说时整条不摆，不留空白。 */
export function TaskBar<Task extends string>({
  tasks,
  task,
  onTask,
  ended,
  fold,
  children,
}: {
  tasks: readonly { task: Task; text: string; why: string }[];
  task: Task | '';
  onTask: (task: Task | '') => void;
  ended?: { on: boolean; count: number; title: string; /** 收着的叫什么，平时是「已结束的」。 */ word?: string; onChange: (on: boolean) => void };
  fold?: { unfolded: boolean; titles: readonly [string, string]; onFold: (fold: boolean) => void };
  children?: ReactNode;
}) {
  const showEnded = ended && (ended.on || ended.count > 0);
  const notes = Array.isArray(children) ? children.some(Boolean) : Boolean(children);
  if (!tasks.length && !notes && !showEnded && !fold) return null;
  return (
    <div role="group" aria-label="要办的事" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
      {tasks.length ? <ListFilter aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" /> : null}
      {tasks.map((t) => (
        <button
          key={t.task}
          type="button"
          aria-pressed={task === t.task}
          title={t.why}
          className={
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 leading-5 text-idpxyz-text ' +
            (task === t.task ? 'border-idpxyz-accent bg-idpxyz-activeItem font-medium' : 'border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] hover:border-idpxyz-accent')
          }
          onClick={() => onTask(task === t.task ? '' : t.task)}
        >
          {t.text}
          {task === t.task ? <X aria-hidden className="h-3 w-3" /> : null}
        </button>
      ))}
      {children}
      <span className="ml-auto flex items-center gap-1">
        {ended && showEnded ? (
          <Button size="sm" variant="ghost" className={outline} aria-pressed={ended.on} title={ended.on ? '只看还用得上的' : ended.title} onClick={() => ended.onChange(!ended.on)}>
            <History aria-hidden className="h-3.5 w-3.5" />
            {ended.on ? `隐藏${ended.word ?? '已结束的'}` : `显示${ended.word ?? '已结束的'} ${ended.count} 项`}
          </Button>
        ) : null}
        {fold ? (
          <Button size="sm" variant="ghost" className={outline} title={fold.titles[fold.unfolded ? 0 : 1]} onClick={() => fold.onFold(fold.unfolded)}>
            {fold.unfolded ? <ChevronsDownUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronsUpDown aria-hidden className="h-3.5 w-3.5" />}
            {fold.unfolded ? '全部收起' : '全部展开'}
          </Button>
        ) : null}
      </span>
    </div>
  );
}

/** 列表视图自己的一行：筛选在左，列设置和保存视图在右。检索框在页头，`/` 要聚到那里去。 */
export function ListBar({ parts, input, children }: { parts: WorkbenchHeadParts; input: RefObject<HTMLInputElement | null>; children?: ReactNode }) {
  useLayoutEffect(() => {
    parts.searchRef.current = input.current;
  });
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2">
      {children}
      <span className="ml-auto flex items-center gap-1">
        {parts.settings}
        {parts.saved}
      </span>
    </div>
  );
}
