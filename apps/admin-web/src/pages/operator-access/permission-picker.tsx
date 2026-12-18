import { NoResults } from '../../components/states';
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { OperatorGrantRecord, OperatorRecord } from './api';
import type { GrantDraft } from './grant-checklist';
import { decisionBundles, unbundledDecisionKinds } from './operator-brief';
import { dataVisibilityKindLabels, decisionKindLabel, faceLabel, grantStandingAt, workScopeKindLabels } from './presentation';
import { category, permissionMatches, permissionName, revokeBlock, type Permission, type Selection, type Vocabulary } from './permission-model';
import { GrantState, compactSelect } from './permission-common';
import { ReferencePicker } from './permission-sources';

const basicPermissions = [
  { face: 'MASTER_DATA_AND_OPERATIONS_READ', note: '查看权限范围内的业务数据' },
  { face: 'COMMERCIAL_APPROVAL', note: '批准商业发布稿，不含发布。使用管理台请同时授予数据查看' },
  { face: 'PRICE_CARD_APPROVAL', note: '批准销售或成本价卡，不含发布。使用管理台请同时授予数据查看' },
  { face: 'PRICING_REFERENCE_REVIEW', note: '复核汇率、燃油、分区和偏远档位。使用管理台请同时授予数据查看' },
  { face: 'REGISTRY_CONFIGURATION_WRITE', note: '维护和发布客户、产品、价格、线路等配置' },
  { face: 'OPERATOR_ACCESS_ADMINISTRATION', note: '新增操作者，授予或撤销权限' },
];
const heading = 'font-semibold text-idpxyz-textBright';

function toggle<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value];
}

function without(selection: Selection, line: GrantDraft): Selection {
  if (line.decisionKind) return { ...selection, decisionKinds: toggle(selection.decisionKinds, line.decisionKind) };
  if (line.dataVisibility?.reference === '*') {
    return { ...selection, allVisibilityKinds: toggle(selection.allVisibilityKinds, line.dataVisibility.kind) };
  }
  const scope = line.workScope || line.dataVisibility;
  if (scope) {
    const key = line.workScope ? 'workScopes' : 'visibilities';
    return { ...selection, [key]: selection[key].filter((row) =>
      row.kind !== scope.kind || row.reference.trim() !== scope.reference) };
  }
  return { ...selection, faces: toggle(selection.faces, line.capabilityFace) };
}

function ScopeRows({ selection, change, kinds, visibility }: {
  selection: Selection;
  change: (value: Selection) => void;
  kinds: string[];
  visibility: boolean;
}) {
  const key = visibility ? 'visibilities' : 'workScopes';
  const rows = selection[key];
  const labels = visibility ? dataVisibilityKindLabels : workScopeKindLabels;
  return (
    <>
      {rows.map((row, index) => {
        const update = (kind: string, reference: string) =>
          change({ ...selection, [key]: rows.map((r, i) => i === index ? { kind, reference } : r) });
        return (
          <div key={index} className="flex flex-wrap items-start gap-2 rounded border border-idpxyz-border p-2">
            <select aria-label={visibility ? '数据类型' : '作业类型'} className={`${compactSelect} !w-auto`} value={row.kind}
              onChange={(e) => update(e.target.value, '')}>
              {kinds.map((kind) => <option key={kind} value={kind}>{labels[kind] ?? kind}</option>)}
            </select>
            <div className="min-w-0 flex-1 basis-40">
              <ReferencePicker key={row.kind} kind={row.kind} label={labels[row.kind] ?? row.kind} value={row.reference}
                onChange={(ref) => update(row.kind, ref)} />
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => change({ ...selection, [key]: rows.filter((_, i) => index !== i) })}>移除</Button>
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" disabled={!kinds.length}
        onClick={() => change({ ...selection, [key]: [...rows, { kind: kinds[0], reference: '' }] })}>
        {visibility ? '指定客户或仓库' : '添加作业范围'}
      </Button>
    </>
  );
}

export function PermissionPicker({ selection, change, operator, now, vocabulary, selected, removing, remove, onBulk }: {
  selection: Selection;
  change: (value: Selection) => void;
  operator: OperatorRecord;
  now: Date;
  vocabulary: Vocabulary;
  selected: GrantDraft[];
  removing: OperatorGrantRecord[];
  remove: (items: OperatorGrantRecord[]) => void;
  onBulk: () => void;
}) {
  const [view, setView] = useState(removing.length ? 'selected' : 'all');
  const [query, setQuery] = useState('');
  const matches = (line: Permission) => permissionMatches(line, query);
  const held = operator.grants.filter((g) => ['effective', 'pending'].includes(grantStandingAt(g, now)));
  const heldDecision = (kind: string) => held.find((g) => g.decisionKind === kind);
  const heldAll = (kind: string) => held.find((g) => g.dataVisibility?.kind === kind && g.dataVisibility.reference === '*');
  const retained = held.filter((g) => !removing.includes(g));
  const availableVisibility = (kind: string) => !retained.some((g) => g.dataVisibility?.kind === kind && g.dataVisibility.reference === '*') && !allVisibilityKinds.includes(kind);
  const basics = basicPermissions.filter(({ face }) => vocabulary.faces.includes(face) && matches({ capabilityFace: face }));
  const groups = [...decisionBundles, { label: '其他', kinds: unbundledDecisionKinds(vocabulary.decisionKinds) }]
    .map(({ label, kinds }) => ({ label, kinds: kinds.filter((kind) => vocabulary.decisionKinds.includes(kind) &&
      matches({ capabilityFace: 'OPERATION_DECISION', decisionKind: kind })) })).filter(({ kinds }) => kinds.length);
  const { decisionKinds, faces, allVisibilityKinds } = selection;
  const added = view === 'selected' ? selected.filter(matches) : [];
  const existing = (view === 'selected' ? removing : held).filter(matches);
  const visibility = vocabulary.visibilityKinds ?? [];
  const showVisibility = !!visibility.length && ['数据可见范围 全部客户 全部仓库', ...Object.values(dataVisibilityKindLabels)].some((s) => s.includes(query.trim()));
  const showWork = !!vocabulary.workScopeKinds.length && ['现场作业', ...Object.values(workScopeKindLabels)].some((s) => s.includes(query.trim()));
  const noMatch = (
    <NoResults
      compact
      message="没有符合条件的权限"
      onClear={query || view !== 'all' ? () => { setQuery(''); setView('all'); } : undefined}
    />
  );
  return (
    <div className="space-y-4 type-body">
      <div className="flex flex-wrap gap-2">
        <Input aria-label="查找可配置权限" placeholder="搜索权限或分类" className="min-w-0 flex-1 basis-32" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className={`${compactSelect} !w-auto`} aria-label="显示权限" value={view} onChange={(e) => setView(e.target.value)}>
          <option value="all">全部权限</option>
          <option value="selected">仅看已选（{selected.length + removing.length}）</option>
          <option value="held">仅看已有（{held.length}）</option>
        </select>
      </div>
      {view !== 'all' ? (
        <div className="divide-y divide-idpxyz-border">
          {added.map((line) => (
            <div key={JSON.stringify([line.capabilityFace, line.decisionKind, line.workScope, line.dataVisibility])} className="flex items-center gap-2 py-1">
              <span className="text-idpxyz-accent">新增</span>
              <span className="min-w-0 flex-1 break-all">{category(line)} · {permissionName(line)}</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => change(without(selection, line))}>取消新增</Button>
            </div>
          ))}
          {existing.map((g) => {
            const marked = removing.includes(g);
            const block = revokeBlock(g, !!operator.self, now);
            return (
              <div key={g.grantId} className="flex flex-wrap items-center gap-2 py-1">
                <GrantState grant={g} now={now} />
                <span className="min-w-0 flex-1 break-all">{category(g)} · {permissionName(g)}</span>
                {marked && <span className="text-idpxyz-danger">将撤销</span>}
                <Button type="button" variant="ghost" size="sm" disabled={!marked && !!block}
                  onClick={() => remove(toggle(removing, g))}>{marked ? '取消撤销' : block || '标记撤销'}</Button>
              </div>
            );
          })}
          {!existing.length && !added.length && noMatch}
        </div>
      ) : (
        <>
          {!!basics.length && (
            <div className="space-y-2">
              <h3 className={heading}>基本权限</h3>
              {basics.map(({ face, note }) => {
                const grant = held.find((g) => g.capabilityFace === face);
                return (
                  <div key={face} className="flex flex-wrap items-center gap-x-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" disabled={!!grant} checked={!!grant || faces.includes(face)}
                        onChange={() => change({ ...selection, faces: toggle(faces, face) })} />
                      {faceLabel(face)}
                    </label>
                    {grant && <GrantState grant={grant} now={now} />}
                    <span className="type-caption text-idpxyz-textMuted">{note}</span>
                  </div>
                );
              })}
            </div>
          )}
          {!!groups.length && <div className="space-y-2">
            <h3 className={heading}>业务权限</h3>
            {groups.map(({ label, kinds }) => {
              const available = kinds.filter((kind) => !heldDecision(kind));
              const count = available.filter((kind) => decisionKinds.includes(kind)).length;
              const all = count === available.length;
              return (
                <details key={label} open={!!query.trim()} className="group rounded border border-idpxyz-border">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2">
                    <ChevronRight className="h-3.5 w-3.5 text-idpxyz-textMuted group-open:rotate-90" aria-hidden />
                    {label} <span className="type-caption text-idpxyz-textMuted">{kinds.length} 项</span>
                    {available.length < kinds.length && <span className="type-caption">已有 {kinds.length - available.length} 项</span>}
                    {count > 0 && <span className="type-caption text-idpxyz-accent">已选 {count} 项</span>}
                    <label className="ml-auto flex items-center gap-1.5 type-caption" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`${label}整组`} checked={all} disabled={!available.length}
                        ref={(el) => { if (el) el.indeterminate = !all && count + kinds.length - available.length > 0; }}
                        onChange={() => {
                          if (!all) onBulk();
                          change({ ...selection, decisionKinds: all ? decisionKinds.filter((k) => !available.includes(k)) : [...new Set([...decisionKinds, ...available])] });
                        }} />
                      {query.trim() ? '全选结果' : '全选'}
                    </label>
                  </summary>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2 border-t border-idpxyz-border p-3">
                    {kinds.map((kind) => {
                      const grant = heldDecision(kind);
                      return (
                        <div key={kind} className="space-y-1">
                          <label className="flex items-center gap-2">
                            <input type="checkbox" checked={!!grant || decisionKinds.includes(kind)} disabled={!!grant}
                              onChange={() => change({ ...selection, decisionKinds: toggle(decisionKinds, kind) })} />
                            {decisionKindLabel(kind)}
                          </label>
                          {grant && <GrantState grant={grant} now={now} />}
                        </div>
                      );
                    })}
                  </div>
                </details>
              );
            })}
          </div>}
          {showVisibility && <div className="space-y-2">
            <h3 className={heading}>数据可见范围</h3>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {visibility.map((kind) => {
                const grant = heldAll(kind);
                const revoking = !!grant && removing.includes(grant);
                const specific = selection.visibilities.some((row) => row.kind === kind);
                return (
                  <div key={kind} className="flex items-center gap-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" disabled={!!grant || specific} checked={(!!grant && !revoking) || allVisibilityKinds.includes(kind)}
                        onChange={() => change({ ...selection, allVisibilityKinds: toggle(allVisibilityKinds, kind) })} />
                      全部{kind === 'CUSTOMER_ACCOUNT' ? '客户' : dataVisibilityKindLabels[kind] ?? kind}
                    </label>
                    {revoking ? <span className="type-caption text-idpxyz-danger">将撤销</span> : grant && <GrantState grant={grant} now={now} />}
                    {specific && <span className="type-caption text-idpxyz-textMuted">请先移除指定项</span>}
                  </div>
                );
              })}
            </div>
            <ScopeRows visibility selection={selection} change={change} kinds={visibility.filter(availableVisibility)} />
          </div>}
          {showWork && <div className="space-y-2">
            <h3 className={heading}>现场作业</h3>
            <ScopeRows selection={selection} change={change} visibility={false} kinds={vocabulary.workScopeKinds} />
          </div>}
          {!basics.length && !groups.length && !showVisibility && !showWork && noMatch}
        </>
      )}
    </div>
  );
}
