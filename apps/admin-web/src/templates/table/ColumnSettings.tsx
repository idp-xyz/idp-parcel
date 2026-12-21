import { useRef, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { ArrowDown, ArrowUp, Columns3, GripVertical, RotateCcw, X } from 'lucide-react';
import { clampWidth, minWidth, maxWidth, moveColumn, type Preferences, type ColumnPreference, type VirtualRows } from './preferences';

interface Settings {
  current: Preferences;
  defaults: Preferences;
  labels: Map<string, string>;
  collapsed: ReadonlySet<string>;
  save: (next: Preferences) => void;
  policy?: VirtualRows;
}
const field = 'min-w-0 rounded border border-idpxyz-border bg-idpxyz-editor px-2 py-1 type-body text-idpxyz-textBright';

export function ColumnSettings(props: Settings) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" size="icon" variant="ghost" aria-label="列设置" title="列设置" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Columns3 className="h-4 w-4" aria-hidden="true" />
      </Button>
      {open && <Editor {...props} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function Editor({ current, defaults, labels, collapsed, save, policy, close }: Settings & { close: () => void }) {
  const [draft, setDraft] = useState(current);
  const drag = useRef<number | null>(null);
  const columns = draft.columns;
  const count = columns.filter(c => !c.hidden).length;
  const change = (index: number, patch: Partial<ColumnPreference>) =>
    setDraft({ ...draft, columns: columns.map((c, i) => i === index ? { ...c, ...patch } : c) });
  const move = (from: number, to: number) => setDraft({ ...draft, columns: moveColumn(columns, from, to) });
  const grid = 'grid grid-cols-[1.25rem_minmax(7rem,1fr)_5rem_6rem_4.5rem] items-center gap-2';
  return (
    <DialogContent size="xl" className="flex max-h-[88vh] flex-col">
      <DialogHeader>
        <div>
          <DialogTitle>列设置</DialogTitle>
          <DialogDescription className="mt-1">
            拖动或用上下箭头调整顺序。固定列优先靠左或靠右，窄栏会自动收起部分列。
          </DialogDescription>
        </div>
        <Button type="button" size="icon" variant="ghost" aria-label="关闭" onClick={close}><X className="h-4 w-4" /></Button>
      </DialogHeader>
      <form className="flex min-h-0 flex-col" onSubmit={event => { event.preventDefault(); save(draft); close(); }}>
        <DialogBody className="min-h-0 overflow-auto">
          <div className="min-w-[26rem]">
            <div className={grid + ' mb-1 type-caption text-idpxyz-textMuted'}>
              <span /><span aria-live="polite">显示列（{count}/{columns.length}）</span><span>宽度（像素）</span><span>固定位置</span><span className="text-center">顺序</span>
            </div>
            {columns.map((c, i) => {
              const label = labels.get(c.id);
              const position = '第 ' + (i + 1) + ' 列，';
              return (
                <div key={c.id} className={grid + ' border-t border-idpxyz-border py-1.5 type-body'}
                  onDragOver={e => { if (drag.current !== null) e.preventDefault(); }}
                  onDrop={e => {
                    e.preventDefault();
                    if (drag.current !== null) move(drag.current, i);
                    drag.current = null;
                  }}>
                  <span draggable className="cursor-grab text-idpxyz-textMuted" title="拖动调整顺序"
                    onDragStart={e => { drag.current = i; e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; }}
                    onDragEnd={() => { drag.current = null; }}>
                    <GripVertical className="h-4 w-4" />
                  </span>
                  <label className="flex min-w-0 items-center gap-2">
                    <input type="checkbox" className="accent-idpxyz-accent" aria-label={position + '显示' + label}
                      checked={!c.hidden} disabled={!c.hidden && count === 1}
                      onChange={e => change(i, { hidden: !e.target.checked })} />
                    <span className="truncate" title={label}>{label}</span>
                    {collapsed.has(c.id) && !c.hidden && <span className="shrink-0 type-caption text-idpxyz-textMuted">已收起</span>}
                  </label>
                  <input className={field} type="number" min={minWidth} max={maxWidth} step="1" placeholder="自动"
                    value={c.width ?? ''} aria-label={position + label + '列宽'}
                    onChange={e => change(i, { width: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
                  <select className={field} aria-label={position + label + '固定位置'} value={c.pin ?? ''}
                    onChange={e => change(i, { pin: e.target.value === 'left' ? 'left' : e.target.value === 'right' ? 'right' : undefined })}>
                    <option value="">不固定</option><option value="left">左侧</option><option value="right">右侧</option>
                  </select>
                  <div className="flex justify-center">
                    <Button type="button" size="icon" variant="ghost" disabled={i === 0} aria-label={position + '上移' + label} onClick={() => move(i, i - 1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                    <Button type="button" size="icon" variant="ghost" disabled={i === columns.length - 1} aria-label={position + '下移' + label} onClick={() => move(i, i + 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  </div>
                </div>
              );
            })}
          </div>
          {policy && (
            <label className="mt-3 flex flex-wrap items-center gap-2 border-t border-idpxyz-border pt-3 type-body">
              长列表显示
              <select className={field} value={draft.mode} onChange={e => setDraft({ ...draft, mode: e.target.value as Preferences['mode'] })}>
                <option value="auto">自动（满 {policy.threshold} 行启用虚拟滚动）</option>
                <option value="standard">完整渲染</option>
                <option value="virtual">虚拟滚动</option>
              </select>
              <span className="type-caption text-idpxyz-textMuted">使用浏览器查找或打印时，请选完整渲染。</span>
            </label>
          )}
        </DialogBody>
        <div className="flex shrink-0 items-center gap-2 border-t border-idpxyz-border px-5 py-3">
          <Button type="button" size="sm" variant="ghost" className="mr-auto" onClick={() => setDraft(defaults)}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" />恢复默认
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={close}>取消</Button>
          <Button type="submit" size="sm">应用</Button>
        </div>
      </form>
    </DialogContent>
  );
}

export function ResizeHandle({ label, width, resize }: { label: string; width: number; resize: (width?: number) => void }): ReactNode {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <span role="separator" tabIndex={0} aria-orientation="vertical" aria-label={'调整' + label + '列宽'}
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={clampWidth(width)}
      title="拖动或按左右键调整列宽，双击恢复自动宽度"
      className="absolute inset-y-0 right-0 z-10 flex w-2 touch-none select-none items-center justify-center hover:cursor-col-resize hover:bg-idpxyz-activeItem focus-visible:outline-idpxyz-accent"
      onDoubleClick={() => resize()}
      onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const actual = e.currentTarget.parentElement?.offsetWidth ?? width;
        if (e.key === 'Enter') resize();
        else if (e.key === 'Home' || e.key === 'End') resize(e.key === 'Home' ? minWidth : maxWidth);
        else resize(clampWidth(actual + (e.key === 'ArrowLeft' ? -8 : 8)));
      }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        start.current = { x: e.clientX, width: e.currentTarget.parentElement?.offsetWidth ?? width };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (start.current) e.currentTarget.style.transform = 'translateX(' + (e.clientX - start.current.x) + 'px)';
      }}
      onLostPointerCapture={e => { start.current = null; e.currentTarget.style.transform = ''; }}
      onPointerUp={e => {
        if (start.current && Math.abs(e.clientX - start.current.x) >= 2) resize(clampWidth(start.current.width + e.clientX - start.current.x));
      }}>
      <span className="h-3 w-px bg-idpxyz-border" />
    </span>
  );
}
