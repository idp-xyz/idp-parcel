import { useState } from 'react';
import { useEntryHiddenHint } from '../../components/registration';
import { OnBehalfEntryHidden } from './OnBehalfEntryHidden';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { pendingText } from '../../components/action-feedback';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { StatusPill } from '../../components/StatusPill';
import {
  findShipmentRequestView,
  findShipmentRequestViewsByDocumentNumber,
  withdrawShipmentRequest,
  onBehalfWithdrawalPath,
  type ApiResult,
  type WithdrawalResponseBody,
} from './api';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { lookUpShipmentRef, shipmentRefProblem, shipmentRefText, type ShipmentRef } from './shipment-ref';
import { withdrawalOutcomeViews, type OutcomeView } from './presentation';
import { instructionProblems, originalHint, withdrawalDraftOf } from './on-behalf';
import { Field, inputClass, NoticeCard, Section } from './controls';
import { ResultPanel } from './ResultPanel';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';

// 撤回运单(UC-PS-005 决定前撤回入口)。撤回只终止整份尚未决定的委托:已接受后的包裹取消
// 走 UC-PS-006,不在本页;部分成员的删改走新提交版本,也不在本页——放一个
// 「按包裹撤回」的口子就是替客户绕过整份判断。
//
// 这一页是运单代录(dox/decisions.md「运单代录」):运营照客户的指令原件替客户撤。页面只送三样——指名哪份委托、
// 为什么撤、凭的是哪一份原件;租户与代录人由服务端按登录身份记下。指名委托的那一格收运单号(单据号,ADR-0355 决定十一),
// 也收委托标识(上线前的老运单没有运单号),提交前先经委托查阅解析成委托标识(shipment-ref.ts),确认弹层两样都写出来。

const shipmentNumberName = documentTypeWords.SHIPMENT.numberName;

interface WithdrawalFormState {
  /** 运单号或委托标识,提交前解析成委托标识。 */
  shipmentRef: string;
  reason: string;
  original: string;
}

const emptyForm: WithdrawalFormState = { shipmentRef: '', reason: '', original: '' };

// 必填集:目标委托、原因与所凭原件缺一即构造不出代录撤回。授权判定属服务端,页面不判。
function validate(form: WithdrawalFormState): Record<string, string> {
  const errors: Record<string, string> = { ...instructionProblems(form, '撤回') };
  if (!form.shipmentRef.trim()) errors.shipmentRef = `请填写${shipmentNumberName}或委托标识。`;
  return errors;
}

// 确认弹层的正文(票 admin-web-workspace-form/05 第 3 条,蓝图 21.2):写明撤的是哪票运单、影响什么、以谁的名义,
// 不写「确定吗」。边界句取 UC-PS-005 的口径:撤回终止整份尚未决定的委托,不删除原始提交与判断历史。
function withdrawalConfirmText(form: WithdrawalFormState, ref: ShipmentRef): string {
  return (
    `将替客户撤回${shipmentRefText(ref)}这一票:` +
    `它不再等受理;录过的内容与记录都保留,撤回本身也记在案。` +
    `原因:${form.reason.trim()}。所凭原件:${form.original.trim()}。代录人记为你本人。`
  );
}

const pageTitle = '撤回运单';
const pagePurpose =
  '客户在运单受理之前要停掉它,在这里照客户的指令替他整票撤回;录过的内容不会删。已经受理的运单要停,请走「取消运单」。';

export function WithdrawShipmentRequestPage() {
  const hiddenHint = useEntryHiddenHint(onBehalfWithdrawalPath, pageTitle);
  const [form, setForm] = useState<WithdrawalFormState>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 确认弹层与发出的请求用的是同一份解析结果:确认时看到的委托标识就是撤回指名的那一个。
  const [resolved, setResolved] = useState<ShipmentRef | null>(null);
  const [result, setResult] = useState<ApiResult<WithdrawalResponseBody> | null>(null);

  const setField = (field: keyof WithdrawalFormState) => (value: string) => setForm((current) => ({ ...current, [field]: value }));

  // 先校验再开确认:确认层问的是「要不要撤」,不是「填全了没」——两问挤在一层,没填全会被读成撤回被拒。
  async function requestWithdraw() {
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setResult(null);
      return;
    }
    setPending(true);
    try {
      const resolution = await lookUpShipmentRef(form.shipmentRef, {
        byNumber: findShipmentRequestViewsByDocumentNumber,
        byId: findShipmentRequestView,
      });
      const problem = shipmentRefProblem(form.shipmentRef.trim(), resolution);
      if (resolution.kind !== 'resolved' || problem !== undefined) {
        setErrors({ shipmentRef: problem ?? '' });
        setResult(null);
        return;
      }
      setResolved(resolution.ref);
      setConfirming(true);
    } finally {
      setPending(false);
    }
  }

  async function handleWithdraw() {
    setConfirming(false);
    if (resolved === null) return;
    setPending(true);
    try {
      setResult(await withdrawShipmentRequest(withdrawalDraftOf(resolved.shipmentRequestId, form)));
    } finally {
      setPending(false);
    }
  }

  if (hiddenHint !== null) {
    return <OnBehalfEntryHidden title={pageTitle} purpose={pagePurpose} width="max-w-[720px]" hint={hiddenHint} />;
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-[720px] mx-auto px-6 py-6 space-y-4">
        <header>
          <h1 className="type-title font-bold text-idpxyz-textBright">{pageTitle}</h1>
          <p className="type-body leading-5 text-idpxyz-textMuted mt-1">{pagePurpose}</p>
        </header>

        <Section title="哪一票运单">
          <div className="grid grid-cols-1 gap-3">
            <Field
              label={`${shipmentNumberName}(或委托标识)`}
              required
              error={errors.shipmentRef}
              hint={`填${shipmentNumberName};上线前的老运单没有${shipmentNumberName},填运单详情技术详情里的委托标识(SHR- 开头)。`}
            >
              <input className={`${inputClass} font-mono`} value={form.shipmentRef} onChange={(event) => setField('shipmentRef')(event.target.value)} />
            </Field>
          </div>
        </Section>

        <Section title="为什么撤、凭什么">
          <div className="grid grid-cols-2 gap-3">
            <Field label="撤回原因" required error={errors.reason} hint="一句话说明,记在撤回记录里。">
              <input className={inputClass} value={form.reason} onChange={(event) => setField('reason')(event.target.value)} />
            </Field>
            <Field label="客户指令原件" required error={errors.original} hint={originalHint}>
              <input className={inputClass} value={form.original} onChange={(event) => setField('original')(event.target.value)} />
            </Field>
          </div>
        </Section>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={pending}
            onClick={() => void requestWithdraw()}
            className="rounded border border-idpxyz-accent px-4 py-2 type-value font-bold text-idpxyz-accent hover:bg-idpxyz-hover disabled:opacity-50"
          >
            {pending ? pendingText('撤回') : '撤回这票运单'}
          </button>
          {Object.keys(errors).length > 0 ? <span className="type-body text-idpxyz-textBright">还有没填好的地方,已在字段旁标出。</span> : null}
        </div>

        <ResultPanel result={result} pending={pending} renderOutcome={(body, status) => <WithdrawalOutcomeCard body={body} status={status} />} />

        {/* 撤回是高风险动作(终止整份委托),按下之后再拦一道;确认即发请求,进行中与结果仍由上面的按钮与 ResultPanel 呈现。 */}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirming}
          tone="danger"
          title="撤回这票运单"
          message={resolved ? withdrawalConfirmText(form, resolved) : ''}
          confirmLabel="确认撤回"
          cancelLabel="先不撤回"
          onConfirm={handleWithdraw}
          onCancel={() => setConfirming(false)}
        />
      </div>
    </div>
  );
}

const unknownOutcome: OutcomeView = {
  label: '结果未收录',
  note: '系统交回了本页还不认识的结果,请按技术详情里的结果码核对记录。',
};

export function WithdrawalOutcomeCard({ body, status }: { body: WithdrawalResponseBody; status: number }) {
  const view = withdrawalOutcomeViews[body.outcome] ?? unknownOutcome;
  return (
    <NoticeCard title={view.label} titleClass={view.affirmative ? 'text-idpxyz-accent' : 'text-idpxyz-textBright'}>
      <p className="type-body leading-5 text-idpxyz-textMuted mt-2">{view.note}</p>

      <dl className="mt-3 space-y-1">
        {body.requestState ? (
          <div className="flex gap-2 type-body leading-5">
            <dt className="text-idpxyz-textMuted shrink-0 w-[104px]">运单现在</dt>
            <dd>
              <StatusPill code={body.requestState} />
            </dd>
          </div>
        ) : null}
        {body.decisionKind ? (
          <div className="flex gap-2 type-body leading-5">
            <dt className="text-idpxyz-textMuted shrink-0 w-[104px]">已有决定</dt>
            <dd>
              <StatusPill code={body.decisionKind} />
            </dd>
          </div>
        ) : null}
      </dl>

      {body.compensationReference ? (
        <p className="type-caption leading-4 text-idpxyz-textMuted mt-2">占用的资金还没释放完,系统会继续处理,不用重新撤回。</p>
      ) : null}
      {body.controlReleaseNotAccepted ? (
        <p className="type-caption leading-4 text-idpxyz-textMuted mt-2">撤回已成立;占用的资金结算侧没有受理释放,已转到「资金释放待处理」等人处理,再撤一次不会改变它。</p>
      ) : null}

      <TechnicalDetails
        rows={[
          { label: 'HTTP 状态', value: String(status) },
          { label: '结果码', value: body.outcome },
          { label: '委托状态码', value: body.requestState ?? '' },
          { label: '撤回标识', value: body.withdrawalId ?? '' },
          { label: '未决原因', value: body.pendingReason ?? '' },
          { label: '续办引用', value: body.continuationReference ?? '' },
          { label: '补偿续办引用', value: body.compensationReference ?? '' },
        ]}
      />
    </NoticeCard>
  );
}
