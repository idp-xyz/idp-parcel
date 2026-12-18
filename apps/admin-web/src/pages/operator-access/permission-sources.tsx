import { useEffect, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { listCustomerAccounts } from '../party/api';
import { listWarehouseCatalogue } from '../warehouse/api';
import { listOperators, type OperatorRecord } from './api';
import { compactSelect } from './permission-common';
import { grantTemplates, permissionsFrom, type Selection, type Vocabulary } from './permission-model';
import { shortSubject } from './presentation';

type Entry = { id: string; title: string; operator?: OperatorRecord };
type Page = { rows: Entry[]; next: string | null };
async function options(kind: string, q: string, after: string | null): Promise<Page | null> {
  const conditions = { q, pageSize: 50 };
  if (kind === 'operator') {
    const answer = await listOperators(conditions, after);
    if (answer.kind !== 'outcome') return null;
    return {
      rows: answer.body.operators.map((operator) => ({
        id: JSON.stringify([operator.issuer, operator.subject]), operator,
        title: [operator.name, shortSubject(operator.subject)].filter(Boolean).join(' · '),
      })),
      next: answer.body.page.next,
    };
  }
  if (kind === 'WAREHOUSE') {
    const answer = await listWarehouseCatalogue({ ...conditions, selectors: { family: 'warehouse' } }, after);
    if (answer.kind !== 'outcome') return null;
    return {
      rows: (answer.body.warehouses ?? []).filter((row) => !row.deactivated).map((row) => ({
        id: row.warehouseCode, title: [row.name, row.warehouseCode].join(' · '),
      })),
      next: answer.body.page.next,
    };
  }
  const answer = await listCustomerAccounts(conditions, after);
  if (answer.kind !== 'outcome') return null;
  return {
    rows: answer.body.accounts.filter((row) => !row.deactivatedAt).map((row) => ({
      id: row.accountId, title: [row.customerPartyName, row.accountId].filter(Boolean).join(' · '),
    })),
    next: answer.body.page.next,
  };
}

// 只在打开选择器后按当前账号的既有查阅权限读取，翻页保留前面已加载的选项。
function CataloguePicker({ label, kind, onPick, target }: {
  label: string;
  kind: string;
  onPick: (row: Entry) => void;
  target?: OperatorRecord;
}) {
  const [q, setQ] = useState('');
  const [after, setAfter] = useState<string | null>(null);
  const [page, setPage] = useState<Page>({ rows: [], next: null });
  const [state, setState] = useState('正在读取…');
  useEffect(() => {
    let disposed = false;
    const timer = window.setTimeout(async () => {
      const result = await options(kind, q.trim(), after);
      if (disposed) return;
      if (!result) {
        setState('无法读取目录，请检查查阅权限或稍后重试。');
        return;
      }
      setState('');
      setPage((current) => ({ rows: after ? [...current.rows, ...result.rows] : result.rows, next: result.next }));
    }, q ? 250 : 0);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [kind, q, after]);
  const rows = page.rows.filter(({ operator }) => !target || operator?.issuer !== target.issuer || operator?.subject !== target.subject);
  return (
    <div className="flex flex-wrap gap-2">
      <Input className="min-w-0 flex-1 basis-36" aria-label={`搜索${label}`} placeholder={`搜索${label}名称或标识`} value={q}
        onChange={(e) => { setQ(e.target.value); setAfter(null); setState('正在读取…'); setPage({ rows: [], next: null }); }} />
      <select aria-label={`选择${label}`} className={`${compactSelect} flex-1 basis-44`} value=""
        disabled={!rows.length} onChange={(e) => onPick(rows[Number(e.target.value)])}>
        <option value="" disabled>{state || (rows.length ? `请选择${label}` : `暂无可选${label}`)}</option>
        {rows.map(({ id, title }, index) => <option key={id} value={index}>{title}</option>)}
      </select>
      {page.next && <Button type="button" size="sm" variant="outline" disabled={!!state}
        onClick={() => { setState('正在读取…'); setAfter(page.next); }}>加载更多</Button>}
    </div>
  );
}

export function ReferencePicker({ kind, label, value, onChange }: {
  kind: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(false);
  const catalogue = kind === 'WAREHOUSE' || kind === 'CUSTOMER_ACCOUNT';
  if (catalogue && !manual && !value) return (
    <div className="space-y-1">
      <CataloguePicker kind={kind} label={label} onPick={(row) => onChange(row.id)} />
      <button type="button" className="type-caption text-idpxyz-accent" onClick={() => setManual(true)}>手动填写{label}标识</button>
    </div>
  );
  if (catalogue && !manual) return (
    <p className="break-all">{label} · {value} <button type="button" className="text-idpxyz-accent" onClick={() => onChange('')}>重选</button></p>
  );
  return (
    <div className="space-y-1">
      <Input aria-label={`${label}标识`} value={value} onChange={(e) => onChange(e.target.value)} placeholder={`填写单个${label}标识`} />
      {catalogue && <button type="button" className="type-caption text-idpxyz-accent" onClick={() => { onChange(''); setManual(false); }}>从目录选择</button>}
    </div>
  );
}

export function PermissionShortcuts({ operator, vocabulary, apply }: {
  operator: OperatorRecord;
  vocabulary: Vocabulary;
  apply: (selection: Selection, source: string) => void;
}) {
  const templates = grantTemplates(vocabulary.decisionKinds);
  const [copy, setCopy] = useState(false);
  const [source, setSource] = useState<OperatorRecord>();
  return (
    <div className="space-y-2 type-body">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="岗位模板" value="" className={`${compactSelect} flex-1`} onChange={(e) => {
          const template = templates.find((item) => item.id === e.target.value);
          if (template) apply(template.selection, template.label + '模板');
        }}>
          <option value="" disabled>从岗位模板预选（可选）</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.label} · 数据查看及 {t.selection.decisionKinds.length} 项业务权限</option>)}
        </select>
        <Button type="button" size="sm" variant="outline" aria-expanded={copy} onClick={() => setCopy(!copy)}>复制他人权限</Button>
      </div>
      {copy && (
        <div className="space-y-2 rounded border border-idpxyz-border p-3">
          <p className="type-caption text-idpxyz-textMuted">只预选同公司当前生效的长期权限。限期、待生效、已安排撤销及已失效的权限不会复制。全部客户、全部仓库须另行勾选。</p>
          <CataloguePicker kind="operator" label="操作者" target={operator} onPick={(row) => setSource(row.operator)} />
          {source && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all">{source.name} · {source.subject}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => {
                apply(permissionsFrom(source.grants, new Date()), `复制自 ${source.name || shortSubject(source.subject)}`);
                setCopy(false);
                setSource(undefined);
              }}>加入预选</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
