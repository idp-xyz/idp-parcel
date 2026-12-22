import { useEffect, useState } from 'react';
import { Button, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { startLabel } from './agreement-period';
import {
  closeCommercialVersion,
  listCommercialPolicies,
  listCustomerContracts,
  listProductChannelMappings,
  listServiceProducts,
  listSupplierAgreements,
  type ProductChannelMappingRecord,
} from './api';
import { successionWarnings, type SuccessionWarning } from './service-product-succession';
import { statusBadge } from './detail-primitives';
import {
  agreementKnownVersions,
  contractKnownVersions,
  policyKnownVersions,
  productKnownVersions,
  type KnownVersion,
} from './known-versions';
import { PinningSourcingsNote } from '../channel-selection/PinningSourcingsNote';
import { WallTimeField } from './party-registration-fields';
import { commercialStatusLabels, problemNote } from './presentation';
import { Field, ProblemText, selectClass, useLoaded } from './PublicationFormFields';
import {
  closureAnswerOf,
  closureConfirmLines,
  closureConfirmMessage,
  closureConfirmTitle,
  closureIncomplete,
  closureLocalProblems,
  closureModeOf,
  closureOldOf,
  closureOldProblem,
  closurePayloadOf,
  closureSuccessors,
  initialClosureDraft,
  versionClosureModeLabels,
  type ClosureDraft,
  type ClosureObjectKind,
  type ClosureTarget,
} from './version-closure';
import { periodWords } from './version-period';

const info = moduleInfoById['commercial-policies'];

function mapOutcome<From, To>(convert: (body: From) => To) {
  return (result: ApiResult<From>): ApiResult<To> =>
    result.kind === 'outcome' ? { ...result, body: convert(result.body) } : result;
}

/**
 * 抽屉打开时现问一遍该册（useLoaded 的 `fresh`），问到之前不用缓存那份、也不用页面上那份：收尾要对着此刻的册面判，行上的
 * 状态与区间可能已陈旧。函数在模块层各立一份：useLoaded 按函数身份认键，写在组件里每次渲染都是新键、永远读不完。
 */
const loadVersionsOf: Record<ClosureObjectKind, () => Promise<ApiResult<KnownVersion[]>>> = {
  SERVICE_PRODUCT: () => listServiceProducts().then(mapOutcome(productKnownVersions)),
  CUSTOMER_CONTRACT: () => listCustomerContracts().then(mapOutcome(contractKnownVersions)),
  SUPPLIER_AGREEMENT: () => listSupplierAgreements().then(mapOutcome(agreementKnownVersions)),
  AUTHORIZATION_RULE: () => listCommercialPolicies('AUTHORIZATION_RULE').then(mapOutcome(policyKnownVersions)),
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: () =>
    listCommercialPolicies('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY').then(mapOutcome(policyKnownVersions)),
  CUSTOMER_SERVICE_RULE: () => listCommercialPolicies('CUSTOMER_SERVICE_RULE').then(mapOutcome(policyKnownVersions)),
  ACCEPTANCE_RULE_PACKAGE: () => listCommercialPolicies('ACCEPTANCE_RULE_PACKAGE').then(mapOutcome(policyKnownVersions)),
  PRICE_RULE: () => listCommercialPolicies('PRICE_POLICY').then(mapOutcome(policyKnownVersions)),
  SETTLEMENT_POLICY: () => listCommercialPolicies('SETTLEMENT_POLICY').then(mapOutcome(policyKnownVersions)),
  CREDIT_POLICY: () => listCommercialPolicies('CREDIT_POLICY').then(mapOutcome(policyKnownVersions)),
};

// 服务产品收尾时要比形态，带形态的行只有目录读面有；与 loadVersionsOf 分开立，它交回的 KnownVersion 不带形态。
const loadServiceProductRecords = () => listServiceProducts();

type WarningsFor = (successor: KnownVersion, mode: 'cut' | 'retirement') => SuccessionWarning[];

/**
 * 服务产品收尾才有的两条提醒（service-product-succession.ts）：现读带形态的目录与这个产品的产品渠道设置，交给表单按选中的
 * 后继算。读不到目录就不比形态；读不到渠道设置如实说没核。
 */
function ServiceProductClosureForm(props: Omit<Parameters<typeof ClosureForm>[0], 'warningsFor'>) {
  const products = useLoaded(loadServiceProductRecords, { fresh: true });
  const records = products?.kind === 'outcome' ? products.body.products : [];
  const [mappings, setMappings] = useState<readonly ProductChannelMappingRecord[] | null | undefined>(undefined);
  const objectId = props.target.objectId;
  useEffect(() => {
    let live = true;
    void listProductChannelMappings({ q: objectId, pageSize: 200 }).then((answer) => {
      if (live) setMappings(answer.kind === 'outcome' ? answer.body.mappings.filter((row) => row.productObjectId === objectId) : null);
    });
    return () => {
      live = false;
    };
  }, [objectId]);
  const recordOf = (version: string) =>
    records.find((row) => row.objectId === props.target.objectId && row.scope === props.target.scope && row.version === version);
  const warningsFor: WarningsFor = (successor, mode) => {
    const old = recordOf(props.old.version);
    const next = recordOf(successor.version);
    if (old === undefined || next === undefined || mappings === undefined) return [];
    return successionWarnings({ old, successor: next, mode, mappings, now: new Date() });
  };
  return <ClosureForm {...props} warningsFor={warningsFor} />;
}

/**
 * 「收尾…」的本体（票 party-commercial-uiux/16；外壳是 VersionClosureDialog，抽屉形态已随票 commercial-registers-edit-containers/06 退役）。
 * 同一对象换版后旧版不会自己结束，重叠的部分解析会答「适用冲突」；这里让登记方指名旧版让位给哪个后继：后继晚于旧版起点的
 * 截止在后继生效时点，同起点的退役。
 *
 * 次序：重读册面 → 认出旧版与可让位的后继 → 选后继、填依据（截止另有更正时刻）→ 确认框复述并说明不可撤回 → 提交。
 * 本组件不裁任何门：两版在不在册、都生效没有、后继接不接得住旧版此后那一段，由服务端按整册判，答复原样摆在按钮下方。
 * 纯逻辑在 version-closure.ts。
 */
export function ClosureBody({
  target,
  onClose,
  onClosed,
}: {
  target: ClosureTarget;
  onClose: () => void;
  onClosed: () => void;
}) {
  const answer = useLoaded(loadVersionsOf[target.kind], { fresh: true });
  const live = answer?.kind === 'outcome' ? answer.body : null;
  // 写口一答到，参与方的缓存就整域作废、册面随即重读（api.ts），重读回来的旧版已经不在用。表单要是跟着重读走，成功的答复会连同
  // 表单一起被换成「没有可收尾的」，看着像没收成。所以从提交起留住提交时那份册面，写成了就一直留着；没写成才放开，照新册面重判。
  const [held, setHeld] = useState<readonly KnownVersion[] | null>(null);
  const all = held ?? live;
  const old = all === null ? null : closureOldOf(all, target);
  // 标题上的状态与区间说的是此刻，收尾落下后随重读换成「已退役」或截短后的区间。
  const current = (live === null ? null : closureOldOf(live, target)) ?? old;
  const successors = all !== null && old !== null ? closureSuccessors(old, all) : [];
  const oldProblem = all === null ? null : closureOldProblem(old);

  return (
    <>
      <div className="border-b border-idpxyz-border px-5 py-3">
        <div className="flex items-center gap-2">
          <span className="type-value text-idpxyz-textMuted">收尾旧版</span>
          <span className="font-mono font-medium text-idpxyz-text">{target.objectId}</span>
          <span className="font-mono type-body leading-4 text-idpxyz-textMuted">{target.version}</span>
          {current?.status ? statusBadge(commercialStatusLabels, current.status) : null}
        </div>
        <p className="mt-0.5 type-body text-idpxyz-textMuted">
          {target.kindLabel}
          {current ? ` · ${periodWords(current.effectiveStartsAt, current.effectiveEndsAt)}` : ''}
        </p>
      </div>
      <div className="px-5 py-4">
        <div className="flex flex-col gap-3">
          <p className="type-body text-idpxyz-textMuted">
            新的一版发布以后，旧的不会自己结束；两版都算数的那段时间，系统不知道该用哪一版，会停下来。收尾就是让旧的到新的开始那一刻为止。
          </p>
          {target.kind === 'SUPPLIER_AGREEMENT' ? (
            <PinningSourcingsNote kind="agreement" objectId={target.objectId} version={target.version} />
          ) : null}
          {answer === null && held === null ? (
            <p className="type-body text-idpxyz-textMuted">正在读取这个对象的各个版本…</p>
          ) : all === null ? (
            <p className="type-body text-idpxyz-danger">
              没能读到册面，无法核对旧版与后继，请稍后重试。这不是收尾被拒绝，什么都没有写。
            </p>
          ) : oldProblem !== null ? (
            <p className="type-body text-idpxyz-danger">{oldProblem}</p>
          ) : successors.length === 0 ? (
            <p className="type-body text-idpxyz-textMuted">
              现在没有能接上这一版的。要先有同一编号、同一范围里已生效、开始得不比它早的另一版，再回来收尾。
            </p>
          ) : target.kind === 'SERVICE_PRODUCT' ? (
            <ServiceProductClosureForm
              target={target}
              old={old!}
              successors={successors}
              onSubmitting={() => setHeld(all)}
              onRefused={() => setHeld(null)}
              onClose={onClose}
              onClosed={onClosed}
            />
          ) : (
            <ClosureForm
              target={target}
              old={old!}
              successors={successors}
              onSubmitting={() => setHeld(all)}
              onRefused={() => setHeld(null)}
              onClose={onClose}
              onClosed={onClosed}
            />
          )}
        </div>
      </div>
    </>
  );
}

function ClosureForm({
  target,
  old,
  successors,
  onSubmitting,
  onRefused,
  onClose,
  onClosed,
  warningsFor,
}: {
  target: ClosureTarget;
  old: KnownVersion;
  successors: KnownVersion[];
  /** 提交前一刻：外层从此留住这份册面，重读不换掉表单与答复。 */
  onSubmitting: () => void;
  /** 这一次没写成：外层放开，照重读的册面重判。 */
  onRefused: () => void;
  onClose: () => void;
  onClosed: () => void;
  /** 只服务产品给：按选中的后继算形态与渠道接不接得上。 */
  warningsFor?: WarningsFor;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<ClosureDraft>(() => initialClosureDraft(successors, new Date(), timeZone));
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const [finished, setFinished] = useState(false);

  const successor = successors.find((row) => row.version === draft.successor) ?? null;
  const mode = successor === null ? null : closureModeOf(old, successor);
  const problems = closureLocalProblems(draft, mode, timeZone);
  const warnings = successor !== null && mode !== null && warningsFor ? warningsFor(successor, mode) : [];
  const locked = state.kind === 'submitting' || finished;

  const submit = async () => {
    if (mode === null) return;
    setState({ kind: 'submitting' });
    onSubmitting();
    const result = await closeCommercialVersion(mode, closurePayloadOf(target, mode, draft, timeZone));
    setConfirming(false);
    setState({ kind: 'answered', answer: result });
    if (result.kind === 'outcome' && closureAnswerOf(mode, target, result.body).done) {
      setFinished(true);
      onClosed();
    } else {
      onRefused();
    }
  };

  const answered = state.kind === 'answered' && state.answer.kind === 'outcome' && mode !== null ? state.answer : null;
  const outcome = answered !== null && mode !== null ? closureAnswerOf(mode, target, answered.body) : null;

  return (
    <>
      <Field label="让位给哪一版 *" path="successor" problems={problems}>
        <select
          className={selectClass}
          value={draft.successor}
          disabled={locked}
          onChange={(event) => setDraft((current) => ({ ...current, successor: event.target.value }))}
        >
          <option value="">请选择</option>
          {successors.map((row) => (
            <option key={row.version} value={row.version}>
              {row.version}（{startLabel(row.effectiveStartsAt)} 起）
            </option>
          ))}
        </select>
      </Field>
      {successor !== null && mode !== null && !finished ? (
        <p className="type-body text-idpxyz-text">
          {mode === 'cut'
            ? `${old.version} 到 ${formatInstant(successor.effectiveStartsAt)} 为止，从那一刻起用 ${successor.version}；那以前的业务照旧按 ${old.version}。`
            : `两版从同一刻开始：${old.version} 整版停用，新的业务都用 ${successor.version}。`}
        </p>
      ) : null}
      {/* 提醒、不拦：服务端不判形态与渠道接不接得上，收尾又是让旧版退场的唯一一条路。 */}
      {warnings.length > 0 ? (
        <ul className="flex flex-col gap-2 rounded border border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] px-3 py-2" role="status">
          {warnings.map((warning) => (
            <li key={warning.key} className="flex flex-col items-start gap-1 type-body text-idpxyz-text">
              <span>{warning.text}</span>
              {warning.action ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="type-body"
                  onClick={() => {
                    const hash = warning.action!.hash;
                    onClose();
                    window.location.hash = hash;
                  }}
                >
                  {warning.action.label}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <Field label="收尾依据 *" path="reference" problems={problems}>
        <Input
          value={draft.reference}
          readOnly={locked}
          className="font-mono type-value"
          placeholder="凭什么换成新的一版，如补充协议或工单编号"
          onChange={(event) => setDraft((current) => ({ ...current, reference: event.target.value }))}
        />
      </Field>
      {mode === 'cut' ? (
        <WallTimeField
          label="更正时刻 *"
          path="correctedAt"
          problems={problems}
          value={draft.correctedAt}
          locked={locked}
          timeZone={timeZone}
          onChange={(correctedAt) => setDraft((current) => ({ ...current, correctedAt }))}
          note="默认就是现在，一般不用改。没等到答复要再点一次时别动它，免得记成两次。"
        />
      ) : null}
      <div className="flex items-center gap-2">
        {finished ? (
          <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} onClick={onClose}>
            完成
          </Button>
        ) : (
          <>
            <Button
              variant="default"
              size="sm"
              className={`${primaryActionClass} type-body`}
              disabled={locked || mode === null || closureIncomplete(draft, mode) || Object.keys(problems).length > 0}
              onClick={() => setConfirming(true)}
            >
              核对并{mode === null ? '收尾' : versionClosureModeLabels[mode]}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="type-body text-idpxyz-breadcrumb"
              disabled={locked}
              onClick={onClose}
            >
              不收尾了
            </Button>
          </>
        )}
      </div>

      {outcome !== null ? (
        <div className={`type-body ${outcome.done ? 'text-idpxyz-text' : 'text-idpxyz-danger'}`} role="status">
          <p>{outcome.text}</p>
          {outcome.cause ? (
            <p className="mt-1">
              原因：<ProblemText problem={outcome.cause} />
            </p>
          ) : null}
        </div>
      ) : (
        <RegistrationAnswerNote state={state} owner={info.owner} outcomeLabels={{}} problemNote={problemNote} />
      )}

      {successor !== null && mode !== null ? (
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirming}
          tone={mode === 'retirement' ? 'danger' : 'warning'}
          title={closureConfirmTitle(mode, target)}
          message={closureConfirmMessage(mode)}
          extraContent={
            <ul className="type-body text-idpxyz-text flex flex-col gap-1">
              {[...closureConfirmLines(target, old, successor, mode, draft, timeZone), ...warnings.map((warning) => `提醒：${warning.text}`)].map(
                (line) => (
                  <li key={line}>{line}</li>
                ),
              )}
            </ul>
          }
          confirmLabel={`确认${versionClosureModeLabels[mode]}`}
          cancelLabel="再想想"
          onConfirm={submit}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}
