import { NoResults } from '../../components/states';
import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, Dialog, DialogContent, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../catalogue-view';
import type { OperatorGrantRecord, OperatorRecord } from './api';
import { grantBasis, grantReasons } from './grant-checklist';
import { GrantReasonFields } from './grant-reason-fields';
import { grantStandingAt, grantStandingLabels, shortSubject, type GrantStanding } from './presentation';
import { category, currentBasis, grantHistory, permissionMatches, permissionName, revokeBlock } from './permission-model';
import { FailedChanges, GrantState, compactSelect, period } from './permission-common';
import { reasonCorrections, useGrantBatch } from './use-grant-batch';

function CorrectionDialog({ grants, onClose, onWritten }: {
  grants: OperatorGrantRecord[];
  onClose: () => void;
  onWritten: () => void;
}) {
  const original = [...new Set(grants.map(currentBasis))];
  const [first, ...rest] = original[0].split(' · ');
  const known = grantReasons.some((option) => option === first);
  const [value, setValue] = useState(original.length === 1
    ? { reason: known ? first : '其他', note: known ? rest.join(' · ') : original[0] }
    : { reason: '', note: '' });
  const basis = grantBasis(value);
  const changed = grants.filter((grant) => currentBasis(grant) !== basis);
  const finish = () => { onClose(); onWritten(); };
  const batch = useGrantBatch(finish, '已更正');
  const failed = batch.failures.length > 0;
  const close = failed ? finish : onClose;
  const invalid = value.reason === '临时授权' && changed.some((grant) => !grant.effectiveEndsAt);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !batch.busy) close(); }}>
      <DialogContent size="md" aria-label="更正授权原因">
        <div className="flex max-h-[78vh] flex-col gap-4 overflow-y-auto">
          <h2 className="type-title font-semibold">更正授权原因 · {grants.length} 项</h2>
          {failed ? <FailedChanges batch={batch} /> : (
            <>
              <p className="type-body text-idpxyz-textMuted">更正会保留原始原因和经办记录，权限及有效期保持不变。</p>
              <ul className="max-h-44 shrink-0 space-y-1 overflow-auto type-body">
                {grants.map((grant) => (
                  <li key={grant.grantId} className="break-words">{permissionName(grant)} · {currentBasis(grant)}</li>
                ))}
              </ul>
              <GrantReasonFields value={value} onChange={setValue} disabled={batch.busy} />
              {invalid && <p className="type-body text-idpxyz-danger">长期有效的权限无法更正为临时授权，请先核对有效期。</p>}
            </>
          )}
          <div className="flex items-center justify-end gap-2">
            {batch.busy && <span role="status">{batch.progress}</span>}
            <Button variant="outline" disabled={batch.busy} onClick={close}>{failed ? '返回详情' : '取消'}</Button>
            <Button className={primaryActionClass} disabled={batch.busy || (!failed && (!basis || invalid || !changed.length))}
              onClick={failed ? batch.retry : () => batch.submit(reasonCorrections(changed, basis))}>
              {failed ? '重试未确认项' : '确认更正'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const eventNames = { GRANT: '新增授权', REVOKE: '撤销权限', CORRECT: '更正原因' };

function History({ grants }: { grants: OperatorGrantRecord[] }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const events = grantHistory(grants).filter((event) =>
    (!kind || event.kind === kind) && [event.basis, event.name, event.subject, event.batchId, ...event.previous, ...event.grants.map(permissionName)]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <div className="grid grid-cols-[2fr_1fr] gap-2">
        <Input aria-label="搜索授权历史" placeholder="搜索权限、原因、操作人或批次" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="操作类型" className={compactSelect} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">全部操作</option>
          {Object.entries(eventNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <div className="divide-y divide-idpxyz-border">
        {events.map((event) => (
          <details key={event.key} className="group py-2.5">
            <summary className="cursor-pointer list-none space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <ChevronRight aria-hidden className="h-3.5 w-3.5 group-open:rotate-90" />
                <span className="font-medium">{eventNames[event.kind]} · {event.grants.length} 项</span>
                <span className="ml-auto type-caption text-idpxyz-textMuted">{formatInstant(event.recordedAt)}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 pl-5">
                <span className="break-all">{event.basis}</span>
                <span className="ml-auto type-caption text-idpxyz-textMuted">操作人 {event.name || (event.subject ? shortSubject(event.subject) : '未记录')}</span>
              </div>
            </summary>
            <div className="mt-2 space-y-1 break-words border-l-2 border-idpxyz-border pl-4">
              {event.grants.map((g, index) => (
                <p key={g.grantId}>{permissionName(g)}
                  <span className="ml-2 type-caption text-idpxyz-textMuted">
                    {event.kind === 'CORRECT' ? `原原因：${event.previous[index]}` :
                      event.kind === 'REVOKE' && g.revocation ? `${formatInstant(g.revocation.revokedAt)} 撤销` : period(g)}
                  </span>
                </p>
              ))}
              <TechnicalDetails rows={[
                { label: '批次', value: event.batchId || '未记录' },
                { label: '操作人账号', value: event.subject ? `${event.issuer}#${event.subject}` : '未记录' },
                { label: '授权编号', value: event.grants.map((g) => g.grantId).join('、') },
              ]} />
            </div>
          </details>
        ))}
        {!events.length && <p className="py-4 text-idpxyz-textMuted">暂无匹配的授权历史</p>}
      </div>
    </>
  );
}

const states: GrantStanding[] = ['effective', 'pending', 'revoked', 'expired'];
const rowClass = 'grid grid-cols-[minmax(0,1.2fr)_minmax(4.3rem,0.8fr)_minmax(0,1fr)_3.3rem] items-center gap-2';

export function PermissionLedger({ operator, readOnly, now, onRevoke, onConfigure, onWritten }: {
  operator: OperatorRecord;
  readOnly: boolean;
  now: Date;
  onRevoke: (grant: OperatorGrantRecord) => void;
  onConfigure: (grants: OperatorGrantRecord[]) => void;
  onWritten: () => void;
}) {
  const [history, setHistory] = useState(false);
  const [state, setState] = useState<GrantStanding | ''>('effective');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [basis, setBasis] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [expanded, setExpanded] = useState('');
  const [correcting, setCorrecting] = useState(false);
  const { grants } = operator;
  const filtered = grants.filter((g) => (!state || grantStandingAt(g, now) === state) && (!group || category(g) === group)
    && (!basis || currentBasis(g) === basis) && (permissionMatches(g, query) || currentBasis(g).toLowerCase().includes(query.trim().toLowerCase())));
  const selected = filtered.filter((g) => ids.includes(g.grantId));
  const revocable = selected.filter((g) => !revokeBlock(g, !!operator.self, now));
  const changeState = (next: GrantStanding | '') => { setState(next); setIds([]); setHistory(false); };
  return (
    <section className="flex min-w-0 flex-col gap-3 type-body" aria-label="权限记录">
      <div className="grid grid-cols-4 gap-2">
        {states.map((key) => (
          <button key={key} type="button" aria-pressed={!history && state === key}
            className={`rounded border px-2 py-2 text-left hover:border-idpxyz-accent ${!history && state === key ? 'border-idpxyz-accent text-idpxyz-accent' : 'border-idpxyz-border'}`}
            onClick={() => changeState(key)}>
            <span className="block type-caption">{grantStandingLabels[key]}</span>
            <span className="type-title font-semibold tabular-nums">{grants.filter((g) => grantStandingAt(g, now) === key).length}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-5 border-b border-idpxyz-border">
        {['权限明细', '授权历史'].map((title, index) => (
          <button key={title} type="button" aria-pressed={history === !!index}
            className={`border-b-2 pb-2 font-medium ${history === !!index ? 'border-idpxyz-accent text-idpxyz-accent' : 'border-transparent text-idpxyz-textMuted'}`}
            onClick={() => { setHistory(!!index); setIds([]); }}>{title}</button>
        ))}
      </div>
      {history ? <History grants={grants} /> : (
        <>
          <Input aria-label="搜索权限" placeholder="搜索权限名称、分类或授权原因" value={query} onChange={(e) => { setQuery(e.target.value); setIds([]); }} />
          <div className="grid grid-cols-3 gap-2">
            <select aria-label="权限分类" className={compactSelect} value={group} onChange={(e) => { setGroup(e.target.value); setIds([]); }}>
              <option value="">全部分类</option>
              {[...new Set(grants.map(category))].map((c) => <option key={c}>{c}</option>)}
            </select>
            <select aria-label="权限状态" className={compactSelect} value={state} onChange={(e) => changeState(e.target.value as GrantStanding | '')}>
              <option value="">全部状态</option>
              {states.map((s) => <option key={s} value={s}>{grantStandingLabels[s]}</option>)}
            </select>
            <select aria-label="筛选授权原因" className={compactSelect} value={basis} onChange={(e) => { setBasis(e.target.value); setIds([]); }}>
              <option value="">全部原因</option>
              {[...new Set(grants.map(currentBasis))].map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          {!readOnly && selected.length > 0 && (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-idpxyz-border bg-idpxyz-bg py-2">
              <span>已选 {selected.length} 项</span>
              <Button size="sm" variant="ghost" onClick={() => setIds([])}>取消选择</Button>
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => setCorrecting(true)}>更正原因</Button>
              <Button size="sm" variant="outline" disabled={!revocable.length} onClick={() => onConfigure(revocable)}>批量撤销（{revocable.length}）</Button>
            </div>
          )}
          <p className="type-caption text-idpxyz-textMuted">{readOnly ? '点击权限名称查看有效期。' : '点击权限名称查看有效期或更正授权原因。勾选多项可批量操作。'}</p>
          <div className="divide-y divide-idpxyz-border">
            <div className={`${rowClass} pb-2 type-caption text-idpxyz-textMuted`}>
              <label className="flex items-center gap-2">
                {!readOnly && <input type="checkbox" aria-label="选择筛选结果" disabled={!filtered.length}
                  checked={!!filtered.length && selected.length === filtered.length}
                  ref={(node) => { if (node) node.indeterminate = !!selected.length && selected.length < filtered.length; }}
                  onChange={(e) => setIds(e.target.checked ? filtered.map((g) => g.grantId) : [])} />}
                权限名称（{filtered.length}）
              </label>
              <span>状态</span><span>授权原因</span><span className="text-center">操作</span>
            </div>
            {filtered.map((g) => {
              const name = permissionName(g);
              const block = revokeBlock(g, !!operator.self, now);
              const protectedAdmin = !!block && !g.revocation && grantStandingAt(g, now) === 'effective';
              const open = expanded === g.grantId;
              const toggle = () => setExpanded(open ? '' : g.grantId);
              return (
                <div key={g.grantId} className="py-2.5">
                  <div className={rowClass}>
                    <div className="flex min-w-0 items-center gap-2">
                      {!readOnly && <input type="checkbox" aria-label={`选择${name}`} checked={ids.includes(g.grantId)}
                        onChange={(e) => setIds(e.target.checked ? [...ids, g.grantId] : ids.filter((id) => id !== g.grantId))} />}
                      <button type="button" className="flex min-w-0 items-center gap-1 break-all text-left" aria-expanded={open} onClick={toggle}>
                        <ChevronDown className={`h-3 w-3 shrink-0 ${open ? '' : '-rotate-90'}`} aria-hidden />{name}
                      </button>
                    </div>
                    <GrantState grant={g} now={now} />
                    <span className="break-all">{currentBasis(g)}</span>
                    {!readOnly && (!block || protectedAdmin) ? (
                      <Button size="sm" variant="ghost" disabled={!!block} title={block} aria-label={`撤销${name}`} onClick={() => onRevoke(g)}>撤销</Button>
                    ) : <Button size="sm" variant="ghost" onClick={toggle}>详情</Button>}
                  </div>
                  {protectedAdmin && <p className="mt-1 pl-5 type-caption text-idpxyz-textMuted">{block}</p>}
                  {open && (
                    <div className="mt-2 space-y-1.5 break-words rounded bg-idpxyz-editor p-3">
                      <p>{category(g)} · {period(g)}</p>
                      {g.revocation && <p>撤销原因　{g.revocation.basis} · {formatInstant(g.revocation.revokedAt)}</p>}
                      {!readOnly && <Button size="sm" variant="outline" onClick={() => { setIds([g.grantId]); setCorrecting(true); }}>更正授权原因</Button>}
                      <TechnicalDetails rows={[
                        { label: '授权编号', value: g.grantId },
                        { label: '登记时间', value: formatInstant(g.recordedAt) },
                        { label: '原始依据', value: g.basis },
                        { label: '权限代码', value: g.decisionKind ?? g.capabilityFace },
                      ]} />
                    </div>
                  )}
                </div>
              );
            })}
            {!filtered.length && (
              <NoResults
                compact
                message="没有符合条件的权限"
                onClear={query || group ? () => { setQuery(''); setGroup(''); setIds([]); } : undefined}
              />
            )}
          </div>
          {correcting && selected.length > 0 && (
            <CorrectionDialog grants={selected} onClose={() => setCorrecting(false)} onWritten={onWritten} />
          )}
        </>
      )}
    </section>
  );
}
