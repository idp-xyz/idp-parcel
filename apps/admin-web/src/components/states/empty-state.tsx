import type { ReactNode } from 'react';
import { Inbox, SearchX } from 'lucide-react';
import { sidebarIconMap } from '../../navigation';
import { moduleIdOfTab } from '../../shell/workspace-state';
import { useCurrentTabId } from '../../templates/current-tab';

export interface EmptyStateProps {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}

/** 图标跟随自己的工作区标签。隐藏的标签仍然挂载，不能从当前地址栏推断业务。 */
export function EmptyState({ title = '暂无记录', description, action, compact }: EmptyStateProps) {
  const tab = useCurrentTabId();
  const Icon = (tab && sidebarIconMap[moduleIdOfTab(tab)]) || Inbox;
  return (
    <EmptyMessage compact={compact} icon={<Icon size={compact ? 19 : 25} strokeWidth={1.65} />} action={action}>
      <h3 className="type-section font-semibold leading-5 text-idpxyz-textBright">{title}</h3>
      {description && <div className="mt-1.5 type-body leading-5 text-idpxyz-textMuted">{description}</div>}
    </EmptyMessage>
  );
}

interface NoResultsProps {
  message: ReactNode;
  onClear?: () => void;
  search?: { value: string; onChange: (value: string) => void };
  /** 眼下没列出来的那一批里有对得上的：给一枚去看的按钮。 */
  elsewhere?: { label: string; onClick: () => void };
  compact?: boolean;
}

/** 本页筛空时保留调用方的范围提示和翻页入口，不能据此断定整本册为空。 */
export function NoResults({ message, onClear, search, elsewhere, compact }: NoResultsProps) {
  // 清空关键词要保留当前货主、仓库、状态等范围。无关键词时才用页面提供的筛选重置。
  const clear = search?.value ? () => search.onChange('') : onClear;
  const button = (label: string, onClick: () => void) => (
    <button type="button" className="rounded border border-idpxyz-border px-3 py-1.5 type-body text-idpxyz-text hover:bg-idpxyz-hover focus-visible:outline-idpxyz-accent" onClick={onClick}>
      {label}
    </button>
  );
  return (
    <EmptyMessage
      filtered
      compact={compact}
      icon={<SearchX size={compact ? 19 : 25} strokeWidth={1.65} />}
      action={(elsewhere || clear) && (
        <>
          {elsewhere && button(elsewhere.label, elsewhere.onClick)}
          {clear && button(search?.value ? '清空搜索' : '清除筛选', clear)}
        </>
      )}
    >
      <div className="type-body leading-5 text-idpxyz-text">{message}</div>
    </EmptyMessage>
  );
}

interface EmptyMessageProps {
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  filtered?: boolean;
}

function EmptyMessage({ icon, children, action, compact, filtered }: EmptyMessageProps) {
  // 用剩余高度分配上下留白。矮窗先压缩留白，文案和动作仍按内容高度排布。
  const layout = compact ? 'py-6' : 'min-h-full self-stretch grid-rows-[1fr_auto_3fr] py-5';
  const badge = compact ? 'mb-2 h-9 w-9' : 'mb-3 h-12 w-12';
  return (
    <div data-empty-state={filtered ? 'filtered' : 'records'} className={`grid w-full min-w-0 justify-items-center px-4 ${layout}`}>
      <div className={`w-full min-w-0 max-w-[480px] text-center [overflow-wrap:anywhere] ${compact ? '' : 'row-start-2'}`}>
        <span aria-hidden="true" className={`mx-auto flex items-center justify-center rounded-full bg-idpxyz-activeItem text-idpxyz-textMuted ${badge}`}>
          {icon}
        </span>
        <div role="status">{children}</div>
        {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
      </div>
    </div>
  );
}
