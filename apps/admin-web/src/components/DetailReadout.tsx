import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { FieldLabel } from './FieldHelp';
import './detail-readout.css';

// 非交互式资料卡。标题栏和字段网格共用同一字号与间距，布局由卡片实际宽度决定。
export function DetailReadoutCard({
  icon: Icon,
  title,
  help,
  extra,
  actions,
  children,
}: {
  icon: LucideIcon;
  title: string;
  help?: string;
  /** 标题后的小字（「2 个」「4 位」），弱显。 */
  extra?: string;
  /** 标题条右端的动作（「编辑」「添加…」，票 company-subject-section-edit/01）；只读的读出不给。 */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="detail-readout-card overflow-hidden rounded-lg border border-idpxyz-border bg-idpxyz-bg">
      <div className="flex items-center gap-2 border-b border-idpxyz-border bg-idpxyz-editor px-4 py-2">
        <Icon className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" aria-hidden="true" />
        <h4 className="type-section font-semibold leading-5 text-idpxyz-textBright">
          <FieldLabel label={title} help={help} />
        </h4>
        {extra ? <span className="type-body leading-5 text-idpxyz-breadcrumb">{extra}</span> : null}
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      <div className="px-4 py-3">{children}</div>
    </section>
  );
}

export function DetailReadoutGrid({ children }: { children: ReactNode }) {
  return <dl className="detail-readout-grid">{children}</dl>;
}

/** 空格一律显「—」（spec 公司主体 UX「统一用语」）：只有结论句才用文字，「未配置」一词留给资料状态那种句子。 */
export const absentValueMark = '—';

export function DetailReadoutField({
  label,
  title,
  value,
  mono = false,
  emphasized = false,
  wide = false,
}: {
  label: string;
  /** 标签的悬停说明：标签列固定宽、不折行，放不下的限定语（「税务 / 海关」）进这里。 */
  title?: string;
  /** 字串或已排好版的节点；空串、undefined 与旧写法的「未配置」都算没有。 */
  value?: ReactNode;
  mono?: boolean;
  emphasized?: boolean;
  wide?: boolean;
}) {
  const absent = value === undefined || value === null || value === '' || value === '未配置';
  return (
    <div className={`detail-readout-field ${wide ? 'detail-readout-field-wide' : ''}`}>
      <dt className="type-body leading-6 text-idpxyz-breadcrumb" title={title}>
        {label}
      </dt>
      <dd
        className={`min-w-0 leading-6 ${mono ? 'font-mono type-body' : 'type-value'} ${absent ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-text'} ${emphasized && !absent ? 'font-medium text-idpxyz-textBright' : ''}`}
      >
        {absent ? absentValueMark : value}
      </dd>
    </div>
  );
}
