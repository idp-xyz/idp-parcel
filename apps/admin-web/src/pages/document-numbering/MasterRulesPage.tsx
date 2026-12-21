import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { ChevronRight, X } from 'lucide-react';
import { LabeledField } from '../../components/FieldHelp';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useMayWriteRegistry } from '../use-operator-grants';
import { ChangeDialog, field } from './ChangeFields';
import { MasterRuleDetailPanel } from './MasterRuleDetailPanel';
import { NumberingWorkbench } from './NumberingWorkbench';
import { previewMasterRule, readMasterRules, saveMasterRule } from './master-api';
import {
  changeOf, formatIssues, masterIssue, masterNames, visibleMasterRules,
  type MasterAnswer, type MasterChange, type MasterRule,
} from './master-codes';

const columns: WorkbenchColumn<MasterRule>[] = [
  { key: 'name', header: '主数据类型', width: '138px', render: r => <span className="font-medium text-idpxyz-textBright">{masterNames[r.kind]}</span> },
  { key: 'next', header: '下一编码预览', render: r => <span className="break-all font-mono tabular-nums">{r.next || '流水已用完'}</span> },
  { key: 'width', minListWidth: 835, header: '流水位数', width: '92px', render: r => `${r.width} 位` },
  { key: 'start', minListWidth: 935, header: '起始流水', width: '110px', render: r => r.start.toLocaleString('zh-CN') },
  {
    key: 'source', minListWidth: 524, header: '规则来源', width: '125px',
    render: r => <StatusPill code={r.revision ? 'TENANT_RULE' : 'PRODUCT_DEFAULT'} scope="document-numbering-source" />,
  },
  { key: 'manual', minListWidth: 411, header: '编码方式', width: '116px', render: r => r.allowManual ? '自动或手填' : '仅自动' },
  { key: 'count', minListWidth: 615, header: '已登记', width: '83px', render: r => r.count.toLocaleString('zh-CN') },
  { key: 'pending', minListWidth: 710, header: '已取未登', width: '94px', render: r => r.pending.toLocaleString('zh-CN') },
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
  const [editing, setEditing] = useState<{ rule: MasterRule; initial: MasterChange }>();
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
  const detail = rule && (
    <MasterRuleDetailPanel
      key={rule.kind}
      rule={rule}
      close={() => select(null)}
      edit={mayWrite && !refreshing ? format => setEditing({ rule, initial: changeOf(rule, format) }) : undefined}
    />
  );
  const chip = (id: string, label: string, count: number) => ({
    id, label, count, active: source === id, onClick: () => setSource(source === id ? 'ALL' : id),
  });
  return (
    <>
      <NumberingWorkbench<MasterRule>
        drawerLabel="主数据编码详情"
        detail={detail}
        title="主数据编码"
        subtitle="编码在登记后固定，停用后不再分配。预览不占号。"
        onRefresh={refresh}
        refreshing={refreshing}
        search={{ value: search, onChange: setSearch, placeholder: '搜索类型、前缀或编码…' }}
        statusChips={answer?.kind === 'outcome' ? [chip('ALL', '全部来源', rows.length), chip('DEFAULT', '产品默认', rows.length - custom), chip('CUSTOM', '本公司规则', custom)] : undefined}
        beforeToolbar={notice && <div role="status" className="flex items-center gap-3 border-b border-idpxyz-border px-6 py-2 type-body">{notice}
          <button aria-label="关闭提示" onClick={() => setNotice('')}><X size={14} /></button></div>}
        toolbarRight={answer?.kind === 'outcome' ? `共 ${visible.length} 类` : undefined}
        columns={columns}
        rows={visible}
        rowKey={r => r.kind}
        selectedKey={selected}
        onSelect={select}
        noMatchText="没有匹配的主数据类型。"
        onClearFilters={() => { setSource('ALL'); setSearch(''); }}
        viewState={catalogueViewState(answer, rows.length, refresh, {
          module: moduleInfoById['document-numbering'], endpoint: 'GET /master-codes/rules',
          emptyTitle: '暂无主数据编码规则', emptyDescription: '请刷新后重试。',
        })}
      />
      {editing && mayWrite && (
        <MasterEditor rule={editing.rule} initial={editing.initial} close={() => setEditing(undefined)} changed={() => {
          setEditing(undefined);
          if (source === 'DEFAULT') setSource('ALL');
          setNotice(`${masterNames[editing.rule.kind]}编码规则已生效，已分配的编码保持不变。`);
          refresh();
        }} />
      )}
    </>
  );
}

function MasterEditor({ rule, initial, close, changed }: { rule: MasterRule; initial: MasterChange; close: () => void; changed: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<MasterAnswer>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = formatIssues(draft);
  const issue = errors.prefix || errors.width || errors.start;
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
  const conflict = preview?.outcome === 'PREFIX_CONFLICT' ? masterIssue(preview) : '';
  const problem = error || (preview && !conflict && masterIssue(preview));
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
            <p className="break-all font-mono font-semibold text-idpxyz-textBright">{issue || conflict || problem ? '—' : preview?.code ?? '计算中…'}</p></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <LabeledField required label="编码前缀" help="首位为字母，最多 12 位英文字母或数字。系统自动添加连字符。">
            <Input aria-label="编码前缀" aria-invalid={!!errors.prefix || !!conflict} className="font-mono" value={draft.prefix}
              onChange={e => patch({ prefix: e.target.value.toUpperCase() })} />
            {(errors.prefix || conflict) && <p role="alert" className="mt-1 text-idpxyz-danger">{errors.prefix || conflict}</p>}
          </LabeledField>
          <LabeledField required label="流水位数" help="不足位数时在左侧补零。超出位数后自动扩展，最多 12 位。">
            <select aria-label="流水位数" className={field} value={draft.width} onChange={e => patch({ width: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1} 位</option>)}
            </select>
            {errors.width && <p role="alert" className="mt-1 text-idpxyz-danger">{errors.width}</p>}
          </LabeledField>
          <LabeledField required label="起始流水" help="该前缀有历史编码时，系统自动跳过已使用的流水。">
            <Input aria-label="起始流水" aria-invalid={!!errors.start} inputMode="numeric" type="number" min={1} max={999999999999}
              value={draft.start || ''} onChange={e => patch({ start: Number(e.target.value) })} />
            {errors.start && <p role="alert" className="mt-1 text-idpxyz-danger">{errors.start}</p>}
          </LabeledField>
        </div>
        {problem ? <p role="alert" className="text-idpxyz-danger">{problem}</p>
          : preview?.high && preview.high >= draft.start ? <p role="status">该前缀已用至 {preview.high}，系统将从 {preview.high + 1} 继续分配。</p> : null}
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.allowManual}
          disabled={rule.space !== rule.kind} onChange={e => patch({ allowManual: e.target.checked })} />允许新建时手动填写编码</label>
        {rule.space === 'BUSINESS_PARTY' && <p className="text-idpxyz-breadcrumb">{rule.kind === rule.space
          ? '此选项同时适用于客户和供应商。' : '此选项由「往来单位」规则统一管理。'}</p>}
        {!draft.allowManual && <p className="text-idpxyz-breadcrumb">仅自动时，批量新建也须使用已分配的编码。已有档案可沿用原码更新。</p>}
        <LabeledField required label="变更原因">
          <Input aria-label="变更原因" value={reason} maxLength={200}
            placeholder="例如，与原系统编码衔接" onChange={e => setReason(e.target.value)} />
        </LabeledField>
        <p className="text-idpxyz-breadcrumb">保存后立即生效，只影响新取号。已登记和已取出的编码保持不变。</p>
      </div>
    </ChangeDialog>
  );
}
