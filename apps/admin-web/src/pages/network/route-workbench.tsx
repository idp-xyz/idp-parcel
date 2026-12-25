import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { TechnicalDetails, type TechnicalRow } from '../../components/TechnicalDetails';
import type { RowStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';

// 登记册各页共用的几件：切册的一排签、右栏详情、技术行。

export type { RowStatus };

/** 切册签：与工具条的状态胶囊同一种按钮样子，当前册高亮。 */
export function SectionTabs<Id extends string>({
  sections,
  active,
  onChange,
}: {
  sections: readonly { id: Id; label: string }[];
  active: Id;
  onChange: (id: Id) => void;
}) {
  return (
    <>
      {sections.map((section) => (
        <button
          key={section.id}
          type="button"
          aria-pressed={section.id === active}
          onClick={() => onChange(section.id)}
          className={`rounded px-2 py-1 type-body transition-colors ${
            section.id === active
              ? 'bg-idpxyz-activeItem font-medium text-idpxyz-textBright ring-1 ring-idpxyz-accent'
              : 'text-idpxyz-breadcrumb hover:bg-idpxyz-hover hover:text-idpxyz-text'
          }`}
        >
          {section.label}
        </button>
      ))}
    </>
  );
}

export interface DetailFact {
  label: string;
  value: ReactNode;
}

/**
 * 右栏详情：头部是对象名与状态胶囊，下面几格业务事实，正文人话，动作区，底部「技术详情」收编号、版本、引用与原码。
 * 形状照异常区的 ExceptionDetailPanel。
 */
export function RecordDetailPanel({
  title,
  mono = true,
  status,
  subtitle,
  facts,
  children,
  actions,
  technical,
  onClose,
}: {
  title: string;
  mono?: boolean;
  status?: RowStatus;
  subtitle?: ReactNode;
  facts: DetailFact[];
  children?: ReactNode;
  actions?: ReactNode;
  technical: TechnicalRow[];
  onClose: () => void;
}) {
  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={title}>
      <div className="border-b border-idpxyz-border px-5 pb-3 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                className={`truncate type-title font-semibold text-idpxyz-textBright ${mono ? 'font-mono' : ''}`.trim()}
                title={title}
              >
                {title}
              </h2>
              {status ? <RowStatusPill status={status} /> : null}
            </div>
            {subtitle ? <p className="mt-0.5 type-body text-idpxyz-breadcrumb">{subtitle}</p> : null}
          </div>
          <Button
            className="shrink-0 text-idpxyz-breadcrumb"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="关闭详情"
            title="关闭（Esc）"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {facts.length > 0 ? (
          <dl className="grid grid-cols-2 gap-2.5">
            {facts.map((fact) => (
              <div key={fact.label} className="min-w-0 rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
                <dt className="type-body text-idpxyz-breadcrumb">{fact.label}</dt>
                <dd className="mt-0.5 break-words type-body font-semibold leading-snug text-idpxyz-textBright">{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {children ? <div className="mt-4 space-y-2 type-body leading-5 text-idpxyz-breadcrumb">{children}</div> : null}
        {actions ? <div className="mt-4">{actions}</div> : null}
        <TechnicalDetails className="mt-4" rows={technical} />
      </div>
    </div>
  );
}

/** 版本、引用这类可缺席的技术行：空的不进折叠。 */
export function techRows(rows: readonly { label: string; value: string | undefined }[]): TechnicalRow[] {
  return rows.filter((row): row is TechnicalRow => (row.value ?? '').trim() !== '');
}
