import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { selectClass } from '../party/PublicationFormFields';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import type { OperatorListResponseBody, OperatorRecord } from './api';
import { grantBasis, planGrantChecklist } from './grant-checklist';
import { GrantReasonFields } from './grant-reason-fields';
import { dataVisibilityKindLabels, decisionKindLabel, faceLabel } from './presentation';
import { useGrantBatch } from './use-grant-batch';

/**
 * 一次把勾中的若干格授给这一个人。每一笔仍走授予登记口；已经生效的同一格不重复登。
 * 作业范围的引用是租户自己的对象，这里不预填。
 */
export function GrantChecklistForm({
  operator,
  vocabulary,
  onWritten,
  onClose,
}: {
  operator: OperatorRecord;
  vocabulary: Pick<OperatorListResponseBody, 'faces' | 'decisionKinds' | 'workScopeKinds' | 'visibilityKinds'>;
  onWritten: () => void;
  onClose: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const plainFaces = vocabulary.faces.filter(
    (face) => face !== 'OPERATION_DECISION' && face !== 'WORK_FACT_REGISTRATION' && face !== 'DATA_VISIBILITY',
  );
  const visibilityKinds = vocabulary.visibilityKinds ?? [];
  const [chosenFaces, setChosenFaces] = useState<string[]>([]);
  const [chosenDecisions, setChosenDecisions] = useState<string[]>([]);
  const [scopes, setScopes] = useState<{ kind: string; reference: string }[]>([]);
  const [visibilities, setVisibilities] = useState<{ kind: string; reference: string }[]>([]);
  const [reason, setReason] = useState({ reason: '', note: '' });
  const [startsAt, setStartsAt] = useState(() => wallTimeOf(new Date(), timeZone));
  const [endsAt, setEndsAt] = useState('');

  const startsRfc = wallTimeToRfc3339(startsAt, timeZone);
  const endsRfc = endsAt === '' ? undefined : wallTimeToRfc3339(endsAt, timeZone);
  const timeProblem = startsRfc === null ? '生效起点填得不对。' : endsAt !== '' && endsRfc === null ? '生效终点填得不对。' : null;
  const plan = timeProblem
    ? null
    : planGrantChecklist(
        { faces: chosenFaces, decisionKinds: chosenDecisions, workScopes: scopes, visibilities },
        {
          basis: grantBasis(reason),
          effectiveStartsAt: startsRfc ?? '',
          ...(endsRfc ? { effectiveEndsAt: endsRfc } : {}),
          issuer: operator.issuer,
          subject: operator.subject,
        },
        operator.grants,
        new Date(),
      );
  const problem = timeProblem ?? plan?.problem ?? null;

  const toggle = (current: string[], value: string, set: (next: string[]) => void) => {
    set(current.includes(value) ? current.filter((item) => item !== value) : [...current, value]);
  };

  const { submit, busy, recorded, results } = useGrantBatch(plan);
  const close = () => {
    if (recorded) onWritten();
    onClose();
  };

  return (
    <section className="flex flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-inputBg p-3">
      <h3 className="type-value font-medium text-idpxyz-text">按清单授予</h3>
      <p className="type-caption text-idpxyz-textMuted">勾选的权限共用一个授权原因，已生效或待生效的权限会自动跳过。</p>
      <GrantReasonFields value={reason} onChange={setReason} disabled={busy} />
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 type-body">
          <span className="text-idpxyz-textMuted">生效起点</span>
          <Input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="font-mono type-body" />
          <span className="type-caption text-idpxyz-breadcrumb">按本地时刻（{timeZone}）填。</span>
        </label>
        <label className="flex flex-col gap-1 type-body">
          <span className="text-idpxyz-textMuted">生效终点</span>
          <Input type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} className="font-mono type-body" />
          <span className="type-caption text-idpxyz-breadcrumb">留空即不设终点。</span>
        </label>
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="type-body text-idpxyz-textMuted">能力面</legend>
        {plainFaces.map((face) => (
          <label key={face} className="flex items-center gap-2 type-body">
            <input
              type="checkbox"
              checked={chosenFaces.includes(face)}
              onChange={() => toggle(chosenFaces, face, setChosenFaces)}
            />
            {faceLabel(face)}
          </label>
        ))}
      </fieldset>
      {vocabulary.decisionKinds.length > 0 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="flex items-center gap-2 type-body text-idpxyz-textMuted">
            运营决定
            <button
              type="button"
              className="type-caption text-idpxyz-breadcrumb"
              onClick={() =>
                setChosenDecisions(chosenDecisions.length === vocabulary.decisionKinds.length ? [] : [...vocabulary.decisionKinds])
              }
            >
              {chosenDecisions.length === vocabulary.decisionKinds.length ? '全不选' : '全选'}
            </button>
          </legend>
          <div className="max-h-48 overflow-y-auto">
            {vocabulary.decisionKinds.map((kind) => (
              <label key={kind} className="flex items-center gap-2 type-body" title={kind}>
                <input
                  type="checkbox"
                  checked={chosenDecisions.includes(kind)}
                  onChange={() => toggle(chosenDecisions, kind, setChosenDecisions)}
                />
                {decisionKindLabel(kind)}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {vocabulary.workScopeKinds.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="type-body text-idpxyz-textMuted">作业事实</legend>
          {scopes.map((scope, index) => (
            <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <select
                className={selectClass}
                value={scope.kind}
                onChange={(event) =>
                  setScopes(scopes.map((item, at) => (at === index ? { ...item, kind: event.target.value } : item)))
                }
              >
                {vocabulary.workScopeKinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </select>
              <Input
                value={scope.reference}
                onChange={(event) =>
                  setScopes(scopes.map((item, at) => (at === index ? { ...item, reference: event.target.value } : item)))
                }
                placeholder="范围引用"
                className="font-mono type-body"
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => setScopes(scopes.filter((_, at) => at !== index))}>
                去掉
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="type-body self-start"
            onClick={() => setScopes([...scopes, { kind: vocabulary.workScopeKinds[0] ?? '', reference: '' }])}
          >
            加一个作业范围
          </Button>
        </fieldset>
      ) : null}
      {visibilityKinds.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="type-body text-idpxyz-textMuted">看得见的数据</legend>
          <p className="type-caption text-idpxyz-textMuted">引用填 * 表示这一类全部。不填这一类，就是这一类什么都看不见。</p>
          {visibilities.map((scope, index) => (
            <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <select
                className={selectClass}
                value={scope.kind}
                onChange={(event) =>
                  setVisibilities(visibilities.map((item, at) => (at === index ? { ...item, kind: event.target.value } : item)))
                }
              >
                {visibilityKinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {dataVisibilityKindLabels[kind] ?? kind}
                  </option>
                ))}
              </select>
              <Input
                value={scope.reference}
                onChange={(event) =>
                  setVisibilities(visibilities.map((item, at) => (at === index ? { ...item, reference: event.target.value } : item)))
                }
                placeholder="标识，或 *"
                className="font-mono type-body"
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => setVisibilities(visibilities.filter((_, at) => at !== index))}>
                去掉
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="type-body self-start"
            onClick={() => setVisibilities([...visibilities, { kind: visibilityKinds[0] ?? '', reference: '' }])}
          >
            加一个可见范围
          </Button>
        </fieldset>
      ) : null}
      {problem ? <p className="type-body text-idpxyz-textMuted">{problem}</p> : null}
      {plan && plan.skipped > 0 ? (
        <p className="type-caption text-idpxyz-textMuted">已有 {plan.skipped} 格生效或未到，这次跳过。</p>
      ) : null}
      {plan && plan.payloads.length > 0 && !problem ? (
        <p className="type-body text-idpxyz-text">将登记 {plan.payloads.length} 笔。</p>
      ) : null}
      {results.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {results.map((row) => (
            <li key={row.grantId} className="type-caption">
              <span className="text-idpxyz-text">{row.label}</span> · {row.text}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" className="type-body" onClick={close} disabled={busy}>
          {recorded ? '完成' : '取消'}
        </Button>
        <Button
          variant="default"
          size="sm"
          className={`${primaryActionClass} type-body`}
          disabled={busy || problem !== null || !plan || plan.payloads.length === 0}
          onClick={submit}
        >
          {busy ? '登记中…' : '登记勾中的'}
        </Button>
      </div>
    </section>
  );
}
