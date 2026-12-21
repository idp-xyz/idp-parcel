import { useState, type ReactNode } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { DetailPageTemplate, type DetailField } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { partyContractsViewHash } from '../party/party-contracts-address';
import { technicalRows } from '../settlement/ops-ui';
import { useMayWriteRegistry } from '../use-operator-grants';
import { publishPriceCardDraft, type PriceCardDraftProgressBody } from './api';
import { labelOf } from './presentation';
import { priceCardPublicationOutcomeLabels } from './price-card-import';
import {
  downloadQuotationWorkbook,
  quotationAnswersDomain,
  readQuotationSend,
  registerQuotationPublicationRequirement,
  type QuotationReplyBody,
  type QuotationReplyResponseBody,
  type QuotationSendBody,
  type QuotationSendDetailBody,
  type QuotationVoidBody,
} from './quotation-api';
import {
  quotationCanPublish,
  quotationNextStep,
  quotationPublicationRequirementOutcomeLabels,
  quotationPublicationRequirementText,
  quotationStillLeadsSomewhere,
  quotationSteps,
} from './quotation-effectiveness';
import { quotationReplyBlockedNote, quotationStandingOf, quotationValidityText } from './quotation-reading';
import { quotedPriceCardHash } from './price-card-address';
import { quotationHandOverNote } from './quotation-send';
import { quotationCanVoid, quotationVoidedHandOverNote } from './quotation-void';
import { QuotationReplyForm } from './QuotationReplyForm';
import { QuotationVoidForm } from './QuotationVoidForm';
import { QuotationWriteNote } from './QuotationWriteNote';
import { periodMomentText } from './series-values';

const info = moduleInfoById['quotation-sends'];

/** 一条报价的整页：报了什么、接下来做什么、客户怎么答复。标识与摘要收在技术详情里。 */
export function QuotationDetail({ quotationId, onClose }: { quotationId: string; onClose: () => void }) {
  const names = useOperatorNames();
  const { answer, retry } = useAnswer([quotationAnswersDomain, 'quotation', quotationId], () => readQuotationSend(quotationId));
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const detail = answer?.kind === 'outcome' ? answer.body : null;
  const send = detail?.send;
  const standing = detail && send ? quotationStandingOf({ ...send, ...detail }, new Date().toISOString()) : null;

  const download = () => {
    setDownloadNote(null);
    void downloadQuotationWorkbook(quotationId).then((file) => {
      if (file.kind !== 'file') {
        const reason = file.kind === 'outcome' ? (file.body as { conclusion?: string }).conclusion : undefined;
        setDownloadNote(`没有下载：${reason ?? '稍后再试'}`);
        return;
      }
      const url = URL.createObjectURL(file.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.fileName;
      link.click();
      URL.revokeObjectURL(url);
    });
  };

  return (
    <DetailPageTemplate
      title={info.title}
      name={send?.counterpartyName}
      status={standing ? <StatusPill label={standing.label} tone={standing.tone} /> : undefined}
      meta={
        send
          ? [
              { label: '报价编号', value: <CodeRef value={send.quotationId} /> },
              { label: '发出', value: `${periodMomentText(send.sentAt)}，${operatorLabel(send.sender, names)}` },
              ...(detail?.reading === 'PENDING' && standing?.note ? [{ label: '期限', value: standing.note }] : []),
            ]
          : []
      }
      headerActions={
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            <ArrowLeft className="mr-1 h-3.5 w-3.5" aria-hidden />
            返回列表
          </Button>
          {send ? (
            <Button variant="outline" size="sm" onClick={download}>
              <Download className="mr-1 h-3.5 w-3.5" aria-hidden />
              下载报价单
            </Button>
          ) : null}
        </div>
      }
      basicTitle="报价内容"
      basicFields={detail && send ? quotationFields(detail, send) : []}
      sections={
        detail && send
          ? [
              ...(downloadNote ? [{ id: 'download', title: '下载报价单', content: <p className="type-body text-idpxyz-danger">{downloadNote}</p> }] : []),
              { id: 'next', title: '接下来', content: <NextStep detail={detail} send={send} onChanged={retry} /> },
              detail.void
                ? { id: 'void', title: '作废', content: <VoidFacts voided={detail.void} /> }
                : { id: 'reply', title: '客户答复', content: <Reply detail={detail} send={send} onChanged={retry} /> },
              { id: 'technical', title: '系统记录', content: <TechnicalDetails rows={quotationTechnicalRows(send)} /> },
            ]
          : undefined
      }
      viewState={catalogueViewState(answer, send ? 1 : 0, retry, {
        module: info,
        endpoint: 'GET /commercial-quotation-sends/{quotationId}',
        emptyTitle: '没有这条报价',
        emptyDescription: '编号可能写错了。回到列表，按客户或价格表再找一次。',
        emptyAction: { label: '返回列表', onClick: onClose },
      })}
    />
  );
}

function quotationFields(detail: QuotationSendDetailBody, send: QuotationSendBody): DetailField[] {
  return [
    { label: '报价公司', value: send.legalEntityName },
    {
      label: '价格表',
      value: (
        <a className="text-idpxyz-accent hover:underline" href={priceCardHash(detail, send)}>
          <span className="break-all font-mono">{send.planId}</span> 版本 {send.planVersion}
        </a>
      ),
    },
    { label: '有效期', value: quotationValidityText(send.validFrom, send.validUntil) },
    { label: '附加条款', value: send.terms === '' ? '没有' : <span className="whitespace-pre-wrap">{send.terms}</span> },
    { label: '交给客户', value: detail.void ? quotationVoidedHandOverNote : quotationHandOverNote },
  ];
}

function quotationTechnicalRows(send: QuotationSendBody) {
  return technicalRows([
    { label: '客户标识', value: send.counterpartyPartyId },
    { label: '报价公司标识', value: send.legalEntityId },
    { label: '价格来源', value: send.lane },
    { label: '内容摘要', value: send.contentDigest },
    { label: '规范化版本', value: send.canonicalization },
    { label: '发出方式', value: send.method },
  ]);
}

function priceCardHash(detail: QuotationSendDetailBody, send: QuotationSendBody): string {
  return quotedPriceCardHash(send.planId, send.lane !== 'APPROVED_DRAFT' || detail.priceOnRegister === true);
}

function NextStep({ detail, send, onChanged }: { detail: QuotationSendDetailBody; send: QuotationSendBody; onChanged: () => void }) {
  const mayWrite = useMayWriteRegistry();
  const [busy, setBusy] = useState(false);
  const [published, setPublished] = useState<ApiResult<PriceCardDraftProgressBody> | null>(null);
  const next = quotationNextStep(detail);
  // 已经在用的不再摆进度：四格全勾，只剩一句话有用。
  const stepsLeft = quotationStillLeadsSomewhere(detail.reading) && detail.effectivenessNextStep !== 'ALREADY_EFFECTIVE';

  const publish = () => {
    setBusy(true);
    void publishPriceCardDraft({ planId: send.planId, planVersion: send.planVersion, publicationBasis: send.quotationId }).then((result) => {
      setBusy(false);
      setPublished(result);
      if (result.kind === 'outcome') onChanged();
    });
  };

  let action: ReactNode = null;
  if (next.action === 'publish' && mayWrite && quotationCanPublish({ lane: send.lane, ...detail })) {
    action = (
      <Button className={primaryActionClass} disabled={busy} onClick={publish}>
        {busy ? '发布中…' : '发布这版价格表'}
      </Button>
    );
  } else if (next.action === 'contract' && mayWrite) {
    action = <StepLink href={partyContractsViewHash('#/party-contracts', 'publish-contract')}>去签订合同</StepLink>;
  } else if (next.action === 'price-card') {
    action = <StepLink href={priceCardHash(detail, send)}>去看这张价格表</StepLink>;
  }

  return (
    <div className="flex flex-col gap-3 type-body">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-idpxyz-textBright">{next.text}</p>
        {action}
      </div>
      {published?.kind === 'outcome' ? (
        <p role="status">{labelOf(priceCardPublicationOutcomeLabels, published.body.outcome)}</p>
      ) : published ? (
        <QuotationWriteNote answer={published} what="发布" />
      ) : null}
      {stepsLeft ? (
        <ol className="flex flex-col gap-1.5" aria-label="这套价格用到新运单上还要几步">
          {quotationSteps(detail).map((step) => (
            <li key={step.id} className="flex items-center gap-2">
              <StatusPill label={step.done ? '已完成' : step.optional ? '不必等' : '还没有'} tone={step.done ? 'good' : 'muted'} />
              <span className={step.done ? 'text-idpxyz-textMuted' : 'text-idpxyz-text'}>{step.label}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {stepsLeft || (quotationStillLeadsSomewhere(detail.reading) && detail.publicationRequirement === 'UNCONFIGURED') ? (
        <PublicationRule requirement={detail.publicationRequirement} mayWrite={mayWrite} onChanged={onChanged} />
      ) : null}
    </div>
  );
}

function StepLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="text-idpxyz-accent hover:underline" href={href}>
      {children}
    </a>
  );
}

/** 全公司一条规则，定了不能改，所以平时只说现在怎么定的，要定时才展开、按下去之前把话说清。 */
function PublicationRule({ requirement, mayWrite, onChanged }: { requirement: string | undefined; mayWrite: boolean; onChanged: () => void }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<QuotationReplyResponseBody> | null>(null);
  const settled = requirement === 'REQUIRED' || requirement === 'NOT_REQUIRED';

  const save = () => {
    if (choice === null) return;
    setSending(true);
    void registerQuotationPublicationRequirement(choice).then((result) => {
      setSending(false);
      setAnswer(result);
      if (result.kind === 'outcome') onChanged();
    });
  };

  return (
    <div className="flex flex-col gap-2 border-t border-idpxyz-border pt-3 text-idpxyz-textMuted">
      <p>{quotationPublicationRequirementText(requirement)}</p>
      {!settled && mayWrite ? (
        <details>
          <summary className="cursor-pointer text-idpxyz-accent">定这条规则</summary>
          <div className="mt-2 flex flex-col gap-2 text-idpxyz-text">
            {([true, false] as const).map((requires) => (
              <label key={String(requires)} className="inline-flex items-center gap-1.5">
                <input type="radio" name="quotation-publication-rule" checked={choice === requires} onChange={() => setChoice(requires)} />
                {requires ? '要：有客户接受了，才能发布' : '不要：客户没接受也可以先发布'}
              </label>
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" disabled={choice === null || sending} onClick={save}>
                {sending ? '保存中…' : '保存规则'}
              </Button>
              <span className="text-idpxyz-danger">对全公司生效，保存后不能改。</span>
            </div>
          </div>
        </details>
      ) : null}
      {answer?.kind === 'outcome' ? (
        <p role="status" className="text-idpxyz-text">
          {quotationPublicationRequirementOutcomeLabels[answer.body.outcome] ?? answer.body.outcome}
        </p>
      ) : answer ? (
        <QuotationWriteNote answer={answer} what="保存" />
      ) : null}
    </div>
  );
}

function Reply({ detail, send, onChanged }: { detail: QuotationSendDetailBody; send: QuotationSendBody; onChanged: () => void }) {
  const mayWrite = useMayWriteRegistry();
  if (detail.reply) return <ReplyFacts reply={detail.reply} />;
  return (
    <div className="flex flex-col gap-4">
      <AwaitingReply detail={detail} send={send} mayWrite={mayWrite} onChanged={onChanged} />
      {mayWrite && quotationCanVoid(detail) ? <QuotationVoidForm quotationId={send.quotationId} replyRecordable={quotationReplyBlockedNote({ ...send, ...detail }) === null} onVoided={onChanged} /> : null}
    </div>
  );
}

function AwaitingReply({ detail, send, mayWrite, onChanged }: { detail: QuotationSendDetailBody; send: QuotationSendBody; mayWrite: boolean; onChanged: () => void }) {
  const blocked = quotationReplyBlockedNote({ ...send, ...detail });
  if (blocked) return <p className="type-body text-idpxyz-textMuted">{blocked}</p>;
  if (!mayWrite) return <p className="type-body text-idpxyz-textMuted">还没有答复。</p>;
  const form = <QuotationReplyForm send={send} onAnswered={onChanged} />;
  if (detail.reading !== 'EXPIRED') return form;
  return (
    <details className="type-body">
      <summary className="cursor-pointer text-idpxyz-accent">客户在有效期内答复过，补记</summary>
      <div className="mt-3">{form}</div>
    </details>
  );
}

function ReplyFacts({ reply }: { reply: QuotationReplyBody }) {
  const names = useOperatorNames();
  const rows: DetailField[] = [
    { label: '答复', value: reply.decision === 'ACCEPTED' ? '接受' : '拒绝' },
    { label: '答复时间', value: periodMomentText(reply.repliedAt) },
    ...(reply.decision === 'REJECTED' ? [{ label: '拒绝原因', value: reply.rejectionReason || '没写原因' }] : []),
    { label: '凭据编号', value: <span className="break-all font-mono">{reply.evidenceIndex}</span> },
    { label: '记录', value: `${operatorLabel(reply.recordedBy, names)}，${periodMomentText(reply.recordedAt)}` },
  ];
  return <Facts rows={rows} />;
}

function VoidFacts({ voided }: { voided: QuotationVoidBody }) {
  const names = useOperatorNames();
  return (
    <Facts
      rows={[
        { label: '原因', value: voided.reason },
        { label: '记录', value: `${operatorLabel(voided.voidedBy, names)}，${periodMomentText(voided.voidedAt)}` },
      ]}
    />
  );
}

function Facts({ rows }: { rows: DetailField[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 gap-y-2.5 sm:grid-cols-2">
      {rows.map((row) => (
        <div key={row.label} className="flex gap-3 type-body leading-5">
          <dt className="w-[96px] shrink-0 text-idpxyz-textMuted">{row.label}</dt>
          <dd className="min-w-0 flex-1 break-words text-idpxyz-text">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
