import { useEffect, useState } from 'react';
import { Button, Drawer, Input } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { ChevronRight, Pencil, X } from 'lucide-react';
import { FieldLabel } from '../../components/FieldHelp';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { useMayWriteRegistry } from '../use-operator-grants';
import { ChangeDialog, field } from './ChangeFields';
import { previewMasterRule, readMasterRules, saveMasterRule } from './master-api';
import {
  changeOf, formatIssue, masterIssue, masterNames, visibleMasterRules,
  type MasterAnswer, type MasterChange, type MasterRule,
} from './master-codes';

const columns: WorkbenchColumn<MasterRule>[] = [
  { key: 'name', header: '主数据类型', width: '138px', render: r => <span className="font-medium text-idpxyz-textBright">{masterNames[r.kind]}</span> },
  { key: 'next', header: '下一编码预览', render: r => <span className="break-all font-mono tabular-nums">{r.next || '流水已用完'}</span> },
  { key: 'width', header: '流水位数', width: '92px', render: r => `${r.width} 位` },
  { key: 'start', header: '起始流水', width: '110px', render: r => r.start.toLocaleString('zh-CN') },
  { key: 'manual', header: '编码方式', width: '116px', render: r => r.allowManual ? '自动或手填' : '仅自动' },
  { key: 'count', header: '已登记', width: '83px', render: r => r.count.toLocaleString('zh-CN') },
  { key: 'pending', header: '已取未登', width: '94px', render: r => r.pending.toLocaleString('zh-CN') },
  { key: 'source', header: '规则来源', width: '104px', render: r => r.revision ? '本公司规则' : '系统默认' },
  { key: 'detail', header: '', width: '48px', render: () => <ChevronRight size={15} aria-hidden="true" className="text-idpxyz-breadcrumb" /> },
];

export function MasterRulesPage() {
  const mayWrite = useMayWriteRegistry();
  const active = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof readMasterRules>> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const [search, setSearch] = useTabViewState('master-codes.search', '');
  const [source, setSource] = useTabViewState('master-codes.source', 'ALL');
  const [selected, select] = useTabViewState<string | null>('master-codes.selected', null);
  const [editing, setEditing] = useState<MasterRule>();
  const [notice, setNotice] = useState('');
  const refresh = () => setTick(n => n + 1);
  useEffect(() => {
    if (!active) return;
    let current = true;
    setRefreshing(true);
    void readMasterRules().then(result => {
      if (!current) return;
      setAnswer(result);
      setRefreshing(false);
    });
    return () => { current = false; };
  }, [tick, active]);
  const rows = answer?.kind === 'outcome' ? answer.body.rules : [];
  const visible = visibleMasterRules(rows, search, source);
  const custom = rows.filter(r => r.revision > 0).length;
  const rule = visible.find(r => r.kind === selected);
  const chip = (id: string, label: string, count: number) => ({
    id, label, count, active: source === id, onClick: () => setSource(source === id ? 'ALL' : id),
  });
  return (
    <>
      <WorkbenchPageTemplate<MasterRule>
        title="主数据编码"
        subtitle="编码在登记后固定，停用后不再分配。预览不占号。"
        onRefresh={refresh}
        refreshing={refreshing}
        search={{ value: search, onChange: setSearch, placeholder: '搜索类型、前缀或编码…' }}
        statusChips={[chip('ALL', '全部', rows.length), chip('DEFAULT', '系统默认', rows.length - custom), chip('CUSTOM', '本公司规则', custom)]}
        beforeToolbar={notice && <div role="status" className="flex items-center gap-3 border-b border-idpxyz-border px-6 py-2 type-body">{notice}
          <button aria-label="关闭提示" onClick={() => setNotice('')}><X size={14} /></button></div>}
        toolbarRight={`共 ${visible.length} 类`}
        columns={columns}
        rows={visible}
        rowKey={r => r.kind}
        selectedKey={null}
        renderDetail={() => null}
        onSelect={select}
        noMatchText="没有匹配的主数据类型。"
        onClearFilters={() => { setSource('ALL'); setSearch(''); }}
        viewState={catalogueViewState(answer, rows.length, refresh, {
          module: moduleInfoById['document-numbering'], endpoint: 'GET /master-codes/rules',
          emptyTitle: '暂无主数据编码规则', emptyDescription: '请刷新后重试。',
        })}
      />
      {active && rule && !editing && (
        <Drawer open aria-label="主数据编码详情" onOpenChange={open => { if (!open) select(null); }}>
          <MasterDetail rule={rule} close={() => select(null)} edit={mayWrite && !refreshing ? () => setEditing(rule) : undefined} />
        </Drawer>
      )}
      {editing && mayWrite && (
        <MasterEditor rule={editing} close={() => setEditing(undefined)} changed={() => {
          setEditing(undefined);
          select(null);
          setSource('ALL');
          setSearch('');
          setNotice(`${masterNames[editing.kind]}编码规则已生效，已分配的编码保持不变。`);
          refresh();
        }} />
      )}
    </>
  );
}

function MasterDetail({ rule, close, edit }: { rule: MasterRule; close: () => void; edit?: () => void }) {
  const shared = rule.space === 'BUSINESS_PARTY';
  const values = [
    ['编码前缀', rule.prefix], ['流水位数', `至少 ${rule.width} 位`], ['起始流水', rule.start],
    ['编码方式', rule.allowManual ? '自动或手填' : '仅自动'],
    ['已登记', rule.count], ['已取号未登记', rule.pending], ['当前前缀最高流水', rule.high || '—'], ['最近取号', rule.last || '—'],
  ];
  return (
    <section className="flex h-full min-h-0 flex-col bg-idpxyz-bg text-idpxyz-text type-body">
      <header className="flex items-center gap-3 border-b border-idpxyz-border px-5 py-4">
        <h2 className="flex-1 type-title font-semibold text-idpxyz-textBright">{masterNames[rule.kind]}</h2>
        {edit && <Button size="sm" className={primaryActionClass} onClick={edit}><Pencil size={14} />修改规则</Button>}
        <Button size="sm" variant="ghost" aria-label="关闭详情" onClick={close}><X size={16} /></Button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-auto p-5">
        <div className="rounded-lg bg-idpxyz-editor p-4">
          <FieldLabel label="下一编码预览" help="按当前使用情况估算。实际编码以服务器取号结果为准。" />
          <div className="mt-1 break-all font-mono type-title font-semibold text-idpxyz-textBright">{rule.next || '流水已用完，请更换前缀'}</div>
        </div>
        <dl className="grid grid-cols-2 gap-4">
          {values.map(([label, value]) => <div key={label}><dt className="text-idpxyz-breadcrumb">{label}</dt><dd className="mt-1 break-all font-medium">{value}</dd></div>)}
        </dl>
        {shared && <p className="text-idpxyz-breadcrumb">客户、供应商与普通往来单位共用查重范围。手填权限由「往来单位」规则统一管理。</p>}
        <section className="border-t border-idpxyz-border pt-4">
          <h3 className="font-semibold">变更历史</h3>
          {rule.history.length === 0 && <p className="mt-2 text-idpxyz-breadcrumb">正在使用系统默认规则。</p>}
          <ol className="divide-y divide-idpxyz-border">
            {rule.history.map(v => <li key={v.revision} className="space-y-1 py-3">
              <div className="flex justify-between gap-2"><strong>第 {v.revision} 版</strong><span>{formatInstant(v.at)}</span></div>
              <p>{v.prefix} · {v.width} 位 · 从 {v.start} 起{rule.space === rule.kind ? v.allowManual ? ' · 自动或手填' : ' · 仅自动' : ''}</p>
              <p className="break-words">{v.reason}</p><p className="break-all text-idpxyz-breadcrumb">{v.by}</p>
            </li>)}
          </ol>
        </section>
      </div>
    </section>
  );
}

function MasterEditor({ rule, close, changed }: { rule: MasterRule; close: () => void; changed: () => void }) {
  const [draft, setDraft] = useState(() => changeOf(rule));
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<MasterAnswer>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const issue = formatIssue(draft);
  const dirty = !!reason || JSON.stringify(draft) !== JSON.stringify(changeOf(rule));
  const patch = (part: Partial<MasterChange>) => {
    setPreview(undefined);
    setError('');
    setDraft(previous => ({ ...previous, ...part }));
  };
  useEffect(() => {
    if (issue) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const result = await previewMasterRule(draft);
      if (!current) return;
      if (result.kind === 'outcome') setPreview(result.body);
      else setError('预览失败，请检查输入和访问权限后重试。');
    }, 230);
    return () => { current = false; window.clearTimeout(timer); };
  }, [draft, issue]);
  const canSave = !busy && !issue && !error && preview?.outcome === 'PREVIEW' && reason.trim() !== '';
  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    const result = await saveMasterRule({ ...draft, reason });
    setBusy(false);
    if (result.kind === 'outcome' && result.body.outcome === 'REGISTERED') {
      changed();
      return;
    }
    setError(result.kind === 'outcome' ? masterIssue(result.body) || '规则未改变。' : '未能确认保存结果，请关闭后刷新核对。');
  };
  const problem = issue || error || (preview && masterIssue(preview));
  return (
    <ChangeDialog
      title={`修改${masterNames[rule.kind]}编码规则`}
      close={close}
      busy={busy}
      dirty={dirty}
      footer={<Button size="sm" className={primaryActionClass} disabled={!canSave} onClick={save}>{busy ? '保存中…' : '保存并生效'}</Button>}
    >
      <div className="min-h-0 space-y-4 overflow-auto p-5">
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-idpxyz-editor p-4">
          <div className="flex-1"><p className="text-idpxyz-breadcrumb">当前预览</p><p className="break-all font-mono font-semibold">{rule.next || '流水已用完'}</p></div>
          <ChevronRight size={18} aria-hidden="true" />
          <div className="flex-1" aria-live="polite"><p className="text-idpxyz-breadcrumb">修改后预览</p>
            <p className="break-all font-mono font-semibold text-idpxyz-textBright">{problem ? '—' : preview?.code ?? '计算中…'}</p></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <FieldLabel label="编码前缀" help="1 至 12 位英文字母或数字，首位为字母。系统自动添加连字符。" />
            <Input aria-label="编码前缀" className="mt-1 font-mono" value={draft.prefix}
              onChange={e => patch({ prefix: e.target.value.toUpperCase() })} />
          </div>
          <div>
            <FieldLabel label="流水位数" help="不足位数时在左侧补零。超出位数后自动扩展，最多 12 位。" />
            <select aria-label="流水位数" className={field + ' mt-1'} value={draft.width} onChange={e => patch({ width: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1} 位</option>)}
            </select>
          </div>
          <div>
            <FieldLabel label="起始流水" help="若前缀已有使用记录，则从起始流水和历史最高流水的下一号中取较大值。" />
            <Input aria-label="起始流水" className="mt-1" inputMode="numeric" type="number" min={1} max={999999999999}
              value={draft.start || ''} onChange={e => patch({ start: Number(e.target.value) })} />
          </div>
        </div>
        {problem ? <p role="alert" className="text-idpxyz-danger">{problem}</p>
          : preview?.high && preview.high >= draft.start ? <p role="status">该前缀已用至 {preview.high}，系统将从 {preview.high + 1} 继续分配。</p> : null}
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.allowManual}
          disabled={rule.space !== rule.kind} onChange={e => patch({ allowManual: e.target.checked })} />允许新建时手动填写编码</label>
        {rule.space === 'BUSINESS_PARTY' && <p className="text-idpxyz-breadcrumb">{rule.kind === rule.space
          ? '此选项同时适用于客户和供应商。' : '此选项由「往来单位」规则统一管理。'}</p>}
        <label className="block">变更原因 *
          <Input aria-label="变更原因" value={reason} maxLength={200} className="mt-1"
            placeholder="例如，与原系统编码衔接" onChange={e => setReason(e.target.value)} />
        </label>
        <p className="text-idpxyz-breadcrumb">保存后立即生效，只影响新取号。已登记和已取出的编码保持不变。</p>
      </div>
    </ChangeDialog>
  );
}
