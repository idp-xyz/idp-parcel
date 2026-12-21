import { useTabViewState } from '../../templates/workspace-view-state';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeftRight, CircleHelp, X } from 'lucide-react';
import { Button, Drawer } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { listUnits, type UnitRecord } from './api';
import { CopyCode } from './ReferenceStatus';
import { ReferenceDialog } from './ReferenceDialogs';
import {
  countByUnitCategory,
  countSummary,
  filterUnits,
  noMatchNote,
  referenceViewState,
  unitCategoryLabel,
  unitConversionText,
} from './rows';
import { useCatalogue } from './use-catalogue';
import { QuickConversion, type ConversionDraft } from './UnitConverter';
import { UnitDetail } from './UnitDetail';

function unitColumns(rows: UnitRecord[]): WorkbenchColumn<UnitRecord>[] {
  return [
    { key: 'code', header: '代码', width: '102px', render: (row) => <CopyCode code={row.code} /> },
    {
      key: 'name',
      header: '单位名称',
      render: (row) => (
        <>
          <div className="truncate font-medium text-idpxyz-textBright" title={row.nameZh}>
            {row.nameZh}
          </div>
          <div className="truncate text-idpxyz-breadcrumb" title={row.nameEn}>
            {row.nameEn}
          </div>
        </>
      ),
    },
    { key: 'symbol', header: '符号', width: '78px', minListWidth: 338, render: (row) => <span className="font-mono">{row.symbol}</span> },
    { key: 'category', header: '类别', width: '110px', minListWidth: 660, render: (row) => unitCategoryLabel(row.category) },
    {
      key: 'conversion',
      header: '基准换算',
      width: '40%',
      minListWidth: 525,
      render: (row) => {
        if (row.code === row.baseUnit) return <span className="rounded bg-idpxyz-activeItem px-2 py-1 text-idpxyz-accent">基准单位</span>;
        const base = rows.find((item) => item.code === row.baseUnit);
        return (
          <span className="whitespace-normal font-mono tabular-nums" title={unitConversionText(row, rows)}>
            {base && row.factorToBase !== '1' ? `1 ${row.symbol} = ${row.factorToBase} ${base.symbol}` : unitConversionText(row, rows)}
          </span>
        );
      },
    },
  ];
}

function UnitHelp({ close }: { close: () => void }) {
  return (
    <ReferenceDialog title="计量单位使用说明" close={close}>
      <p>目录由系统维护，无需启用。基准单位用于同类换算，各业务表单可选的单位以表单为准。</p>
      <p>按 / 聚焦搜索。可查系统代码、国际代码、名称和符号，支持公斤、公分、lbs 等常用写法。用方向键浏览，按 Esc 收起详情。</p>
      <p>点开一行即可换算，或用右上角的「单位换算」选择常用组合。交换单位时保留输入的数值。逗号只用于千分位，小数使用点。</p>
      <p>等号表示精确值，约等号表示按六位有效数字四舍五入。换算结果仅供核对，计费重量由价卡规则确定。</p>
    </ReferenceDialog>
  );
}

export function UnitWorkspace() {
  const catalogue = useCatalogue(listUnits);
  const { answer } = catalogue;
  const rows = answer?.kind === 'outcome' ? answer.body.units : [];
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const container = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [category, setCategory] = useTabViewState('UnitWorkspace.category', 'ALL');
  const [search, setSearch] = useTabViewState('UnitWorkspace.search', '');
  const [more, setMore] = useTabViewState('UnitWorkspace.more', false);
  const [modal, setModal] = useState<'quick' | 'help' | null>(null);
  const [selectedCode, setSelectedCode] = useTabViewState<string | null>('units.selected', null);
  const [draft, setDraft] = useState<ConversionDraft | null>(() => selectedCode ? { from: selectedCode, amount: '1' } : null);
  // 按实际可用宽度收起分栏，兼顾侧栏展开、拖动和窄窗口。
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth) setCompact(el.clientWidth < 940);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const visible = filterUnits(rows, { category, search, more });
  const expandable = !!search.trim() && (more || filterUnits(rows, { category, search, more: true }).length > visible.length);
  const selectCategory = (next: string) => {
    setCategory(next);
    setMore(false);
  };
  const changeSearch = (text: string) => {
    setSearch(text);
    setMore(false);
  };
  const reset = () => {
    setCategory('ALL');
    changeSearch('');
  };
  const onSelect = (code: string | null) => {
    setSelectedCode(code);
    setDraft((previous) => (!code ? null : previous?.from === code ? previous : { from: code, amount: '1' }));
  };
  const close = () => onSelect(null);
  const changeConversion = (next: ConversionDraft) => {
    // 详情切换同类来源时，仅清掉会隐藏新行的检索条件。
    if (!visible.some((row) => row.code === next.from)) changeSearch('');
    setSelectedCode(next.from);
    setDraft(next);
  };
  const selected = visible.find((row) => row.code === draft?.from);
  const detail = selected && draft && <UnitDetail unit={selected} rows={rows} draft={draft} onChange={changeConversion} close={close} />;
  const categories = [{ value: 'ALL', label: '全部', count: rows.length }, ...countByUnitCategory(rows)];
  return (
    <div ref={container} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkbenchPageTemplate<UnitRecord>
        title="计量单位"
        subtitle="查询标准计量单位及换算关系。"
        titleHelp={
          <button aria-label="使用说明" title="使用说明" className="text-idpxyz-breadcrumb" onClick={() => setModal('help')}>
            <CircleHelp size={15} />
          </button>
        }
        primaryAction={
          rows.length > 0 && (
            <Button className={primaryActionClass} size="sm" onClick={() => setModal('quick')}>
              <ArrowLeftRight size={15} />
              单位换算
            </Button>
          )
        }
        onRefresh={catalogue.retry}
        refreshing={catalogue.refreshing}
        search={{ value: search, onChange: changeSearch, placeholder: '搜代码、名称、符号…' }}
        statusChips={
          rows.length
            ? categories.map(({ value, label, count }) => ({
                id: value,
                label,
                count,
                active: category === value,
                onClick: () => selectCategory(category === value ? 'ALL' : value),
              }))
            : undefined
        }
        extraFilters={
          <>
            {search && (
              <button
                type="button"
                className="inline-flex items-center gap-1 type-body text-idpxyz-breadcrumb"
                onClick={() => changeSearch('')}
              >
                <X size={14} />
                清除搜索
              </button>
            )}
            {expandable && (
              <button type="button" className="type-body text-idpxyz-accent hover:underline" onClick={() => setMore(!more)}>
                {more ? '仅看精确结果' : '查看更多相关结果'}
              </button>
            )}
            {category !== 'ALL' && (
              <button
                type="button"
                className="inline-flex items-center gap-1 type-body text-idpxyz-breadcrumb"
                onClick={() => selectCategory('ALL')}
              >
                <X size={14} />
                清除类别
              </button>
            )}
          </>
        }
        toolbarRight={rows.length > 0 && countSummary(rows.length, visible.length, '个单位')}
        columns={unitColumns(rows)}
        rows={visible}
        rowKey={(row) => row.code}
        selectedKey={compact ? null : (draft?.from ?? null)}
        onSelect={onSelect}
        noMatchText={noMatchNote('单位')}
        onClearFilters={reset}
        renderDetail={() => detail}
        viewState={referenceViewState(
          answer,
          rows.length,
          catalogue.retry,
          moduleInfoById['reference-data'],
          'GET /reference-data/units',
          '计量单位',
        )}
      />
      {active && compact && detail && !modal && (
        <Drawer
          open
          aria-label="单位详情"
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          {detail}
        </Drawer>
      )}
      {active && modal === 'help' && <UnitHelp close={() => setModal(null)} />}
      {active && modal === 'quick' && rows.length > 0 && (
        <QuickConversion
          rows={rows}
          initial={selected && draft ? draft : { from: rows[0].code, amount: '1' }}
          close={() => setModal(null)}
        />
      )}
    </div>
  );
}
