import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Clock, Settings2, AlertTriangle, X } from 'lucide-react';
import { Button, Drawer, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner } from '../../components/status-tone';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { useMayWriteRegistry } from '../use-operator-grants';
import { readDocumentNumbering, type ApiResult, type DocumentNumberingReadBody } from './api';
import {
  countRuleRows,
  filterRuleRows,
  ruleCountSummary,
  ruleRowsOf,
  numberingZoneStateOf,
  type RuleDraft,
  type RuleRow,
  type SourceFilter,
} from './rows';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { MasterRulesPage } from './MasterRulesPage';
import { RuleDetailPanel } from './RuleDetailPanel';
import { ScrambleSecretDialog } from './ScrambleSecretDialog';
import { TimeZoneDialog } from './TimeZoneDialog';
import { TemplateParts } from './TemplateParts';
import { NewFormatForm } from './NewFormatForm';
import { WithdrawDialog, link } from './ChangeFields';
import { pendingVersions, nextLocalDay } from './planning';

function useRulebook() {
  const [answer, set] = useState<ApiResult<DocumentNumberingReadBody> | null>(null);
  const [tick, bump] = useState(0);
  const [refreshing, mark] = useState(false);
  const reload = useCallback(() => {
    mark(true);
    bump((n) => n + 1);
  }, []);
  const [last, setLast] = useState<DocumentNumberingReadBody>();
  useEffect(() => {
    let current = true;
    void readDocumentNumbering().then((result) => {
      if (!current) return;
      set(result);
      if (result.kind === 'outcome') setLast(result.body);
      mark(false);
    });
    return () => {
      current = false;
    };
  }, [tick]);
  const body = answer?.kind === 'outcome' ? answer.body : null;
  useEffect(() => {
    if (!body) return;
    const zone = body.numberingTimeZone.timeZone;
    const midnight = zone ? nextLocalDay(body.at, zone) : Infinity;
    const plans = [...body.numberingTimeZoneVersions, ...body.documentTypes.flatMap((t) => t.versions)];
    const due = pendingVersions(plans, body.at)[0];
    const next = Math.min(due ? Date.parse(due.effectiveFrom) : Infinity, midnight);
    const timer = Number.isFinite(next)
      ? window.setTimeout(reload, Math.min(2147483647, Math.max(0, next - Date.parse(body.at)) + 80))
      : undefined;
    const wake = () => {
      if (!document.hidden) reload();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [body, reload]);
  return { answer, body, last, reload, refreshing };
}

const issuer = (row: RuleRow) => row.record.dateTimeZone.source === 'ISSUER_BUSINESS_TIME_ZONE';
function columns(at: string): WorkbenchColumn<RuleRow>[] {
  return [
    {
      key: 'name',
      header: '单据类型',
      width: '142px',
      render: (r) => (
        <>
          <div className="font-medium text-idpxyz-textBright">{r.type.name}</div>
          {r.area !== r.type.name && <div className="text-idpxyz-breadcrumb">{r.area}</div>}
        </>
      ),
    },
    {
      key: 'example',
      header: '编号示例',
      render: (r) =>
        r.sample ? (
          <span className="break-all font-mono tabular-nums">{r.sample}</span>
        ) : (
          <span className="text-idpxyz-breadcrumb">{r.dateZone.withoutNumber ? '待设置时区' : '暂无公司时区示例'}</span>
        ),
    },
    { key: 'format', header: '编号格式', minListWidth: 884, render: (r) => <TemplateParts template={r.template} documentType={r.code} /> },
    { key: 'reset', header: '重置周期', width: '94px', minListWidth: 635, render: (r) => r.reset.short },
    {
      key: 'usage',
      header: '流水使用情况',
      width: '146px',
      minListWidth: 1120,
      render: (r) => (
        <span className="tabular-nums">{issuer(r) ? '按开立方查询' : r.usage.short === '—' ? '暂无记录' : r.usage.short}</span>
      ),
    },
    {
      key: 'source',
      header: '规则来源',
      width: '125px',
      minListWidth: 524,
      render: (r) => <StatusPill code={r.source} scope="document-numbering-source" />,
    },
    {
      key: 'status',
      header: '出号状态',
      width: '158px',
      minListWidth: 409,
      render: (r) => {
        const next = pendingVersions(r.record.versions, at)[0];
        return (
          <div className="space-y-1">
            <StatusPill
              tone={r.dateZone.withoutNumber ? 'warn' : issuer(r) ? 'info' : 'good'}
              label={r.dateZone.withoutNumber ? '暂不出号' : issuer(r) ? r.dateZone.short.replace('的业务时区', '时区') : '可出号'}
            />
            {next && (
              <p className="text-idpxyz-breadcrumb" title={formatInstant(next.effectiveFrom)}>
                有待生效规则
              </p>
            )}
          </div>
        );
      },
    },
  ];
}

type Editor = { code: string; draft: RuleDraft };
function numberingTab() {
  return hashQueryValue(window.location.hash, 'tab') === 'master' ? 'master' : 'documents';
}

export function DocumentNumberingPage() {
  const [tab, setTab] = useState(numberingTab);
  useOwnAddressChange(() => setTab(numberingTab()));
  const open = (next: string) => {
    setTab(next);
    window.location.replace(hashWithQueryValue(window.location.hash, 'tab', next === 'master' ? next : ''));
  };
  return (
    <Tabs value={tab} onValueChange={open} className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden bg-idpxyz-editor">
      <TabsList className="shrink-0 px-4">
        <TabsTrigger value="documents">单据编号</TabsTrigger>
        <TabsTrigger value="master">主数据编码</TabsTrigger>
      </TabsList>
      <TabsContent value="documents" className="flex flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
        {tab === 'documents' && <DocumentRulesPage />}
      </TabsContent>
      <TabsContent value="master" className="flex flex-1 flex-col overflow-hidden data-[state=inactive]:hidden">
        {tab === 'master' && <MasterRulesPage />}
      </TabsContent>
    </Tabs>
  );
}

function DocumentRulesPage() {
  const { answer, body, last, reload, refreshing } = useRulebook();
  const mayWrite = useMayWriteRegistry();
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) reload();
    wasActive.current = active;
  }, [active, reload]);
  const [search, setSearch] = useTabViewState('document-numbering.search', '');
  const [source, setSource] = useTabViewState<SourceFilter>('document-numbering.source', 'ALL');
  const [key, select] = useTabViewState<string | null>('document-numbering.selected', null);
  const [filter, setFilter] = useState('ALL');
  const [zoneOpen, showZone] = useState(false);
  const [secretOpen, showSecret] = useState(false);
  const [editor, edit] = useState<Editor>();
  const [withdraw, setWithdraw] = useState<{ code: string; label: string; at: string }>();
  const [message, notify] = useState('');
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
  const rows = body ? ruleRowsOf(body) : [];
  const counts = countRuleRows(rows);
  const zone = body && numberingZoneStateOf(body);
  const pending = rows.filter((row) => pendingVersions(row.record.versions, body!.at).length > 0);
  const nextZone = body && pendingVersions(body.numberingTimeZoneVersions, body.at)[0];
  const visible = filterRuleRows(rows, { source, search }).filter(
    (r) => filter === 'ALL' || (filter === 'MISSING' ? r.dateZone.withoutNumber : pending.includes(r)),
  );
  const selected = visible.find((row) => row.code === key);
  const reset = () => {
    setSearch('');
    setSource('ALL');
    setFilter('ALL');
  };
  const changed = (text: string) => {
    if (!zoneOpen) edit(undefined);
    showZone(false);
    setWithdraw(undefined);
    notify(text);
    reload();
  };
  const detail = selected && body && (
    <RuleDetailPanel
      key={selected.code}
      row={selected}
      at={body.at}
      mayWrite={mayWrite}
      edit={(draft) => edit({ code: selected.code, draft })}
      zone={() => showZone(true)}
      withdraw={(at) => setWithdraw({ at, code: selected.code, label: selected.type.name })}
      close={() => select(null)}
    />
  );
  const chip = (value: SourceFilter, label: string, count: number) => ({
    id: value,
    label,
    count,
    active: source === value,
    onClick: () => setSource(source === value ? 'ALL' : value),
  });
  const zoneText = mayWrite ? (zone?.configured ? '修改编号时区' : '设置编号时区') : '查看编号时区';
  const editing = last && editor && ruleRowsOf(last).find((r) => r.code === editor.code);
  const modalBody = last && (!body || refreshing ? { ...last, revision: undefined } : last);
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkbenchPageTemplate<RuleRow>
        title="单据编号"
        subtitle="管理编号格式、流水重置周期和生效时间。"
        primaryAction={
          body && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => showSecret(true)}>
                <Settings2 size={15} />
                高级设置
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={mayWrite && !zone?.configured ? primaryActionClass : ''}
                onClick={() => showZone(true)}
              >
                <Clock size={15} />
                {zoneText}
              </Button>
            </div>
          )
        }
        onRefresh={reload}
        refreshing={refreshing}
        beforeToolbar={
          body && (
            <div className="shrink-0 space-y-2 border-b border-idpxyz-border px-6 py-2 type-body">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span>
                  编号时区　<strong>{zone?.configured ? zone.currentZone : '未设置'}</strong>
                </span>
                {nextZone && (
                  <button className={link} onClick={() => showZone(true)}>
                    {formatInstant(nextZone.effectiveFrom)} 起改用 {nextZone.timeZone}
                  </button>
                )}
                <button
                  className={link}
                  aria-pressed={filter === 'PENDING'}
                  onClick={() => {
                    reset();
                    setFilter(filter === 'PENDING' ? 'ALL' : 'PENDING');
                  }}
                >
                  待生效规则 {pending.length} 类
                </button>
                <span className="text-idpxyz-breadcrumb">更新于 {formatInstant(body.at)}</span>
              </div>
              {!!counts.withoutNumber && (
                <div className={'flex flex-wrap items-center gap-2 rounded border px-3 py-2 ' + statusToneBanner.warning}>
                  <AlertTriangle size={15} />
                  <span>{counts.withoutNumber} 类单据暂不出号。设置时区前已开立的单据不会补号。</span>
                  <button
                    className={'ml-auto ' + link}
                    onClick={() => {
                      reset();
                      setFilter(filter === 'MISSING' ? 'ALL' : 'MISSING');
                    }}
                  >
                    {filter === 'MISSING' ? '查看全部单据' : '查看受影响单据'}
                  </button>
                </div>
              )}
              {message && (
                <div role="status" className="flex items-center gap-2">
                  {message}
                  <button aria-label="清除操作提示" onClick={() => notify('')}>
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>
          )
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜单据、业务、示例或格式…' }}
        statusChips={
          body
            ? [
                chip('ALL', '全部来源', counts.total),
                chip('PRODUCT_DEFAULT', '产品默认', counts.productDefault),
                chip('TENANT_RULE', '本公司规则', counts.tenantRule),
              ]
            : undefined
        }
        extraFilters={
          body && (
            <>
              <select
                aria-label="规则状态"
                className="h-8 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="ALL">全部状态</option>
                <option value="MISSING">暂不出号（{counts.withoutNumber}）</option>
                <option value="PENDING">待生效（{pending.length}）</option>
              </select>
              {(filter !== 'ALL' || search || source !== 'ALL') && (
                <button type="button" onClick={reset} className={link + ' type-body'}>
                  重置筛选
                </button>
              )}
            </>
          )
        }
        toolbarRight={body && ruleCountSummary(rows.length, visible.length)}
        columns={columns(body?.at ?? '')}
        rows={visible}
        rowKey={(r) => r.code}
        selectedKey={compact ? null : key}
        onSelect={select}
        rowAttention={(r) => r.dateZone.withoutNumber}
        noMatchText="当前条件下没有匹配的单据。"
        onClearFilters={reset}
        renderDetail={() => detail}
        viewState={catalogueViewState(answer, rows.length, reload, {
          module: moduleInfoById['document-numbering'],
          endpoint: 'GET /document-numbering/rules',
          emptyTitle: '暂无单据类型',
          emptyDescription: '请重试或联系管理员。',
        })}
      />
      {active && compact && detail && (
        <Drawer
          open
          aria-label="编号规则详情"
          onOpenChange={(open) => {
            if (!open) select(null);
          }}
        >
          {detail}
        </Drawer>
      )}
      {modalBody && (
        <>
          {mayWrite && withdraw && <WithdrawDialog body={modalBody} {...withdraw} changed={changed} close={() => setWithdraw(undefined)} />}
          {mayWrite && editing && editor && (
            <NewFormatForm
              body={modalBody}
              row={editing}
              initial={editor.draft}
              close={() => edit(undefined)}
              changed={changed}
              secret={() => showSecret(true)}
              zoneSetup={() => showZone(true)}
              reload={reload}
            />
          )}
          {zoneOpen && <TimeZoneDialog body={modalBody} mayWrite={mayWrite} close={() => showZone(false)} changed={changed} />}
          {active && secretOpen && (
            <ScrambleSecretDialog open body={modalBody} onOpenChange={showSecret} mayWrite={mayWrite} onGenerated={reload} />
          )}
        </>
      )}
    </div>
  );
}
