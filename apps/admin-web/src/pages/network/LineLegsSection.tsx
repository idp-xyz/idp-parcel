import { useEffect, useMemo, useState } from 'react';
import { Button, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { useEntryHiddenHint, type RegistrationResponseBody } from '../../components/registration';
import { OperatorRefusalNote } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import {
  legPricingZoneRegistrationEndpoint,
  registerLegPricingZones,
  registrationRefusalReasonLabels,
  type LegPricingZoneRegistration,
  type NetworkVersionRecord,
} from './api';
import {
  cardBindsZoneCatalogue,
  costKindLabel,
  legTitle,
  legZoneEditable,
  legZoneRequestOf,
  legZoneText,
  lineLegsOf,
  planOfReference,
  type CardZoneBindings,
  type LineLeg,
} from './line-legs';
import { labelOf, problemNote } from './presentation';

type SubmissionState =
  | { kind: 'idle' }
  | { kind: 'incomplete'; reason: string }
  | { kind: 'confirming'; request: LegPricingZoneRegistration; count: number }
  | { kind: 'submitting'; count: number }
  | { kind: 'answered'; answer: ApiResult<RegistrationResponseBody>; count: number };

/**
 * 各段所挂价卡绑没绑分区目录。引用拆不出方案与版本、卡不在册或读口没答，都记 null（判断不了）；还在读的引用不在表里。
 * 只读挂了成本、还没登区域的段：登过的与没挂成本的不用判。
 */
function useCardZoneBindings(row: NetworkVersionRecord): CardZoneBindings {
  const references = useMemo(() => {
    const zoned = new Set((row.legPricingZones ?? []).map((zone) => zone.segmentIndex));
    return [...new Set((row.costBases ?? []).filter((cost) => !zoned.has(cost.segmentIndex)).map((cost) => cost.reference))].sort();
  }, [row]);
  const key = references.join('\n');
  const [bindings, setBindings] = useState<{ key: string; read: Map<string, boolean | null> }>({ key: '', read: new Map() });
  useEffect(() => {
    let cancelled = false;
    setBindings({ key, read: new Map() });
    for (const reference of references) {
      const plan = planOfReference(reference);
      const settle = (bound: boolean | null) => {
        if (cancelled) return;
        setBindings((prior) => (prior.key === key ? { key, read: new Map(prior.read).set(reference, bound) } : prior));
      };
      if (plan === null) {
        settle(null);
        continue;
      }
      void import('../pricing/api')
        .then((api) => api.readPriceCardContent(plan.planId, plan.planVersion))
        .then(
          (answer) =>
            settle(answer.kind === 'outcome' && answer.body.outcome === 'PRICE_CARD_CONTENT_FOUND' ? cardBindsZoneCatalogue(answer.body.document) : null),
          () => settle(null),
        );
    }
    return () => {
      cancelled = true;
    };
    // references 由 key 决定；只在要读的那几张卡变了时重读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return bindings.key === key ? bindings.read : new Map();
}

/**
 * 线路详情里的「逐段成本与计价区域」：每一段挂了什么成本、要不要登区域、登了什么。要不要登由系统读各段价卡判（绑了分区目录的不用登），
 * 要登的段在这里登。
 *
 * 登记入口放在这里，不放「新增或更新」签：区域挂在一条线路版本的段上，要看着段链与每段的成本才填得对，登完也在这里看得到。
 * 区域只增不改，提交前确认一次。登上后列表重读、详情栏随之重挂，本组件的状态留不住，所以成功那一句走提示条。
 */
export function LineLegsSection({
  row,
  onRegistered,
  connectionLabel,
}: {
  row: NetworkVersionRecord;
  onRegistered: () => void;
  /** 运输连接的屏上写法（「A → B」）；不给就显编码。 */
  connectionLabel?: (code: string) => string;
}) {
  const bindings = useCardZoneBindings(row);
  const legs = lineLegsOf(row, bindings);
  const open = legs.filter(legZoneEditable);
  const hiddenHint = useEntryHiddenHint(legPricingZoneRegistrationEndpoint, '登计价区域');
  const [editing, setEditing] = useState(false);
  const [zones, setZones] = useState<Record<number, string>>({});
  const [basis, setBasis] = useState('');
  const [state, setState] = useState<SubmissionState>({ kind: 'idle' });
  const { addToast } = useToast();

  if (legs.length === 0) return null;

  const review = () => {
    const built = legZoneRequestOf(row, legs, { zones, basis });
    setState(built.kind === 'ready' ? { kind: 'confirming', request: built.request, count: built.count } : built);
  };
  const submit = (request: LegPricingZoneRegistration, count: number) => {
    setState({ kind: 'submitting', count });
    void registerLegPricingZones(request).then((answer) => {
      setState({ kind: 'answered', answer, count });
      if (answer.kind === 'outcome' && answer.body.outcome === 'REGISTERED') {
        addToast({ type: 'success', title: `已登上 ${count} 段的计价区域` });
        setEditing(false);
        setZones({});
        setBasis('');
        onRegistered();
      }
    });
  };

  return (
    <section aria-label="逐段成本与计价区域" className="space-y-2">
      <h3 className="type-body font-bold text-idpxyz-textBright">逐段成本与计价区域</h3>
      <ol className="space-y-1.5">
        {legs.map((leg) => (
          <LegItem
            key={leg.index}
            leg={leg}
            title={legTitle(leg, connectionLabel)}
            editing={editing && legZoneEditable(leg)}
            zone={zones[leg.index] ?? ''}
            onZone={(value) => setZones({ ...zones, [leg.index]: value })}
          />
        ))}
      </ol>
      {open.length > 0 && hiddenHint !== null ? <p>{hiddenHint}</p> : null}
      {open.length > 0 && hiddenHint === null && !editing ? (
        <Button variant="outline" onClick={() => setEditing(true)}>
          登计价区域
        </Button>
      ) : null}
      {editing ? (
        <div className="space-y-2">
          <label className="block">
            <span>登记依据 *</span>
            <Input
              value={basis}
              className="font-mono type-value"
              placeholder="定这些区域的文件或工单引用，逐字保存"
              onChange={(event) => setBasis(event.target.value)}
            />
          </label>
          <p>区域照这一段价卡上的区名逐字填，不填的段这次不登。登上后不能改也不能删，要换区域得登一个新的线路版本。</p>
          <div className="flex items-center gap-3">
            <Button variant="default" className={primaryActionClass} onClick={review} disabled={state.kind === 'submitting'}>
              {state.kind === 'submitting' ? '提交中…' : '提交'}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setEditing(false);
                setState({ kind: 'idle' });
              }}
            >
              收起
            </Button>
          </div>
        </div>
      ) : null}
      <AnswerNote state={state} />
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={state.kind === 'confirming'}
        tone="warning"
        title={state.kind === 'confirming' ? `登这 ${state.count} 段的计价区域？` : '登计价区域？'}
        message="登上后不能改也不能删；要换区域，得登一个新的线路版本，再在新版上登。"
        confirmLabel="登上"
        cancelLabel="再看看"
        onConfirm={() => {
          if (state.kind === 'confirming') submit(state.request, state.count);
        }}
        onCancel={() => setState({ kind: 'idle' })}
      />
    </section>
  );
}

function LegItem({ leg, title, editing, zone, onZone }: { leg: LineLeg; title: string; editing: boolean; zone: string; onZone: (value: string) => void }) {
  return (
    <li className="rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
      <div className="font-semibold text-idpxyz-textBright">{title}</div>
      <div>
        成本：
        {leg.cost ? (
          <>
            {costKindLabel(leg.cost.kind)} <span className="font-mono">{leg.cost.reference}</span>
          </>
        ) : (
          '没挂'
        )}
      </div>
      <div className={leg.state === 'registered' ? 'text-idpxyz-textBright' : leg.state === 'needs-zone' ? 'text-idpxyz-accent' : undefined}>{legZoneText(leg)}</div>
      {editing ? (
        <Input
          aria-label={`${title}的区域`}
          value={zone}
          className="mt-1 font-mono type-value"
          placeholder="价卡上的区名"
          onChange={(event) => onZone(event.target.value)}
        />
      ) : null}
    </li>
  );
}

function AnswerNote({ state }: { state: SubmissionState }) {
  switch (state.kind) {
    case 'idle':
    case 'confirming':
    case 'submitting':
      return null;
    case 'incomplete':
      return <p className="text-idpxyz-danger">未提交：{state.reason}</p>;
  }
  const answer = state.answer;
  switch (answer.kind) {
    case 'outcome':
      return answer.body.outcome === 'REGISTERED' ? (
        <p className="text-idpxyz-textBright">已保存：登上 {state.count} 段的计价区域。</p>
      ) : (
        <p className="text-idpxyz-danger">
          没有保存：{answer.body.refusalReason ? labelOf(registrationRefusalReasonLabels, answer.body.refusalReason) : answer.body.outcome}
        </p>
      );
    case 'unconfigured':
      return <p>操作入口还没有配置好，这次什么都没有保存；重试也不会改变结果，请联系系统管理员完成配置。</p>;
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="登计价区域" />;
    case 'callerProblem':
      return <p className="text-idpxyz-danger">没有保存：{problemNote(answer.code)}</p>;
    case 'noAnswer':
      return <p className="text-idpxyz-danger">结果还不确定：{problemNote(answer.code)}</p>;
    case 'transport':
      return <p className="text-idpxyz-danger">连不上服务，这次没有提交；请检查网络后重试（{answer.message}）</p>;
  }
}
