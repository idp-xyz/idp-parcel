import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { selectClass } from '../party/PublicationFormFields';
import { currentDisplayTimeZone, wallTimeToRfc3339 } from '../moment';
import type { OperatorListResponseBody, OperatorRecord } from './api';
import { grantBasis, heldGrantLines, planGrantChecklist } from './grant-checklist';
import { decisionBundles, unbundledDecisionKinds } from './operator-brief';
import { GrantReasonFields } from './grant-reason-fields';
import { dataVisibilityKindLabels, decisionKindLabel, faceLabel, shortSubject, workScopeKindLabels } from './presentation';
import { useGrantBatch } from './use-grant-batch';

const basicPermissions = [
  { face: 'MASTER_DATA_AND_OPERATIONS_READ', note: '查看权限范围内的业务数据' },
  { face: 'REGISTRY_CONFIGURATION_WRITE', note: '维护和发布客户、产品、价格、线路等配置' },
  { face: 'OPERATOR_ACCESS_ADMINISTRATION', note: '新增操作者，授予或撤销权限' },
];

const heading = 'type-body font-semibold text-idpxyz-textBright';
const grid = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3';
const owned = <span className={`type-caption ${statusToneText.success}`}>已拥有</span>;

function toggle(items: string[], value: string) {
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value];
}

type Scope = { kind: string; reference: string };

function ScopeRows({ rows, kinds, onChange, visibility = false }: {
  rows: Scope[];
  kinds: string[];
  onChange: (rows: Scope[]) => void;
  visibility?: boolean;
}) {
  const labels = visibility ? dataVisibilityKindLabels : workScopeKindLabels;
  const replace = (index: number, value: Scope) => onChange(rows.map((row, at) => at === index ? value : row));
  return (
    <>
      {rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[1fr_1.5fr_auto] items-center gap-2">
          <select
            aria-label={visibility ? '数据类型' : '作业类型'}
            className={`${selectClass} !h-7 !py-0`}
            value={row.kind}
            onChange={(event) => replace(index, { ...row, kind: event.target.value })}
          >
            {kinds.map((kind) => <option key={kind} value={kind}>{labels[kind] ?? kind}</option>)}
          </select>
          <Input
            aria-label={visibility ? '客户或仓库标识' : '作业范围标识'}
            value={row.reference}
            onChange={(event) => replace(index, { ...row, reference: event.target.value })}
            placeholder={visibility ? '客户或仓库标识' : '仓库、网点或场外标识'}
            className="min-w-0 type-body"
          />
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(rows.filter((_, at) => at !== index))}>
            移除
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start type-body"
        onClick={() => onChange([...rows, { kind: kinds[0], reference: '' }])}
      >
        {visibility ? '指定客户或仓库' : '添加作业范围'}
      </Button>
    </>
  );
}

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

/** 单项和多项授权共用一个面板。只滚动选项，标题和操作栏始终可见。 */
export function PermissionForm({
  operator,
  vocabulary,
  onWritten,
  onClose,
  registration,
}: {
  operator: OperatorRecord;
  vocabulary: Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
  onWritten?: () => void;
  onClose: () => void;
  registration?: ReactNode;
}) {
  const timeZone = currentDisplayTimeZone();
  const offered = new Set(vocabulary.decisionKinds);
  const groups = decisionBundles
    .map((bundle) => ({ label: bundle.label, kinds: bundle.kinds.filter((kind) => offered.has(kind)) }))
    .filter((bundle) => bundle.kinds.length > 0);
  const others = unbundledDecisionKinds(vocabulary.decisionKinds);
  if (others.length) groups.push({ label: '其他', kinds: others });
  const visibilityKinds = vocabulary.visibilityKinds ?? [];
  const [now, setNow] = useState(() => new Date());
  const held = heldGrantLines(operator.grants, now);
  const [chosenFaces, setChosenFaces] = useState<string[]>([]);
  const [chosenDecisions, setChosenDecisions] = useState<string[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [allVisibility, setAllVisibility] = useState<string[]>([]);
  const [visibilities, setVisibilities] = useState<Scope[]>([]);
  const [reason, setReason] = useState({ reason: '', note: '' });
  const [startsAt, setStartsAt] = useState<string | null>('');
  const [endsAt, setEndsAt] = useState<string | null>('');
  const toInstant = (value: string | null) => value === '' ? undefined : wallTimeToRfc3339(value ?? '', timeZone) ?? '';

  const makePlan = (at: Date) => planGrantChecklist(
    {
      faces: chosenFaces,
      decisionKinds: chosenDecisions,
      workScopes: scopes,
      visibilities: [...allVisibility.map((kind) => ({ kind, reference: '*' })), ...visibilities],
    },
    {
      basis: grantBasis(reason),
      effectiveStartsAt: toInstant(startsAt),
      effectiveEndsAt: toInstant(endsAt),
      issuer: operator.issuer,
      subject: operator.subject,
    },
    operator.grants,
    at,
  );
  const plan = makePlan(now);
  const timing = startsAt === null || endsAt === null
    ? '请补全时间或清空该字段'
    : [
        startsAt ? `${startsAt.replace('T', ' ')} 生效` : '立即生效',
        endsAt ? `${endsAt.replace('T', ' ')} 到期` : '长期有效',
      ].join(' · ');
  const finish = () => {
    onWritten?.();
    onClose();
  };
  const { submit, busy, completed, saved, failures } = useGrantBatch(finish);
  const retry = failures.length > 0;
  const close = retry ? finish : onClose;
  const save = () => {
    const at = new Date();
    const current = makePlan(at);
    // 表单停留期间，选定的结束时间可能已经过去。
    if (!retry && current.problem) {
      setNow(at);
      return;
    }
    void submit(current);
  };

  const toggleBundle = (kinds: string[]) => {
    const open = kinds.filter((kind) => !held.decisionKinds.has(kind));
    setChosenDecisions((current) => {
      const all = open.every((kind) => current.includes(kind));
      return all ? current.filter((kind) => !open.includes(kind)) : [...new Set([...current, ...open])];
    });
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-idpxyz-bg" aria-label="配置权限">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-idpxyz-border px-5 py-3">
        <h2 className="min-w-0 truncate type-title font-semibold text-idpxyz-textBright">
          配置权限 · {operator.name ?? shortSubject(operator.subject)}
        </h2>
        <Button aria-label="关闭权限配置" variant="ghost" size="icon" onClick={close} disabled={busy}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {retry ? (
          <div role="alert" className="flex flex-col gap-3 type-body">
            <h3 className={heading}>已保存 {saved} 项，另有 {failures.length} 项未确认</h3>
            <ul className="flex flex-col gap-2">
              {failures.map(({ payload, label, text }) => (
                <li key={payload.grantId} className="break-words">
                  {label} · <span className="text-idpxyz-danger">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <fieldset className="flex min-w-0 flex-col gap-5" disabled={busy}>
            {registration}
            <GrantReasonFields value={reason} onChange={setReason} disabled={busy} />
            <div className="flex flex-col gap-2">
              <h3 className={heading}>基本权限</h3>
              {basicPermissions.filter(({ face }) => vocabulary.faces.includes(face)).map(({ face, note }) => (
                <div key={face} className="flex flex-wrap items-center gap-x-2 type-body">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={held.faces.has(face) || chosenFaces.includes(face)}
                      disabled={held.faces.has(face)}
                      onChange={() => setChosenFaces((current) => toggle(current, face))}
                    />
                    {faceLabel(face)}
                  </label>
                  {held.faces.has(face) && owned}
                  <span className="type-caption text-idpxyz-textMuted">{note}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-2">
              <h3 className={heading}>业务权限</h3>
              {groups.map((group) => {
                const heldCount = group.kinds.filter((kind) => held.decisionKinds.has(kind)).length;
                const selected = group.kinds.filter((kind) => chosenDecisions.includes(kind)).length;
                const allHeld = heldCount === group.kinds.length;
                const all = heldCount + selected === group.kinds.length;
                return (
                  <details key={group.label} className="group rounded border border-idpxyz-border">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 type-body">
                      <ChevronRight className="h-3.5 w-3.5 text-idpxyz-textMuted group-open:rotate-90" aria-hidden="true" />
                      <span>{group.label}</span>
                      <span className="type-caption text-idpxyz-textMuted">{group.kinds.length} 项</span>
                      {heldCount > 0 && <span className={`type-caption ${statusToneText.success}`}>已拥有 {heldCount} 项</span>}
                      {selected > 0 && <span className="type-caption text-idpxyz-text">已选 {selected} 项</span>}
                      <label className="ml-auto flex items-center gap-1.5 type-caption" onClick={(event) => event.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`${group.label}整组`}
                          checked={all}
                          ref={(node) => { if (node) node.indeterminate = !all && heldCount + selected > 0; }}
                          disabled={allHeld}
                          onChange={() => toggleBundle(group.kinds)}
                        />
                        全选
                      </label>
                    </summary>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-2 border-t border-idpxyz-border p-3">
                      {group.kinds.map((kind) => (
                        <label key={kind} className="flex min-w-0 items-start gap-2 type-body">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={held.decisionKinds.has(kind) || chosenDecisions.includes(kind)}
                            disabled={held.decisionKinds.has(kind)}
                            onChange={() => setChosenDecisions((current) => toggle(current, kind))}
                          />
                          <span>{decisionKindLabel(kind)}</span>
                          {held.decisionKinds.has(kind) && owned}
                        </label>
                      ))}
                    </div>
                  </details>
                );
              })}
            </div>
            {visibilityKinds.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className={heading}>数据可见范围</h3>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {visibilityKinds.map((kind) => (
                    <label key={kind} className="flex items-center gap-2 type-body">
                      <input
                        type="checkbox"
                        checked={held.allVisibilityKinds.has(kind) || allVisibility.includes(kind)}
                        disabled={held.allVisibilityKinds.has(kind)}
                        onChange={() => setAllVisibility((current) => toggle(current, kind))}
                      />
                      全部{kind === 'CUSTOMER_ACCOUNT' ? '客户' : dataVisibilityKindLabels[kind] ?? kind}
                      {held.allVisibilityKinds.has(kind) && owned}
                    </label>
                  ))}
                </div>
                <ScopeRows rows={visibilities} kinds={visibilityKinds} onChange={setVisibilities} visibility />
              </div>
            )}
            {vocabulary.workScopeKinds.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className={heading}>现场作业</h3>
                <ScopeRows rows={scopes} kinds={vocabulary.workScopeKinds} onChange={setScopes} />
              </div>
            )}
            <details className="group border-t border-idpxyz-border pt-3">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 type-body">
                <ChevronRight className="h-3.5 w-3.5 text-idpxyz-textMuted group-open:rotate-90" aria-hidden="true" />
                <span className={heading}>高级设置</span>
                <span className="type-caption text-idpxyz-textMuted">{timing}</span>
              </summary>
              <div className={`${grid} mt-3`}>
                <TimeField label="生效时间" value={startsAt} onChange={setStartsAt} />
                <TimeField label="结束时间" value={endsAt} onChange={setEndsAt} />
              </div>
              <p className="mt-2 type-caption text-idpxyz-textMuted">按 {timeZone} 填写。生效时间留空即刻生效，结束时间留空长期有效。</p>
            </details>
          </fieldset>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-idpxyz-border bg-idpxyz-bg px-5 py-3">
        <div className="flex min-h-9 min-w-0 flex-1 flex-col justify-center type-body" role="status">
          {busy ? `正在保存 ${completed} / ${retry ? failures.length : plan.selectedCount}` : retry ? `已保存 ${saved} 项权限` : (
            <>
              <div>
                <span className="font-medium text-idpxyz-text">已选择 {plan.selectedCount} 项权限</span>
                {plan.skipped > 0 && <span className="ml-2 type-caption text-idpxyz-textMuted">已跳过 {plan.skipped} 项已有权限</span>}
              </div>
              <p className="type-caption text-idpxyz-textMuted">{plan.problem ?? timing}</p>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" onClick={close} disabled={busy}>{retry ? '返回详情' : '取消'}</Button>
          <Button variant="default" className={primaryActionClass} disabled={busy || (!retry && !!plan.problem)} onClick={save}>
            {busy ? '保存中…' : retry ? '重试未确认项' : '保存权限'}
          </Button>
        </div>
      </div>
    </section>
  );
}
