import './record-detail.css';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { Maximize2, X, type LucideIcon } from 'lucide-react';
import { TabCountBadge } from '../components/TabCountBadge';
import { useTabScroll } from './workspace-view-state';
import { WorkspaceTabLabel } from './workspace-tab-icons';
import type { WorkspaceTabId } from './workspace-tabs';

/** 右栏里的带关闭，看的东西有自己的对象页时再带「在新标签打开」；对象页里的只有返回，回的不是同名列表时用 backLabel 写明回哪一页。 */
type Placement =
  | { onOpen?: () => void; onClose: () => void; onBack?: never; backLabel?: never }
  | { onBack: () => void; backLabel?: string; onOpen?: never; onClose?: never };

export function RecordDetailHeader({
  mark,
  title,
  status,
  actions,
  meta,
  children,
  onOpen,
  onClose,
  onBack,
  backLabel = '返回列表',
}: Placement & {
  mark: ReactNode;
  title: ReactNode;
  status: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 space-y-2 border-b border-idpxyz-border px-5 pb-3 pt-4">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="flex min-w-0 max-w-full items-center gap-2">
            {mark}
            <h2 className="min-w-0 max-w-full truncate type-title font-semibold text-idpxyz-textBright">{title}</h2>
          </div>
          {status}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {actions}
          {onOpen ? (
            <Button
              className="text-idpxyz-breadcrumb"
              variant="ghost"
              size="icon"
              onClick={onOpen}
              aria-label="在新标签打开对象页"
              title="在新标签打开对象页"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          {onClose ? (
            <Button className="text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          {onBack ? (
            <Button variant="outline" size="sm" className="type-body text-idpxyz-breadcrumb" onClick={onBack}>
              {backLabel}
            </Button>
          ) : null}
        </div>
      </div>
      {meta ? <dl className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">{meta}</dl> : null}
      {children}
    </div>
  );
}

export type RecordDetailItems<T extends string> = readonly [RecordDetailTab<T>, ...RecordDetailTab<T>[]];
type RecordDetailTab<T extends string> = {
  id: T;
  icon: WorkspaceTabId | LucideIcon;
  label?: string;
  count?: number | null;
  countTitle?: string;
  content: ReactNode;
};

// 尚未加载的计数占位，换行时不移动相邻标签。未配置计数的标签不占位。
function Count({ count, title }: { count?: number | null; title?: string }) {
  if (count === undefined) return null;
  if (count === null)
    return (
      <span aria-hidden="true" className="invisible">
        <TabCountBadge count={0} />
      </span>
    );
  return (
    <span title={title}>
      <TabCountBadge count={count} />
    </span>
  );
}

export function RecordDetailTabs<T extends string>({
  items,
  active,
  onChange,
  scrollKey,
}: {
  items: RecordDetailItems<T>;
  active: T;
  onChange: (value: T) => void;
  scrollKey: string;
}) {
  const current = items.find((t) => t.id === active) ?? items[0];
  const scroll = useTabScroll(scrollKey + '.' + current.id, true);
  // 仅保活访问过的页签。组件内的临时输入不写入工作区快照。
  const [visited, setVisited] = useState<ReadonlySet<T>>(() => new Set([current.id]));
  useLayoutEffect(() => {
    setVisited((prev) => (prev.has(current.id) ? prev : new Set(prev).add(current.id)));
  }, [current.id]);
  return (
    <Tabs
      value={current.id}
      onValueChange={(id) => {
        const item = items.find((i) => i.id === id);
        if (item) onChange(item.id);
      }}
      className="record-detail-tabs flex min-h-0 flex-1 flex-col gap-0"
    >
      <TabsList className="mx-5 mt-2 h-9 w-auto shrink-0 gap-5 overflow-x-auto">
        {items.map(({ id, icon: Icon, label, count, countTitle }) => (
          <TabsTrigger
            key={id}
            value={id}
            className="shrink-0 px-0 type-body font-medium text-idpxyz-breadcrumb data-[state=active]:text-idpxyz-accent"
          >
            {typeof Icon === 'string' ? (
              <WorkspaceTabLabel id={Icon}>{label}</WorkspaceTabLabel>
            ) : (
              <>
                <Icon aria-hidden="true" size={14} className="shrink-0 text-current" />
                {label}
              </>
            )}
            <Count count={count} title={countTitle} />
          </TabsTrigger>
        ))}
      </TabsList>
      {/* relative：签里给读屏的隐藏文字是绝对定位，不圈在这里会把外层撑高，一聚焦整页就跟着滚走。 */}
      <div {...scroll} className="relative min-h-0 flex-1 overflow-y-auto px-5 py-3" data-detail-scroll="">
        <div className="w-full">
          {items.map(({ id, content }) =>
            visited.has(id) || current.id === id ? (
              <TabsContent key={id} value={id} forceMount className="mt-0 data-[state=inactive]:hidden">
                {content}
              </TabsContent>
            ) : null,
          )}
        </div>
      </div>
    </Tabs>
  );
}
