import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Drawer } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { X } from 'lucide-react';
import { primaryActionClass } from '../../components/primary-action';
import { WorkbenchPageTemplate, type WorkbenchPageTemplateProps } from '../../templates';
import { CopyCode } from '../reference-data/ReferenceStatus';
import { TemplateParts } from './TemplateParts';

type NumberingProps<Row> = Omit<WorkbenchPageTemplateProps<Row>, 'renderDetail'> & {
  detail: ReactNode;
  drawerLabel: string;
};

// 两类规则按工作区可用宽度切换分栏与抽屉。抽屉模式不让工作台另开一份右栏。
export function NumberingWorkbench<Row>({ detail, drawerLabel, selectedKey, ...props }: NumberingProps<Row>) {
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const root = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = root.current!;
    const resize = () => {
      if (el.clientWidth) setCompact(el.clientWidth < 950);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkbenchPageTemplate<Row>
        {...props}
        selectedKey={compact ? null : selectedKey}
        renderDetail={() => detail}
      />
      {active && compact && detail && (
        <Drawer open aria-label={drawerLabel} onOpenChange={open => { if (!open) props.onSelect(null); }}>
          {detail}
        </Drawer>
      )}
    </div>
  );
}

const detailTabs = ['当前规则', '流水使用情况', '变更历史'] as const;
type DetailTab = (typeof detailTabs)[number];

export function NumberingDetail({ title, subtitle, edit, close, children }: {
  title: string;
  subtitle: string;
  edit?: () => void;
  close: () => void;
  children: (tab: DetailTab, select: (next: DetailTab) => void) => ReactNode;
}) {
  const [stored, select] = useTabViewState<DetailTab>(`numbering.${title}.tab`, '当前规则');
  const tab = detailTabs.includes(stored) ? stored : '当前规则';
  const scroll = useTabScroll(`numbering.${title}.${tab}`, true);
  return (
    <div className="flex h-full min-w-0 flex-col bg-idpxyz-bg type-body text-idpxyz-text">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <div>
          <h2 className="type-title font-semibold text-idpxyz-textBright">{title}</h2>
          <p className="text-idpxyz-breadcrumb">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          {edit && (
            <Button size="sm" className={primaryActionClass} onClick={edit}>
              修改编号规则
            </Button>
          )}
          <Button size="icon" variant="ghost" aria-label="关闭详情" onClick={close}>
            <X size={17} />
          </Button>
        </div>
      </div>
      <div className="flex gap-4 border-b border-idpxyz-border px-5">
        {detailTabs.map(name => (
          <button
            type="button"
            key={name}
            aria-pressed={name === tab}
            className="border-b-2 border-transparent py-2 aria-pressed:border-idpxyz-accent aria-pressed:text-idpxyz-accent"
            onClick={() => select(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div key={tab} {...scroll} className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        {children(tab, select)}
      </div>
    </div>
  );
}

export function RuleFacts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 [&_dd]:type-value">{children}</dl>;
}

export function NumberPreview({ title, code, copyLabel, empty, template, documentType, note }: {
  title: string;
  code?: string | null;
  copyLabel: string;
  empty: string;
  template: string;
  documentType?: string;
  note: string;
}) {
  return (
    <div className="space-y-2 rounded-md border border-idpxyz-border bg-idpxyz-editor p-3">
      <p className="text-idpxyz-breadcrumb">{title}</p>
      {code ? (
        <div className="break-all type-value"><CopyCode label={copyLabel} code={code} /></div>
      ) : (
        <span>{empty}</span>
      )}
      <div><TemplateParts template={template} documentType={documentType} /></div>
      <p className="text-idpxyz-breadcrumb">{note}</p>
    </div>
  );
}
