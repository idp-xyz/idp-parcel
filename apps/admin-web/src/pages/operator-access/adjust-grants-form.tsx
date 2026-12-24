import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone, wallTimeToRfc3339 } from '../moment';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import type { OperatorGrantRecord, OperatorRecord } from './api';
import { grantBasis, heldGrantLines, planGrantChecklist, type GrantDraft, type GrantReasonDraft } from './grant-checklist';
import { GrantReasonFields } from './grant-reason-fields';
import { grantStandingAt, shortSubject } from './presentation';
import { permissionChanges, useGrantBatch } from './use-grant-batch';
import { FailedChanges, PermissionWarnings, period, useGrantClock } from './permission-common';
import { PermissionPicker } from './permission-picker';
import { PermissionShortcuts } from './permission-sources';
import {
  category, emptySelection, grantWarnings, mergeSelection, needsPreview, permissionName, readFace, revokeBlock,
  type Selection, type Vocabulary,
} from './permission-model';

const heading = 'type-body font-semibold text-idpxyz-textBright';
const grid = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3';
// 原生日期框只填一部分时，value 也会是空串。用 null 区分未填完整和主动留空，避免误授长期权限。
function TimeField({ label, value, onChange }: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const sync = ({ currentTarget }: SyntheticEvent<HTMLInputElement>) => {
    onChange(currentTarget.validity.badInput ? null : currentTarget.value);
  };
  return (
    <label className="flex min-w-0 flex-col gap-1 type-body">
      {label}
      <Input
        type="datetime-local"
        step="1"
        value={value ?? ''}
        aria-invalid={value === null}
        onChange={sync}
        onKeyUp={sync}
        onBlur={sync}
        className="type-body"
      />
    </label>
  );
}

function Preview({ add, remove, kept, timing, revocationBasis, warnings, source, member }: {
  add: GrantDraft[];
  remove: OperatorGrantRecord[];
  kept: OperatorGrantRecord[];
  timing: string;
  revocationBasis: string;
  warnings: string[];
  source: string;
  member?: MemberSetup;
}) {
  return (
    <div className="space-y-4 break-all type-body">
      <div className="space-y-1">
        <h3 className={heading}>{member ? '确认添加成员' : '确认权限变更'}</h3>
        {member?.summary}
        {source && <p className="text-idpxyz-textMuted">{source}</p>}
        {!member && <p>新增 {add.length} 项 · 撤销 {remove.length} 项 · 保留 {kept.length} 项（含待生效）</p>}
      </div>
      <PermissionWarnings items={warnings} />
      {!!add.length && (
        <div className="space-y-1">
          <h4 className={heading}>新增 · {timing}</h4>
          <p>授权原因　{add[0].basis}</p>
          {add.map((line, i) => <p key={i}>{category(line)} · {permissionName(line)}</p>)}
        </div>
      )}
      {!!remove.length && (
        <div className="space-y-1">
          <h4 className="font-semibold text-idpxyz-danger">立即撤销</h4>
          <p>撤销原因　{revocationBasis}</p>
          {remove.map((g) => <p key={g.grantId}>{category(g)} · {permissionName(g)}　{period(g)}</p>)}
        </div>
      )}
      {!!kept.length && <details>
        <summary className="cursor-pointer">保留权限（{kept.length}）</summary>
        {kept.map((g) => <p key={g.grantId} className="mt-1">{category(g)} · {permissionName(g)}　{period(g)}</p>)}
      </details>}
      <p className="type-caption text-idpxyz-textMuted">{member ? member.hint : '按清单逐项保存。若部分保存成功，可单独重试未确认项。'}</p>
    </div>
  );
}

interface MemberSetup {
  selection: Selection;
  reason: GrantReasonDraft;
  summary: ReactNode;
  pending: boolean;
  hint: string;
  busy: boolean;
  problem: string;
  submit: (grants: GrantDraft[]) => void;
}

/** 单项和多项授权共用一个面板。只滚动选项，标题和操作栏始终可见。 */
export function PermissionForm({
  operator, vocabulary, onWritten, onClose, onDirty, member, initialRemovals = [],
}: {
  operator: OperatorRecord;
  vocabulary: Vocabulary;
  onWritten?: () => void;
  /** 收掉表单；勾了没存的，由页面先问一句。 */
  onClose: () => void;
  onDirty: (dirty: boolean, running?: boolean) => void;
  member?: MemberSetup;
  initialRemovals?: OperatorGrantRecord[];
}) {
  const timeZone = currentDisplayTimeZone();
  const [opened] = useState(() => ({ selection: member?.selection ?? emptySelection(), removing: initialRemovals }));
  const [selection, change] = useState(opened.selection);
  const [removing, remove] = useState(opened.removing);
  const [editReason, setReason] = useState({ reason: '', note: '' });
  const reason = member?.reason ?? editReason;
  const [revokeReason, setRevokeReason] = useState('');
  const [startsAt, setStartsAt] = useState<string | null>('');
  const [endsAt, setEndsAt] = useState<string | null>('');
  const [bulk, setBulk] = useState(false);
  const [source, setSource] = useState('');
  const [preview, setPreview] = useState(false);
  const toInstant = (value: string | null) => value === '' ? undefined : wallTimeToRfc3339(value ?? '', timeZone) ?? '';
  const now = useGrantClock(operator.grants, toInstant(endsAt));
  const held = heldGrantLines(operator.grants, now);
  const retained = heldGrantLines(operator.grants.filter((g) => !removing.includes(g)), now);
  const kept = operator.grants.filter((g) => !removing.includes(g) && ['effective', 'pending'].includes(grantStandingAt(g, now)));
  const makePlan = (at: Date) => {
    const plan = planGrantChecklist(selection, {
      basis: grantBasis(reason), effectiveStartsAt: toInstant(startsAt), effectiveEndsAt: toInstant(endsAt),
      issuer: operator.issuer, subject: operator.subject,
    }, operator.grants, at, removing);
    const revokeProblem = removing.map((g) => revokeBlock(g, !!operator.self, at)).find(Boolean) ||
      (removing.length && !revokeReason.trim() ? '请填写撤销原因。' : '');
    const granting = !!plan.selectedCount || !!selection.workScopes.length || !!selection.visibilities.length;
    return { ...plan, problem: ((granting || !removing.length) && plan.problem) || revokeProblem };
  };
  const plan = makePlan(now);
  const temporary = reason.reason === '临时授权';
  const timing = startsAt === null || endsAt === null ? '请补全时间或清空该字段' : [
    startsAt ? `${startsAt.replace('T', ' ')} 生效` : member?.pending ? '接受邀请后生效' : '立即生效',
    endsAt ? `${endsAt.replace('T', ' ')} 到期` : temporary ? '请填写结束时间' : '长期有效',
  ].join(' · ');
  const finish = () => { form.finish(); onWritten?.(); onClose(); };
  const batch = useGrantBatch(finish);
  const retry = batch.failures.length > 0;
  const form = useSheetForm(registrationGroup('operator-permissions'), {
    unsaved: batch.busy || retry || JSON.stringify(selection) !== JSON.stringify(opened.selection) || removing.map((g) => g.grantId).join() !== opened.removing.map((g) => g.grantId).join()
      || !!(editReason.reason || editReason.note.trim() || revokeReason.trim()) || startsAt !== '' || endsAt !== '',
    running: batch.busy,
    onDirty,
  });
  // 加成员时这张表单收起来还留着，下次打开要从勾选那一步起；配置权限时人可能选「继续填写」，核对那一步要留在原处。
  const close = retry ? finish : () => { if (member) setPreview(false); onClose(); };
  const warnings = plan.selectedCount + removing.length ? grantWarnings(operator.grants, plan.selected, removing, now) : [];
  const needsRead = plan.selected.some((g) => g.decisionKind || g.workScope || g.dataVisibility)
    && vocabulary.faces.includes(readFace) && !held.faces.has(readFace) && !selection.faces.includes(readFace);
  const busy = batch.busy || !!member?.busy;
  const review = !!member || needsPreview(plan.selected, removing, bulk);
  const save = () => {
    if (retry) return void batch.retry();
    const at = new Date();
    const current = makePlan(at);
    if (current.problem || current.selectedCount !== plan.selectedCount) {
      setPreview(false);
      return;
    }
    if (review && !preview) return setPreview(true);
    if (member) return member.submit(current.payloads);
    void batch.submit(permissionChanges(current.payloads, removing, revokeReason.trim(), at.toISOString()));
  };
  const apply = (extra: Selection, from: string) => {
    const combined = mergeSelection(selection, {
      ...extra, allVisibilityKinds: [],
      faces: extra.faces.filter((face) => !held.faces.has(face) && vocabulary.faces.includes(face)),
      decisionKinds: extra.decisionKinds.filter((kind) => !held.decisionKinds.has(kind) && vocabulary.decisionKinds.includes(kind)),
      visibilities: extra.visibilities.filter(({ kind }) => !retained.allVisibilityKinds.has(kind)),
    });
    change(combined);
    setBulk(true);
    setSource([...new Set([...source.split('、'), from].filter(Boolean))].join('、'));
  };
  return (
    <section className="flex min-h-0 flex-1 flex-col bg-idpxyz-bg" aria-label="配置权限">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-idpxyz-border px-5 py-3">
        <h2 className="min-w-0 truncate type-title font-semibold text-idpxyz-textBright">
          {member && preview ? '核对成员和权限' : '配置权限'} · {operator.name ?? shortSubject(operator.subject)}
        </h2>
        <Button aria-label="关闭权限配置" variant="ghost" size="icon" onClick={close} disabled={busy}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div key={retry ? 'failed' : preview ? 'preview' : 'edit'} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {retry ? <FailedChanges batch={batch} /> : preview ? (
          <Preview add={plan.selected} remove={removing} kept={kept} timing={timing} warnings={warnings}
            member={member} source={source} revocationBasis={revokeReason.trim()} />
        ) : (
          <fieldset className="flex min-w-0 flex-col gap-4" disabled={busy}>
            {member?.summary}
            {!!removing.length && <label className="space-y-1 type-body">
              <span className="text-idpxyz-danger">撤销原因（{removing.length} 项，确认后立即撤销）</span>
              <Input value={revokeReason} required placeholder="填写撤销原因" onChange={(e) => setRevokeReason(e.target.value)} />
            </label>}
            {(!removing.length || !!plan.selectedCount || !!selection.visibilities.length || !!selection.workScopes.length) && (
              <div className="space-y-2">
                {!member && <GrantReasonFields value={reason} onChange={setReason} disabled={busy} />}
                <details key={String(temporary)} className="group" open={temporary}>
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 type-body">
                    <ChevronRight className="h-3.5 w-3.5 text-idpxyz-textMuted group-open:rotate-90" aria-hidden />
                    <span className={heading}>高级设置</span>
                    <span className="type-caption text-idpxyz-textMuted">{timing}</span>
                  </summary>
                  <div className={`${grid} mt-3`}>
                    <TimeField label="生效时间" value={startsAt} onChange={setStartsAt} />
                    <TimeField label={temporary ? '结束时间（必填）' : '结束时间'} value={endsAt} onChange={setEndsAt} />
                  </div>
                  <p className="mt-2 type-caption text-idpxyz-textMuted">按 {timeZone} 填写。生效时间留空时{member?.pending ? '接受邀请后生效' : '即刻生效'}，{temporary ? '临时授权必须指定结束时间。' : '结束时间留空长期有效。'}</p>
                </details>
              </div>
            )}
            <PermissionShortcuts operator={operator} vocabulary={vocabulary} apply={apply} />
            {source && <p role="status" className="break-words type-caption text-idpxyz-textMuted">预选来源　{source}。保留原选择，跳过已有权限和冲突范围，请核对已选项。</p>}
            <PermissionPicker operator={operator} vocabulary={vocabulary} now={now} selection={selection} change={change}
              selected={plan.selected} removing={removing} remove={remove} onBulk={() => setBulk(true)} />
          </fieldset>
        )}
      </div>
      {!retry && !preview && !!warnings.length && (
        <div className="max-h-[20vh] shrink-0 space-y-1 overflow-y-auto px-5 pb-1">
          <PermissionWarnings items={warnings} />
          {needsRead && <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => change({ ...selection, faces: [...selection.faces, readFace] })}>补选数据查看</Button>}
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-idpxyz-border px-5 py-3">
        <div className="flex min-h-9 min-w-0 flex-1 flex-col justify-center type-body" role="status">
          {member?.busy ? '正在提交…' : preview && member?.problem ? <span role="alert" className="text-idpxyz-danger">{member.problem}</span> : busy ? batch.progress : retry ? `已保存 ${batch.saved} 项权限` : (
            <>
              <span className="font-medium">新增 {plan.selectedCount} 项 · 撤销 {removing.length} 项
                {!!plan.skipped && <span className="ml-2 type-caption text-idpxyz-textMuted">跳过已有 {plan.skipped} 项</span>}
              </span>
              <span className="type-caption text-idpxyz-textMuted">{plan.problem || (plan.selectedCount ? timing : '确认后立即撤销')}</span>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" onClick={preview && !retry ? () => setPreview(false) : close} disabled={busy}>
            {retry ? '返回详情' : preview ? '返回修改' : member ? '返回成员资料' : '取消'}
          </Button>
          <Button variant="default" className={primaryActionClass} disabled={busy || (!retry && !!plan.problem)} onClick={save}>
            {busy ? '保存中…' : retry ? '重试未确认项' : preview ? (member ? member.pending ? '生成邀请链接' : '确认添加' : '确认保存') : review ? '预览变更' : '保存权限'}
          </Button>
        </div>
      </div>
    </section>
  );
}
