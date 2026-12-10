import { formatInstant } from '../moment';
import { useEntryHiddenHint } from '../../components/registration';
import { OnBehalfEntryHidden } from './OnBehalfEntryHidden';
import { useState } from 'react';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { pendingText } from '../../components/action-feedback';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import {
  cancelParcel,
  onBehalfCancellationPath,
  findShipmentRequestView,
  findShipmentRequestViewsByDocumentNumber,
  type ApiResult,
  type CancellationResponseBody,
} from './api';
import { documentTypeWords } from '../../vocabulary/document-numbering';
import { lookUpShipmentRef, shipmentRefProblem, shipmentRefText, type ShipmentRef } from './shipment-ref';
import { cancellationOutcomeViews, cancellationPendingReasonViews, type OutcomeView } from './presentation';
import { cancellationDraftOf, instructionProblems, originalHint } from './on-behalf';
import { DetailRow, Field, inputClass, NoticeCard, Section } from './controls';
import { ParcelNo } from './refs';
import { ResultPanel } from './ResultPanel';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';

// 取消运单(UC-PS-006 接受后取消入口):取消已接受委托中的明确包裹;货已收寄的包裹不能取消,转收寄后服务处置。
//
// 这一页是运单代录(dox/decisions.md「运单代录」):运营照客户的指令原件替客户取消。页面只送委托、包裹、原因、客户提出
// 取消的时刻与所凭原件;租户与代录人由服务端按登录身份记下。取消授权没配置时服务端答未决 + AUTHORITY_UNCONFIGURED,
// 按未配置态如实呈现,不画成错误。
//
// 批量语义(UC-PS-006 步骤 1):端点一次受理一件包裹,批量只归组、不拥有共同状态。页面把多件包裹逐件分发、
// 逐件呈现结果,部分成功由此自然表达;一件的结果不回滚其他件已合法形成的决定。已收寄包裹这里绝不提供改回
// 「已取消」的口子:边界后的走向是待处置或明确拒绝,由服务端裁决,页面不预判。
//
// 屏上的话按运营的说法:指名委托的那一格收运单号(单据号,ADR-0355 决定十一),也收委托标识(上线前的老运单没有运单号);
// 提交前先经委托查阅解析(shipment-ref.ts),确认弹层两样都写出来。边界规则不摆在表单上讲,
// 结果卡里按答案说。出处:parcel-shipment CONTEXT.md「包裹取消决定」「收寄后服务处置决定」与 UC-PS-006 决定矩阵。

const shipmentNumberName = documentTypeWords.SHIPMENT.numberName;

interface CancellationFormState {
  /** 运单号或委托标识,提交前解析成委托标识。 */
  shipmentRef: string;
  /** 每行一件包裹号;逐件分发时按行序受理。 */
  parcelIds: string;
  reason: string;
  original: string;
}

const emptyForm: CancellationFormState = { shipmentRef: '', parcelIds: '', reason: '', original: '' };

/** 一件包裹的裁决结果,逐件并存(AT-PS-078:部分成功不以整单状态覆盖成员差异)。 */
interface ParcelCancellationEntry {
  parcelId: string;
  result: ApiResult<CancellationResponseBody>;
}

// 同一件包裹在一轮里只发一次:重复行不构成第二次请求语义(同一来源身份加包裹是
// 幂等键,重发只会得到 EXISTING_RESULT),去重保序。
function parcelIdsOf(form: CancellationFormState): string[] {
  return Array.from(
    new Set(
      form.parcelIds
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    ),
  );
}

// 必填集:目标委托、目标包裹、原因与所凭原件缺一即构造不出代录取消。授权判定属服务端,页面不判。
function validate(form: CancellationFormState): Record<string, string> {
  const errors: Record<string, string> = { ...instructionProblems(form, '取消') };
  if (!form.shipmentRef.trim()) errors.shipmentRef = `请填写${shipmentNumberName}或委托标识。`;
  if (parcelIdsOf(form).length === 0) errors.parcelIds = '至少填写一个包裹号。';
  return errors;
}

// 确认弹层的正文(票 admin-web-workspace-form/05 第 3 条,蓝图 21.2):逐件列出要取消的包裹、影响什么、以谁的名义,
// 不写「确定吗」。边界句取 UC-PS-006 的口径:逐件裁决允许部分成功;已收寄的包裹不回退为「已取消」,转货物处置。
function cancellationConfirmText(form: CancellationFormState, ref: ShipmentRef): string {
  const parcels = parcelIdsOf(form);
  return (
    `将替客户逐件申请取消${shipmentRefText(ref)}这一票里的 ${parcels.length} 件包裹:` +
    `${parcels.join('、')}。每件单独判,可能只取消一部分;已经收寄的包裹取消不了,会转到货物处置。` +
    `原因:${form.reason.trim()}。所凭原件:${form.original.trim()}。代录人记为你本人。`
  );
}

const pageTitle = '取消运单';
const pagePurpose =
  '客户要停一票已受理的运单时,在这里照客户的指令替他按包裹逐件申请取消。货已经收寄的包裹取消不了,会转到「货物处置」由运营决定去向; 还没受理的运单要停请走「新建与撤回」。';

export function CancelParcelPage() {
  const hiddenHint = useEntryHiddenHint(onBehalfCancellationPath, pageTitle);
  const [form, setForm] = useState<CancellationFormState>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 确认弹层与逐件请求用的是同一份解析结果:确认时看到的委托标识就是取消指名的那一个。
  const [resolved, setResolved] = useState<ShipmentRef | null>(null);
  const [entries, setEntries] = useState<ParcelCancellationEntry[] | null>(null);

  const setField = (field: keyof CancellationFormState) => (value: string) =>
    setForm((current) => ({ ...current, [field]: value }));

  // 先校验再开确认:确认层问的是「要不要取消这几件」,不是「填全了没」——两问挤在一层,没填全会被读成取消被拒。
  async function requestCancel() {
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setEntries(null);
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
        setEntries(null);
        return;
      }
      setResolved(resolution.ref);
      setConfirming(true);
    } finally {
      setPending(false);
    }
  }

  async function handleCancel() {
    setConfirming(false);
    if (resolved === null) return;
    const ref = resolved;
    const parcels = parcelIdsOf(form);
    // 客户提出取消的时刻在确认这一刻定下,这一轮各件共用。
    const requestedAt = new Date();
    setPending(true);
    setEntries([]);
    try {
      // 顺序逐件受理:每件独立请求独立作答,先答的结果当场入列,后件失败不动前件。
      for (const parcelId of parcels) {
        const result = await cancelParcel(cancellationDraftOf(ref.shipmentRequestId, parcelId, form, requestedAt));
        setEntries((current) => [...(current ?? []), { parcelId, result }]);
      }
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
              <input
                className={`${inputClass} font-mono`}
                value={form.shipmentRef}
                onChange={(event) => setField('shipmentRef')(event.target.value)}
              />
            </Field>
          </div>
        </Section>

        <Section title="取消哪些包裹">
          <div className="space-y-3">
            <Field label="包裹号" required error={errors.parcelIds} hint="每行一个。每件单独判,可能只取消一部分。">
              <textarea
                className={`${inputClass} min-h-[72px] font-mono`}
                rows={3}
                value={form.parcelIds}
                onChange={(event) => setField('parcelIds')(event.target.value)}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="取消原因" required error={errors.reason} hint="一句话说明,记在取消记录里。">
                <input className={inputClass} value={form.reason} onChange={(event) => setField('reason')(event.target.value)} />
              </Field>
              <Field label="客户指令原件" required error={errors.original} hint={originalHint}>
                <input className={inputClass} value={form.original} onChange={(event) => setField('original')(event.target.value)} />
              </Field>
            </div>
          </div>
        </Section>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={pending}
            onClick={() => void requestCancel()}
            className="rounded border border-idpxyz-accent px-4 py-2 type-value font-bold text-idpxyz-accent hover:bg-idpxyz-hover disabled:opacity-50"
          >
            {pending ? pendingText('取消') : '取消列出的包裹'}
          </button>
          {Object.keys(errors).length > 0 ? (
            <span className="type-body text-idpxyz-textBright">还有没填好的地方,已在字段旁标出。</span>
          ) : null}
        </div>

        {entries !== null ? (
          <div className="space-y-3">
            {entries.map(({ parcelId, result }) => (
              <div key={parcelId} className="space-y-1">
                <div className="type-body text-idpxyz-textMuted">
                  包裹 <ParcelNo parcelId={parcelId} className="text-idpxyz-text" />
                </div>
                <ResultPanel
                  result={result}
                  pending={false}
                  renderOutcome={(body, status) => <CancellationOutcomeCard body={body} status={status} />}
                />
              </div>
            ))}
            {pending ? (
              <div className="rounded border border-idpxyz-border p-4 type-value text-idpxyz-textMuted">正在逐件提交…</div>
            ) : null}
          </div>
        ) : null}

        {/* 取消包裹是高风险动作,按下之后再拦一道;确认即逐件发请求,进行中与逐件结果仍由上面的按钮与逐件卡呈现。 */}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirming}
          tone="danger"
          title="取消这些包裹"
          message={resolved ? cancellationConfirmText(form, resolved) : ''}
          confirmLabel="确认取消"
          cancelLabel="先不取消"
          onConfirm={handleCancel}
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

export function CancellationOutcomeCard({ body, status }: { body: CancellationResponseBody; status: number }) {
  const view = cancellationOutcomeViews[body.outcome] ?? unknownOutcome;
  const pendingView = body.pendingReason ? cancellationPendingReasonViews[body.pendingReason] : undefined;
  return (
    <NoticeCard title={view.label} titleClass={view.affirmative ? 'text-idpxyz-accent' : 'text-idpxyz-textBright'}>
      <p className="type-body leading-5 text-idpxyz-textMuted mt-2">{view.note}</p>

      <dl className="mt-3 space-y-1">
        {body.decidedAt ? <DetailRow label="决定时间" value={formatInstant(body.decidedAt)} /> : null}
        {body.pendingReason ? <DetailRow label="未决原因" value={pendingView?.label ?? body.pendingReason} /> : null}
        {body.refusalBasis ? <DetailRow label="依据" value={body.refusalBasis} /> : null}
      </dl>

      {pendingView ? (
        // 未配置态用正文色而非沉底色:它是要人去登记参数的行动项,不是可忽略的细节;
        // 但仍不是错误色——未配置不是故障,也不是业务否定。
        <p className={`type-caption leading-4 mt-2 ${pendingView.unconfigured ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
          {pendingView.note}
        </p>
      ) : null}

      {body.handoffReference ? (
        <p className="type-caption leading-4 text-idpxyz-textMuted mt-2">取消已经成立,只是通知还没发出去;再提交一次只会重发通知,不会形成第二份取消。</p>
      ) : null}

      <TechnicalDetails
        rows={[
          { label: 'HTTP 状态', value: String(status) },
          { label: '结果码', value: body.outcome },
          { label: '取消决定标识', value: body.cancellationId ?? '' },
          { label: '越过的收寄版本', value: body.intakeVersion ?? '' },
          { label: '规则依据', value: body.refusalBasis ?? '' },
          { label: '既有终局', value: body.standingFinal ?? '' },
          { label: '未决原因码', value: body.pendingReason ?? '' },
          { label: '续办引用', value: body.continuationReference ?? '' },
          { label: '重发引用', value: body.handoffReference ?? '' },
        ]}
      />
    </NoticeCard>
  );
}
