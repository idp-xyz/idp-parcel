import { useRef, useState, type RefObject } from 'react';
import { Ban, CircleHelp, Columns3, List, ListFilter, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import type { WorkbenchHeadParts } from '../../templates';
import { countryLabel } from '../refdata-names';
import { companyTaskNames, type CompanyTask } from './company-directory';
import { filterSelectClass } from './detail-primitives';
import type { LegalEntityStatusFilter } from './legal-entity-list';
import { KeyTable, linkClass, outline } from './party-workspace-parts';
import { identityStatusLabels } from './presentation';
import { Key } from './SupplyMenu';

export type DirectoryView = 'compare' | 'list';
export interface DirectoryFilter {
  status: LegalEntityStatusFilter;
  country: string;
  task: CompanyTask;
}
export const noDirectoryFilter: DirectoryFilter = { status: 'ALL', country: 'ALL', task: 'all' };
export const directoryViews = [
  { id: 'compare', label: '对照', icon: Columns3, title: '一家公司一列，同一项资料排在同一行（1）' },
  { id: 'list', label: '列表', icon: List, title: '一家公司一行，可以排序、选列、勾选导出（2）' },
] as const;

/** 选了这个条件会剩几家；`null` 是手上的不全，数不出来。 */
export type CountOf = (filter: DirectoryFilter) => number | null;

export function CompanyDirectoryHead({
  parts,
  title,
  summary,
  view,
  bare,
  search,
  filter,
  countries,
  countOf,
  onView,
  onSearch,
  onStage,
  onFilter,
  onHelp,
  onRegister,
}: {
  parts: WorkbenchHeadParts;
  title: string;
  summary: string;
  view: DirectoryView;
  /** 册上还空着、或没有授权看：没有可切、可找、可筛的。 */
  bare: boolean;
  search: string;
  filter: DirectoryFilter;
  countries: readonly string[];
  countOf: CountOf;
  onView: (view: DirectoryView) => void;
  onSearch: (value: string) => void;
  /** 从检索框回到下面；`first` 是要停在第一格。 */
  onStage: (first: boolean) => void;
  onFilter: (next: DirectoryFilter) => void;
  onHelp: () => void;
  onRegister?: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-idpxyz-border px-6 py-3">
      <h1 className="type-title font-semibold text-idpxyz-textBright" title={summary}>
        {title}
      </h1>
      {bare ? null : (
        <>
          <div role="group" aria-label="视图" className="flex gap-0.5 rounded-md border border-idpxyz-border p-0.5 type-body">
            {directoryViews.map(({ id, label, icon: Icon, title: about }) => (
              <button key={id} type="button" className="sw-view" aria-pressed={view === id} title={about} onClick={() => onView(id)}>
                <Icon aria-hidden className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
          <SearchBox inputRef={parts.searchRef} value={search} onChange={onSearch} onStage={onStage} />
          <FilterButton value={filter} countries={countries} countOf={countOf} onApply={onFilter} />
        </>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {view === 'list' && !bare ? (
          <>
            {parts.settings}
            {parts.saved}
          </>
        ) : null}
        <Button variant="ghost" size="icon" className="text-idpxyz-breadcrumb" aria-label="使用说明" title="使用说明（?）" onClick={onHelp}>
          <CircleHelp aria-hidden className="h-4 w-4" />
        </Button>
        {parts.refresh}
        {onRegister ? (
          <Button variant="default" className={primaryActionClass + ' shrink-0 whitespace-nowrap'} onClick={onRegister}>
            <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
            新增公司主体
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function SearchBox({ inputRef, value, onChange, onStage }: { inputRef: RefObject<HTMLInputElement | null>; value: string; onChange: (value: string) => void; onStage: (first: boolean) => void }) {
  return (
    <label className="flex h-8 min-w-[10rem] max-w-sm flex-1 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body focus-within:border-idpxyz-accent">
      <Search aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
      <input
        ref={inputRef}
        value={value}
        aria-label="检索公司主体"
        placeholder="名称、编码或注册号…"
        className="min-w-0 flex-1 text-ellipsis bg-transparent text-idpxyz-text outline-none"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            if (value) onChange('');
            else onStage(false);
          } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
            e.preventDefault();
            onStage(true);
          }
        }}
      />
      {value ? (
        <button type="button" aria-label="清空检索" title="清空（Esc）" onClick={() => onChange('')}>
          <X aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" />
        </button>
      ) : (
        <Key>/</Key>
      )}
    </label>
  );
}

const usedCount = (f: DirectoryFilter) => Number(f.status !== 'ALL') + Number(f.country !== 'ALL') + Number(f.task !== 'all');

function FilterButton({ value, countries, countOf, onApply }: { value: DirectoryFilter; countries: readonly string[]; countOf: CountOf; onApply: (next: DirectoryFilter) => void }) {
  const [draft, setDraft] = useState<DirectoryFilter | null>(null);
  const used = usedCount(value);
  const d = draft ?? value;
  // 每个选项后面写选了它会剩几家，别的条件照这张表单里此刻选着的算。
  const option = (id: string, label: string, change: Partial<DirectoryFilter>) => {
    const count = draft && countOf({ ...d, ...change });
    return (
      <option key={id} value={id}>
        {label}
        {typeof count === 'number' ? `（${count}）` : ''}
      </option>
    );
  };
  const field = (label: string, key: keyof DirectoryFilter, options: React.ReactNode) => (
    <label>
      {label}
      <select aria-label={label} className={filterSelectClass + ' mt-1 w-full'} value={d[key]} onChange={(e) => setDraft({ ...d, [key]: e.target.value })}>
        {options}
      </select>
    </label>
  );
  return (
    <>
      <Button size="sm" variant="outline" className={'h-8 ' + outline} aria-label={used ? `筛选，已用 ${used} 个条件` : '筛选'} onClick={() => setDraft(value)}>
        <SlidersHorizontal aria-hidden className="mr-1 h-3.5 w-3.5" />
        筛选{used ? ` ${used}` : ''}
      </Button>
      <Dialog open={!!draft} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>筛选公司主体</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-3 type-body text-idpxyz-text">
            {field('主体状态', 'status', [option('ALL', '全部状态', { status: 'ALL' }), ...(['EFFECTIVE', 'REGISTERED', 'DEACTIVATED'] as const).map((s) => option(s, identityStatusLabels[s], { status: s }))])}
            {field('要补的资料', 'task', [
              option('all', '不限', { task: 'all' }),
              option('maintenance', companyTaskNames.maintenance, { task: 'maintenance' }),
              ...(Object.keys(companyTaskNames) as (keyof typeof companyTaskNames)[]).filter((t) => t !== 'maintenance').map((t) => option(t, companyTaskNames[t], { task: t })),
            ])}
            {field('注册国家或地区', 'country', [option('ALL', '全部注册地', { country: 'ALL' }), ...countries.map((c) => option(c, countryLabel(c), { country: c }))])}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" className={outline} disabled={!usedCount(d)} onClick={() => setDraft(noDirectoryFilter)}>
              全部重置
            </Button>
            <Button
              variant="default"
              className={primaryActionClass}
              onClick={() => {
                onApply(d);
                setDraft(null);
              }}
            >
              应用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 已用的条件一个一枚，点了就去掉这一个。`note` 是筛的只是这一页时的那句话。 */
export function FilterChips({ value, note, onApply }: { value: DirectoryFilter; note?: string; onApply: (next: DirectoryFilter) => void }) {
  const used = [
    ...(value.status !== 'ALL' ? [{ name: '主体状态', text: identityStatusLabels[value.status], without: { status: 'ALL' as const } }] : []),
    ...(value.task !== 'all' ? [{ name: '要补的资料', text: companyTaskNames[value.task], without: { task: 'all' as const } }] : []),
    ...(value.country !== 'ALL' ? [{ name: '注册地', text: countryLabel(value.country), without: { country: 'ALL' } }] : []),
  ];
  if (!used.length) return null;
  return (
    <div role="group" aria-label="已用的筛选" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-idpxyz-border px-6 py-1.5 type-body">
      {used.map(({ name, text, without }) => (
        <button key={name} type="button" className="bp-chip" title="去掉这个条件" onClick={() => onApply({ ...value, ...without })}>
          <span className="text-idpxyz-breadcrumb">{name}</span>
          {text}
          <X aria-hidden className="h-3 w-3 text-idpxyz-breadcrumb" />
        </button>
      ))}
      {used.length > 1 ? (
        <button type="button" className="ml-1 text-idpxyz-accent hover:underline" onClick={() => onApply(noDirectoryFilter)}>
          清除筛选
        </button>
      ) : null}
      {note ? <span className="ml-auto text-idpxyz-breadcrumb">{note}</span> : null}
    </div>
  );
}

export interface DirectoryTask {
  task: Exclude<CompanyTask, 'all' | 'maintenance'>;
  count: number;
}
/**
 * 要办的事，一件一枚。对照里各家都在眼前，点了就跳到要补的那一格，再点看下一处；列表里一家只有一行，点了只留这几家。
 */
export function CompanyTasks({ tasks, view, active, scope, checking, unread, onTask, onRetry }: { tasks: readonly DirectoryTask[]; view: DirectoryView; active: CompanyTask; scope: string; checking: boolean; unread: number; onTask: (task: DirectoryTask['task']) => void; onRetry: () => void }) {
  if (!tasks.length && !checking && !unread) return null;
  const filters = view === 'list';
  return (
    <div role="group" aria-label="要办的事" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
      <ListFilter aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb" />
      {tasks.map(({ task, count }) => {
        const on = filters && active === task;
        return (
          <button
            key={task}
            type="button"
            aria-pressed={filters ? on : undefined}
            title={filters ? (on ? '看回全部' : '只看这几家') : '跳到要补的那一格，再点看下一处'}
            className={'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 leading-5 text-idpxyz-text ' + (on ? 'border-idpxyz-accent bg-idpxyz-activeItem font-medium' : 'border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] hover:border-idpxyz-accent')}
            onClick={() => onTask(task)}
          >
            {scope}
            {count} 家{companyTaskNames[task]}
            {on ? <X aria-hidden className="h-3 w-3" /> : null}
          </button>
        );
      })}
      {checking ? (
        <span role="status" className="text-idpxyz-breadcrumb">
          正在核对资料…
        </span>
      ) : null}
      {unread ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
          <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
          {unread} 家的资料没读到
          <button type="button" className={linkClass} onClick={onRetry}>
            重试
          </button>
        </span>
      ) : null}
    </div>
  );
}

export function DirectoryHelp({ open, view, mayWrite, onClose }: { open: boolean; view: DirectoryView; mayWrite: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const common: [string, string][] = [
    ['切换两个视图', '1 2'],
    ['检索', '/'],
    ['关闭右栏，取消拖动', 'Esc'],
    ...(mayWrite ? [['新增公司主体', 'N'] as [string, string]] : []),
  ];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={(e) => { e.preventDefault(); closeRef.current?.focus(); }}>
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>使用说明</DialogTitle>
            <DialogDescription className="mt-1">公司主体用于我方签约、开票和结算。客户和供应商请在「往来单位」登记。</DialogDescription>
          </div>
          <Button ref={closeRef} variant="ghost" size="icon" aria-label="关闭使用说明" onClick={onClose}>
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </DialogHeader>
        {/* 全文是运营的话：不出现「责任法人」「修订」「身份」这些领域词。 */}
        <DialogBody className="space-y-5 type-body leading-6 text-idpxyz-text">
          {view === 'compare' ? (
            <KeyTable title="在对照里" lines={[['在格子间移动', '↑ ↓ ← →'], ['打开详情，空着的直接填', 'Enter'], ['复制这一格', 'C'], ...(mayWrite ? [['修改这一格', 'E'] as const] : []), ['全部展开', 'Shift + →'], ['全部收起', 'Shift + ←'], ...common, ['更多操作', '右键']]} />
          ) : (
            <KeyTable title="在列表里" lines={[['换上一家、下一家', '↑ ↓'], ...common]} />
          )}
          {view === 'compare' ? (
            <section>
              <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
              <ul className="space-y-1.5">
                <li>公司左右拖：换先后，只改你自己看到的</li>
                {mayWrite ? (
                  <>
                    <li>联系人放到另一家公司：把这位也加过去；放到别的用途：让这位兼管</li>
                    <li>地址放到办公地址或通信地址那一行：照着填上，哪家公司都行</li>
                  </>
                ) : null}
              </ul>
              {mayWrite ? <p className="mt-2 text-idpxyz-breadcrumb">松手只打开填好内容的表单，保存前不会改动任何资料。</p> : null}
            </section>
          ) : null}
          <section>
            <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">登记与开票</h3>
            <p>登记主体后，补充注册地址和开票主抬头。主体与开票资料都生效了，开票资料显示「可开票」。</p>
          </section>
          <section>
            <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">资料维护</h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>「主体信息待补」是注册地或注册号没登，或关联的往来单位查不到。</li>
              <li>注册地或注册号录错了，在详情的「更多动作」中更正。换了法人要新增一家公司。</li>
              <li>停用后不能恢复，已有单据保留。</li>
            </ul>
          </section>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
